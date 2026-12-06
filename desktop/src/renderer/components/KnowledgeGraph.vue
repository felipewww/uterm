<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationNodeDatum } from 'd3-force'
import { CONTEXT_DOC, localGraph, stem, type Graph, type GraphNode, type KbHit } from '@shared/projects'
import { clean, openTab, projects } from '../projects'
import { notify } from '../store'
import ProjectIcon, { type IconName } from './ProjectIcon.vue'

/** The links of a knowledge base, drawn: all of it, or what is around one node. Click selects, double-click opens, drag moves. */
const props = defineProps<{ projectId: string; around: string }>()
type N = GraphNode & SimulationNodeDatum
const graph = ref<Graph>({ nodes: [], edges: [] })
const focus = ref(props.around === 'all' ? '' : props.around)
const depth = ref(1)
const query = ref('')
const folder = ref('')
const shown = ref<Record<GraphNode['type'], boolean>>({ doc: true, flow: true, er: true, missing: true })
const orphansOnly = ref(false)
const selected = ref('')
const canvas = ref<HTMLCanvasElement | null>(null)

const folders = computed(() => [...new Set(graph.value.nodes.filter((n) => n.type === 'doc' && n.folder).map((n) => n.folder))].sort())
const orphans = computed(() => graph.value.nodes.filter((n) => n.type === 'doc' && !n.degree).length)
const KINDS: Array<{ type: GraphNode['type']; label: string; icon: IconName }> = [{ type: 'doc', label: 'Documents', icon: 'doc' }, { type: 'flow', label: 'Flows', icon: 'flow' }, { type: 'er', label: 'Data models', icon: 'model' }, { type: 'missing', label: 'Broken links', icon: 'unlink' }]
const totals = computed(() => Object.fromEntries(KINDS.map((k) => [k.type, graph.value.nodes.filter((n) => n.type === k.type).length])) as Record<GraphNode['type'], number>)
const visible = computed<Graph>(() => {
  const g = focus.value ? localGraph(graph.value, focus.value, depth.value) : graph.value
  const nodes = g.nodes.filter((n) => shown.value[n.type] && (!folder.value || n.folder === folder.value || n.folder.startsWith(`${folder.value}/`)) && (!orphansOnly.value || !n.degree))
  const ids = new Set(nodes.map((n) => n.id))
  return { nodes, edges: g.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) }
})

// search: node names, and the text inside the documents
const searchBox = ref<HTMLInputElement | null>(null)
const hits = ref<KbHit[]>([])
let step = -1
watch(query, async (q) => {
  step = -1
  const r = q.trim() ? await window.echo.kb.search({ id: props.projectId, query: q }).catch(() => []) as KbHit[] : []
  if (q === query.value) hits.value = r
})
const results = computed(() => {
  const q = query.value.trim().toLowerCase(); if (!q) return []
  const inside = new Map(hits.value.map((h) => [h.id, h.snippet]))
  const named = (n: GraphNode): boolean => n.label.toLowerCase().includes(q)
  return visible.value.nodes.filter((n) => named(n) || inside.has(n.id)).sort((a, b) => Number(named(b)) - Number(named(a))).map((n) => ({ id: n.id, label: n.label, snippet: inside.get(n.id) ?? '' }))
})
const found = computed(() => new Set(results.value.map((r) => r.id)))
function goTo(id: string): void {
  const n = nodes.find((x) => x.id === id); if (!n) return
  view.k = Math.max(view.k, 1); view.x = -n.x! * view.k; view.y = -n.y! * view.k
  selected.value = id; draw(); saveView()
}
function next(back: boolean): void {
  const all = results.value; if (!all.length) return
  step = (step + (back ? -1 : 1) + all.length) % all.length
  goTo(all[step]!.id)
}
function closeSearch(): void { query.value = ''; selected.value = '' }
async function shortcut(e: KeyboardEvent): Promise<void> {
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'f' || !canvas.value?.offsetParent) return
  if ((e.target as HTMLElement | null)?.closest('.cm-editor, .xterm, [role=dialog]')) return // they have their own search
  e.preventDefault()
  await nextTick(); searchBox.value?.select()
}
onMounted(() => window.addEventListener('keydown', shortcut))
onBeforeUnmount(() => window.removeEventListener('keydown', shortcut))

