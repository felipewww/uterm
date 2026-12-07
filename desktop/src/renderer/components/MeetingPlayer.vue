<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { clock, TRACK_LABEL, tracksOf, type Meeting, type MeetingEvent, type Track } from '@shared/meetings'

/** The two tracks played together, with their waveform, zoom and the marks on one time line. The audio is what everything else follows. */
const props = defineProps<{ meeting: Meeting; events: MeetingEvent[] }>()
const emit = defineEmits<{ time: [ms: number]; playing: [on: boolean]; speed: [rate: number] }>()

const els = new Map<Track, HTMLAudioElement>()
const tracks = computed(() => tracksOf(props.meeting.mode))
const at = ref(0)
const playing = ref(false)
const rate = ref(1)
const volume = ref<Record<Track, number>>({ system: 1, mic: 1 })
const zoom = ref(1)
const from = ref(0)
const canvas = ref<HTMLCanvasElement | null>(null)
const peaks = ref<Partial<Record<Track, Uint8Array>>>({})
const total = computed(() => Math.max(1, props.meeting.durationMs))
const span = computed(() => total.value / zoom.value)
const x = (ms: number): number => ((ms - from.value) / span.value) * 100
const main = (): HTMLAudioElement | undefined => els.get(tracks.value[0]!)
const bind = (t: Track, el: unknown): void => { if (el) els.set(t, el as HTMLAudioElement) }

function follow(): void {
  if (at.value < from.value || at.value > from.value + span.value) from.value = Math.max(0, Math.min(total.value - span.value, at.value - span.value * 0.1))
}
function seek(ms: number): void {
  at.value = Math.max(0, Math.min(total.value, ms))
  for (const el of els.values()) el.currentTime = at.value / 1000
  follow()
  emit('time', at.value)
}
let frame = 0
function loop(): void {
  const m = main()
  if (m && playing.value) {
    at.value = m.currentTime * 1000
    // the second track is held to the first
    for (const el of els.values()) if (el !== m && !el.ended && Math.abs(el.currentTime - m.currentTime) > 0.15) el.currentTime = m.currentTime
    follow()
    emit('time', at.value)
  }
  frame = requestAnimationFrame(loop)
}
function toggle(): void {
  if (playing.value) { for (const el of els.values()) el.pause() } else {
    if (at.value >= total.value - 200) seek(0)
    for (const el of els.values()) void el.play()
  }
  playing.value = !playing.value
  emit('playing', playing.value)
}
function ended(): void { playing.value = false; for (const el of els.values()) el.pause(); emit('playing', false) }
watch(rate, (r) => { for (const el of els.values()) el.playbackRate = r; emit('speed', r) })
watch(volume, (v) => { for (const [t, el] of els) el.volume = v[t] }, { deep: true })
watch(zoom, () => { from.value = Math.max(0, Math.min(total.value - span.value, at.value - span.value / 2)) })

function draw(): void {
  const c = canvas.value
  if (!c) return
  const w = (c.width = c.clientWidth * devicePixelRatio)
  const h = (c.height = c.clientHeight * devicePixelRatio)
  const g = c.getContext('2d')!
  const style = getComputedStyle(c)
  const lane = h / tracks.value.length
  tracks.value.forEach((t, i) => {
    const p = peaks.value[t]
    if (!p) return
    const mid = lane * i + lane / 2
    g.fillStyle = style.getPropertyValue(t === 'mic' ? '--mt-mic' : '--mt-sys').trim() || '#888'
    const step = 3 * devicePixelRatio
    for (let px = 0; px < w; px += step) {
      const a = Math.floor((from.value + (px / w) * span.value) / 100)
      const b = Math.max(a + 1, Math.floor((from.value + ((px + step) / w) * span.value) / 100))
      let max = 0
      for (let k = a; k < b && k < p.length; k++) max = Math.max(max, p[k]!)
      const half = Math.max(devicePixelRatio, (Math.sqrt(max / 255) * lane * 0.85) / 2)
      g.fillRect(px, mid - half, step - devicePixelRatio, half * 2)
    }
  })
}
watch([peaks, from, zoom, () => props.meeting.durationMs], () => requestAnimationFrame(draw))
const observer = new ResizeObserver(() => draw())

