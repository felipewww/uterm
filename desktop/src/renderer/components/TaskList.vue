<script setup lang="ts">
import TagChip from './TagChip.vue'
import { computed, ref, watch } from 'vue'
import { isOverdue, PRIORITY_LABEL, STATUS_LABEL, TASK_PRIORITIES, TASK_STATUSES, taskKey, type Task, type TaskPatch } from '@shared/tasks'
import { guard, projects } from '../projects'
import { filtered, openTask, plain, PRIORITY_RANK, projectName, refreshTasks, removeTasks, today, updateTask } from '../tasks'

/** Many tasks at once: sort, group, change in place, act on a selection. */
type Column = 'key' | 'title' | 'project' | 'status' | 'priority' | 'due' | 'followUp' | 'updatedAt'
const COLUMNS: Array<{ id: Column; label: string }> = [
  { id: 'key', label: 'ID' }, { id: 'title', label: 'Title' }, { id: 'project', label: 'Project' }, { id: 'status', label: 'Status' },
  { id: 'priority', label: 'Priority' }, { id: 'due', label: 'Due' }, { id: 'followUp', label: 'Follow-up' }, { id: 'updatedAt', label: 'Updated' }
]
const sort = ref<{ by: Column; down: boolean }>({ by: 'updatedAt', down: true })
const group = ref<'' | 'project' | 'status' | 'priority'>((localStorage.getItem('uterm.tasks.group') as never) || '')
const hideDone = ref(true)
watch(group, (g) => localStorage.setItem('uterm.tasks.group', g))
const value = (t: Task, c: Column): string | number =>
  c === 'key' ? `${t.prefix}-${String(t.number).padStart(6, '0')}` : c === 'project' ? projectName(t.projectId) : c === 'status' ? TASK_STATUSES.indexOf(t.status) : c === 'priority' ? PRIORITY_RANK[t.priority]
    : c === 'due' ? t.due ?? '9999' : c === 'followUp' ? t.followUp ?? '9999' : c === 'updatedAt' ? t.updatedAt : t.title.toLowerCase()
const rows = computed(() => filtered().filter((t) => !hideDone.value || t.status !== 'done').sort((a, b) => {
  const x = value(a, sort.value.by); const y = value(b, sort.value.by)
  return (x < y ? -1 : x > y ? 1 : 0) * (sort.value.down ? -1 : 1)
}))
const groupName = (t: Task): string => (group.value === 'project' ? projectName(t.projectId) || 'No project' : group.value === 'status' ? STATUS_LABEL[t.status] : group.value === 'priority' ? PRIORITY_LABEL[t.priority] : '')
const groups = computed(() => {
  const by = new Map<string, Task[]>()
  for (const t of rows.value) { const k = groupName(t); by.set(k, [...(by.get(k) ?? []), t]) }
  const order = group.value === 'status' ? TASK_STATUSES.map((s) => STATUS_LABEL[s]) : group.value === 'priority' ? [...TASK_PRIORITIES].reverse().map((s) => PRIORITY_LABEL[s]) : [...by.keys()].sort()
  return order.filter((k) => by.has(k)).map((name) => ({ name, tasks: by.get(name)! }))
})
function by(c: Column): void { sort.value = { by: c, down: sort.value.by === c ? !sort.value.down : c === 'priority' || c === 'updatedAt' } }

const chosen = ref(new Set<string>())
const selected = computed(() => rows.value.filter((t) => chosen.value.has(t.id)).map((t) => t.id))
function toggle(id: string): void { const s = new Set(chosen.value); if (!s.delete(id)) s.add(id); chosen.value = s }
function toggleAll(): void { chosen.value = selected.value.length === rows.value.length ? new Set() : new Set(rows.value.map((t) => t.id)) }
async function bulk(patch: Pick<TaskPatch, 'status' | 'priority' | 'projectId' | 'tags'>): Promise<void> { await guard(() => window.echo.tasks.bulk(plain({ ids: selected.value, patch }))); await refreshTasks() }
function pick(e: Event, field: 'status' | 'priority' | 'projectId'): void {
  const el = e.target as HTMLSelectElement
  if (el.value) void bulk({ [field]: field === 'projectId' && el.value === 'none' ? null : el.value })
  el.value = ''
}
const confirming = ref(false)
async function remove(): Promise<void> { confirming.value = false; await removeTasks(selected.value); chosen.value = new Set() }
const val = (e: Event): string => (e.target as HTMLSelectElement).value
const when = (at: number): string => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
</script>

