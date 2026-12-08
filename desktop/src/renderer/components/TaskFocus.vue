<script setup lang="ts">
import { computed, ref } from 'vue'
import { addDays, dayOf, FOCUS_SECTIONS, focusSectionOf, followUpIsDue, isOpen, isOverdue, PRIORITY_LABEL, STATUS_LABEL, TASK_PRIORITIES, TASK_STATUSES, taskKey, type FocusSection, type Task } from '@shared/tasks'
import { projects } from '../projects'
import { filtered, newTask, openTask, PRIORITY_RANK, projectName, today, updateTask } from '../tasks'
import TagChip from './TagChip.vue'

/** What needs attention now, across projects, and how the work is going. Each task shows once, in the most urgent place it fits. */
const all = computed(() => filtered())
const open = computed(() => all.value.filter(isOpen))
const when = (t: Task): string => [t.due, t.followUp].filter(Boolean).sort()[0] ?? '9999'
const urgency = (a: Task, b: Task): number => when(a).localeCompare(when(b)) || PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]
const sections = computed(() => {
  const by = new Map<FocusSection, Task[]>()
  for (const t of all.value) { const s = focusSectionOf(t, today.value); if (s) by.set(s, [...(by.get(s) ?? []), t]) }
  return FOCUS_SECTIONS.map((s) => ({ ...s, tasks: (by.get(s.id) ?? []).sort(urgency) })).filter((s) => s.tasks.length)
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
// the big numbers are filters: each shows exactly the tasks it counts
const doneThisWeek = (t: Task): boolean => t.status === 'done' && !!t.completedAt && dayOf(new Date(t.completedAt)) > addDays(today.value, -7)
const TILES: Array<{ id: string; label: string; tone: string; match: (t: Task) => boolean }> = [
  { id: 'overdue', label: 'Overdue', tone: 'bad', match: (t) => isOverdue(t, today.value) },
  { id: 'today', label: 'Due today', tone: '', match: (t) => isOpen(t) && t.due === today.value },
  { id: 'followup', label: 'To follow up', tone: 'warn', match: (t) => isOpen(t) && followUpIsDue(t, today.value) },
  { id: 'doing', label: 'In progress', tone: '', match: (t) => t.status === 'doing' },
  { id: 'done', label: 'Done in 7 days', tone: '', match: doneThisWeek }
]
const tiles = computed(() => TILES.map((t) => ({ ...t, n: all.value.filter(t.match).length })))
const picked = ref('')
const shown = computed(() => {
  const tile = TILES.find((t) => t.id === picked.value)
  return tile ? [{ id: tile.id, label: tile.label, tasks: all.value.filter(tile.match).sort(urgency) }] : sections.value
})
const pick = (id: string): void => { picked.value = picked.value === id ? '' : id }
const headline = computed(() => {
  const now = overdue.value + dueToday.value + chase.value
  return now ? `${now} ${now === 1 ? 'thing needs' : 'things need'} you today` : 'Nothing is pressing today'
})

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
const color = (t: Task): string => projects.list.find((p) => p.id === t.projectId)?.color || 'var(--pick-projects, #e0893a)'
const short = (day: string): string => date(day, { month: 'short', day: 'numeric' })
const share = (n: number): string => `${open.value.length ? (n / open.value.length) * 100 : 0}%`
</script>

<template>
  <div class="tk-scroll">
    <div class="tkf">
      <header class="tkf-head">
        <div>
          <small>{{ date(today, { weekday: 'long', month: 'long', day: 'numeric' }) }}</small>
          <h2>{{ headline }}</h2>
        </div>
        <button type="button" class="tk-create" @click="newTask()"><span>+</span>New task</button>
      </header>

      <div class="tkf-tiles">
        <button v-for="t in tiles" :key="t.label" type="button" class="tkf-tile" :class="[t.n ? t.tone : 'zero', { on: picked === t.id }]" :aria-pressed="picked === t.id" :disabled="!t.n && picked !== t.id" :title="picked === t.id ? 'Show everything again' : `Show only: ${t.label}`" @click="pick(t.id)">
          <span>{{ t.label }}</span><strong>{{ t.n }}</strong>
        </button>
      </div>

      <div class="tkf-cols">
        <div class="tkf-list">
          <div v-if="!shown.length" class="tkf-card tkf-empty"><strong>Nothing needs you right now.</strong><span>Overdue work, follow-ups and what you are doing show up here.</span></div>
          <section v-for="s in shown" :key="s.id" class="tkf-card tkf-section" :class="s.id">
            <h3><span><i></i>{{ s.label }}</span><span><button v-if="picked" type="button" class="tkf-clear" @click="picked = ''">Show everything</button><small>{{ s.tasks.length }}</small></span></h3>
            <p v-if="!s.tasks.length" class="tkf-none">Nothing here anymore.</p>
            <div v-for="t in s.tasks" :key="t.id" class="tkf-row" :class="`p-${t.priority}`">
              <button type="button" class="tkf-done" :class="{ checked: t.status === 'done' }" :title="t.status === 'done' ? 'Reopen' : 'Mark as done'" :aria-label="`${t.status === 'done' ? 'Reopen' : 'Mark as done'}: ${taskKey(t)}`" @click="t.status === 'done' ? updateTask(t.id, { status: 'todo' }) : done(t)"></button>
              <button type="button" class="tkf-open" @click="openTask(t.id)">
                <span class="tkf-title">{{ t.title }}</span>
                <span class="tkf-meta">
                  <code>{{ taskKey(t) }}</code>
                  <span v-if="t.projectId" class="tk-proj" :style="{ '--pc': color(t) }">{{ projectName(t.projectId) }}</span>
                  <span>{{ STATUS_LABEL[t.status] }}</span>
                  <span v-if="t.waitingFor">{{ t.waitingFor }}</span>
                  <span v-if="t.checklist.length">{{ t.checklist.filter((c) => c.done).length }}/{{ t.checklist.length }}</span>
                  <TagChip v-for="g in t.tags" :key="g" :name="g" />
                </span>
              </button>
              <span v-if="s.id === 'followup'" class="tkf-quick">
                <button type="button" class="tk-btn" title="Check again tomorrow" @click="later(t, 1)">Tomorrow</button>
                <button type="button" class="tk-btn" title="Check again in a week" @click="later(t, 7)">+1 week</button>
              </span>
              <span class="tkf-when">
                <span v-if="t.due" :class="{ late: isOverdue(t, today) }">Due {{ short(t.due) }}</span>
                <span v-if="t.followUp" :class="{ chase: followUpIsDue(t, today) }">Follow up {{ short(t.followUp) }}</span>
              </span>
              <i class="tk-prio" :title="`${PRIORITY_LABEL[t.priority]} priority`"></i>
            </div>
          </section>
        </div>

        <aside class="tkf-stats">
          <section class="tkf-card wide">
            <h3>Completed <small>{{ readout }}</small></h3>
            <div class="tkf-days" role="img" :aria-label="`Tasks completed: ${week} in the last 7 days, ${weekBefore} in the 7 before`" @mouseleave="hover = null">
              <span v-for="d in days" :key="d.day" :class="{ today: d.day === today }" @mouseenter="hover = d"><i :style="{ height: d.n ? `${(d.n / peak) * 100}%` : '2px' }" :class="{ none: !d.n }"></i></span>
            </div>
            <div class="tkf-axis"><span>{{ short(days[0]!.day) }}</span><span>Today</span></div>
            <p>{{ week }} in the last 7 days, {{ weekBefore }} in the 7 before.</p>
          </section>
          <section v-for="g in groups" :key="g.title" class="tkf-card" :class="{ wide: g.title === 'Open by project' }">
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
