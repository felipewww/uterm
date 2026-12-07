<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import type { MinuteRow } from '@shared/minutes'
import { addDays, compare, computeStats, dayKey, dayOfKey, duration, emptyDay, hourly, level, weekStart, NO_FOLDER, type Folder, type SessionStat } from '@shared/stats'

/** The statistics screen: where your time in uTerm went. Everything is computed from the minute rows it is given. */
const props = defineProps<{ rows: MinuteRow[]; now: Date; title?: string }>()

const stats = computed(() => computeStats(props.rows))
const figures = computed(() => compare(stats.value, props.now))
const todayKey = computed(() => dayKey(props.now))
const picked = ref<string | null>(null) // a day clicked in the calendar or in the bars
const selected = computed(() => picked.value ?? todayKey.value)
const day = computed(() => stats.value.days.get(selected.value) ?? emptyDay(selected.value))
const folderOf = (id: string): Folder => stats.value.folders.find((f) => f.id === id) ?? { id, name: 'Other', slot: -1 }
const tone = (id: string) => `slot-${folderOf(id).slot}`
const dayLabel = (key: string, long = false) => dayOfKey(key).toLocaleDateString('en-US', long ? { weekday: 'long', month: 'long', day: 'numeric' } : { weekday: 'short', month: 'short', day: 'numeric' })

const delta = (now: number, before: number) => {
  const d = Math.round(now - before)
  return d === 0 ? 'same as' : `${d > 0 ? '▲' : '▼'} ${duration(Math.abs(d))} vs`
}
const tiles = computed(() => {
  const f = figures.value
  const sessions = stats.value.days.get(todayKey.value)?.sessions.size ?? 0
  return [
    { label: 'Today', value: duration(f.today), note: `${delta(f.today, f.yesterday)} yesterday by now` },
    { label: 'This week', value: duration(f.week), note: `${delta(f.week, f.lastWeek)} last week by now` },
    { label: 'Agents today', value: duration(f.agentsToday), note: `${sessions} ${sessions === 1 ? 'session' : 'sessions'} touched` }
  ]
})

// ── calendar: 26 weeks, a column each, Monday on top ──
const WEEKS = 26
const calendar = computed(() => {
  const first = addDays(weekStart(props.now), -7 * (WEEKS - 1))
  return Array.from({ length: WEEKS }, (_, w) => {
    const monday = addDays(first, w * 7)
    const month = w === 0 || monday.getMonth() !== addDays(monday, -7).getMonth() ? monday.toLocaleDateString('en-US', { month: 'short' }) : ''
    const cells = Array.from({ length: 7 }, (_, i) => {
      const date = addDays(monday, i)
      const key = dayKey(date)
      const d = stats.value.days.get(key)
      return { key, future: key > todayKey.value, level: level(d?.you ?? 0), you: d?.you ?? 0, agent: d?.agent ?? 0, estimated: !!d?.estimated }
    })
    return { key: dayKey(monday), month: w === 0 && addDays(monday, 14).getMonth() !== monday.getMonth() ? '' : month, cells }
  })
})

/** The calendar's six months in three figures. */
const summary = computed(() => {
  const worked = calendar.value.flatMap((w) => w.cells).filter((c) => !c.future && c.you >= 1)
  const best = worked.reduce<(typeof worked)[number] | null>((b, c) => (!b || c.you > b.you ? c : b), null)
  return {
    days: worked.length, average: worked.length ? worked.reduce((n, c) => n + c.you, 0) / worked.length : 0, best,
    estimated: worked.some((c) => c.estimated)
  }
})

