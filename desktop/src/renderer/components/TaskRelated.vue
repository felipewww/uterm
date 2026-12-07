<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { taskKey, type TaskRef } from '@shared/tasks'
import { stem } from '@shared/projects'
import { projects, refreshKb } from '../projects'
import { notify, store } from '../store'
import { tasks } from '../tasks'

/** Documents, diagrams, tasks and links a task points at. Only references: nothing is copied. */
const props = defineProps<{ refs: TaskRef[]; projectId: string | null; taskId?: string }>()
const emit = defineEmits<{ change: [refs: TaskRef[]]; open: [ref: TaskRef] }>()
watch(() => props.projectId, (id) => { if (id && !projects.kb[id]) void refreshKb(id) }, { immediate: true })
const docs = computed(() => (props.projectId ? projects.kb[props.projectId]?.docs ?? [] : []))
const diagrams = computed(() => {
  const p = projects.list.find((x) => x.id === props.projectId)
  if (!p) return store.diagrams
  const inside = (id: string | null | undefined): boolean => !!id && (p.diagramIds.includes(id) || inside(store.diagrams.find((d) => d.id === id)?.parentId))
  return store.diagrams.filter((d) => inside(d.id))
})
const adding = ref('')
const url = ref('')
const label = ref('')
const choices = computed(() => {
  const have = new Set(props.refs.map((r) => r.ref))
  const list: Array<{ ref: string; label: string }> = adding.value === 'doc' ? docs.value.filter((d) => d.kind === 'doc').map((d) => ({ ref: d.id, label: d.path }))
    : adding.value === 'diagram' ? diagrams.value.map((d) => ({ ref: d.id, label: d.name }))
      : adding.value === 'task' ? tasks.list.filter((t) => t.id !== props.taskId).map((t) => ({ ref: t.id, label: `${taskKey(t)} ${t.title}` })) : []
  return list.filter((c) => !have.has(c.ref))
})
// found by any part of the name, whatever the accents or the case
const query = ref('')
const search = ref<HTMLInputElement | null>(null)
const fold = (t: string): string => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const found = computed(() => {
  const words = fold(query.value).split(/\s+/).filter(Boolean)
  return choices.value.filter((c) => words.every((w) => fold(c.label).includes(w)))
})
watch(adding, async (kind) => { query.value = ''; if (kind && kind !== 'url') { await nextTick(); search.value?.focus() } })
function first(): void { const c = found.value[0]; if (c) pick(c) }
function cancel(e: KeyboardEvent): void { if (adding.value) { e.preventDefault(); e.stopPropagation(); adding.value = '' } }
function add(r: TaskRef): void { adding.value = ''; url.value = ''; label.value = ''; emit('change', [...props.refs, r]) }
function pick(c: { ref: string; label: string }): void {
  add({ kind: adding.value as 'doc' | 'diagram' | 'task', ref: c.ref, label: c.label.slice(0, 200) })
}
function addUrl(): void {
  const u = url.value.trim()
  if (!/^https?:\/\/\S+$/i.test(u)) { notify('warn', 'Paste a link that starts with http:// or https://', 5000); return }
  add({ kind: 'url', ref: u, label: label.value.trim() })
}
const name = (r: TaskRef): string => {
  if (r.kind === 'doc') { const d = docs.value.find((x) => x.id === r.ref); return d ? stem(d.path) : `${r.label} (not found)` }
  if (r.kind === 'diagram') return store.diagrams.find((d) => d.id === r.ref)?.name ?? `${r.label} (not found)`
  if (r.kind === 'task') { const t = tasks.list.find((x) => x.id === r.ref); return t ? `${taskKey(t)} ${t.title}` : `${r.label} (not found)` }
  return r.label || r.ref
}
</script>

<template>
  <h4>Related items</h4>
  <div v-for="r in refs" :key="`${r.kind}:${r.ref}`" class="tk-ref">
    <button type="button" :title="r.kind === 'url' ? r.ref : r.kind" @click="emit('open', r)"><small>{{ r.kind === 'url' ? 'link' : r.kind }}</small>{{ name(r) }}</button>
    <button type="button" class="tk-x" aria-label="Remove" @click="emit('change', refs.filter((x) => x !== r))">×</button>
  </div>
  <select v-model="adding" aria-label="Add a related item">
    <option value="">+ Add…</option><option v-if="projectId" value="doc">Document</option><option value="diagram">Diagram or data model</option><option value="task">Task</option><option value="url">Link (ticket, page)</option>
  </select>
  <div v-if="adding && adding !== 'url'" class="tk-find" @keydown.esc="cancel">
    <input ref="search" v-model="query" class="tk-find-search" placeholder="Search by name" aria-label="Search by name" @keydown.enter.exact.prevent="first" />
    <ul>
      <li v-for="c in found.slice(0, 50)" :key="c.ref"><button type="button" :title="c.label" @click="pick(c)">{{ c.label }}</button></li>
      <li v-if="!found.length" class="tk-find-none">{{ choices.length ? 'No match.' : 'Nothing to add.' }}</li>
      <li v-else-if="found.length > 50" class="tk-find-none">{{ found.length - 50 }} more: type to narrow down.</li>
    </ul>
  </div>
  <template v-if="adding === 'url'">
    <input v-model="url" placeholder="https://…" aria-label="Link" @keydown.enter.prevent="addUrl" />
    <input v-model="label" placeholder="Name, e.g. JIRA-123" aria-label="Link name" @keydown.enter.prevent="addUrl" />
    <button type="button" class="tk-btn" @click="addUrl">Add link</button>
  </template>
</template>
