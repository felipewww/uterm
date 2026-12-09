<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch, type Directive } from 'vue'
import { clock, fold, STOPPED_BY as STOPPED, meetingLink, STT_MODELS, speakerLabel, type MeetingDetail, type MeetingEvent, type Segment, type SttModel } from '@shared/meetings'
import { bookmark, clip, meetings, openMeetingInProject, pauseResume, screenshot, setPrefs, stopMeeting, toggleMic } from '../meetings'
import { changeScreen } from '../meetingCapture'
import { guard, projects } from '../projects'
import { openTask, tasks } from '../tasks'
import { notify } from '../store'
import { folderOn } from '../sync'
import FilterMenu from './FilterMenu.vue'
import MeetingMeters from './MeetingMeters.vue'
import MeetingPlayer from './MeetingPlayer.vue'

/** One meeting: during the recording, what is being captured; afterwards, the player with transcript, marks and pictures. */
const props = defineProps<{ meetingId: string; inProject?: boolean }>()
const detail = ref<MeetingDetail | null>(null)
const at = ref(0)
const playing = ref(false)
const speed = ref(1)
const player = ref<InstanceType<typeof MeetingPlayer> | null>(null)
const clipEl = ref<HTMLVideoElement | null>(null)
const tab = ref<'transcript' | 'links'>('transcript')
const query = ref('')
const editing = ref<string | null>(null)
const note = ref('')
const zoomed = ref<MeetingEvent | null>(null)
const model = ref<SttModel>(meetings.prefs.model)

// A field is rewritten only when the stored text changes. With `:value`, every redraw (several a second while recording) put the old text
// back over what was being typed.
type Field = HTMLInputElement | HTMLTextAreaElement
const vStored: Directive<Field, string> = {
  mounted: (el, b) => { el.value = b.value },
  updated: (el, b) => { if (b.value !== b.oldValue) el.value = b.value }
}

const live = computed(() => (meetings.status?.meetingId === props.meetingId ? meetings.status : null))
const m = computed(() => detail.value?.meeting ?? null)
const events = computed(() => detail.value?.events ?? [])
const url = (file: string): string => `uterm-meet://${props.meetingId}/${file}`

async function load(): Promise<void> {
  detail.value = (await guard(() => window.echo.meetings.get(props.meetingId) as Promise<MeetingDetail>)) ?? null
}
watch(() => meetings.rev, load)
onMounted(async () => { await load(); await applySeek() })
async function applySeek(): Promise<void> {
  const s = meetings.seek
  if (!s || s.id !== props.meetingId || !detail.value) return
  meetings.seek = null
  await nextTick()
  seek(s.atMs)
}
watch(() => meetings.seek, applySeek)
const seek = (ms: number): void => { player.value?.seek(ms) }

// ---------- what was on screen at this moment
const activeClip = computed(() => events.value.find((e) => e.type === 'clip' && e.atMs <= at.value && (e.endMs ?? e.atMs) > at.value) ?? null)
const shot = computed(() => [...events.value].reverse().find((e) => e.type === 'screenshot' && e.atMs <= at.value + 500) ?? null)
// the clip has no sound of its own and follows the audio
watch([at, playing, activeClip, speed, clipEl], () => {
  const v = clipEl.value
  const c = activeClip.value
  if (!v || !c) return
  const want = (at.value - c.atMs) / 1000
  v.playbackRate = speed.value
  if (Math.abs(v.currentTime - want) > 0.4) v.currentTime = want
  if (playing.value && v.paused) void v.play().catch(() => {})
  else if (!playing.value && !v.paused) v.pause()
})

