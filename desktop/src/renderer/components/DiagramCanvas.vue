<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch, type Ref } from 'vue'
import { ConnectionMode, MarkerType, VueFlow, useVueFlow, type Edge, type Node } from '@vue-flow/core'
import { Background } from '@vue-flow/background'
import { Controls } from '@vue-flow/controls'
import { trail, type DiagramDoc, type DiagramMeta, type NodeKind } from '@shared/diagrams'
import FlowNodeView from './FlowNodeView.vue'

const props = defineProps<{ id: string; all: DiagramMeta[] }>()
const emit = defineEmits<{ open: [id: string]; changed: [] }>()

const FLOW = `flow-${props.id}`
const { screenToFlowCoordinate, fitView, addNodes, removeNodes, removeEdges } = useVueFlow(FLOW)
// Vue Flow's own types are too deep for ref() to unwrap, so the refs carry the shape this file uses.
type Box = Node & { selected?: boolean }
type Arrow = Edge & { selected?: boolean }
const nodes = ref([]) as Ref<Box[]>
const edges = ref([]) as Ref<Arrow[]>
const ready = ref(false)
const failed = ref('')
const status = ref<'saved' | 'saving' | 'error'>('saved')
const wrap = ref<HTMLElement | null>(null)

const me = computed(() => props.all.find((d) => d.id === props.id) ?? null)
const crumbs = computed(() => trail(props.id, props.all))
/** Steps of this diagram that have a diagram inside them. A removed step keeps its zoom, which comes back if the removal is undone. */
const zoomed = computed(() => new Set(props.all.filter((d) => d.parentId === props.id && d.parentNodeId).map((d) => d.parentNodeId as string)))

const marker = { type: MarkerType.ArrowClosed, color: '#8b919c', width: 18, height: 18 }
const toNode = (n: DiagramDoc['nodes'][number]): Box => ({ id: n.id, type: 'flow', position: { x: n.x, y: n.y }, data: { kind: n.kind, label: n.label, hasChild: zoomed.value.has(n.id) } })
const toEdge = (e: DiagramDoc['edges'][number]): Edge => ({ id: e.id, source: e.source, target: e.target, label: e.label || undefined, sourceHandle: e.sourceHandle ?? undefined, targetHandle: e.targetHandle ?? undefined, type: 'smoothstep', markerEnd: marker })
function toDoc(): DiagramDoc {
  return {
    nodes: nodes.value.map((n) => ({ id: n.id, kind: n.data.kind as NodeKind, x: Math.round(n.position.x), y: Math.round(n.position.y), label: String(n.data.label ?? '') })),
    edges: edges.value.map((e) => ({ id: e.id, source: e.source, target: e.target, label: typeof e.label === 'string' ? e.label : '', sourceHandle: e.sourceHandle ?? null, targetHandle: e.targetHandle ?? null }))
  }
}
function apply(doc: DiagramDoc): void { nodes.value = doc.nodes.map(toNode); edges.value = doc.edges.map(toEdge) }

// ---- history and saving. One serialised copy per settled change; undo and redo walk the list.
let history: string[] = []
let at = -1
let saved = ''
let timer: number | undefined
async function persist(json: string): Promise<void> {
  if (json === saved) return
  status.value = 'saving'
  try { await window.echo.diagrams.save({ id: props.id, doc: JSON.parse(json) }); saved = json; status.value = 'saved' } catch { status.value = 'error' }
}
function settle(): void {
  if (!ready.value) return
  const json = JSON.stringify(toDoc())
  if (json !== history[at]) { history = history.slice(0, at + 1); history.push(json); at++; if (history.length > 200) { history.shift(); at-- } }
  void persist(json)
}
watch([nodes, edges], () => { clearTimeout(timer); timer = window.setTimeout(settle, 450) }, { deep: true })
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

// keep the zoom marks right when diagrams are created or removed elsewhere
watch(zoomed, (z) => { for (const n of nodes.value) n.data = { ...n.data, hasChild: z.has(n.id) } })

// ---- editing
let counter = 0
const uid = (p: string) => `${p}${Date.now().toString(36)}${(counter++).toString(36)}`
function add(kind: NodeKind): void {
  const r = wrap.value?.getBoundingClientRect()
  const c = r ? screenToFlowCoordinate({ x: r.left + r.width / 2 + (counter % 5) * 24, y: r.top + r.height / 2 + (counter % 5) * 24 }) : { x: 0, y: 0 }
  const label = kind === 'start' ? 'Start' : kind === 'end' ? 'End' : ''
  const node = toNode({ id: uid('n'), kind, x: Math.round(c.x - 70), y: Math.round(c.y - 24), label })
  for (const n of nodes.value) n.selected = false
  node.selected = true
  addNodes([node])
  void nextTick(() => labelInput.value?.focus())
}
function onConnect(c: { source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }): void {
  if (c.source === c.target && c.sourceHandle === c.targetHandle) return
  edges.value = [...edges.value, toEdge({ id: uid('e'), source: c.source, target: c.target, label: '', sourceHandle: c.sourceHandle, targetHandle: c.targetHandle })]
}
const selNode = computed(() => nodes.value.find((n) => n.selected) ?? null)
const selEdge = computed(() => (selNode.value ? null : edges.value.find((e) => e.selected) ?? null))
const labelInput = ref<HTMLInputElement | null>(null)
const nodeLabel = computed({ get: () => String(selNode.value?.data.label ?? ''), set: (v: string) => { if (selNode.value) selNode.value.data = { ...selNode.value.data, label: v } } })
const edgeLabel = computed({ get: () => (typeof selEdge.value?.label === 'string' ? selEdge.value.label : ''), set: (v: string) => { if (selEdge.value) selEdge.value.label = v || undefined } })
const removeSelected = () => { if (selNode.value) removeNodes([selNode.value.id]); else if (selEdge.value) removeEdges([selEdge.value.id]) }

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
provide('diagram-zoom', (nodeId: string) => { void zoomInto(nodeId) })

