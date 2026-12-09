<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { clock, STOPPED_BY as STOPPED, type Meeting } from '@shared/meetings'
import { dayOf, addDays } from '@shared/tasks'
import { meetings, newMeeting, openMeeting } from '../meetings'
import { projectName, today } from '../tasks'
import { guard, projects } from '../projects'

/** All meetings (or those of the folder or project chosen on the side): find one, and see how the week went. */
const query = ref('')
const hits = ref<Map<string, { atMs: number | null; snippet: string }> | null>(null)
watch([query, () => meetings.rev], async () => {
  const q = query.value.trim()
  if (!q) { hits.value = null; return }
  const r = await window.echo.meetings.search(q) as Array<{ id: string; atMs: number | null; snippet: string }>
  if (q === query.value.trim()) hits.value = new Map(r.map((h) => [h.id, h]))
}, { immediate: true })

const inScope = computed(() => {
  const f = meetings.filter
  return meetings.list.filter((m) => (f.kind === 'all' ? true : f.kind === 'folder' ? m.folderId === f.id : f.kind === 'project' ? m.projectId === f.id : !m.projectId))
})
const scope = computed(() => {
  const f = meetings.filter
  return f.kind === 'folder' ? meetings.folders.find((x) => x.id === f.id)?.name ?? 'Folder' : f.kind === 'project' ? projectName(f.id) : f.kind === 'none' ? 'No project' : 'All meetings'
})

