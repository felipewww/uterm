<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { PRIORITY_LABEL, STATUS_LABEL, TASK_PRIORITIES, TASK_STATUSES, taskKey, type TaskDetail, type TaskPatch, type TaskRef } from '@shared/tasks'
import { resolveWiki, type KbDoc } from '@shared/projects'
import type { LinkClick } from '../mdrender'
import { guard, openProject, openTab, projects, refreshKb } from '../projects'
import { notify, openPage, store } from '../store'
import { openTask, removeTasks, tasks, updateTask } from '../tasks'
import TagPicker from './TagPicker.vue'
import TaskChecklist from './TaskChecklist.vue'
import TaskDescription from './TaskDescription.vue'
import TaskNotes from './TaskNotes.vue'
import TaskRelated from './TaskRelated.vue'
import { meetings, openMeeting } from '../meetings'

/** A task, in the same dialog it was created with. Text is saved as you type; the other fields as soon as they change. */
const props = defineProps<{ taskId: string }>()
const loaded = ref(false)
const checklist = ref<InstanceType<typeof TaskChecklist> | null>(null)
const noteList = ref<InstanceType<typeof TaskNotes> | null>(null)
const task = ref<TaskDetail | null>(null)
const title = ref('')
const description = ref('')
let dirty = false
let timer: number | undefined

async function load(): Promise<void> {
  try {
    const t = await window.echo.tasks.get({ id: props.taskId }) as TaskDetail
    task.value = t
    if (!dirty) { title.value = t.title; description.value = t.description }
    if (t.projectId && !projects.kb[t.projectId]) await refreshKb(t.projectId)
  } catch { task.value = null }
  loaded.value = true
}
watch(() => [props.taskId, tasks.rev], load, { immediate: true })

async function save(patch: TaskPatch): Promise<void> { await updateTask(props.taskId, patch); await load() }
function flush(): Promise<void> {
  clearTimeout(timer)
  if (!dirty || !task.value) return Promise.resolve()
  dirty = false
  return save({ description: description.value, ...(title.value.trim() ? { title: title.value.trim() } : {}) })
}
function edited(): void { dirty = true; clearTimeout(timer); timer = window.setTimeout(() => void flush(), 900) }
onBeforeUnmount(() => { void flush() })
function close(): void {
  checklist.value?.flush()
  noteList.value?.flush()
  tasks.viewing = null
}
// the editor and the pickers take Esc for themselves when they have something of their own to close
const esc = (e: KeyboardEvent): void => { if (!e.defaultPrevented) close() }

const docs = computed<KbDoc[]>(() => (task.value?.projectId ? projects.kb[task.value.projectId]?.docs ?? [] : []))

async function showDoc(id: string): Promise<void> {
  const pid = task.value!.projectId
  if (!pid) return
  close()
  await openProject(pid); openTab('doc', id)
}
function showDiagram(id: string): void {
  if (!store.diagrams.some((d) => d.id === id)) { notify('warn', 'That diagram is not on this computer.', 6000); return }
  close()
  if (store.page === 'projects') openTab('diagram', id)
  else { store.diagramId = id; openPage('diagrams') }
}
function follow(l: NonNullable<LinkClick>): void {
  if (l.type === 'diagram') showDiagram(l.id)
  else if (l.type === 'task') openTask(l.id)
  else if (l.type === 'meeting') { tasks.viewing = null; openMeeting(l.id, l.atMs) }
  else if (l.type === 'wiki') { const r = resolveWiki(l.target, docs.value); if (r.doc) void showDoc(r.doc.id); else notify('warn', 'No document has that name.', 5000) }
}

const setItems = (next: TaskDetail['checklist']) => { task.value!.checklist = next; return save({ checklist: next }) }

// notes, and what changed
async function addNote(text: string): Promise<void> { await guard(() => window.echo.tasks.note({ id: props.taskId, text })); await load() }
async function editNote(noteId: string, text: string | null): Promise<void> { await guard(() => window.echo.tasks.editNote({ id: props.taskId, noteId, text })); await load() }
const notes = computed(() => (task.value?.events ?? []).filter((e) => e.kind === 'note'))
const history = computed(() => (task.value?.events ?? []).filter((e) => e.kind !== 'note').reverse())
const at = (n: number): string => new Date(n).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function openRef(r: TaskRef): void {
  if (r.kind === 'url') window.open(r.ref)
  else if (r.kind === 'doc') void showDoc(r.ref)
  else if (r.kind === 'diagram') showDiagram(r.ref)
  else if (tasks.list.some((t) => t.id === r.ref)) openTask(r.ref)
}