function onKey(e: KeyboardEvent): void {
  const typing = (e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]')
  if (!(e.ctrlKey || e.metaKey) || e.altKey || typing) return
  const k = e.key.toLowerCase()
  if (k === 'z') { e.preventDefault(); step(e.shiftKey ? 1 : -1) } else if (k === 'y') { e.preventDefault(); step(1) }
}
const KINDS: { kind: NodeKind; label: string }[] = [{ kind: 'start', label: 'Start' }, { kind: 'step', label: 'Step' }, { kind: 'decision', label: 'Decision' }, { kind: 'end', label: 'End' }, { kind: 'note', label: 'Note' }]
</script>

<template>
  <div class="dc" tabindex="-1" @keydown="onKey">
    <div class="dc-top">
      <nav class="dc-crumbs" aria-label="Where you are">
        <template v-for="(c, i) in crumbs" :key="c.id">
          <span v-if="i" class="dc-sep" aria-hidden="true">›</span>
          <button v-if="c.id !== id" class="dc-crumb" @click="emit('open', c.id)">{{ c.name }}</button>
          <strong v-else class="dc-here">{{ c.name }}</strong>
        </template>
      </nav>
      <span class="dc-status" :class="status" role="status">{{ status === 'saving' ? 'Saving…' : status === 'error' ? 'Could not save' : 'Saved' }}</span>
    </div>
    <div class="dc-bar">
      <div class="dc-add" role="group" aria-label="Add to the diagram">
        <button v-for="k in KINDS" :key="k.kind" class="dc-btn" :disabled="!ready" @click="add(k.kind)"><span class="dc-glyph" :class="`g-${k.kind}`" aria-hidden="true" />{{ k.label }}</button>
      </div>
      <div class="dc-inspect">
        <template v-if="selNode">
          <input ref="labelInput" v-model="nodeLabel" class="dc-input" type="text" maxlength="400" placeholder="Name this box" aria-label="Box text" @keydown.enter="($event.target as HTMLInputElement).blur()">
          <button class="dc-btn danger" title="Delete the box (Delete key)" @click="removeSelected">Delete</button>
        </template>
        <template v-else-if="selEdge">
          <input v-model="edgeLabel" class="dc-input" type="text" maxlength="200" placeholder="Label the arrow (yes, no, on error…)" aria-label="Arrow label" @keydown.enter="($event.target as HTMLInputElement).blur()">
          <button class="dc-btn danger" title="Delete the arrow (Delete key)" @click="removeSelected">Delete</button>
        </template>
        <span v-else class="dc-hint">Drag from a dot to another box to connect. The corner button on a step opens a diagram inside it.</span>
      </div>
      <div class="dc-undo">
        <button class="dc-btn" title="Undo (Ctrl+Z)" aria-label="Undo" :disabled="at <= 0" @click="step(-1)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M6 4 3 7l3 3M3 7h6a4 4 0 0 1 0 8H7" /></svg></button>
        <button class="dc-btn" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" :disabled="at >= history.length - 1" @click="step(1)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m10 4 3 3-3 3M13 7H7a4 4 0 0 0 0 8h2" /></svg></button>
      </div>
    </div>
    <div ref="wrap" class="dc-canvas">
      <p v-if="failed" class="dc-fail">{{ failed }}</p>
      <VueFlow v-else :id="FLOW" v-model:nodes="nodes" v-model:edges="edges" :connection-mode="ConnectionMode.Loose" :delete-key-code="['Delete', 'Backspace']" :min-zoom="0.2" :max-zoom="2" :snap-to-grid="true" :snap-grid="[12, 12]" :zoom-on-double-click="false" @connect="onConnect">
        <template #node-flow="p"><FlowNodeView v-bind="p" /></template>
        <Background :gap="24" :size="1.2" pattern-color="var(--divider)" />
        <Controls :show-interactive="false" position="bottom-right" />
      </VueFlow>
      <p v-if="ready && !nodes.length" class="dc-empty">An empty diagram. Add a Start or a Step above.</p>
    </div>
  </div>
</template>