let sim: Simulation<N, undefined> | null = null
let nodes: N[] = []
let edges: Array<{ source: N; target: N }> = []
const places = new Map<string, { x: number; y: number }>()
// zoom and position of the drawing are kept, so changing tabs (or restarting) comes back to the same sight
const viewKey = `uterm.graph.view.v1.${props.projectId}.${props.around}`
function savedView(): { x: number; y: number; k: number } {
  try { const v = JSON.parse(localStorage.getItem(viewKey) ?? 'null') as { x: number; y: number; k: number } | null; if (v && [v.x, v.y, v.k].every(Number.isFinite)) return v } catch { /* start over */ }
  return { x: 0, y: 0, k: 1 }
}
const view = savedView()
const saveView = (): void => { try { localStorage.setItem(viewKey, JSON.stringify(view)) } catch { /* storage unavailable */ } }

// where the person left the nodes: kept on this computer, for the whole graph and for each "around" view
type Places = Record<string, { x: number; y: number }>
const placesKey = (): string => `uterm.graph.v1.${props.projectId}${focus.value ? `.${focus.value}` : ''}`
function saved(): Places { try { return JSON.parse(localStorage.getItem(placesKey()) ?? '{}') as Places } catch { return {} } }
const arranged = ref(false)
/** Remembers the node just dropped. The first time, also where all the others are, so the whole drawing comes back. Hidden nodes keep their place. */
function keep(moved: N): void {
  const all = saved()
  for (const n of nodes) if (n === moved || !all[n.id]) all[n.id] = { x: Math.round(n.x!), y: Math.round(n.y!) }
  try { localStorage.setItem(placesKey(), JSON.stringify(all)); arranged.value = true } catch { /* storage unavailable */ }
}
/**
 * Once arranged by hand, nothing is nailed down: each node is on a spring to its saved place, and each link rests at the distance between
 * those places. So the nodes still float and follow while one is dragged, and then come back exactly to where they were left.
 */
