<script setup lang="ts">
import { computed, ref } from 'vue'
import { addDays, dayOf, FOCUS_SECTIONS, focusSectionOf, followUpIsDue, isOpen, isOverdue, PRIORITY_LABEL, STATUS_LABEL, TASK_PRIORITIES, TASK_STATUSES, type FocusSection, type Task } from '@shared/tasks'
import { projects } from '../projects'
import { filtered, PRIORITY_RANK, projectName, today, updateTask } from '../tasks'
import TaskCard from './TaskCard.vue'

/** What needs attention now, across projects, and how the work is going. Each task shows once, in the most urgent place it fits. */
const all = computed(() => filtered())
const open = computed(() => all.value.filter(isOpen))
const sections = computed(() => {
  const by = new Map<FocusSection, Task[]>()
  for (const t of all.value) { const s = focusSectionOf(t, today.value); if (s) by.set(s, [...(by.get(s) ?? []), t]) }
  const when = (t: Task): string => [t.due, t.followUp].filter(Boolean).sort()[0] ?? '9999'
  return FOCUS_SECTIONS.map((s) => ({ ...s, tasks: (by.get(s.id) ?? []).sort((a, b) => when(a).localeCompare(when(b)) || PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]) })).filter((s) => s.tasks.length)
})
const done = (t: Task) => updateTask(t.id, { status: 'done' })
const later = (t: Task, days: number) => updateTask(t.id, { followUp: addDays(today.value, days) })

// finished work, day by day
const finished = computed(() => {
  const n = new Map<string, number>()
  for (const t of all.value) if (t.status === 'done' && t.completedAt) { const d = dayOf(new Date(t.completedAt)); n.set(d, (n.get(d) ?? 0) + 1) }
  return n
})
const days = computed(() => Array.from({ length: 14 }, (_, i) => { const day = addDays(today.value, i - 13); return { day, n: finished.value.get(day) ?? 0 } }))
const week = computed(() => days.value.slice(7).reduce((s, d) => s + d.n, 0))
const weekBefore = computed(() => days.value.slice(0, 7).reduce((s, d) => s + d.n, 0))
const peak = computed(() => Math.max(1, ...days.value.map((d) => d.n)))
const hover = ref<{ day: string; n: number } | null>(null)
const date = (day: string, o: Intl.DateTimeFormatOptions): string => new Date(`${day}T12:00:00`).toLocaleDateString('en', o)
const readout = computed(() => (hover.value ? `${date(hover.value.day, { month: 'short', day: 'numeric' })}: ${hover.value.n}` : `${week.value + weekBefore.value} in 14 days`))