<template>
  <div class="tk-list">
    <div class="tk-list-bar">
      <template v-if="selected.length">
        <strong>{{ selected.length }} selected</strong>
        <select aria-label="Set status of the selection" @change="pick($event, 'status')"><option value="">Status…</option><option v-for="s in TASK_STATUSES" :key="s" :value="s">{{ STATUS_LABEL[s] }}</option></select>
        <select aria-label="Set priority of the selection" @change="pick($event, 'priority')"><option value="">Priority…</option><option v-for="s in TASK_PRIORITIES" :key="s" :value="s">{{ PRIORITY_LABEL[s] }}</option></select>
        <select aria-label="Move the selection to a project" @change="pick($event, 'projectId')"><option value="">Project…</option><option value="none">No project</option><option v-for="p in projects.list" :key="p.id" :value="p.id">{{ p.name }}</option></select>
        <template v-if="confirming"><span>Delete {{ selected.length }}?</span><button type="button" class="tk-btn danger" @click="remove">Delete</button><button type="button" class="tk-btn" @click="confirming = false">Keep</button></template>
        <button v-else type="button" class="tk-btn" @click="confirming = true">Delete…</button>
      </template>
      <span class="tk-grow"></span>
      <label class="tk-check"><input v-model="hideDone" type="checkbox" /> Hide done</label>
      <select v-model="group" aria-label="Group by"><option value="">No grouping</option><option value="project">By project</option><option value="status">By status</option><option value="priority">By priority</option></select>
    </div>
    <div class="tk-scroll">
      <table class="tk-table">
        <thead>
<tr>
          <th><input type="checkbox" aria-label="Select all" :checked="!!rows.length && selected.length === rows.length" @change="toggleAll" /></th>
          <th v-for="c in COLUMNS" :key="c.id" :aria-sort="sort.by === c.id ? (sort.down ? 'descending' : 'ascending') : undefined"><button type="button" @click="by(c.id)">{{ c.label }}<i v-if="sort.by === c.id">{{ sort.down ? ' ↓' : ' ↑' }}</i></button></th>
        </tr>
</thead>
        <tbody v-for="g in groups" :key="g.name">
          <tr v-if="group" class="tk-group"><td :colspan="COLUMNS.length + 1">{{ g.name }} <small>{{ g.tasks.length }}</small></td></tr>
          <tr v-for="t in g.tasks" :key="t.id" :class="{ chosen: chosen.has(t.id), done: t.status === 'done' }">
            <td><input type="checkbox" :aria-label="`Select ${taskKey(t)}`" :checked="chosen.has(t.id)" @change="toggle(t.id)" /></td>
            <td><code>{{ taskKey(t) }}</code></td>
            <td class="tk-name"><button type="button" @click="openTask(t.id)">{{ t.title }}</button><TagChip v-for="tag in t.tags" :key="tag" :name="tag" /></td>
            <td>{{ projectName(t.projectId) }}</td>
            <td><select :value="t.status" :aria-label="`Status of ${taskKey(t)}`" @change="updateTask(t.id, { status: val($event) as Task['status'] })"><option v-for="s in TASK_STATUSES" :key="s" :value="s">{{ STATUS_LABEL[s] }}</option></select></td>
            <td><select :value="t.priority" :class="`p-${t.priority}`" :aria-label="`Priority of ${taskKey(t)}`" @change="updateTask(t.id, { priority: val($event) as Task['priority'] })"><option v-for="s in TASK_PRIORITIES" :key="s" :value="s">{{ PRIORITY_LABEL[s] }}</option></select></td>
            <td :class="{ late: isOverdue(t, today) }">{{ t.due ?? '' }}</td>
            <td>{{ t.followUp ?? '' }}</td>
            <td>{{ when(t.updatedAt) }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="!rows.length" class="tk-clear"><span>No tasks match.</span></p>
    </div>
  </div>
</template>
