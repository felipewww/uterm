<script setup lang="ts">
import { computed } from 'vue'
import { PRIORITY_LABEL, TASK_PRIORITIES } from '@shared/tasks'
import { projects } from '../projects'
import { tagColor } from '../tagColors'
import { allTags, filters, newTask } from '../tasks'
import FilterMenu from './FilterMenu.vue'

/** The filters shared by the three views, and the way to add a task. */
const props = defineProps<{ projectId?: string }>()

const ICON = {
  project: 'M2 4.500A1 1 0 0 1 3 3.500h3.200l1.500 1.700H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z',
  priority: 'M4 14V2.500M4 3h8l-1.800 3L12 9H4',
  tag: 'M2.500 3.500a1 1 0 0 1 1-1H8l5.500 5.500L9 12.500 2.500 6zM5.500 5.500h.010'
}
const PRIORITY_COLOR = { low: 'var(--text-tertiary)', medium: 'var(--pick-tasks, #4c8dff)', high: 'var(--warning)', critical: 'var(--danger)' }
const projectOptions = computed(() => [{ value: 'all', label: 'All projects' }, { value: 'none', label: 'No project' }, ...projects.list.map((p) => ({ value: p.id, label: p.name, color: p.color || 'var(--pick-projects, #e0893a)' }))])
const priorityOptions = [{ value: '', label: 'Any priority' }, ...[...TASK_PRIORITIES].reverse().map((p) => ({ value: p, label: PRIORITY_LABEL[p], color: PRIORITY_COLOR[p] }))]
const tagOptions = computed(() => [{ value: '', label: 'Any tag' }, ...allTags.value.map((t) => ({ value: t, label: t, color: tagColor(t) }))])
const filtering = computed(() => !!(filters.search || filters.priority || filters.tag || (!props.projectId && filters.project !== 'all')))
function clear(): void {
  filters.search = ''; filters.priority = ''; filters.tag = ''
  if (!props.projectId) filters.project = 'all'
}
</script>

<template>
  <div class="tk-bar">
    <button type="button" class="tk-create" @click="newTask(projectId ? { projectId } : {})"><span aria-hidden="true">+</span> New task</button>
    <span class="tk-grow"></span>
    <button v-if="filtering" type="button" class="tkf-clear" @click="clear">Clear</button>
    <label class="tkf-search" :class="{ active: filters.search }">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM10.700 10.700 14 14" /></svg>
      <input v-model="filters.search" type="search" placeholder="Search tasks" aria-label="Search tasks" @keydown.esc="filters.search = ''" />
    </label>
    <FilterMenu v-if="!projectId" v-model="filters.project" label="Project" :icon="ICON.project" :options="projectOptions" />
    <FilterMenu :model-value="filters.priority" label="Priority" :icon="ICON.priority" :options="priorityOptions" @update:model-value="(v) => { filters.priority = v as typeof filters.priority }" />
    <FilterMenu v-if="allTags.length || filters.tag" v-model="filters.tag" label="Tag" :icon="ICON.tag" :options="tagOptions" />
  </div>
</template>