// ---------- transcript
const lines = computed(() => {
  const q = fold(query.value.trim())
  return (detail.value?.segments ?? []).filter((s) => !q || fold(s.text).includes(q))
})
const current = computed(() => [...(detail.value?.segments ?? [])].reverse().find((s) => s.startMs <= at.value && s.endMs > at.value - 300)?.id ?? null)
watch(current, async (id) => {
  if (!id || !playing.value || query.value) return
  await nextTick()
  document.querySelector(`[data-seg="${id}"]`)?.scrollIntoView({ block: 'nearest' })
})
const progress = computed(() => { const p = meetings.progress[props.meetingId]; return p ? (p.stage === 'model' ? null : Math.round((p.done / p.total) * 100)) : null })
async function transcribe(): Promise<void> {
  if (detail.value!.segments.some((s) => s.edited) && !confirm('Transcribing again replaces the text, including your corrections.')) return
  await setPrefs({ model: model.value })
  delete meetings.progress[props.meetingId]
  await guard(() => window.echo.meetings.transcribe({ id: props.meetingId, model: model.value, language: m.value!.language }) as Promise<void>)
}
async function saveSegment(s: Segment, text: string): Promise<void> {
  editing.value = null
  if (text !== s.text) await guard(() => window.echo.meetings.editSegment({ id: s.id, text }) as Promise<void>)
}
async function exportAs(format: string): Promise<void> {
  if (!format) return
  if (format && await guard(() => window.echo.meetings.exportAs({ id: props.meetingId, format }) as Promise<boolean>)) notify('info', 'Transcript exported.', 3000)
}

// ---------- the choices shown as pills
const projectOptions = computed(() => [{ value: '', label: 'No project' }, ...projects.list.map((p) => ({ value: p.id, label: p.name }))])
const folderOptions = computed(() => [{ value: '', label: 'No folder' }, ...meetings.folders.map((f) => ({ value: f.id, label: f.name }))])
const LANGUAGES = [{ value: 'auto', label: 'Detect language' }, { value: 'pt', label: 'Portuguese' }, { value: 'en', label: 'English' }]
const MODELS = STT_MODELS.map((x) => ({ value: x.id, label: x.label, hint: x.hint }))
const EXPORTS = [{ value: '', label: 'Export' }, { value: 'md', label: 'Markdown' }, { value: 'txt', label: 'Text' }, { value: 'srt', label: 'SRT subtitles' }]
const ICONS = {
  folder: 'M2 4.5c0-.6.4-1 1-1h3.2l1.5 1.6H13c.6 0 1 .4 1 1v5.4c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1z',
  project: 'M2.5 3.5h11v9h-11zM2.500 6.500h11',
  language: 'M2.500 8a5.500 5.500 0 1 0 11 0a5.500 5.500 0 1 0-11 0M2.500 8h11M8 2.500c-3 3-3 8 0 11M8 2.500c3 3 3 8 0 11',
  model: 'M5 5h6v6H5zM7 2.500V5M9 2.500V5M7 11v2.500M9 11v2.500M2.500 7H5M2.500 9H5M11 7h2.500M11 9h2.500',
  export: 'M8 2.500v7M5 6.500l3 3 3-3M3 12.500h10'
}
const TYPE_ICON = { bookmark: 'M4.500 2.500h7v11L8 11l-3.500 2.500z', note: 'M3.500 2.500h9v11h-9zM6 6h4M6 8.500h4M6 11h2', screenshot: 'M2.500 4h11v8.500h-11zM5.500 8.250a2.500 2.500 0 1 0 5 0a2.500 2.500 0 1 0-5 0', clip: 'M2.500 4.500h8v7h-8zM10.500 7.500l3-2v5l-3-2z' }

// ---------- marks and notes
async function addNote(): Promise<void> {
  const text = note.value.trim()
  if (!text) return
  note.value = ''
  await guard(() => window.echo.meetings.addEvent({ meetingId: props.meetingId, type: 'note', text, ...(live.value ? {} : { atMs: Math.round(at.value) }) }) as Promise<unknown>)
}
const addBookmark = (): void => { void guard(() => window.echo.meetings.addEvent({ meetingId: props.meetingId, type: 'bookmark', atMs: Math.round(at.value) }) as Promise<unknown>) }
const edit = (e: MeetingEvent, patch: { title?: string; text?: string }): void => { void guard(() => window.echo.meetings.editEvent({ id: e.id, ...patch }) as Promise<void>) }
async function removeEvent(e: MeetingEvent): Promise<void> {
  if (e.type !== 'bookmark' && !confirm(`Delete this ${e.type}?`)) return
  zoomed.value = null
  await guard(() => window.echo.meetings.removeEvent(e.id) as Promise<void>)
}
const copyLink = (ms: number): void => { void navigator.clipboard.writeText(`[${m.value!.title} ${clock(ms)}](${meetingLink(props.meetingId, ms)})`); notify('info', 'Link copied: paste it in a document.', 2500) }

