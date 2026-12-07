<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { PRIORITY_LABEL, STATUS_LABEL, TASK_PRIORITIES, TASK_STATUSES, type ChecklistItem, type TaskPriority, type TaskRef } from '@shared/tasks'
import { guard, projects } from '../projects'
import { createTask, plain, refreshTasks, tasks } from '../tasks'
import TagPicker from './TagPicker.vue'
import TaskChecklist from './TaskChecklist.vue'
import TaskDescription from './TaskDescription.vue'
import TaskNotes from './TaskNotes.vue'
import TaskRelated from './TaskRelated.vue'

/** A new task. Only the title is required; the rest is one click away. */
const start = tasks.dialog!
const title = ref('')
const priority = ref<TaskPriority>('medium')
const status = ref(start.status ?? 'todo')
const projectId = ref(start.projectId ?? '')
const due = ref('')
const followUp = ref('')
const waitingFor = ref('')
const description = ref('')
const tags = ref<string[]>([])
const notes = ref<Array<{ id: string; at: number; text: string }>>([])
const noteList = ref<InstanceType<typeof TaskNotes> | null>(null)
const addNote = (text: string): void => { notes.value.push({ id: crypto.randomUUID(), at: Date.now(), text }) }
const editNote = (id: string, text: string): void => { notes.value = notes.value.map((n) => (n.id === id ? { ...n, text } : n)) }
const removeNote = (id: string): void => { notes.value = notes.value.filter((n) => n.id !== id) }
const checklist = ref<ChecklistItem[]>([])
const refs = ref<TaskRef[]>([])
const list = ref<InstanceType<typeof TaskChecklist> | null>(null)
// documents belong to one project: they do not follow a change of it
watch(projectId, () => { refs.value = refs.value.filter((r) => r.kind !== 'doc') })
const busy = ref(false)
const titleInput = ref<HTMLInputElement | null>(null)
onMounted(() => titleInput.value?.focus())

const close = (): void => { tasks.dialog = null }
// the editor takes Esc for itself when it has something of its own to close
const esc = (e: KeyboardEvent): void => { if (!e.defaultPrevented) close() }
async function save(): Promise<void> {
  if (!title.value.trim() || busy.value) return
  busy.value = true
  list.value?.flush()
  noteList.value?.flush()
  await nextTick()
  const made = await createTask({
    title: title.value.trim(), priority: priority.value, status: status.value, projectId: projectId.value || null,
    due: due.value || null, followUp: followUp.value || null, waitingFor: waitingFor.value.trim(), description: description.value, checklist: checklist.value, refs: refs.value,
    tags: tags.value
  })
  if (made && notes.value.length) {
    for (const n of notes.value) await guard(() => window.echo.tasks.note(plain({ id: made.id, text: n.text })))
    await refreshTasks()
  }
  busy.value = false
  if (!made) return
  close()
}
</script>

<template>
  <div class="modal-backdrop" v-backdrop-close="close" @keydown.esc="esc">
    <form class="modal tkm" role="dialog" aria-labelledby="tkm-title" @submit.prevent="save()" @keydown.ctrl.enter.prevent="save()" @keydown.meta.enter.prevent="save()">
      <header class="tkm-head">
        <h2 id="tkm-title">New task</h2>
        <button type="button" class="tkm-close" aria-label="Close" @click="close">×</button>
      </header>

      <div class="tkm-body">
        <div class="tkm-col">
        <input ref="titleInput" v-model="title" class="tkm-title" maxlength="250" placeholder="What needs to be done?" aria-label="Title" />
        <TaskDescription v-model="description" :project-id="projectId || null" start-in="edit" />

        <section><TaskChecklist ref="list" :items="checklist" @change="(v) => { checklist = v }" /></section>
        <section><TaskNotes ref="noteList" :notes="notes" @add="addNote" @edit="editNote" @remove="removeNote" /></section>
        </div>

        <div class="tkm-col side">
        <div class="tkm-props">
          <label>Status<select v-model="status"><option v-for="s in TASK_STATUSES" :key="s" :value="s">{{ STATUS_LABEL[s] }}</option></select></label>
          <label>Priority<select v-model="priority"><option v-for="p in TASK_PRIORITIES" :key="p" :value="p">{{ PRIORITY_LABEL[p] }}</option></select></label>
          <label>Project<select v-model="projectId"><option value="">No project</option><option v-for="p in projects.list" :key="p.id" :value="p.id">{{ p.name }}</option></select></label>
          <label>Due date<input v-model="due" type="date" /></label>
          <label>Follow up<input v-model="followUp" type="date" /></label>
          <label>Waiting for<input v-model="waitingFor" maxlength="200" placeholder="Person or team" /></label>
        </div>
        <section><h4>Tags</h4><TagPicker v-model="tags" /></section>
        <section class="tkm-related"><TaskRelated :refs="refs" :project-id="projectId || null" @change="(v) => { refs = v }" /></section>
        </div>
      </div>

      <footer class="modal-actions">
        <small>Ctrl+Enter creates</small>
        <button type="submit" class="btn primary" :disabled="busy || !title.trim()">Create task</button>
      </footer>
    </form>
  </div>
</template>