const overdue = computed(() => open.value.filter((t) => isOverdue(t, today.value)).length)
const chase = computed(() => open.value.filter((t) => followUpIsDue(t, today.value)).length)
const dueToday = computed(() => open.value.filter((t) => t.due === today.value).length)
const tiles = computed(() => [
  { id: 'overdue', label: 'Overdue', n: overdue.value, tone: overdue.value ? 'bad' : '' },
  { id: 'today', label: 'Due today', n: dueToday.value, tone: '' },
  { id: 'followup', label: 'To follow up', n: chase.value, tone: chase.value ? 'warn' : '' },
  { id: 'doing', label: 'In progress', n: open.value.filter((t) => t.status === 'doing').length, tone: '' },
  { id: '', label: 'Done in 7 days', n: week.value, tone: '' }
])
const headline = computed(() => {
  const now = overdue.value + dueToday.value + chase.value
  return now ? `${now} ${now === 1 ? 'thing needs' : 'things need'} you today` : 'Nothing is pressing today'
})
const jump = (id: string): void => document.getElementById(`tk-focus-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

interface Bar { label: string; n: number; color?: string }
const groups = computed(() => {
  const count = (f: (t: Task) => boolean): number => open.value.filter(f).length
  const byProject: Bar[] = [...new Set(open.value.map((t) => t.projectId))]
    .map((id) => ({ label: projectName(id) || 'No project', n: count((t) => t.projectId === id), color: projects.list.find((p) => p.id === id)?.color || undefined }))
    .sort((a, b) => b.n - a.n).slice(0, 6)
  const colors = { low: 'var(--text-tertiary)', medium: undefined, high: 'var(--warning)', critical: 'var(--danger)' }
  return [
    { title: 'Open by status', bars: TASK_STATUSES.filter((s) => s !== 'done').map((s): Bar => ({ label: STATUS_LABEL[s], n: count((t) => t.status === s) })) },
    { title: 'Open by priority', bars: [...TASK_PRIORITIES].reverse().map((p): Bar => ({ label: PRIORITY_LABEL[p], n: count((t) => t.priority === p), color: colors[p] })) },
    { title: 'Open by project', bars: byProject }
  ].filter((g) => g.bars.length)
})
const share = (n: number): string => `${open.value.length ? (n / open.value.length) * 100 : 0}%`
</script>

<template>
  <div class="tk-scroll">
    <div class="tkf">
      <header class="tkf-head">
        <small>{{ date(today, { weekday: 'long', month: 'long', day: 'numeric' }) }}</small>
        <h2>{{ headline }}</h2>
      </header>

      <div class="tkf-tiles">
        <button v-for="t in tiles" :key="t.label" type="button" class="tkf-tile" :class="[t.tone, { zero: !t.n }]" :disabled="!t.id || !sections.some((s) => s.id === t.id)" @click="jump(t.id)">
          <span>{{ t.label }}</span><strong>{{ t.n }}</strong>
        </button>
      </div>

      <div class="tkf-cols">
        <div class="tkf-list">
          <p v-if="!sections.length" class="tk-clear"><strong>Nothing needs you right now.</strong><span>Overdue work, follow-ups and what you are doing show up here.</span></p>
          <section v-for="s in sections" :id="`tk-focus-${s.id}`" :key="s.id" class="tk-section" :class="s.id">
            <h3>{{ s.label }} <small>{{ s.tasks.length }}</small></h3>
            <div v-for="t in s.tasks" :key="t.id" class="tk-row">
              <TaskCard :task="t" show-status />
              <span class="tk-quick">
                <template v-if="s.id === 'followup'">
                  <button type="button" class="tk-btn" title="Check again tomorrow" @click="later(t, 1)">Tomorrow</button>
                  <button type="button" class="tk-btn" title="Check again in a week" @click="later(t, 7)">+1 week</button>
                </template>
                <button type="button" class="tk-btn" title="Mark as done" aria-label="Mark as done" @click="done(t)">✓</button>
              </span>
            </div>
          </section>
        </div>

        <aside class="tkf-stats">
          <section class="tkf-card">
            <h3>Completed <small>{{ readout }}</small></h3>
            <div class="tkf-days" role="img" :aria-label="`Tasks completed: ${week} in the last 7 days, ${weekBefore} in the 7 before`" @mouseleave="hover = null">
              <span v-for="d in days" :key="d.day" :class="{ today: d.day === today }" @mouseenter="hover = d"><i :style="{ height: d.n ? `${(d.n / peak) * 100}%` : '2px' }" :class="{ none: !d.n }"></i></span>
            </div>
            <div class="tkf-axis"><span>{{ date(days[0]!.day, { month: 'short', day: 'numeric' }) }}</span><span>Today</span></div>
            <p>{{ week }} in the last 7 days, {{ weekBefore }} in the 7 before.</p>
          </section>
          <section v-for="g in groups" :key="g.title" class="tkf-card">
            <h3>{{ g.title }}</h3>
            <div v-for="b in g.bars" :key="b.label" class="tkf-bar" :class="{ zero: !b.n }">
              <span :title="b.label">{{ b.label }}</span>
              <div><i :style="{ width: share(b.n), ...(b.color ? { background: b.color } : {}) }"></i></div>
              <b>{{ b.n }}</b>
            </div>
          </section>
        </aside>
      </div>
    </div>
  </div>
</template>