// ---------- a part of a screenshot: drag over it, and the cut is kept beside the original
const crop = ref<{ x: number; y: number; w: number; h: number } | null>(null)
let origin: { x: number; y: number } | null = null
const point = (e: PointerEvent): { x: number; y: number } => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) } }
function down(e: PointerEvent): void { origin = point(e); crop.value = null; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) }
function move(e: PointerEvent): void { if (!origin) return; const p = point(e); crop.value = { x: Math.min(p.x, origin.x), y: Math.min(p.y, origin.y), w: Math.abs(p.x - origin.x), h: Math.abs(p.y - origin.y) } }
async function saveCrop(): Promise<void> {
  const c = crop.value
  const e = zoomed.value
  if (!c || !e?.file) return
  const image = await createImageBitmap(await (await fetch(url(e.file))).blob())
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(c.w * image.width))
  canvas.height = Math.max(1, Math.round(c.h * image.height))
  canvas.getContext('2d')!.drawImage(image, c.x * image.width, c.y * image.height, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'))
  if (blob) await guard(async () => window.echo.meetings.addShot({ meetingId: props.meetingId, atMs: e.atMs, data: new Uint8Array(await blob.arrayBuffer()) }) as Promise<unknown>)
  crop.value = null; zoomed.value = null
}

// ---------- the meeting itself
const reveal = (): void => { void guard(() => window.echo.meetings.reveal(props.meetingId) as Promise<unknown>) }
const cancel = (): void => { void guard(() => window.echo.meetings.cancelTranscribe(props.meetingId) as Promise<void>) }
const update = (patch: Record<string, unknown>): void => { void guard(() => window.echo.meetings.update({ id: props.meetingId, ...patch }) as Promise<unknown>) }
async function remove(): Promise<void> {
  if (!confirm(`Delete "${m.value!.title}" with its audio, screenshots and clips? This cannot be undone.`)) return
  await guard(() => window.echo.meetings.remove(props.meetingId) as Promise<void>)
}

// ---------- a transcript made elsewhere
async function importTranscript(): Promise<void> {
  if (detail.value!.segments.length && !confirm('Replace this transcript with the one in the file?')) return
  await guard(() => window.echo.meetings.importTranscript({ id: props.meetingId }) as Promise<string | null>)
}
const alignAt = (s: Segment, e: MouseEvent): void => { void guard(() => window.echo.meetings.alignAt({ segmentId: s.id, atMs: Math.round(at.value), onlyAfter: e.shiftKey }) as Promise<void>) }

// ---------- who is speaking
const label = (s: Segment): string => speakerLabel(s, detail.value?.speakers)
const voices = computed(() => [...new Set((detail.value?.segments ?? []).flatMap((s) => (s.speaker ? [s.speaker] : [])))].sort((a, b) => a - b))
async function nameSpeaker(speaker: number, e: Event): Promise<void> {
  await guard(() => window.echo.meetings.nameSpeaker({ id: props.meetingId, speaker, name: (e.target as HTMLInputElement).value }) as Promise<void>)
}

// ---------- the shared folder
const syncing = ref(false)
async function toggleSync(): Promise<void> {
  const off = detail.value!.sync === 'off'
  const question = off
    ? 'Copy this meeting to the shared folder?\n\nIts audio, transcript, notes, screenshots and clips leave this computer: whoever can open that folder can see them.'
    : 'Stop syncing this meeting?\n\nIt is removed from the shared folder. This computer keeps it, and so does the other one if it already has it.'
  if (!confirm(question)) return
  syncing.value = true
  await guard(() => window.echo.meetings.setSync({ id: props.meetingId, on: off }) as Promise<void>)
  syncing.value = false
}

// ---------- tasks
const linked = computed(() => tasks.list.filter((t) => detail.value?.taskIds.includes(t.id)))
const linkable = computed(() => tasks.list.filter((t) => t.projectId === (m.value?.projectId ?? null) && !detail.value?.taskIds.includes(t.id) && t.status !== 'done'))
const linkTask = (taskId: string, on: boolean): void => { if (taskId) void guard(() => window.echo.meetings.linkTask({ meetingId: props.meetingId, taskId, on }) as Promise<void>) }
</script>

