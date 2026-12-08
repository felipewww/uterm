<script setup lang="ts">
import { useBoxSelect } from '../composables/useBoxSelect'
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch, type Ref } from 'vue'
import SyncBadge from './SyncBadge.vue'
import { ConnectionMode, SelectionMode, VueFlow, useVueFlow, type Edge, type Node } from '@vue-flow/core'
import { Background } from '@vue-flow/background'
import { Controls } from '@vue-flow/controls'
import { EDGE_ENDS, EDGE_SHAPES, EDGE_STROKES, FLOW_DIRS, FX_TYPES, cloneSelection, migrateNode, trail, type Column, type DiagramDoc, type DiagramMeta, type EdgeEnd, type EdgeFlow, type EdgeShape, type EdgeStroke, type NodeFx, type NodeStyle } from '@shared/diagrams'
import { diagramClipboard as clip } from '../diagramClipboard'
import { defaultShape, isPlain } from '../diagramStyle'
import { COLORS, itemOf, type CatalogItem } from '../diagramCatalog'
import DiagramPalette from './DiagramPalette.vue'
import EntityNodeView from './EntityNodeView.vue'
import FlowEdgeView from './FlowEdgeView.vue'
import FlowNodeView from './FlowNodeView.vue'

const props = defineProps<{ id: string; all: DiagramMeta[] }>()
const emit = defineEmits<{ open: [id: string]; changed: []; remove: [id: string, parentId: string] }>()
/** Two clicks to delete the zoom you are in: the first arms the button, which disarms itself after a few seconds. */
const armed = ref(false)
let disarm: number | undefined
function dropZoom(): void {
  if (!me.value?.parentId) return
  if (!armed.value) { armed.value = true; clearTimeout(disarm); disarm = window.setTimeout(() => { armed.value = false }, 3500); return }
  clearTimeout(disarm); armed.value = false
  emit('remove', props.id, me.value.parentId)
}
onBeforeUnmount(() => clearTimeout(disarm))

const FLOW = `flow-${props.id}`
const { screenToFlowCoordinate, fitView, addNodes, removeNodes, removeEdges, updateNodeInternals } = useVueFlow(FLOW)
useBoxSelect(FLOW)
// Vue Flow's own types are too deep for ref() to unwrap, so the refs carry the shape this file uses.
type Box = Node & { selected?: boolean }
type Arrow = Edge & { selected?: boolean }
const nodes = ref([]) as Ref<Box[]>
const edges = ref([]) as Ref<Arrow[]>
const ready = ref(false)
const failed = ref('')
const status = ref<'saved' | 'saving' | 'error'>('saved')
const failure = ref('')
const wrap = ref<HTMLElement | null>(null)

const me = computed(() => props.all.find((d) => d.id === props.id) ?? null)
const crumbs = computed(() => trail(props.id, props.all))
/** Steps of this diagram that have a diagram inside them. A removed step keeps its zoom, which comes back if the removal is undone. */
const zoomed = computed(() => new Set(props.all.filter((d) => d.parentId === props.id && d.parentNodeId).map((d) => d.parentNodeId as string)))