const day = (m: Meeting): string => dayOf(new Date(m.createdAt))
const thisWeek = (m: Meeting): boolean => day(m) > addDays(today.value, -7)
const untranscribed = (m: Meeting): boolean => m.transcript !== 'done' && m.mode !== 'none'
const total = (list: Meeting[]): number => list.reduce((s, m) => s + m.durationMs, 0)
const span = (ms: number): string => { const min = Math.round(ms / 60_000); return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}` }

const picked = ref<'' | 'week' | 'todo'>('')
const tiles = computed(() => [
  { id: '' as const, label: 'Meetings', value: String(inScope.value.length) },
  { id: 'week' as const, label: 'In 7 days', value: String(inScope.value.filter(thisWeek).length) },
  { id: null, label: 'Time in 7 days', value: span(total(inScope.value.filter(thisWeek))) },
  { id: 'todo' as const, label: 'To transcribe', value: String(inScope.value.filter(untranscribed).length) }
])
const shown = computed(() => inScope.value
  .filter((m) => (!hits.value || hits.value.has(m.id)) && (picked.value === 'week' ? thisWeek(m) : picked.value === 'todo' ? untranscribed(m) : true))
  .sort((a, b) => b.createdAt - a.createdAt))

const date = (d: string, o: Intl.DateTimeFormatOptions): string => new Date(`${d}T12:00:00`).toLocaleDateString('en', o)
const groupOf = (m: Meeting): string => {
  const d = day(m)
  if (d === today.value) return 'Today'
  if (d === addDays(today.value, -1)) return 'Yesterday'
  if (thisWeek(m)) return 'Last 7 days'
  return date(d, { month: 'long', year: 'numeric' })
}
const groups = computed(() => {
  const by = new Map<string, Meeting[]>()
  for (const m of shown.value) by.set(groupOf(m), [...(by.get(groupOf(m)) ?? []), m])
  return [...by].map(([label, list]) => ({ label, list, time: span(total(list)) }))
})

const days = computed(() => Array.from({ length: 14 }, (_, i) => { const d = addDays(today.value, i - 13); return { day: d, ms: total(inScope.value.filter((m) => day(m) === d)) } }))
const peak = computed(() => Math.max(1, ...days.value.map((d) => d.ms)))
const hover = ref<{ day: string; ms: number } | null>(null)
const readout = computed(() => (hover.value ? `${date(hover.value.day, { month: 'short', day: 'numeric' })}: ${span(hover.value.ms)}` : span(days.value.reduce((s, d) => s + d.ms, 0))))
const byProject = computed(() => [...new Set(inScope.value.map((m) => m.projectId))]
  .map((id) => ({ label: (id && projectName(id)) || 'No project', ms: total(inScope.value.filter((m) => m.projectId === id)), color: projects.list.find((p) => p.id === id)?.color || undefined }))
  .sort((a, b) => b.ms - a.ms).slice(0, 6))
const most = computed(() => Math.max(1, ...byProject.value.map((p) => p.ms)))

const color = (m: Meeting): string => projects.list.find((p) => p.id === m.projectId)?.color || 'var(--pick-projects, #e0893a)'
const folder = (m: Meeting): string => meetings.folders.find((f) => f.id === m.folderId)?.name ?? ''
const time = (m: Meeting): string => new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
async function importOnly(): Promise<void> {
  const id = await guard(() => window.echo.meetings.importTranscript({ id: null }) as Promise<string | null>)
  if (id) openMeeting(id)
}
</script>

<template>
  <div class="tk-scroll mth">
    <div class="tkf">
      <header class="tkf-head">
        <div>
          <small>{{ date(today, { weekday: 'long', month: 'long', day: 'numeric' }) }}</small>
          <h2>{{ scope }}</h2>
        </div>
        <div class="mth-actions">
          <button type="button" class="mt-btn big" title="A Teams transcript (.vtt or .docx), without a recording" @click="importOnly">Import transcript</button>
          <button type="button" class="mt-record" @click="newMeeting"><i class="mt-dot" aria-hidden="true"></i>{{ meetings.status ? 'Open the recording' : 'New recording' }}</button>
        </div>
      </header>

      <div v-if="!meetings.list.length" class="tkf-card tkf-empty">
        <strong>No meetings yet</strong>
        <span>Record the computer's audio and your microphone, mark moments, take screenshots and transcribe afterwards, or import a Teams transcript. Everything stays on this computer.</span>
      </div>

      <template v-else>
        <div class="tkf-tiles mth-tiles">
          <button v-for="t in tiles" :key="t.label" type="button" class="tkf-tile" :class="{ on: !!t.id && picked === t.id }" :disabled="t.id === null" @click="picked = t.id && picked !== t.id ? t.id : ''">
            <span>{{ t.label }}</span><strong>{{ t.value }}</strong>
          </button>
        </div>

        <div class="tkf-cols">
          <div class="tkf-list">
            <input v-model="query" type="search" class="mth-search" placeholder="Search titles, transcripts and notes…" aria-label="Search meetings" />
            <div v-if="!groups.length" class="tkf-card tkf-empty"><strong>Nothing found</strong></div>
            <section v-for="g in groups" :key="g.label" class="tkf-card tkf-section">
              <h3><span><i></i>{{ g.label }}</span><small>{{ g.list.length }} · {{ g.time }}</small></h3>
              <button v-for="m in g.list" :key="m.id" type="button" class="mth-row" @click="openMeeting(m.id, hits?.get(m.id)?.atMs ?? undefined)">
                <span class="mth-date"><b>{{ date(day(m), { day: 'numeric' }) }}</b><small>{{ date(day(m), { month: 'short' }) }}</small></span>
                <span class="mth-main">
                  <span class="mth-title">{{ m.title }}</span>
                  <span class="tkf-meta">
                    <span>{{ time(m) }}</span>
                    <span v-if="m.projectId" class="tk-proj" :style="{ '--pc': color(m) }">{{ projectName(m.projectId) }}</span>
                    <span v-if="folder(m)">{{ folder(m) }}</span>
                    <span v-if="m.mode === 'none'">Imported</span>
                  </span>
                  <span v-if="hits?.get(m.id)?.snippet" class="mth-snippet">{{ clock(hits.get(m.id)!.atMs ?? 0) }} · {{ hits.get(m.id)!.snippet }}</span>
                </span>
                <span v-if="m.state === 'recording' || m.state === 'paused'" class="mt-chip rec">{{ m.state }}</span>
                <span v-else-if="m.state === 'recovered'" class="mt-chip warn">recovered</span>
                <span v-if="m.stoppedBy" class="mt-chip warn" :title="STOPPED[m.stoppedBy]">stopped by uTerm</span>
                <span v-if="m.transcript === 'done'" class="mt-chip">transcript</span>
                <span v-else-if="m.transcript === 'running'" class="mt-chip">transcribing…</span>
                <span class="mth-length">{{ clock(m.durationMs) }}</span>
              </button>
            </section>
          </div>

          <aside class="tkf-stats">
            <section class="tkf-card wide">
              <h3>Last 14 days <small>{{ readout }}</small></h3>
              <div class="tkf-days" role="img" aria-label="Time in meetings, day by day" @mouseleave="hover = null">
                <span v-for="d in days" :key="d.day" :class="{ today: d.day === today }" @mouseenter="hover = d"><i :style="{ height: d.ms ? `${(d.ms / peak) * 100}%` : '2px' }" :class="{ none: !d.ms }"></i></span>
              </div>
              <div class="tkf-axis"><span>{{ date(days[0]!.day, { month: 'short', day: 'numeric' }) }}</span><span>Today</span></div>
            </section>
            <section class="tkf-card wide">
              <h3>Time by project</h3>
              <div v-for="p in byProject" :key="p.label" class="tkf-bar mth-bar">
                <span :title="p.label">{{ p.label }}</span>
                <div><i :style="{ width: `${(p.ms / most) * 100}%`, ...(p.color ? { background: p.color } : {}) }"></i></div>
                <b>{{ span(p.ms) }}</b>
              </div>
            </section>
          </aside>
        </div>
      </template>
    </div>
  </div>
</template>
