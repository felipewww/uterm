<script setup lang="ts">
import { meetings } from '../meetings'
import { computed, nextTick, ref } from 'vue'
import { stem, type ProjectTab } from '@shared/projects'
import { activateTab, closeTab, moveTab, project, projects, renameDiagram, renameSession, tabsNow } from '../projects'
import { dbs } from '../databases'
import { store } from '../store'
import AgentIcon from './AgentIcon.vue'
import DriverIcon from './DriverIcon.vue'

/** The one tab bar of a project: sessions, documents, diagrams, queries and graphs side by side. Closing a tab stops nothing. */
const MARK: Record<ProjectTab['kind'], string> = { session: '❯', doc: '¶', diagram: '◇', query: '⛁', graph: '⌬', stats: '▥', tasks: '☑', meeting: '◉' }
const docs = computed(() => (project.value ? projects.kb[project.value.id]?.docs ?? [] : []))
function label(t: ProjectTab): string {
  if (t.kind === 'session') return store.sessions.find((s) => s.id === t.ref)?.title ?? 'Session'
  if (t.kind === 'diagram') return store.diagrams.find((d) => d.id === t.ref)?.name ?? 'Diagram'
  if (t.kind === 'query') return dbs.connections.find((c) => c.id === t.ref)?.name ?? 'Query'
  if (t.kind === 'stats') return 'Statistics'
  if (t.kind === 'tasks') return 'Tasks'
  if (t.kind === 'meeting') return meetings.list.find((m) => m.id === t.ref)?.title ?? 'Meeting'
  if (t.kind === 'graph') return t.ref === 'all' ? 'Graph' : `Graph: ${stem(docs.value.find((d) => d.id === t.ref)?.path ?? '')}`
  const d = docs.value.find((x) => x.id === t.ref)
  return d ? stem(d.path) : 'Document'
}
// drag to reorder: dropping on the left half of a tab goes before it, on the right half after it
const dragging = ref<number | null>(null)
const drop = ref<{ i: number; after: boolean } | null>(null)
function start(e: DragEvent, i: number): void {
  e.dataTransfer!.effectAllowed = 'move'; e.dataTransfer!.setData('text/plain', String(i))
  setTimeout(() => { dragging.value = i }, 0) // changing the dragged element during dragstart can cancel the drag
}
function over(e: DragEvent, i: number): void {
  if (dragging.value === null) return
  e.preventDefault()
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  drop.value = { i, after: e.clientX > r.left + r.width / 2 }
}
function end(): void { dragging.value = null; drop.value = null }
function dropped(): void { if (dragging.value !== null && drop.value) moveTab(dragging.value, drop.value.i + (drop.value.after ? 1 : 0)); end() }

// agents and diagrams are renamed by double-clicking their tab
const renamable = (t: ProjectTab): boolean => t.kind === 'diagram' || t.kind === 'session'
const editing = ref('')
const text = ref('')
const input = ref<HTMLInputElement[]>([])
async function rename(t: ProjectTab): Promise<void> {
  if (!renamable(t)) return
  editing.value = t.ref; text.value = label(t)
  await nextTick(); input.value[0]?.select()
}
async function commit(): Promise<void> {
  const id = editing.value; editing.value = ''
  if (id) await (store.sessions.some((s) => s.id === id) ? renameSession(id, text.value) : renameDiagram(id, text.value))
}

const driverOf = (t: ProjectTab) => (t.kind === 'query' ? dbs.connections.find((c) => c.id === t.ref)?.driver : undefined)
const live = (t: ProjectTab) => (t.kind === 'session' ? store.sessions.find((s) => s.id === t.ref) : undefined)
</script>

<template>
  <div class="pj-tabs" role="tablist">
    <span v-for="(t, i) in tabsNow.tabs" :key="`${t.kind}:${t.ref}`" class="pj-tab" :class="{ on: tabsNow.active === i, dragging: dragging === i, before: drop?.i === i && !drop.after, after: drop?.i === i && drop.after }"
      :draggable="editing !== t.ref" @dragstart="start($event, i)" @dragover="over($event, i)" @drop.prevent="dropped" @dragend="end" @auxclick.middle="closeTab(i)">
      <input v-if="renamable(t) && editing === t.ref" ref="input" v-model="text" class="tab-rename" maxlength="120" aria-label="New name" @keydown.enter="commit" @keydown.esc="editing = ''" @blur="commit" />
      <button v-else type="button" role="tab" :aria-selected="tabsNow.active === i" :title="renamable(t) ? 'Double-click to rename' : undefined" @click="activateTab(i)" @dblclick="rename(t)">
        <AgentIcon v-if="live(t)" :agent="live(t)!.agentType" /><DriverIcon v-else-if="driverOf(t)" :driver="driverOf(t)!" /><i v-else aria-hidden="true">{{ MARK[t.kind] }}</i>{{ label(t) }}<i v-if="live(t)?.running" class="pj-dot live" :class="{ ask: live(t)?.needsAttention }"></i>
      </button>
      <button type="button" class="pj-icon quiet" :aria-label="`Close ${label(t)}`" @click="closeTab(i)">×</button>
    </span>
  </div>
</template>