/** The color of the arrows that have none of their own (null: the theme's). Each arrow draws its own head, in its color. */
const lineColor = ref<string | null>(null)
/** Playing: the dots run along the arrows and the elements do their motion. Editing stays still until you press Play. */
const playing = ref(false)
provide('dc-playing', playing)
provide('dc-line-color', lineColor)
const toNode = (raw: DiagramDoc['nodes'][number]): Box => {
  const n = migrateNode(raw)
  const sized = n.width != null && n.height != null
  return {
    id: n.id, type: itemOf(n.kind).shape === 'entity' ? 'entity' : 'flow', position: { x: n.x, y: n.y },
    ...(sized ? { style: { width: `${n.width}px`, height: `${n.height}px` } } : {}),
    data: { kind: n.kind, label: n.label, color: n.color ?? null, fx: n.fx ?? null, columns: n.columns, style: n.style, width: n.width ?? null, height: n.height ?? null, hasChild: zoomed.value.has(n.id) }
  }
}
const toEdge = (e: DiagramDoc['edges'][number]): Edge => ({ id: e.id, source: e.source, target: e.target, label: e.label || undefined, sourceHandle: e.sourceHandle ?? undefined, targetHandle: e.targetHandle ?? undefined, type: 'rel', data: { from: e.from ?? null, to: e.to ?? null, shape: e.shape ?? null, color: e.color ?? null, flow: e.flow ?? null, tail: e.tail, head: e.head, stroke: e.stroke } })
function toDoc(): DiagramDoc {
  return {
    nodes: nodes.value.map((n) => ({ id: n.id, kind: String(n.data.kind), x: Math.round(n.position.x), y: Math.round(n.position.y), label: String(n.data.label ?? ''), color: n.data.color ?? null, ...(n.data.fx ? { fx: n.data.fx as NodeFx } : {}), ...(n.data.columns ? { columns: n.data.columns as Column[] } : {}), ...(isPlain(n.data.style as NodeStyle | undefined) ? {} : { style: n.data.style as NodeStyle }), ...(n.data.width != null ? { width: Math.round(Number(n.data.width)), height: Math.round(Number(n.data.height)) } : {}) })),
    edges: edges.value.map((e) => ({ id: e.id, source: e.source, target: e.target, label: typeof e.label === 'string' ? e.label : '', sourceHandle: e.sourceHandle ?? null, targetHandle: e.targetHandle ?? null, from: e.data?.from ?? null, to: e.data?.to ?? null, ...(e.data?.shape ? { shape: e.data.shape as EdgeShape } : {}), ...(e.data?.color ? { color: e.data.color as string } : {}), ...(e.data?.flow ? { flow: e.data.flow as EdgeFlow } : {}), ...(e.data?.tail && e.data.tail !== 'none' ? { tail: e.data.tail as EdgeEnd } : {}), ...(e.data?.head && e.data.head !== 'arrow' ? { head: e.data.head as EdgeEnd } : {}), ...(e.data?.stroke && e.data.stroke !== 'solid' ? { stroke: e.data.stroke as EdgeStroke } : {}) })),
    ...(lineColor.value ? { lineColor: lineColor.value } : {})
  }
}
function apply(doc: DiagramDoc): void { lineColor.value = doc.lineColor ?? null; nodes.value = doc.nodes.map(toNode); edges.value = doc.edges.map(toEdge) }