function click(e: MouseEvent): void {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  seek(from.value + ((e.clientX - r.left) / r.width) * span.value)
}
function step(direction: 1 | -1): void {
  const list = props.events.map((e) => e.atMs).sort((a, b) => a - b)
  const next = direction === 1 ? list.find((ms) => ms > at.value + 500) : [...list].reverse().find((ms) => ms < at.value - 1500)
  if (next !== undefined) seek(next)
}
function key(e: KeyboardEvent): void {
  if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable], button')) return
  if (e.code === 'Space') { e.preventDefault(); toggle() } else if (e.code === 'ArrowLeft') seek(at.value - 5000)
  else if (e.code === 'ArrowRight') seek(at.value + 5000)
}
onMounted(async () => {
  window.addEventListener('keydown', key)
  if (canvas.value) observer.observe(canvas.value)
  frame = requestAnimationFrame(loop)
  peaks.value = await window.echo.meetings.peaks(props.meeting.id) as Partial<Record<Track, Uint8Array>>
})
onBeforeUnmount(() => { window.removeEventListener('keydown', key); cancelAnimationFrame(frame); observer.disconnect(); for (const el of els.values()) el.pause() })
defineExpose({ seek })
</script>

<template>
  <section class="mt-player">
    <audio v-for="t in tracks" :key="t" :ref="(el) => bind(t, el)" :src="`uterm-meet://${meeting.id}/${t}.opus?ms=${meeting.durationMs}`" preload="metadata" @ended="ended"></audio>
    <div class="mt-wave" @click="click">
      <canvas ref="canvas"></canvas>
      <button v-for="e in events" v-show="x(e.atMs) >= 0 && x(e.atMs) <= 100" :key="e.id" type="button" class="mt-mark" :class="e.type" :style="{ left: x(e.atMs) + '%', width: e.type === 'clip' ? Math.max(0.4, ((e.endMs ?? e.atMs) - e.atMs) / span * 100) + '%' : undefined }" :title="`${clock(e.atMs)} · ${e.type}${e.title ? ': ' + e.title : ''}`" @click.stop="seek(e.atMs)"></button>
      <i class="mt-head" :style="{ left: x(at) + '%' }" aria-hidden="true"></i>
    </div>
    <input v-if="zoom > 1" v-model.number="from" class="mt-scroll" type="range" min="0" :max="total - span" step="100" aria-label="Move along the time line" />
    <div class="mt-controls">
      <button type="button" class="mt-play" :aria-label="playing ? 'Pause' : 'Play'" @click="toggle">{{ playing ? '❚❚' : '▶' }}</button>
      <button type="button" class="mt-btn" title="Previous mark" aria-label="Previous mark" @click="step(-1)">⏮</button>
      <button type="button" class="mt-btn" title="Next mark" aria-label="Next mark" @click="step(1)">⏭</button>
      <span class="mt-time">{{ clock(at) }} / {{ clock(meeting.durationMs) }}</span>
      <select v-model.number="rate" aria-label="Speed"><option v-for="r in [0.75, 1, 1.25, 1.5, 2]" :key="r" :value="r">{{ r }}×</option></select>
      <span class="mt-grow"></span>
      <label v-for="t in tracks" :key="t" class="mt-volume" :class="t"><i aria-hidden="true"></i>{{ TRACK_LABEL[t] }}<input v-model.number="volume[t]" type="range" min="0" max="1" step="0.05" :aria-label="`Volume of ${TRACK_LABEL[t]}`" /></label>
      <label class="mt-volume">Zoom<input v-model.number="zoom" type="range" min="1" :max="Math.max(1, Math.min(64, Math.round(total / 30000)))" step="1" aria-label="Zoom" /></label>
    </div>
  </section>
</template>