function settle(kept: Places): void {
  const gap = (l: { source: N; target: N }): number => {
    const a = kept[l.source.id] ?? l.source; const b = kept[l.target.id] ?? l.target
    return kept[l.source.id] && kept[l.target.id] ? Math.hypot(a.x! - b.x!, a.y! - b.y!) : 80
  }
  const loose = nodes.some((n) => !kept[n.id]) // new documents still need to find room
  sim!
    .force('link', forceLink<N, { source: N; target: N }>(edges).distance(gap).strength(0.45))
    .force('charge', loose ? forceManyBody().strength(-220).distanceMax(500) : null)
    .force('collide', loose ? forceCollide(24) : null)
    .force('x', forceX<N>((n) => kept[n.id]?.x ?? 0).strength((n) => (kept[n.id] ? 0.05 : 0.04)))
    .force('y', forceY<N>((n) => kept[n.id]?.y ?? 0).strength((n) => (kept[n.id] ? 0.05 : 0.04)))
    .velocityDecay(0.25)
}
async function load(): Promise<void> {
  try { graph.value = await window.echo.kb.graph({ id: props.projectId }) as Graph } catch (e) { notify('error', clean(e), 6000) }
}
function layout(): void {
  for (const n of nodes) if (n.x !== undefined) places.set(n.id, { x: n.x, y: n.y! })
  nodes = visible.value.nodes.map((n) => ({ ...n, ...places.get(n.id) }))
  const kept = saved(); arranged.value = Object.keys(kept).length > 0
  for (const n of nodes) {
    const k = kept[n.id]
    if (k) { n.x = k.x; n.y = k.y; n.fx = n.fy = null } else if (isEntry(n) && !arranged.value) { n.fx = n.x = 0; n.fy = n.y = 0 }
  }
  const by = new Map(nodes.map((n) => [n.id, n]))
  edges = visible.value.edges.map((e) => ({ source: by.get(e.from)!, target: by.get(e.to)! }))
  sim?.stop()
  sim = forceSimulation(nodes)
    .force('link', forceLink(edges).distance(80))
    .force('charge', forceManyBody().strength(-220).distanceMax(500))
    .force('collide', forceCollide(24))
    .force('x', forceX(0).strength(0.04)).force('y', forceY(0).strength(0.04))
    .on('tick', draw)
  if (arranged.value) settle(kept)
  draw()
}
/** The entry document: drawn as the centre the graph starts from. */
const isEntry = (n: N): boolean => n.type === 'doc' && !n.folder && n.label === stem(CONTEXT_DOC)
const radius = (n: N): number => (isEntry(n) ? 14 : 5 + Math.min(8, Math.sqrt(n.degree) * 2.5))
function draw(): void {
  const c = canvas.value; if (!c) return
  const ratio = window.devicePixelRatio || 1
  const w = c.clientWidth; const h = c.clientHeight
  if (c.width !== Math.round(w * ratio) || c.height !== Math.round(h * ratio)) { c.width = Math.round(w * ratio); c.height = Math.round(h * ratio) }
  const g = c.getContext('2d')!
  const css = getComputedStyle(c)
  const color = (name: string): string => css.getPropertyValue(name).trim()
  const colors = { doc: color('--accent'), flow: color('--success'), er: color('--warning'), missing: color('--danger') }
  g.setTransform(ratio, 0, 0, ratio, 0, 0); g.clearRect(0, 0, w, h)
  g.translate(w / 2 + view.x, h / 2 + view.y); g.scale(view.k, view.k)
  const near = new Set<string>()
  if (selected.value) { near.add(selected.value); for (const e of edges) { if (e.source.id === selected.value) near.add(e.target.id); if (e.target.id === selected.value) near.add(e.source.id) } }
  const q = query.value.trim()
  for (const e of edges) {
    const lit = selected.value && (e.source.id === selected.value || e.target.id === selected.value)
    g.globalAlpha = selected.value ? (lit ? 1 : 0.12) : 0.6
    g.strokeStyle = lit ? color('--accent') : color('--text-secondary'); g.lineWidth = (lit ? 1.8 : 1) / view.k
    g.beginPath(); g.moveTo(e.source.x!, e.source.y!); g.lineTo(e.target.x!, e.target.y!); g.stroke()
    // the arrow stops at the edge of the node it points to
    const dx = e.target.x! - e.source.x!; const dy = e.target.y! - e.source.y!; const len = Math.hypot(dx, dy)
    if (len < radius(e.source) + radius(e.target) + 4) continue
    const ux = dx / len; const uy = dy / len; const size = lit ? 9 : 7
    const tx = e.target.x! - ux * (radius(e.target) + 2); const ty = e.target.y! - uy * (radius(e.target) + 2)
    g.fillStyle = g.strokeStyle; g.beginPath(); g.moveTo(tx, ty)
    g.lineTo(tx - ux * size - uy * size * 0.5, ty - uy * size + ux * size * 0.5)
    g.lineTo(tx - ux * size + uy * size * 0.5, ty - uy * size - ux * size * 0.5)
    g.closePath(); g.fill()
  }
  g.font = `${11 / Math.max(view.k, 0.8)}px sans-serif`; g.textAlign = 'center'
  for (const n of nodes) {
    const match = !!q && found.value.has(n.id)
    g.globalAlpha = q ? (match ? 1 : 0.15) : selected.value && !near.has(n.id) ? 0.2 : 1
    const r = radius(n)
    g.beginPath()
    if (n.type === 'flow' || n.type === 'er') g.rect(n.x! - r, n.y! - r, r * 2, r * 2); else g.arc(n.x!, n.y!, r, 0, Math.PI * 2)
    if (n.type === 'missing') { g.strokeStyle = colors.missing; g.setLineDash([3, 3]); g.lineWidth = 1.5; g.stroke(); g.setLineDash([]) } else { g.fillStyle = isEntry(n) ? color('--pick-projects') || '#e0893a' : colors[n.type]; g.fill() }
    if (n.id === selected.value) { g.strokeStyle = color('--text-primary'); g.lineWidth = 2 / view.k; g.stroke() }
    if (view.k > 0.55 || near.has(n.id) || match) { g.fillStyle = color('--text-primary'); g.fillText(n.label.slice(0, 40), n.x!, n.y! + r + 12) }
  }
  g.globalAlpha = 1
}