// ── the selected day through its hours: one translucent area per folder ──
const day24 = computed(() => hourly(day.value))
const flow = computed(() => {
  const d = day.value
  const all = [...d.yours.keys()]
  // an empty hour on each side, so the lines rise from the floor and return to it
  let from = all.length ? Math.max(0, Math.floor(Math.min(...all) / 60) - 1) : 8
  let to = all.length ? Math.min(24, Math.floor(Math.max(...all) / 60) + 2) : 18
  while (to - from < 8) { if (to < 24) to++; if (to - from < 8 && from > 0) from-- }
  const hours = Array.from({ length: to - from }, (_, i) => from + i)
  const x = (h: number) => ((h - from) / (to - from)) * 1000
  const y = (minutes: number) => 100 - (Math.min(60, minutes) / 60) * 100
  const series = [...day24.value].map(([id, values]) => {
    // a value sits in the middle of its hour; flat tangents keep the curve from dipping under zero
    const points: Array<[number, number]> = [[0, 100], ...hours.map((h): [number, number] => [x(h + 0.5), y(values[h]!)]), [1000, 100]]
    const line = points.slice(1).reduce((path, [px, py], i) => {
      const [qx, qy] = points[i]!
      const mid = (qx + px) / 2
      return `${path} C ${mid} ${qy}, ${mid} ${py}, ${px} ${py}`
    }, `M ${points[0]![0]} ${points[0]![1]}`)
    const amount = d.folders.get(id) ?? { you: 0, agent: 0 }
    return { id, values, line, area: `${line} L 1000 100 L 0 100 Z`, ...amount }
  }).sort((a, b) => b.you - a.you) // the largest is drawn first, so the small ones stay on top
  const step = to - from > 14 ? 3 : to - from > 9 ? 2 : 1
  return {
    hours, series,
    ticks: hours.filter((h) => (h - from) % step === 0).map((h) => ({ hour: h, left: x(h) / 10 })),
    agentsOnly: [...d.folders].filter(([id, a]) => a.agent > 0 && !day24.value.has(id))
  }
})
const hovered = ref<number | null>(null)
const hourName = (h: number) => `${String(h).padStart(2, '0')}:00`
function showHour(e: MouseEvent, h: number) {
  hovered.value = h
  const parts = flow.value.series.filter((s) => s.values[h]! > 0).map((s) => ({ text: `${folderOf(s.id).name} ${duration(s.values[h]!)}`, tone: tone(s.id) }))
  show(e, `${hourName(h)}–${hourName(h + 1)}`, parts.length ? parts : [{ text: 'Nothing here' }])
}
function leaveHour() { hovered.value = null; hide() }

// ── the last days, and where they went ──
const period = ref<7 | 30>(7)
const range = (back: number) => Array.from({ length: period.value }, (_, i) => dayKey(addDays(props.now, i - period.value + 1 - back)))
const bars = computed(() => {
  const keys = range(0)
  const top = Math.max(60, ...keys.map((k) => stats.value.days.get(k)?.you ?? 0))
  const step = top <= 120 ? 30 : top <= 360 ? 120 : 180
  const max = Math.ceil(top / step) * step
  return {
    max,
    grid: Array.from({ length: max / step + 1 }, (_, i) => ({ value: i * step, bottom: ((i * step) / max) * 100 })),
    days: keys.map((key, i) => {
      const d = stats.value.days.get(key)
      // folders keep the same order in every bar, so each colour stays at the same height of the stack
      const parts = stats.value.folders.map((f) => ({ id: f.id, you: d?.folders.get(f.id)?.you ?? 0 })).filter((p) => p.you > 0)
      const date = dayOfKey(key)
      const label = period.value === 7 ? date.toLocaleDateString('en-US', { weekday: 'short' }) : (keys.length - 1 - i) % 5 === 0 ? String(date.getDate()) : ''
      return { key, label, total: d?.you ?? 0, parts }
    })
  }
})

const open = reactive<Record<string, boolean>>({})
const ranking = computed(() => {
  const sum = (keys: string[]) => {
    const folders = new Map<string, { you: number; agent: number; sessions: Map<string, SessionStat> }>()
    for (const key of keys) {
      const d = stats.value.days.get(key)
      if (!d) continue
      for (const [id, a] of d.folders) {
        let f = folders.get(id)
        if (!f) folders.set(id, (f = { you: 0, agent: 0, sessions: new Map() }))
        f.you += a.you; f.agent += a.agent
      }
      for (const s of d.sessions.values()) {
        const f = folders.get(s.folder)!
        const kept = f.sessions.get(s.id)
        if (kept) { kept.you += s.you; kept.agent += s.agent; kept.title = s.title; kept.sub = s.sub } else f.sessions.set(s.id, { ...s })
      }
    }
    return folders
  }
  const current = sum(range(0))
  const before = sum(range(period.value))
  const top = Math.max(1, ...[...current.values()].map((f) => f.you))
  const total = [...current.values()].reduce((n, f) => n + f.you, 0)
  return {
    total,
    before: [...before.values()].reduce((n, f) => n + f.you, 0),
    folders: [...current].sort((a, b) => b[1].you - a[1].you).map(([id, f]) => ({
      id, you: f.you, agent: f.agent, width: (f.you / top) * 100, change: Math.round(f.you - (before.get(id)?.you ?? 0)),
      sessions: [...f.sessions.values()].sort((a, b) => b.you - a.you || b.agent - a.agent)
    }))
  }
})
const change = (n: number) => (n === 0 ? '=' : `${n > 0 ? '▲' : '▼'} ${duration(Math.abs(n))}`)