<template>
  <div v-if="m" class="mt-review">
    <header class="mt-top">
      <input class="mt-title" v-stored="m.title" maxlength="200" aria-label="Title" @change="update({ title: ($event.target as HTMLInputElement).value || m!.title })" />
      <FilterMenu :model-value="m.projectId ?? ''" :options="projectOptions" label="Project" :icon="ICONS.project" @update:model-value="(v: string) => update({ projectId: v || null })" />
      <FilterMenu :model-value="m.folderId ?? ''" :options="folderOptions" label="Folder" :icon="ICONS.folder" @update:model-value="(v: string) => update({ folderId: v || null })" />
      <button v-if="folderOn() && !live" type="button" class="mt-btn mt-sync" :class="{ on: detail!.sync !== 'off' }" :disabled="syncing" :aria-pressed="detail!.sync !== 'off'" title="Shared folder only, never the cloud" @click="toggleSync">{{ syncing ? 'Syncing…' : detail!.sync === 'on' ? 'Synced' : detail!.sync === 'waiting' ? 'Waiting to sync' : 'Sync' }}</button>
      <button v-if="m.projectId && !inProject" type="button" class="mt-icon" title="Open in the project" aria-label="Open in project" @click="openMeetingInProject(m.projectId, m.id)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9 3h4v4M13 3 7.500 8.500M11.500 9.500v3.500h-8.500v-8.500h3.500" /></svg></button>
      <button type="button" class="mt-icon" title="Show the files" aria-label="Files" @click="reveal"><svg viewBox="0 0 16 16" aria-hidden="true"><path :d="ICONS.folder" /></svg></button>
      <button type="button" class="mt-icon danger" title="Delete the meeting" aria-label="Delete" :disabled="!!live" @click="remove"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.500h10M6 4.500v-2h4v2M4.500 4.500l.600 9h5.800l.600-9M6.500 7v4M9.500 7v4" /></svg></button>
    </header>

    <!-- recording -->
    <div v-if="live" class="mt-live">
      <div class="mt-clock" :class="{ paused: live.state === 'paused' }"><i class="mt-dot" aria-hidden="true"></i>{{ clock(live.elapsedMs) }}</div>
      <MeetingMeters :tracks="live.tracks" />
      <p v-if="live.micMuted" class="mt-hint">Your mic is muted in this recording only. The meeting app still hears you.</p>
      <p v-if="live.warning" class="mt-warning" role="alert">{{ live.warning }}</p>
      <div class="mt-actions">
        <button v-if="live.tracks.some((t) => t.track === 'mic')" type="button" class="mt-btn big" :class="{ muted: live.micMuted }" :aria-pressed="live.micMuted" @click="toggleMic">{{ live.micMuted ? 'Unmute mic' : 'Mute mic' }}</button>
        <button type="button" class="mt-btn big" @click="bookmark">Bookmark</button>
        <button type="button" class="mt-btn big" @click="screenshot">Screenshot</button>
        <button type="button" class="mt-btn big" :class="{ on: !!live.clipId }" @click="clip">{{ live.clipId ? 'End clip' : 'Record clip' }}</button>
        <button type="button" class="mt-btn big" @click="pauseResume">{{ live.state === 'paused' ? 'Resume' : 'Pause' }}</button>
        <button type="button" class="mt-btn big stop" @click="stopMeeting">Stop</button>
      </div>
      <button type="button" class="mt-link" @click="changeScreen">Choose another screen next time</button>
    </div>

    <!-- only once the files are closed: a player opened on a growing file keeps the short version -->
    <template v-else-if="m.state === 'ready' || m.state === 'recovered'">
      <p v-if="m.state === 'recovered'" class="mt-warning">uTerm closed during this recording. What had reached the disk was kept.</p>
      <p v-if="m.stoppedBy" class="mt-warning">Stopped by uTerm: {{ STOPPED[m.stoppedBy] }}</p>
      <MeetingPlayer v-if="m.mode !== 'none'" ref="player" :meeting="m" :events="events" @time="(t) => (at = t)" @playing="(p) => (playing = p)" @speed="(s) => (speed = s)" />
    </template>

    <div class="mt-columns" :class="{ live: !!live }">
      <section class="mt-panel">
        <header class="mt-panel-head">
          <h4>Moments <small v-if="events.length">{{ events.length }}</small></h4>
          <button v-if="!live" type="button" class="mt-btn" @click="addBookmark">+ Bookmark at {{ clock(at) }}</button>
        </header>
        <div class="mt-panel-body">
          <div v-if="!live && (activeClip || shot)" class="mt-stage">
            <video v-if="activeClip" ref="clipEl" :key="activeClip.id" :src="url(activeClip.file!)" muted playsinline preload="auto"></video>
            <button v-else-if="shot" type="button" title="Enlarge" @click="zoomed = shot"><img :src="url(shot.file!)" :alt="shot.title || 'Screenshot'" /></button>
          </div>
          <ul class="mt-events">
            <li v-for="e in events" :key="e.id" :class="e.type">
              <button type="button" class="mt-at" :disabled="!!live" @click="seek(e.atMs)">{{ clock(e.atMs) }}</button>
              <svg class="mt-type" viewBox="0 0 16 16" aria-hidden="true"><path :d="TYPE_ICON[e.type]" /></svg>
              <div class="mt-event-body">
                <textarea v-if="e.type === 'note'" v-stored="e.text" rows="1" aria-label="Note" @change="edit(e, { text: ($event.target as HTMLTextAreaElement).value })"></textarea>
                <template v-else>
                  <input v-stored="e.title" :placeholder="e.type === 'clip' ? `Clip · ${clock((e.endMs ?? e.atMs) - e.atMs)}` : e.type === 'screenshot' ? 'Screenshot' : 'Bookmark'" maxlength="200" aria-label="Title" @change="edit(e, { title: ($event.target as HTMLInputElement).value })" />
                  <small v-if="e.text">{{ e.text }}</small>
                </template>
              </div>
              <button v-if="e.type === 'screenshot'" type="button" class="mt-thumb" aria-label="Open screenshot" @click="zoomed = e"><img :src="url(e.file!)" alt="" loading="lazy" /></button>
              <span class="mt-row-actions">
                <button type="button" class="mt-x" title="Copy a link to this moment" aria-label="Copy link" @click="copyLink(e.atMs)">⧉</button>
                <button type="button" class="mt-x" title="Delete" aria-label="Delete" @click="removeEvent(e)">×</button>
              </span>
            </li>
          </ul>
          <p v-if="!events.length" class="mt-hint">Bookmarks, notes, screenshots and clips show up here.</p>
        </div>
        <form class="mt-note" @submit.prevent="addNote">
          <textarea v-model="note" rows="1" :placeholder="live ? 'Write a note at this moment, Enter saves' : `Write a note at ${clock(at)}, Enter saves`" @keydown.enter.exact.prevent="addNote"></textarea>
        </form>
      </section>

      <section v-if="!live" class="mt-panel">
        <header class="mt-panel-head">
          <nav class="mt-subtabs">
            <button type="button" :class="{ on: tab === 'transcript' }" @click="tab = 'transcript'">Transcript</button>
            <button type="button" :class="{ on: tab === 'links' }" @click="tab = 'links'">Tasks</button>
          </nav>
        </header>

        <template v-if="tab === 'transcript'">
          <div class="mt-tools">
            <input v-if="detail!.segments.length" v-model="query" type="search" class="mt-find" placeholder="Find in transcript" aria-label="Find in transcript" />
            <span v-else class="mt-grow"></span>
            <button type="button" class="mt-btn" title="A Microsoft Teams transcript (.vtt or .docx)" @click="importTranscript">Import</button>
            <FilterMenu v-if="m.mode !== 'none'" :model-value="m.language" :options="LANGUAGES" label="Language" :icon="ICONS.language" @update:model-value="(v: string) => update({ language: v })" />
            <FilterMenu v-if="m.mode !== 'none'" :model-value="model" :options="MODELS" label="Model" :icon="ICONS.model" note="All run on this computer and work better in English." @update:model-value="(v: string) => (model = v as SttModel)" />
            <FilterMenu v-if="detail!.segments.length" model-value="" :options="EXPORTS" label="Export" :icon="ICONS.export" @update:model-value="exportAs" />
            <button v-if="m.transcript === 'running'" type="button" class="mt-btn" @click="cancel">Cancel</button>
            <button v-else-if="detail!.segments.length && m.mode !== 'none'" type="button" class="mt-btn" @click="transcribe">Transcribe again</button>
          </div>
          <div v-if="voices.length" class="mt-voices">
            <span>Voices</span>
            <input v-for="n in voices" :key="n" v-stored="detail!.speakers[n] ?? ''" :placeholder="`Speaker ${n}`" maxlength="80" :aria-label="`Name of speaker ${n}`" @change="nameSpeaker(n, $event)" @keydown.enter="($event.target as HTMLInputElement).blur()" />
          </div>
          <div class="mt-panel-body">
            <div v-if="m.transcript === 'running'" class="mt-progress" role="status">
              <i><b :style="{ width: (progress ?? 0) + '%' }"></b></i>
              <small>{{ progress === null ? 'Loading the model (the first time it is downloaded)…' : `Transcribing on this computer… ${progress}%` }}</small>
            </div>
            <p v-if="m.transcript === 'error'" class="mt-warning">{{ m.transcriptError }}</p>
            <ol class="mt-transcript">
              <li v-for="x in lines" :key="x.id" :data-seg="x.id" :class="[x.track, { now: current === x.id }]">
                <button type="button" class="mt-at" @click="seek(x.startMs)">{{ clock(x.startMs) }}</button>
                <div>
                  <strong>{{ label(x) }}</strong>
                  <textarea v-if="editing === x.id" :value="x.text" rows="3" autofocus @blur="saveSegment(x, ($event.target as HTMLTextAreaElement).value)" @keydown.enter.exact.prevent="($event.target as HTMLTextAreaElement).blur()" @keydown.esc="editing = null"></textarea>
                  <p v-else title="Click to go there, double-click to correct" @click="seek(x.startMs)" @dblclick="editing = x.id">{{ x.text }}</p>
                </div>
                <button v-if="detail?.imported && m.mode !== 'none'" type="button" class="mt-x mt-align" :title="`Put this line at ${clock(at)} and move the others with it (Shift: only from here on)`" aria-label="Align with the audio" @click="alignAt(x, $event)">⇤</button>
              </li>
            </ol>
            <div v-if="!lines.length && m.transcript !== 'running'" class="mt-blank">
              <p>{{ query ? 'Nothing found.' : m.transcript === 'done' ? 'No speech was recognised.' : 'Turn the audio into text. It runs on this computer.' }}</p>
              <button v-if="!query" type="button" class="mt-btn primary big" @click="transcribe">{{ m.transcript === 'none' ? 'Transcribe' : 'Transcribe again' }}</button>
            </div>
          </div>
        </template>

        <div v-else class="mt-panel-body">
          <h5>Related tasks</h5>
          <ul class="mt-suggestions">
            <li v-for="t in linked" :key="t.id"><button type="button" class="mt-link" @click="openTask(t.id)">{{ t.title }}</button><span class="mt-grow"></span><button type="button" class="mt-x" aria-label="Unlink" @click="linkTask(t.id, false)">×</button></li>
          </ul>
          <FilterMenu model-value="" :options="[{ value: '', label: 'Link a task' }, ...linkable.map((t) => ({ value: t.id, label: t.title }))]" label="Task" :icon="TYPE_ICON.note" @update:model-value="(v: string) => { if (v) linkTask(v, true) }" />
        </div>
      </section>
    </div>

    <div v-if="zoomed" class="modal-backdrop" @click.self="zoomed = null; crop = null" @keydown.esc="zoomed = null">
      <div class="modal mt-zoom">
        <div class="mt-image" @pointerdown="down" @pointermove="move" @pointerup="origin = null">
          <img :src="url(zoomed.file!)" :alt="zoomed.title || 'Screenshot'" draggable="false" />
          <i v-if="crop" :style="{ left: crop.x * 100 + '%', top: crop.y * 100 + '%', width: crop.w * 100 + '%', height: crop.h * 100 + '%' }"></i>
        </div>
        <input v-stored="zoomed.title" placeholder="Title" maxlength="200" aria-label="Title" @change="edit(zoomed!, { title: ($event.target as HTMLInputElement).value })" />
        <textarea v-stored="zoomed.text" placeholder="Description" rows="2" aria-label="Description" @change="edit(zoomed!, { text: ($event.target as HTMLTextAreaElement).value })"></textarea>
        <div class="modal-actions">
          <small>Drag over the picture to keep only a region.</small>
          <button v-if="crop && crop.w > 0.02 && crop.h > 0.02" type="button" class="btn primary" @click="saveCrop">Keep region</button>
          <button type="button" class="btn ghost" @click="zoomed = null; crop = null">Close</button>
        </div>
      </div>
    </div>
  </div>
</template>
