<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { focusSectionOf, type TaskPrefs } from '@shared/tasks'
import { guard, projects } from '../projects'
import { filters, newTask, showView, tasks, today, type TaskViewId } from '../tasks'
import ProjectAvatar from './ProjectAvatar.vue'
import ProjectIcon from './ProjectIcon.vue'

/** The three views, which project to look at, and the two choices of the module. */
const open = computed(() => tasks.list.filter((t) => t.status !== 'done'))
const attention = computed(() => open.value.filter((t) => ['overdue', 'followup', 'today'].includes(focusSectionOf(t, today.value) ?? '')).length)
const VIEWS: Array<{ id: TaskViewId; label: string; icon: 'star' | 'model' | 'doc' }> = [{ id: 'focus', label: 'My Focus', icon: 'star' }, { id: 'board', label: 'Board', icon: 'model' }, { id: 'list', label: 'List', icon: 'doc' }]
const count = (id: string): number => open.value.filter((t) => (id === 'all' ? true : id === 'none' ? !t.projectId : t.projectId === id)).length
const settings = ref(false)
const prefs = ref<TaskPrefs | null>(null)
onMounted(async () => { prefs.value = (await guard(() => window.echo.tasks.prefs() as Promise<TaskPrefs>)) ?? null })
async function set(patch: Partial<TaskPrefs>): Promise<void> { prefs.value = (await guard(() => window.echo.tasks.setPrefs(patch) as Promise<TaskPrefs>)) ?? prefs.value }
</script>

<template>
  <aside class="sidebar pj-side tk-side" aria-label="Tasks">
    <header class="pj-head">
<h2>Tasks</h2><span class="pj-count">{{ open.length }}</span><span class="pj-grow"></span>
      <button type="button" class="pj-icon" title="New task" aria-label="New task" @click="newTask()"><ProjectIcon name="plus" /></button>
      <button type="button" class="pj-icon" :class="{ on: settings }" title="Reminders and sync" aria-label="Reminders and sync" :aria-pressed="settings" @click="settings = !settings"><ProjectIcon name="gear" /></button>
</header>
    <div class="pj-scroll">
      <div v-if="settings && prefs" class="pj-block tk-prefs">
        <label class="tk-check"><input type="checkbox" :checked="prefs.reminders" @change="set({ reminders: !prefs.reminders })" /> Remind me of follow-ups</label>
        <label v-if="prefs.reminders" class="tk-check">From <select :value="prefs.reminderHour" @change="set({ reminderHour: Number(($event.target as HTMLSelectElement).value) })"><option v-for="h in 24" :key="h" :value="h - 1">{{ String(h - 1).padStart(2, '0') }}:00</option></select></label>
        <label class="tk-check"><input type="checkbox" :checked="prefs.syncLoose" @change="set({ syncLoose: !prefs.syncLoose })" /> Sync tasks with no project</label>
        <small>Tasks of a project follow that project's sync.</small>
      </div>

      <nav class="pj-block tk-views">
        <button v-for="v in VIEWS" :key="v.id" type="button" class="pj-item" :class="{ on: tasks.view === v.id }" @click="showView(v.id)">
          <ProjectIcon :name="v.icon" /><span class="pj-text">{{ v.label }}</span><small v-if="v.id === 'focus' && attention" class="tk-badge">{{ attention }}</small>
        </button>
      </nav>

      <div class="pj-block tk-projects">
        <button type="button" class="pj-item" :class="{ on: filters.project === 'all' }" @click="filters.project = 'all'"><ProjectIcon name="folder" /><span class="pj-text">All projects</span><small>{{ count('all') }}</small></button>
        <button v-for="p in projects.list" :key="p.id" type="button" class="pj-item" :class="{ on: filters.project === p.id }" @click="filters.project = p.id">
          <ProjectAvatar :name="p.name" :badge="p.badge" :color="p.color" /><span class="pj-text">{{ p.name }}</span><small>{{ count(p.id) }}</small>
</button>
        <button type="button" class="pj-item" :class="{ on: filters.project === 'none' }" @click="filters.project = 'none'"><ProjectIcon name="orphan" /><span class="pj-text">No project</span><small>{{ count('none') }}</small></button>
      </div>
    </div>
  </aside>
</template>