const at = (e: { clientX: number; clientY: number }) => {
  const r = canvas.value!.getBoundingClientRect()
  return { x: (e.clientX - r.left - r.width / 2 - view.x) / view.k, y: (e.clientY - r.top - r.height / 2 - view.y) / view.k }
}
const hit = (e: MouseEvent): N | undefined => { const p = at(e); return nodes.find((n) => Math.hypot(n.x! - p.x, n.y! - p.y) <= radius(n) + 4) }
let drag: { node: N | null; x: number; y: number; moved: boolean } | null = null
function down(e: PointerEvent): void { canvas.value!.setPointerCapture(e.pointerId); drag = { node: hit(e) ?? null, x: e.clientX, y: e.clientY, moved: false } }
function move(e: PointerEvent): void {
  if (!drag) return
  const dx = e.clientX - drag.x; const dy = e.clientY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) < 3) return
  drag.moved = true
  if (drag.node) { const p = at(e); drag.node.fx = p.x; drag.node.fy = p.y; sim?.alphaTarget(0.15).restart() }
  else { view.x += dx; view.y += dy; draw() }
  drag.x = e.clientX; drag.y = e.clientY
}
function up(): void {
  if (drag && !drag.moved) { selected.value = drag.node?.id ?? ''; draw() }
  sim?.alphaTarget(0)
  if (drag?.moved && drag.node && sim) {
    keep(drag.node)
    drag.node.fx = drag.node.fy = null
    settle(saved()); sim.alpha(0.35).restart()
  }
  drag = null
  saveView()
}
function wheel(e: WheelEvent): void {
  const before = at(e)
  view.k = Math.min(4, Math.max(0.15, view.k * Math.exp(-e.deltaY * 0.0015)))
  const after = at(e)
  view.x += (after.x - before.x) * view.k; view.y += (after.y - before.y) * view.k
  saveView()
  draw()
}
function open(e: MouseEvent): void { const n = hit(e); if (n) show(n) }
function openId(id: string): void { const n = nodes.find((x) => x.id === id); if (n) show(n) }
function show(n: N): void {
  if (n.type === 'doc') openTab('doc', n.id)
  else if (n.type === 'flow' || n.type === 'er') openTab('diagram', n.id)
  else notify('info', `“${n.label}” does not exist yet. Open the document that mentions it and click the link to create it.`, 6000)
}

let observer: ResizeObserver | null = null
onMounted(async () => { observer = new ResizeObserver(() => draw()); observer.observe(canvas.value!); await load() })
onBeforeUnmount(() => { sim?.stop(); observer?.disconnect() })
watch(() => projects.rev[props.projectId], () => void load())
watch(visible, layout)
watch([found, query, selected], draw)
const selectedNode = computed(() => graph.value.nodes.find((n) => n.id === selected.value) ?? null)
</script>

<template>
  <div class="kg">
    <aside class="kg-legend" aria-label="What the graph shows">
      <label v-for="k in KINDS" :key="k.type" class="kg-kind" :class="[k.type, { on: shown[k.type] }]">
        <input v-model="shown[k.type]" type="checkbox" /><ProjectIcon :name="k.icon" /><span>{{ k.label }}</span><em>{{ totals[k.type] }}</em><b aria-hidden="true"></b>
      </label>
      <label class="kg-kind orphan" :class="{ on: orphansOnly }" title="Only documents nothing links to">
        <input v-model="orphansOnly" type="checkbox" /><ProjectIcon name="orphan" /><span>Orphans only</span><em>{{ orphans }}</em><b aria-hidden="true"></b>
      </label>
      <select v-if="folders.length" v-model="folder" class="kg-input" aria-label="Folder"><option value="">All folders</option><option v-for="f in folders" :key="f" :value="f">{{ f }}</option></select>
      <template v-if="focus">
        <label class="kg-depth">Depth <input v-model.number="depth" type="range" min="1" max="4" /> {{ depth }}</label>
        <button type="button" class="kg-around" @click="focus = ''">Whole graph</button>
      </template>
      <button v-else-if="selectedNode" type="button" class="kg-around" @click="focus = selected">Around “{{ selectedNode.label }}”</button>
    </aside>
    <div class="kg-find">
      <input ref="searchBox" v-model="query" type="search" placeholder="Search names and text (Ctrl+F)" aria-label="Search the graph" @keydown.enter.prevent="next($event.shiftKey)" @keydown.esc.stop="closeSearch" />
      <div v-if="query.trim()" class="kg-results">
        <button v-for="r in results.slice(0, 30)" :key="r.id" type="button" :class="{ on: selected === r.id }" title="Click to find it in the graph, double-click to open" @click="goTo(r.id)" @dblclick="openId(r.id)">
          <strong>{{ r.label }}</strong><small v-if="r.snippet">{{ r.snippet }}</small>
        </button>
        <p v-if="!results.length">Nothing found.</p>
      </div>
    </div>
    <canvas ref="canvas" class="kg-canvas" aria-label="Knowledge graph" @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="up" @wheel.prevent="wheel" @dblclick="open"></canvas>
  </div>
</template>