async function copyLink(): Promise<void> {
  const t = task.value!
  await navigator.clipboard.writeText(`[${taskKey(t)} ${t.title.replace(/[[\]]/g, '')}](uterm://task/${t.id})`)
  notify('info', 'Link copied. Paste it into a document.', 3000)
}
const confirming = ref(false)
async function remove(): Promise<void> { dirty = false; tasks.viewing = null; await removeTasks([props.taskId]) }
const val = (e: Event): string => (e.target as HTMLInputElement).value
// meetings this task was linked to; the link is kept on this computer only
const meetingIds = ref<string[]>([])
watch(() => [props.taskId, meetings.rev], async () => { meetingIds.value = await window.echo.meetings.ofTask(props.taskId) as string[] }, { immediate: true })
const ofTask = computed(() => meetings.list.filter((m) => meetingIds.value.includes(m.id)))
</script>

<template>
  <div v-if="loaded" class="modal-backdrop" v-backdrop-close="close" @keydown.esc="esc">
    <div class="modal tkm" role="dialog" aria-label="Task" tabindex="-1">
      <header class="tkm-head">
        <button v-if="task" type="button" class="tkm-key" title="Copy a link to this task, for a document" @click="copyLink">{{ taskKey(task) }}</button>
        <h2 v-else>Task</h2>
        <button type="button" class="tkm-close" aria-label="Close" @click="close">×</button>
      </header>

      <div v-if="!task" class="tkm-gone">This task is not on this computer.</div>
      <div v-else class="tkm-body">
        <div class="tkm-col">
          <input v-model="title" class="tkm-title" maxlength="250" aria-label="Title" @input="edited" @blur="flush" @keydown.enter="flush" />
          <section @focusout="flush">
            <TaskDescription :model-value="description" :project-id="task.projectId" :start-in="task.description.trim() ? 'preview' : 'edit'" @update:model-value="(v: string) => { description = v; edited() }" @link="follow" />
          </section>
          <section><TaskChecklist ref="checklist" :items="task.checklist" @change="setItems" /></section>
          <section><TaskNotes ref="noteList" :notes="notes" @add="addNote" @edit="editNote" @remove="(id) => editNote(id, null)" /></section>
          <details class="tk-log">
            <summary>History</summary>
            <ul class="tk-history">
              <li v-for="e in history" :key="e.id"><time>{{ at(e.at) }}</time><span>{{ e.text }}</span><small v-if="e.by === 'agent'">agent</small></li>
            </ul>
          </details>
        </div>

        <div class="tkm-col side">
          <div class="tkm-props">
            <label>Status<select :value="task.status" @change="save({ status: val($event) as TaskDetail['status'] })"><option v-for="s in TASK_STATUSES" :key="s" :value="s">{{ STATUS_LABEL[s] }}</option></select></label>
            <label>Priority<select :value="task.priority" @change="save({ priority: val($event) as TaskDetail['priority'] })"><option v-for="s in TASK_PRIORITIES" :key="s" :value="s">{{ PRIORITY_LABEL[s] }}</option></select></label>
            <label>Project<select :value="task.projectId ?? ''" @change="save({ projectId: val($event) || null })"><option value="">No project</option><option v-for="p in projects.list" :key="p.id" :value="p.id">{{ p.name }}</option></select></label>
            <label>Due date<input type="date" :value="task.due ?? ''" @change="save({ due: val($event) || null })" /></label>
            <label>Follow up<input type="date" :value="task.followUp ?? ''" @change="save({ followUp: val($event) || null })" /></label>
            <label>Waiting for<input :value="task.waitingFor" maxlength="200" placeholder="Person or team" @change="save({ waitingFor: val($event).trim() })" /></label>
          </div>
          <section><h4>Tags</h4><TagPicker :model-value="task.tags" @update:model-value="(tags) => save({ tags })" /></section>
          <section v-if="ofTask.length"><h4>Meetings</h4><button v-for="m in ofTask" :key="m.id" type="button" class="mt-link" @click="tasks.viewing = null; openMeeting(m.id)">{{ m.title }}</button></section>
          <section class="tkm-related"><TaskRelated :refs="task.refs" :project-id="task.projectId" :task-id="task.id" @change="(refs) => save({ refs })" @open="openRef" /></section>
        </div>
      </div>

      <footer class="modal-actions">
        <template v-if="confirming">
          <small>Delete this task for good?</small>
          <button type="button" class="btn" @click="confirming = false">Keep</button>
          <button type="button" class="btn danger" @click="remove">Delete</button>
        </template>
        <template v-else>
          <button v-if="task" type="button" class="pjm-remove" @click="confirming = true">Delete task…</button>
          <button type="button" class="btn primary" @click="close">Done</button>
        </template>
      </footer>
    </div>
  </div>
</template>
