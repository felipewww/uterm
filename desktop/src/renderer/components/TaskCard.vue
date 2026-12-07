<script setup lang="ts">
import TagChip from './TagChip.vue'
import { computed } from 'vue'
import { followUpIsDue, isOverdue, PRIORITY_LABEL, STATUS_LABEL, taskKey, type Task } from '@shared/tasks'
import { projects } from '../projects'
import { openTask, projectName, today } from '../tasks'

/** One task in a column or in My Focus: what it is, whose project, when it matters. */
const props = defineProps<{ task: Task; hideProject?: boolean; showStatus?: boolean }>()
const late = computed(() => isOverdue(props.task, today.value))
const chase = computed(() => followUpIsDue(props.task, today.value))
const color = computed(() => projects.list.find((p) => p.id === props.task.projectId)?.color || 'var(--pick-projects, #e0893a)')
const done = computed(() => props.task.checklist.filter((c) => c.done).length)
const short = (day: string): string => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
</script>

<template>
  <button type="button" class="tk-card" :class="[`p-${task.priority}`, { late, chase, done: task.status === 'done' }]" @click="openTask(task.id)">
    <span class="tk-line"><code>{{ taskKey(task) }}</code>
      <span v-if="task.projectId && !hideProject" class="tk-proj" :style="{ '--pc': color }">{{ projectName(task.projectId) }}</span>
      <span class="tk-grow"></span><span v-if="showStatus" class="tk-status">{{ STATUS_LABEL[task.status] }}</span>
      <i class="tk-prio" :title="`${PRIORITY_LABEL[task.priority]} priority`"></i></span>
    <span class="tk-title">{{ task.title }}</span>
    <span v-if="task.due || task.followUp || task.checklist.length || task.waitingFor" class="tk-line meta">
      <span v-if="task.due" class="tk-date" :class="{ late }">Due {{ short(task.due) }}</span>
      <span v-if="task.followUp && task.status !== 'done'" class="tk-date" :class="{ chase }">Follow up {{ short(task.followUp) }}</span>
      <span v-if="task.waitingFor && task.status !== 'done'" class="tk-who">{{ task.waitingFor }}</span>
      <span class="tk-grow"></span>
      <span v-if="task.checklist.length">{{ done }}/{{ task.checklist.length }}</span>
    </span>
<span v-if="task.tags.length" class="tk-card-tags"><TagChip v-for="t in task.tags" :key="t" :name="t" /></span>
      </button>
</template>