// ── one tooltip for every mark ──
const tip = ref<{ x: number; y: number; title: string; lines: Array<{ text: string; tone?: string }> } | null>(null)
function show(e: MouseEvent | FocusEvent, title: string, lines: Array<{ text: string; tone?: string }>) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  tip.value = { x: Math.min(Math.max(r.left + r.width / 2, 110), window.innerWidth - 110), y: r.top - 8, title, lines }
}
const hide = () => { tip.value = null }
</script>

<template>
  <div class="personal" @scroll="hide">
    <div class="pv-inner">
      <header class="pv-head">
        <h2>{{ title ?? 'Statistics' }}</h2>
        <span class="pv-sub">{{ dayLabel(selected, true) }}</span>
        <button v-if="picked && picked !== todayKey" class="pv-chip" @click="picked = null">Back to today</button>
      </header>

      <section class="pv-tiles">
        <div v-for="t in tiles" :key="t.label" class="pv-card pv-tile">
          <span class="pv-label">{{ t.label }}</span>
          <strong>{{ t.value }}</strong>
          <small>{{ t.note }}</small>
        </div>
      </section>

      <div class="pv-top">
        <section class="pv-card">
          <div class="pv-card-head">
            <h3>Strength of your days</h3>
            <span class="pv-legend">Less<i v-for="n in 5" :key="n" class="pv-cell" :class="`l${n - 1}`"></i>More</span>
          </div>
          <div class="pv-strength">
          <div class="pv-calendar" role="grid" aria-label="Your time per day, last 26 weeks">
            <div class="pv-weekdays"><span></span><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span></span></div>
            <div v-for="w in calendar" :key="w.key" class="pv-week">
              <span class="pv-month">{{ w.month }}</span>
              <button
                v-for="c in w.cells" :key="c.key" class="pv-cell" :class="[`l${c.level}`, { future: c.future, on: c.key === selected }]" :disabled="c.future"
                :aria-label="`${dayLabel(c.key)}: ${duration(c.you)}`" @click="picked = c.key" @mouseleave="hide" @blur="hide"
                @mouseenter="show($event, dayLabel(c.key), [{ text: `You ${duration(c.you)} · agents ${duration(c.agent)}` }, ...(c.estimated ? [{ text: 'Estimated from your messages' }] : [])])"
                @focus="show($event, dayLabel(c.key), [{ text: `You ${duration(c.you)} · agents ${duration(c.agent)}` }])"
              ></button>
            </div>
          </div>
          <dl class="pv-summary">
            <div><dt>Active days</dt><dd>{{ summary.days }}</dd></div>
            <div><dt>Average per active day</dt><dd>{{ duration(summary.average) }}</dd></div>
            <div v-if="summary.best"><dt>Best day</dt><dd><button @click="picked = summary.best.key">{{ duration(summary.best.you) }}<small>{{ dayLabel(summary.best.key) }}</small></button></dd></div>
          </dl>
          </div>
          <p v-if="summary.estimated" class="pv-note">Days before recording started are estimated from your messages.</p>
        </section>

        <section class="pv-card">
          <div class="pv-card-head">
            <h3>{{ selected === todayKey ? 'Today' : dayLabel(selected) }}, through the day</h3>
            <span class="pv-sub">Your minutes in each hour</span>
          </div>
          <p v-if="!flow.series.length" class="pv-empty">Nothing of yours on this day.</p>
          <template v-else>
            <div class="pv-flow">
              <div class="pv-plot tall">
                <div v-for="m in [0, 15, 30, 45, 60]" :key="m" class="pv-grid-h" :style="{ bottom: (m / 60) * 100 + '%' }"><span>{{ m ? `${m}m` : '' }}</span></div>
                <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
                  <g v-for="s in flow.series" :key="s.id" :class="tone(s.id)"><path class="pv-area" :d="s.area" /><path class="pv-stroke" :d="s.line" /></g>
                </svg>
                <div class="pv-hours">
                  <span v-for="h in flow.hours" :key="h" :class="{ on: hovered === h }" @mouseenter="showHour($event, h)" @mouseleave="leaveHour">
                    <template v-if="hovered === h"><i v-for="s in flow.series.filter((s) => s.values[h]! > 0)" :key="s.id" :class="tone(s.id)" :style="{ bottom: (Math.min(60, s.values[h]!) / 60) * 100 + '%' }"></i></template>
                  </span>
                </div>
              </div>
              <div class="pv-axis"><span v-for="t in flow.ticks" :key="t.hour" :style="{ left: t.left + '%' }">{{ hourName(t.hour) }}</span></div>
            </div>
          </template>
          <ul v-if="flow.series.length || flow.agentsOnly.length" class="pv-keys">
            <li v-for="s in flow.series" :key="s.id"><i class="pv-dot" :class="tone(s.id)"></i>{{ folderOf(s.id).name }}<b>{{ duration(s.you) }}</b><small v-if="s.agent">agents {{ duration(s.agent) }}</small></li>
            <li v-for="[id, a] in flow.agentsOnly" :key="id"><i class="pv-dot" :class="tone(id)"></i>{{ folderOf(id).name }}<small>agents only {{ duration(a.agent) }}</small></li>
          </ul>
        </section>
      </div>

      <div class="pv-period">
        <div class="pv-seg" role="group" aria-label="Period">
          <button :class="{ on: period === 7 }" :aria-pressed="period === 7" @click="period = 7">7 days</button>
          <button :class="{ on: period === 30 }" :aria-pressed="period === 30" @click="period = 30">30 days</button>
        </div>
        <span class="pv-sub"><b>{{ duration(ranking.total) }}</b> · {{ delta(ranking.total, ranking.before) }} the {{ period }} days before</span>
      </div>

      <div class="pv-two">
        <section class="pv-card">
          <div class="pv-card-head"><h3>Day by day</h3></div>
          <div class="pv-bars" :class="{ dense: period === 30 }">
            <div class="pv-plot">
              <div v-for="g in bars.grid" :key="g.value" class="pv-grid-h" :style="{ bottom: g.bottom + '%' }"><span>{{ g.value ? duration(g.value) : '' }}</span></div>
              <div class="pv-cols">
                <button
                  v-for="d in bars.days" :key="d.key" class="pv-col" :class="{ on: d.key === selected }" :aria-label="`${dayLabel(d.key)}: ${duration(d.total)}`" @click="picked = d.key"
                  @mouseenter="show($event, `${dayLabel(d.key)} · ${duration(d.total)}`, d.parts.map((p) => ({ text: `${folderOf(p.id).name} ${duration(p.you)}`, tone: tone(p.id) })))" @mouseleave="hide"
                >
                  <span class="pv-stack" :style="{ height: (d.total / bars.max) * 100 + '%' }">
                    <i v-for="p in d.parts" :key="p.id" :class="tone(p.id)" :style="{ flexGrow: p.you }"></i>
                  </span>
                </button>
              </div>
            </div>
            <div class="pv-x"><span v-for="d in bars.days" :key="d.key">{{ d.label }}</span></div>
          </div>
        </section>

        <section class="pv-card">
          <div class="pv-card-head"><h3>Where it went</h3></div>
          <p v-if="!ranking.folders.length" class="pv-empty">Nothing recorded in this period.</p>
          <ul v-else class="pv-folders">
            <li v-for="f in ranking.folders" :key="f.id">
              <button class="pv-folder" :aria-expanded="!!open[f.id]" @click="open[f.id] = !open[f.id]">
                <span class="pv-name"><svg aria-hidden="true" viewBox="0 0 16 16" :class="{ open: open[f.id] }"><path d="m6.25 4.5 3.5 3.5-3.5 3.5" /></svg><i class="pv-dot" :class="tone(f.id)"></i>{{ f.id === NO_FOLDER ? 'Other' : folderOf(f.id).name }}</span>
                <b>{{ duration(f.you) }}</b><small>{{ change(f.change) }}</small>
                <span class="pv-meter"><i :class="tone(f.id)" :style="{ width: f.width + '%' }"></i></span>
              </button>
              <ul v-if="open[f.id]" class="pv-sessions">
                <li v-for="s in f.sessions" :key="s.id"><span :title="s.title"><em v-if="s.sub">{{ s.sub }} / </em>{{ s.title }}</span><b>{{ duration(s.you) }}</b><small>agent {{ duration(s.agent) }}</small></li>
              </ul>
            </li>
          </ul>
        </section>
      </div>
    </div>
    <Teleport to="body">
      <div v-if="tip" class="pv-tip" role="tooltip" :style="{ left: tip.x + 'px', top: tip.y + 'px' }">
        <strong>{{ tip.title }}</strong>
        <span v-for="(l, i) in tip.lines" :key="i"><i v-if="l.tone" class="pv-dot" :class="l.tone"></i>{{ l.text }}</span>
      </div>
    </Teleport>
  </div>
</template>