// ---- history and saving. One serialised copy per settled change; undo and redo walk the list.
let history: string[] = []
let at = -1
let saved = ''
let timer: number | undefined
async function persist(json: string): Promise<void> {
  if (json === saved) return
  status.value = 'saving'
  try { await window.echo.diagrams.save({ id: props.id, doc: JSON.parse(json) }); saved = json; status.value = 'saved' } catch (e) { status.value = 'error'; failure.value = (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').slice(0, 300) }
}
function settle(): void {
  if (!ready.value) return
  const json = JSON.stringify(toDoc())
  if (json !== history[at]) { history = history.slice(0, at + 1); history.push(json); at++; if (history.length > 200) { history.shift(); at-- } }
  void persist(json)
}
watch([nodes, edges, lineColor], () => { clearTimeout(timer); timer = window.setTimeout(settle, 450) }, { deep: true })
function step(dir: -1 | 1): void {
  clearTimeout(timer); settle()
  const to = at + dir
  if (to < 0 || to >= history.length) return
  at = to; apply(JSON.parse(history[at]!) as DiagramDoc); void persist(history[at]!)
}
onMounted(async () => {
  try {
    const r = await window.echo.diagrams.get({ id: props.id }) as { doc: DiagramDoc } | null
    if (!r) { failed.value = 'This diagram no longer exists.'; return }
    apply(r.doc)
    saved = history[0] = JSON.stringify(toDoc()); at = 0
    ready.value = true
    await nextTick(); setTimeout(() => void fitView({ padding: 0.25, maxZoom: 1 }), 60)
  } catch (e) { failed.value = (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }
})
onBeforeUnmount(() => { clearTimeout(timer); if (ready.value) void persist(JSON.stringify(toDoc())) })
// ---- the cloud brought a newer version of this diagram (another computer saved it)
async function reloadFromStore(force: boolean): Promise<void> {
  if (!ready.value) return
  // edits of my own that the cloud has not seen: never replaced silently, they become a conflict the person resolves
  if (!force && JSON.stringify(toDoc()) !== saved) { void window.echo.sync.reportLocalEdit({ id: props.id, doc: toDoc() as unknown as Record<string, unknown> }).catch(() => undefined); return }
  clearTimeout(timer)
  const r = await window.echo.diagrams.get({ id: props.id }) as { doc: DiagramDoc } | null
  if (!r) return
  apply(r.doc)
  saved = JSON.stringify(toDoc()); history = [saved]; at = 0
  
}
const offApplied = window.echo.events.onSyncApplied((p) => { if (p.id === props.id) void reloadFromStore(p.force) })
onBeforeUnmount(offApplied)


// keep the zoom marks right when diagrams are created or removed elsewhere
watch(zoomed, (z) => { for (const n of nodes.value) n.data = { ...n.data, hasChild: z.has(n.id) } })

// ---- editing
let counter = 0
const uid = (p: string) => `${p}${Date.now().toString(36)}${(counter++).toString(36)}`
function add(item: CatalogItem, at?: { x: number; y: number }): void {
  const r = wrap.value?.getBoundingClientRect()
  const c = at ?? (r ? screenToFlowCoordinate({ x: r.left + r.width / 2 + (counter % 5) * 24, y: r.top + r.height / 2 + (counter % 5) * 24 }) : { x: 0, y: 0 })
  const columns = item.columns?.map((k) => ({ id: uid('c'), name: k.name, type: k.type, key: k.key ?? null }))
  const size = item.shape === 'note' ? { width: 200, height: 100 } : {}
  const node = toNode({ id: uid('n'), kind: item.kind, x: Math.round(c.x - 70), y: Math.round(c.y - 24), label: item.name ?? '', color: item.color, ...(item.style ? { style: { ...item.style } } : {}), ...(columns ? { columns } : {}), ...size })
  for (const n of nodes.value) n.selected = false
  node.selected = true
  addNodes([node])
}
/** An element dragged from the palette lands where it is dropped. */
function onDrop(e: DragEvent): void {
  const raw = e.dataTransfer?.getData('application/x-uterm-element')
  if (!raw) return
  e.preventDefault()
  try {
    const p = JSON.parse(raw) as { kind: string; label: string; color?: string; name?: string; style?: NodeStyle }
    add({ ...itemOf(p.kind), label: p.label, ...(p.color ? { color: p.color } : {}), ...(p.name !== undefined ? { name: p.name } : {}), ...(p.style ? { style: p.style } : {}) }, screenToFlowCoordinate({ x: e.clientX, y: e.clientY }))
  } catch { /* not ours */ }
}
function onConnect(c: { source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }): void {
  if (c.source === c.target && c.sourceHandle === c.targetHandle) return
  edges.value = [...edges.value, toEdge({ id: uid('e'), source: c.source, target: c.target, label: '', sourceHandle: c.sourceHandle, targetHandle: c.targetHandle })]
}
// A change in the bar applies to everything selected; the bar shows the values of the first one.
const selNodes = computed(() => nodes.value.filter((n) => n.selected))
const selEdges = computed(() => (selNodes.value.length ? [] : edges.value.filter((e) => e.selected)))
const selNode = computed(() => selNodes.value[0] ?? null)
const selEdge = computed(() => selEdges.value[0] ?? null)
const eachNode = (data: (d: Record<string, unknown>) => Record<string, unknown>): void => { for (const n of selNodes.value) n.data = { ...n.data, ...data(n.data) } }
const eachEdge = (data: (d: Record<string, unknown>) => Record<string, unknown>): void => { for (const e of selEdges.value) e.data = { ...(e.data as object), ...data((e.data ?? {}) as Record<string, unknown>) } }
const labelInput = ref<HTMLInputElement | null>(null)
// the look beyond the colour: fill, border, icon and text
const showStyle = ref(false)
const showMotion = ref(false)
const clampTo = (v: string, min: number, max: number, whole = false): number => { const n = Number(v); const c = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min; return whole ? Math.round(c) : Math.round(c * 10) / 10 }
const fxNow = computed(() => (selNode.value?.data.fx as NodeFx | null | undefined) ?? null)
function setFx(patch: Partial<NodeFx> | null): void {
  eachNode((d) => ({ fx: patch === null ? null : { ...((d.fx as NodeFx | null) ?? { type: 'pulse', seconds: 1, every: 2 }), ...patch } }))
}
const flowNow = computed(() => (selEdge.value?.data as { flow?: EdgeFlow | null } | undefined)?.flow ?? null)
function setFlow(patch: Partial<EdgeFlow> | null): void {
  eachEdge((d) => ({ flow: patch === null ? null : { ...((d.flow as EdgeFlow | null) ?? { dir: 'forward', seconds: 3, every: 0, dots: 1 }), ...patch } }))
}
const FX_LABEL: Record<NodeFx['type'], string> = { spin: 'Spin', bounce: 'Bounce', pulse: 'Pulse', shake: 'Shake', blink: 'Blink' }
const DIR_LABEL: Record<EdgeFlow['dir'], string> = { forward: 'Forward', back: 'Backward', both: 'Back and forth' }
const selStyle = computed<NodeStyle>(() => (selNode.value?.data.style as NodeStyle | undefined) ?? {})
function setStyle(patch: Partial<NodeStyle>): void {
  eachNode((d) => {
    const next = { ...(d.style as NodeStyle | undefined), ...patch } as Record<string, unknown>
    for (const k of Object.keys(next)) if (next[k] === null || next[k] === undefined || next[k] === '' || next[k] === false) delete next[k]
    return { style: next }
  })
}
const resetStyle = () => eachNode(() => ({ style: undefined }))
const opacity = (v: string): number | null => (Number(v) >= 100 ? null : Number(v))
const fieldColor = (v: string | null | undefined, fallback: string) => v ?? fallback
const LINES = [['', 'auto'], ['none', 'none'], ['solid', 'solid'], ['dashed', 'dashed'], ['dotted', 'dotted']] as const
const selColor = computed(() => (selNode.value ? String(selNode.value.data.color ?? itemOf(String(selNode.value.data.kind)).color) : ''))
const paint = (id: string) => eachNode(() => ({ color: id }))
const nodeLabel = computed({ get: () => String(selNode.value?.data.label ?? ''), set: (v: string) => { if (selNode.value) selNode.value.data = { ...selNode.value.data, label: v } } })
function editEdge({ edge }: { edge: { id: string } }): void {
  for (const n of nodes.value) n.selected = false
  for (const e of edges.value) e.selected = e.id === edge.id
}
const endOf = (side: 'tail' | 'head'): EdgeEnd => {
  const d = selEdge.value?.data as { tail?: EdgeEnd; head?: EdgeEnd; from?: string | null; to?: string | null } | undefined
  return d?.[side] ?? (side === 'head' && !d?.from && !d?.to ? 'arrow' : 'none') // an older arrow with 1 / N labels had no head
}
const strokeOf = (): EdgeStroke => ((selEdge.value?.data as { stroke?: EdgeStroke } | undefined)?.stroke ?? 'solid')
function setStroke(v: string): void { eachEdge(() => ({ stroke: v })) }
const STROKE_LABEL: Record<EdgeStroke, string> = { solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted' }
const END_LABEL: Record<EdgeEnd, string> = { none: 'None', arrow: 'Arrow', square: 'Square', circle: 'Circle' }
const arrowColor = () => String((selEdge.value?.data as { color?: string | null } | undefined)?.color ?? '')
function setArrowColor(v: string | null) { eachEdge(() => ({ color: v })) }
const SHAPE_LABEL: Record<EdgeShape, string> = { step: 'Square', round: 'Rounded', curve: 'Curved', straight: 'Straight' }
const shapeOf = () => String((selEdge.value?.data as { shape?: string | null } | undefined)?.shape ?? '')
function setShape(v: string) { eachEdge(() => ({ shape: v || null })) }
/** Choosing an end also drops the old 1 / N labels of an arrow that had them: this replaces them. */
function setEnd(side: 'tail' | 'head', v: string): void { eachEdge(() => ({ from: null, to: null, [side]: v })) }
const removeSelected = () => { if (selNodes.value.length) removeNodes(selNodes.value.map((n) => n.id)); else removeEdges(selEdges.value.map((e) => e.id)) }

async function zoomInto(nodeId: string): Promise<void> {
  const existing = props.all.find((d) => d.parentId === props.id && d.parentNodeId === nodeId)
  if (existing) { emit('open', existing.id); return }
  const node = nodes.value.find((n) => n.id === nodeId)
  clearTimeout(timer); settle()
  try {
    const made = await window.echo.diagrams.create({ name: String(node?.data.label || '').trim() || 'Untitled step', folderId: me.value?.folderId ?? null, parentId: props.id, parentNodeId: nodeId }) as DiagramMeta
    emit('changed'); emit('open', made.id)
  } catch (e) { failed.value = (e as Error).message }
}
provide('diagram-rename', (nodeId: string, text: string) => {
  const n = nodes.value.find((x) => x.id === nodeId)
  if (n) n.data = { ...n.data, label: text }
})
provide('diagram-size', (nodeId: string, width: number, height: number, x: number, y: number) => {
  const n = nodes.value.find((v) => v.id === nodeId)
  if (!n) return
  n.data = { ...n.data, width, height }
  n.style = { width: `${width}px`, height: `${height}px` }
  n.position = { x, y }
})
provide('diagram-columns', (nodeId: string, columns: Column[]) => {
  const n = nodes.value.find((x) => x.id === nodeId)
  if (!n) return
  n.data = { ...n.data, columns }
  // an arrow that was on a column that is gone goes with it
  const gone = (handle: string | null | undefined) => { const m = /^c:([^:]+):/.exec(handle ?? ''); return !!m && !columns.some((c) => c.id === m[1]) }
  edges.value = edges.value.filter((e) => !((e.source === nodeId && gone(e.sourceHandle)) || (e.target === nodeId && gone(e.targetHandle))))
  void nextTick(() => updateNodeInternals([nodeId]))
})
provide('diagram-zoom', (nodeId: string) => { void zoomInto(nodeId) })

// ---- copy, cut, paste, duplicate: the selected elements and the arrows between them
function copy(): boolean {
  const ids = new Set(nodes.value.filter((n) => n.selected).map((n) => n.id))
  if (!ids.size) return false
  clip.doc = toDoc(); clip.ids = ids; clip.from = props.id; clip.pastes = 0
  return true
}
function paste(): void {
  if (!clip.doc || !clip.ids.size) return
  clip.pastes++
  // a copy beside the original would hide it, so each paste into the same diagram steps down and right
  const offset = (clip.from === props.id ? clip.pastes : clip.pastes - 1) * 24
  const part = cloneSelection(clip.doc, clip.ids, uid, offset, offset)
  for (const n of nodes.value) n.selected = false
  for (const e of edges.value) e.selected = false
  const fresh = part.nodes.map(toNode)
  for (const n of fresh) n.selected = true
  nodes.value = [...nodes.value, ...fresh]
  edges.value = [...edges.value, ...part.edges.map(toEdge)]
}
function onKey(e: KeyboardEvent): void {
  const typing = (e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]')
  if (!(e.ctrlKey || e.metaKey) || e.altKey || typing || !ready.value) return
  const k = e.key.toLowerCase()
  if (k === 'z') { e.preventDefault(); step(e.shiftKey ? 1 : -1) } else if (k === 'y') { e.preventDefault(); step(1) }
  else if (k === 'c') { if (copy()) e.preventDefault() }
  else if (k === 'x') { if (copy()) { e.preventDefault(); removeNodes([...clip.ids]) } }
  else if (k === 'v') { if (clip.doc) { e.preventDefault(); paste() } }
  else if (k === 'd') { if (copy()) { e.preventDefault(); paste() } }
}
// the page shows one diagram at a time, so the keys can be listened for on the window: focus is often on the canvas, not on this box
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="dc" tabindex="-1">
    <div class="dc-body">
    <DiagramPalette @add="(i) => add(i)" />
    <div ref="wrap" class="dc-canvas" @dragover.prevent @drop="onDrop">
      <p v-if="failed" class="dc-fail">{{ failed }}</p>
      <div class="dc-tools">
        <nav v-if="crumbs.length > 1" class="dc-crumbs dc-pill" aria-label="Where you are">
          <template v-for="(c, i) in crumbs" :key="c.id">
            <span v-if="i" class="dc-sep" aria-hidden="true">›</span>
            <button v-if="c.id !== id" class="dc-crumb" @click="emit('open', c.id)">{{ c.name }}</button>
            <strong v-else class="dc-here">{{ c.name }}</strong>
          </template>
        </nav>
      <div v-if="selNode || selEdge" class="dc-inspect dc-pill">
        <template v-if="selNode">
          <span v-if="selNodes.length > 1" class="dc-many">{{ selNodes.length }} selected</span>
          <input v-else ref="labelInput" v-model="nodeLabel" class="dc-input" type="text" maxlength="400" placeholder="Name it" aria-label="Name" @keydown.enter="($event.target as HTMLInputElement).blur()">
          <span class="dc-swatches" role="radiogroup" aria-label="Colour">
            <button v-for="c in COLORS" :key="c.id" class="dc-swatch" :class="[`c-${c.id}`, { on: selColor === c.id }]" role="radio" :aria-checked="selColor === c.id" :title="c.label" :aria-label="c.label" @click="paint(c.id)" />
          </span>
          <button class="dc-btn" :class="{ on: showMotion }" :aria-pressed="showMotion" title="Make it move while playing" @click="showMotion = !showMotion; showStyle = false"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 8a5 5 0 0 1 9-3M13 8a5 5 0 0 1-9 3M12 2v3h-3M4 14v-3h3" /></svg>Motion</button>
          <button class="dc-btn" :class="{ on: showStyle }" :aria-pressed="showStyle" title="Fill, border, icon and text" @click="showStyle = !showStyle; showMotion = false"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 2.5c3 3 4.5 5 4.5 7a4.5 4.5 0 0 1-9 0c0-2 1.500-4 4.500-7z" /></svg>Style</button>
          <button class="dc-btn danger" title="Delete (Delete key)" @click="removeSelected">Delete</button>
        </template>
        <template v-else-if="selEdge">
          <span v-if="selEdges.length > 1" class="dc-many">{{ selEdges.length }} arrows</span>
          <label class="dc-end">Start<select :value="endOf('tail')" aria-label="Start of the arrow" @change="setEnd('tail', ($event.target as HTMLSelectElement).value)"><option v-for="k in EDGE_ENDS" :key="k" :value="k">{{ END_LABEL[k] }}</option></select></label>
          <label class="dc-end">End<select :value="endOf('head')" aria-label="End of the arrow" @change="setEnd('head', ($event.target as HTMLSelectElement).value)"><option v-for="k in EDGE_ENDS" :key="k" :value="k">{{ END_LABEL[k] }}</option></select></label>
          <label class="dc-end">Stroke<select :value="strokeOf()" aria-label="Line pattern" @change="setStroke(($event.target as HTMLSelectElement).value)"><option v-for="k in EDGE_STROKES" :key="k" :value="k">{{ STROKE_LABEL[k] }}</option></select></label>
          <label class="dc-end">Line<select :value="shapeOf()" aria-label="Line style" @change="setShape(($event.target as HTMLSelectElement).value)"><option value="">Default ({{ SHAPE_LABEL[defaultShape] }})</option><option v-for="k in EDGE_SHAPES" :key="k" :value="k">{{ SHAPE_LABEL[k] }}</option></select></label>
          <button class="dc-btn" :class="{ on: showMotion }" :aria-pressed="showMotion" title="Send a dot along this arrow while playing" @click="showMotion = !showMotion"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 8a5 5 0 0 1 9-3M13 8a5 5 0 0 1-9 3M12 2v3h-3M4 14v-3h3" /></svg>Motion</button>
          <span class="dc-color" title="Color of this arrow"><input type="color" aria-label="Arrow color" :value="arrowColor() || lineColor || '#b9bfcb'" @input="setArrowColor(($event.target as HTMLInputElement).value)"><button v-if="arrowColor()" class="ds-auto" @click="setArrowColor(null)">reset</button></span>
          <button class="dc-btn danger" title="Delete the arrow (Delete key)" @click="removeSelected">Delete</button>
        </template>
      </div>
        <span class="dc-grow"></span>
      <button v-if="me?.parentId" class="dc-zoomdel dc-pill" :class="{ armed }" :title="armed ? 'Last chance to change your mind' : 'Delete this sub-diagram and everything inside it'" @click="dropZoom">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 4.75h10M6 4.75V3.25h4v1.5M4.5 4.75l.55 8.25h5.9l.55-8.25M6.75 7v3.75M9.25 7v3.75" /></svg>{{ armed ? 'Really? Click again!' : 'Delete sub-diagram' }}
      </button>
      <button class="dc-play dc-pill" :class="{ on: playing }" :aria-pressed="playing" :title="playing ? 'Pause the motion' : 'Play the motion: dots along the arrows, elements that move'" @click="playing = !playing">
        <svg v-if="!playing" aria-hidden="true" viewBox="0 0 16 16"><path d="M5 3.5v9l7-4.5z" /></svg>
        <svg v-else aria-hidden="true" viewBox="0 0 16 16"><path d="M5.5 3.5v9M10.5 3.5v9" /></svg>{{ playing ? 'Pause' : 'Play' }}
      </button>
      <div class="dc-lines dc-pill" title="Arrows that have no shape or color of their own. The shape is for every diagram; the color, for this one">
        <span>Lines</span>
        <select v-model="defaultShape" aria-label="Default arrow shape, in every diagram"><option v-for="k in EDGE_SHAPES" :key="k" :value="k">{{ SHAPE_LABEL[k] }}</option></select>
        <input type="color" aria-label="Default arrow color" :value="lineColor || '#b9bfcb'" @input="lineColor = ($event.target as HTMLInputElement).value">
        <button v-if="lineColor" class="ds-auto" @click="lineColor = null">reset</button>
      </div>
      <div class="dc-undo dc-pill">
        <button class="dc-btn" title="Undo (Ctrl+Z)" aria-label="Undo" :disabled="at <= 0" @click="step(-1)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M6 4 3 7l3 3M3 7h6a4 4 0 0 1 0 8H7" /></svg></button>
        <button class="dc-btn" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" :disabled="at >= history.length - 1" @click="step(1)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m10 4 3 3-3 3M13 7H7a4 4 0 0 0 0 8h2" /></svg></button>
      </div>
        <span class="dc-status dc-pill" :class="status" role="status" :title="status === 'error' ? failure : undefined">{{ status === 'saving' ? 'Saving…' : status === 'error' ? 'Could not save' : 'Saved' }}</span>
        <SyncBadge :id="id" />
      </div>
    <div v-if="showMotion && selNode" class="dc-style" role="group" aria-label="Motion">
      <label class="ds-row"><span>Effect</span>
        <select aria-label="Effect" :value="fxNow?.type ?? ''" @change="setFx(($event.target as HTMLSelectElement).value ? { type: ($event.target as HTMLSelectElement).value as NodeFx['type'] } : null)"><option value="">None</option><option v-for="k in FX_TYPES" :key="k" :value="k">{{ FX_LABEL[k] }}</option></select>
      </label>
      <template v-if="fxNow">
        <label class="ds-row"><span>Lasts</span><input class="ds-num" type="number" min="0.2" max="20" step="0.1" aria-label="Seconds it lasts" :value="fxNow.seconds" @change="setFx({ seconds: clampTo(($event.target as HTMLInputElement).value, 0.2, 20) })"><small>seconds</small></label>
        <label class="ds-row"><span>Rest</span><input class="ds-num" type="number" min="0" max="120" step="1" aria-label="Seconds of rest between runs" :value="fxNow.every" @change="setFx({ every: clampTo(($event.target as HTMLInputElement).value, 0, 120) })"><small>{{ fxNow.every ? 'seconds between runs' : 'none: keeps going' }}</small></label>
      </template>
      <small class="ds-note">Runs while you press Play.</small>
    </div>
    <div v-if="showMotion && selEdge" class="dc-style" role="group" aria-label="Motion">
      <label class="ds-row"><span>Dot</span>
        <select aria-label="Direction" :value="flowNow?.dir ?? ''" @change="setFlow(($event.target as HTMLSelectElement).value ? { dir: ($event.target as HTMLSelectElement).value as EdgeFlow['dir'] } : null)"><option value="">Off</option><option v-for="d in FLOW_DIRS" :key="d" :value="d">{{ DIR_LABEL[d] }}</option></select>
      </label>
      <template v-if="flowNow">
        <label class="ds-row"><span>Trip</span><input class="ds-num" type="number" min="0.3" max="60" step="0.1" aria-label="Seconds per trip" :value="flowNow.seconds" @change="setFlow({ seconds: clampTo(($event.target as HTMLInputElement).value, 0.3, 60) })"><small>seconds</small></label>
        <label class="ds-row"><span>Rest</span><input class="ds-num" type="number" min="0" max="120" step="1" aria-label="Seconds of rest between runs" :value="flowNow.every" @change="setFlow({ every: clampTo(($event.target as HTMLInputElement).value, 0, 120) })"><small>{{ flowNow.every ? 'seconds between runs' : 'none: continuous' }}</small></label>
        <label class="ds-row"><span>Dots</span><input class="ds-num" type="number" min="1" max="5" step="1" aria-label="How many dots" :value="flowNow.dots" @change="setFlow({ dots: clampTo(($event.target as HTMLInputElement).value, 1, 5, true) })"></label>
        <label class="ds-row"><span>Color</span><input type="color" :value="flowNow.color || '#3b9dff'" @input="setFlow({ color: ($event.target as HTMLInputElement).value })"><button v-if="flowNow.color" class="ds-auto" @click="setFlow({ color: null })">reset</button><small v-else>auto</small></label>
      </template>
      <small class="ds-note">Runs while you press Play.</small>
    </div>
    <div v-if="showStyle && selNode" class="dc-style" role="group" aria-label="Style">
      <label class="ds-row"><span>Fill</span><input type="color" :value="fieldColor(selStyle.fill, '#8b919c')" @input="setStyle({ fill: ($event.target as HTMLInputElement).value })"><button v-if="selStyle.fill" class="ds-auto" @click="setStyle({ fill: null })">reset</button><small v-else>auto</small></label>
      <label class="ds-row"><span>Opacity</span><input type="range" min="0" max="100" step="5" aria-label="Fill opacity" :value="selStyle.fillOpacity ?? 100" @input="setStyle({ fillOpacity: opacity(($event.target as HTMLInputElement).value) })"><small class="ds-pct">{{ selStyle.fillOpacity ?? 100 }}%</small></label>
      <div class="ds-row">
<span>Border</span>
        <input type="color" aria-label="Border colour" :value="fieldColor(selStyle.stroke, '#8b919c')" @input="setStyle({ stroke: ($event.target as HTMLInputElement).value })">
        <select aria-label="Border width" :value="selStyle.width ?? ''" @change="setStyle({ width: ($event.target as HTMLSelectElement).value === '' ? null : Number(($event.target as HTMLSelectElement).value) })"><option value="">auto</option><option v-for="w in [1, 2, 3, 4, 6]" :key="w" :value="w">{{ w }}px</option></select>
        <select aria-label="Border line" :value="selStyle.line ?? ''" @change="setStyle({ line: (($event.target as HTMLSelectElement).value || null) as NodeStyle['line'] })"><option v-for="l in LINES" :key="l[0]" :value="l[0]">{{ l[1] }}</option></select>
        <button v-if="selStyle.stroke" class="ds-auto" @click="setStyle({ stroke: null })">reset</button>
      </div>
      <label class="ds-row"><span>Opacity</span><input type="range" min="0" max="100" step="5" aria-label="Border opacity" :value="selStyle.strokeOpacity ?? 100" @input="setStyle({ strokeOpacity: opacity(($event.target as HTMLInputElement).value) })"><small class="ds-pct">{{ selStyle.strokeOpacity ?? 100 }}%</small></label>
      <label class="ds-row"><span>Icon</span><input type="color" :value="fieldColor(selStyle.ink, '#8b919c')" @input="setStyle({ ink: ($event.target as HTMLInputElement).value })"><button v-if="selStyle.ink" class="ds-auto" @click="setStyle({ ink: null })">reset</button><small v-else>auto</small></label>
      <label class="ds-row"><span>Text</span><input type="color" :value="fieldColor(selStyle.text, '#8b919c')" @input="setStyle({ text: ($event.target as HTMLInputElement).value })"><button v-if="selStyle.text" class="ds-auto" @click="setStyle({ text: null })">reset</button><small v-else>auto</small></label>
      <div class="ds-row">
        <span>Font</span>
        <select aria-label="Font size" :value="selStyle.size ?? ''" @change="setStyle({ size: Number(($event.target as HTMLSelectElement).value) || null })"><option value="">auto</option><option v-for="z in [10, 12, 14, 16, 18, 20, 22, 28, 36]" :key="z" :value="z">{{ z }}px</option></select>
        <button class="ds-toggle" :class="{ on: selStyle.bold }" :aria-pressed="!!selStyle.bold" title="Bold" @click="setStyle({ bold: !selStyle.bold })"><b>B</b></button>
        <button class="ds-toggle" :class="{ on: selStyle.italic }" :aria-pressed="!!selStyle.italic" title="Italic" @click="setStyle({ italic: !selStyle.italic })"><i>I</i></button>
      </div>
      <button class="ds-reset" @click="resetStyle">Back to the colour's own look</button>
    </div>
      <VueFlow v-if="!failed" :id="FLOW" v-model:nodes="nodes" v-model:edges="edges" :connection-mode="ConnectionMode.Loose" :delete-key-code="['Delete', 'Backspace']" :min-zoom="0.2" :max-zoom="2" :snap-to-grid="true" :snap-grid="[12, 12]" :zoom-on-double-click="false" :pan-on-drag="[1, 2]" :selection-key-code="true" :selection-mode="SelectionMode.Partial" :multi-selection-key-code="['Control', 'Meta', 'Shift']" @pane-context-menu="$event.preventDefault()" @connect="onConnect" @edge-double-click="editEdge">
        <template #node-flow="p"><FlowNodeView v-bind="p" /></template>
        <template #node-entity="p"><EntityNodeView v-bind="p" /></template>
        <template #edge-rel="p"><FlowEdgeView v-bind="p" /></template>
        <Background :gap="24" :size="1.2" pattern-color="var(--divider)" />
        <Controls :show-interactive="false" position="bottom-right" />
      </VueFlow>
      <p v-if="ready && !nodes.length" class="dc-empty">An empty diagram. Pick an element on the left.</p>
    </div>
    </div>
  </div>
</template>
