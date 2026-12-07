<script setup lang="ts">
import { computed, ref } from 'vue'
import { byRank, STATUS_LABEL, TASK_STATUSES, type TaskStatus } from '@shared/tasks'
import { filtered, moveTask } from '../tasks'
import TaskCard from './TaskCard.vue'

/** One column per status. Cards are dragged between columns and within one; the order is kept. */
const props = defineProps<{ projectId?: string }>()
const RECENT = 14 * 86_400_000
const allDone = ref(false)
const columns = computed(() => TASK_STATUSES.map((status) => {
  const all = filtered(props.projectId).filter((t) => t.status === status).sort(byRank)
  const shown = status === 'done' && !allDone.value ? all.filter((t) => (t.completedAt ?? 0) > Date.now() - RECENT) : all
  return { status, tasks: shown, total: all.length, hidden: all.length - shown.length }
}))
const dragging = ref<string | null>(null)
const over = ref<{ status: TaskStatus; before: string | null } | null>(null)
function start(e: DragEvent, id: string): void {
  e.dataTransfer!.effectAllowed = 'move'; e.dataTransfer!.setData('text/plain', id)
  setTimeout(() => { dragging.value = id }, 0)
}
function onCard(e: DragEvent, status: TaskStatus, i: number): void {
  if (!dragging.value) return
  e.preventDefault(); e.stopPropagation()
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const list = columns.value.find((c) => c.status === status)!.tasks
  over.value = { status, before: list[e.clientY > r.top + r.height / 2 ? i + 1 : i]?.id ?? null }
}
function onColumn(e: DragEvent, status: TaskStatus): void { if (!dragging.value) return; e.preventDefault(); over.value = { status, before: null } }
function end(): void { dragging.value = null; over.value = null }
async function drop(): Promise<void> {
  const id = dragging.value; const to = over.value
  end()
  if (id && to && to.before !== id) await moveTask(id, to.status, to.before)
}
</script>

<template>
  <div class="tk-board">
    <section v-for="c in columns" :key="c.status" class="tk-column" :class="[c.status, { over: over?.status === c.status }]" @dragover="onColumn($event, c.status)" @drop.prevent="drop">
      <h3>{{ STATUS_LABEL[c.status] }} <small>{{ c.total }}</small></h3>
      <div class="tk-cards">
        <div v-for="(t, i) in c.tasks" :key="t.id" class="tk-slot" :class="{ dragging: dragging === t.id, before: over?.status === c.status && over.before === t.id }"
          draggable="true" @dragstart="start($event, t.id)" @dragend="end" @dragover="onCard($event, c.status, i)">
          <TaskCard :task="t" :hide-project="!!projectId" />
        </div>
        <div v-if="over?.status === c.status && over.before === null" class="tk-end"></div>
        <button v-if="c.status === 'done' && (c.hidden || allDone)" type="button" class="tk-more" @click="allDone = !allDone">{{ allDone ? 'Only the last 14 days' : `Show ${c.hidden} older` }}</button>
      </div>
    </section>
  </div>
</template>
