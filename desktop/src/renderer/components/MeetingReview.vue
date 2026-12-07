<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { clock, fold, meetingLink, STT_MODELS, TRACK_LABEL, type MeetingDetail, type MeetingEvent, type Segment, type SttModel } from '@shared/meetings'
import { bookmark, clip, discuss, meetings, openMeetingInProject, pauseResume, screenshot, setPrefs, stopMeeting } from '../meetings'
import { changeScreen } from '../meetingCapture'
import { linkOf, renderDoc } from '../mdrender'
import { guard, projects } from '../projects'
import { openTask, tasks } from '../tasks'
import { notify, store } from '../store'
import MeetingMeters from './MeetingMeters.vue'
import MeetingPlayer from './MeetingPlayer.vue'

/** One meeting: during the recording, what is being captured; afterwards, the player with transcript, marks, pictures and analyses. */
const props = defineProps<{ meetingId: string; inProject?: boolean }>()
const detail = ref<MeetingDetail | null>(null)
const at = ref(0)
const playing = ref(false)
const speed = ref(1)
const player = ref<InstanceType<typeof MeetingPlayer> | null>(null)
const clipEl = ref<HTMLVideoElement | null>(null)
const tab = ref<'transcript' | 'analysis' | 'links'>('transcript')
const query = ref('')
const editing = ref<string | null>(null)
const note = ref('')
const zoomed = ref<MeetingEvent | null>(null)
const model = ref<SttModel>(meetings.prefs.model)
const agent = ref<'claude' | 'codex' | 'kiro'>('claude')
const analysis = ref<{ name: string; text: string; saved: string; mode: 'read' | 'edit' } | null>(null)

const live = computed(() => (meetings.status?.meetingId === props.meetingId ? meetings.status : null))
const m = computed(() => detail.value?.meeting ?? null)
const events = computed(() => detail.value?.events ?? [])
const url = (file: string): string => `uterm-meet://${props.meetingId}/${file}`

async function load(): Promise<void> {
  detail.value = (await guard(() => window.echo.meetings.get(props.meetingId) as Promise<MeetingDetail>)) ?? null
  if (analysis.value && !detail.value?.analyses.some((a) => a.name === analysis.value!.name)) analysis.value = null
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
async function exportAs(e: Event): Promise<void> {
  const select = e.target as HTMLSelectElement
  const format = select.value
  select.value = ''
  if (format && await guard(() => window.echo.meetings.exportAs({ id: props.meetingId, format }) as Promise<boolean>)) notify('info', 'Transcript exported.', 3000)
}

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
  if (!confirm(`Delete "${m.value!.title}" with its audio, screenshots, clips and analyses? This cannot be undone.`)) return
  await guard(() => window.echo.meetings.remove(props.meetingId) as Promise<void>)
}

// ---------- analyses, suggestions, tasks
async function openAnalysis(name: string): Promise<void> {
  const text = await guard(() => window.echo.meetings.readAnalysis({ id: props.meetingId, name }) as Promise<string>)
  if (text !== undefined) analysis.value = { name, text, saved: text, mode: 'read' }
}
async function saveAnalysis(): Promise<void> {
  const a = analysis.value
  if (!a || a.text === a.saved) return
  await guard(() => window.echo.meetings.saveAnalysis({ id: props.meetingId, name: a.name, content: a.text }) as Promise<void>)
  a.saved = a.text
}
async function removeAnalysis(): Promise<void> {
  const a = analysis.value
  if (!a || !confirm(`Delete ${a.name}?`)) return
  await guard(() => window.echo.meetings.removeAnalysis({ id: props.meetingId, name: a.name }) as Promise<void>)
}
async function toKnowledge(): Promise<void> {
  const project = projects.list.find((p) => p.id === m.value!.projectId)
  if (!project || !analysis.value) return
  const warning = project.sync ? '\n\nThis project is SYNCED: the document will leave this computer (cloud or shared folder).' : ''
  if (!confirm(`Copy this document into the knowledge base of ${project.name}?${warning}`)) return
  await saveAnalysis()
  const path = await guard(() => window.echo.meetings.toKnowledge({ id: props.meetingId, name: analysis.value!.name }) as Promise<string>)
  if (path) notify('info', `Saved as ${path}.`, 4000)
}
const html = computed(() => (analysis.value ? renderDoc(analysis.value.text, { projectId: m.value?.projectId ?? '', docs: [], dir: '', breaks: false }) : ''))
function clickAnalysis(e: MouseEvent): void {
  const a = (e.target as HTMLElement).closest('a')
  if (!a) return
  e.preventDefault()
  const l = linkOf(a, '')
  if (l?.type === 'web') window.open(l.url)
  else if (l?.type === 'meeting' && l.id === props.meetingId) seek(l.atMs ?? 0)
}
const suggestion = (id: string, accept: boolean): void => { void guard(() => window.echo.meetings.suggestion({ id, accept }) as Promise<unknown>) }
const openSuggestions = computed(() => detail.value?.suggestions.filter((s) => s.state === 'open') ?? [])
const linked = computed(() => tasks.list.filter((t) => detail.value?.taskIds.includes(t.id)))
const linkable = computed(() => tasks.list.filter((t) => t.projectId === (m.value?.projectId ?? null) && !detail.value?.taskIds.includes(t.id) && t.status !== 'done'))
const linkTask = (taskId: string, on: boolean): void => { if (taskId) void guard(() => window.echo.meetings.linkTask({ meetingId: props.meetingId, taskId, on }) as Promise<void>) }
const sessions = computed(() => store.sessions.filter((s) => detail.value?.sessionIds.includes(s.id)))
function openSession(id: string): void { store.selectedId = id; void window.echo.sessions.select(id); if (store.page !== 'projects') store.page = null }
</script>

<template>
  <div v-if="m" class="mt-review">
    <header class="mt-top">
      <input class="mt-title" :value="m.title" maxlength="200" aria-label="Title" @change="update({ title: ($event.target as HTMLInputElement).value || m!.title })" />
      <select :value="m.projectId ?? ''" aria-label="Project" @change="update({ projectId: ($event.target as HTMLSelectElement).value || null })"><option value="">No project</option><option v-for="p in projects.list" :key="p.id" :value="p.id">{{ p.name }}</option></select>
      <select :value="m.folderId ?? ''" aria-label="Folder" @change="update({ folderId: ($event.target as HTMLSelectElement).value || null })"><option value="">No folder</option><option v-for="f in meetings.folders" :key="f.id" :value="f.id">{{ f.name }}</option></select>
      <label class="mt-agents" title="Off, no agent can read anything of this meeting"><input type="checkbox" class="switch" :checked="m.agentsAllowed" @change="update({ agentsAllowed: !m!.agentsAllowed })" /> Agents may read</label>
      <button v-if="m.projectId && !inProject" type="button" class="mt-btn" @click="openMeetingInProject(m.projectId, m.id)">Open in project</button>
      <button type="button" class="mt-btn" @click="reveal">Files</button>
      <button type="button" class="mt-btn danger" :disabled="!!live" @click="remove">Delete</button>
    </header>

    <!-- recording -->
    <div v-if="live" class="mt-live">
      <div class="mt-clock" :class="{ paused: live.state === 'paused' }"><i class="mt-dot" aria-hidden="true"></i>{{ clock(live.elapsedMs) }}</div>
      <MeetingMeters :tracks="live.tracks" />
      <p v-if="live.warning" class="mt-warning" role="alert">{{ live.warning }}</p>
      <div class="mt-actions">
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
      <MeetingPlayer ref="player" :meeting="m" :events="events" @time="(t) => (at = t)" @playing="(p) => (playing = p)" @speed="(s) => (speed = s)" />
      <div class="mt-discuss">
        <select v-model="agent" aria-label="Agent"><option value="claude">Claude Code</option><option value="codex">Codex</option><option value="kiro">Kiro</option></select>
        <button type="button" class="mt-btn primary" @click="discuss(detail!, agent, false)">Discuss</button>
        <button type="button" class="mt-btn" :disabled="m.transcript !== 'done'" :title="m.transcript === 'done' ? 'Summary, decisions, action items' : 'Transcribe first'" @click="discuss(detail!, agent, true)">Review with agent</button>
        <button v-for="s in sessions" :key="s.id" type="button" class="mt-chip link" :title="'Resume ' + s.title" @click="openSession(s.id)">{{ s.title }}</button>
      </div>
    </template>

    <div class="mt-columns" :class="{ live: !!live }">
      <div class="mt-col">
        <div v-if="!live && (activeClip || shot)" class="mt-stage">
          <video v-if="activeClip" ref="clipEl" :key="activeClip.id" :src="url(activeClip.file!)" muted playsinline preload="auto"></video>
          <button v-else-if="shot" type="button" title="Enlarge" @click="zoomed = shot"><img :src="url(shot.file!)" :alt="shot.title || 'Screenshot'" /></button>
        </div>
        <form class="mt-note" @submit.prevent="addNote">
          <textarea v-model="note" rows="2" :placeholder="live ? 'Note at this moment (Enter saves, Markdown)' : `Note at ${clock(at)}`" @keydown.enter.exact.prevent="addNote"></textarea>
          <button v-if="!live" type="button" class="mt-btn" @click="addBookmark">Bookmark {{ clock(at) }}</button>
        </form>
        <ul class="mt-events">
          <li v-for="e in events" :key="e.id" :class="e.type">
            <button type="button" class="mt-at" :disabled="!!live" @click="seek(e.atMs)">{{ clock(e.atMs) }}</button>
            <button v-if="e.type === 'screenshot'" type="button" class="mt-thumb" @click="zoomed = e"><img :src="url(e.file!)" alt="" loading="lazy" /></button>
            <div class="mt-event-body">
              <input :value="e.title" :placeholder="e.type === 'clip' ? `Clip · ${clock((e.endMs ?? e.atMs) - e.atMs)}` : e.type[0]!.toUpperCase() + e.type.slice(1)" maxlength="200" aria-label="Title" @change="edit(e, { title: ($event.target as HTMLInputElement).value })" />
              <textarea v-if="e.type === 'note' || e.text" :value="e.text" rows="2" aria-label="Text" @change="edit(e, { text: ($event.target as HTMLTextAreaElement).value })"></textarea>
            </div>
            <button type="button" class="mt-x" title="Copy a link to this moment" aria-label="Copy link" @click="copyLink(e.atMs)">⧉</button>
            <button type="button" class="mt-x" aria-label="Delete" @click="removeEvent(e)">×</button>
          </li>
        </ul>
        <p v-if="!events.length" class="mt-hint">Bookmarks, notes, screenshots and clips show up here.</p>
      </div>

      <div v-if="!live" class="mt-col wide">
        <nav class="mt-subtabs">
          <button type="button" :class="{ on: tab === 'transcript' }" @click="tab = 'transcript'">Transcript</button>
          <button type="button" :class="{ on: tab === 'analysis' }" @click="tab = 'analysis'">Analyses <small v-if="detail!.analyses.length">{{ detail!.analyses.length }}</small></button>
          <button type="button" :class="{ on: tab === 'links' }" @click="tab = 'links'">Tasks <small v-if="openSuggestions.length" class="mt-badge">{{ openSuggestions.length }}</small></button>
        </nav>

        <template v-if="tab === 'transcript'">
          <div class="mt-tools">
            <input v-model="query" type="search" placeholder="Find in transcript" aria-label="Find in transcript" />
            <select :value="m.language" aria-label="Language" @change="update({ language: ($event.target as HTMLSelectElement).value })"><option value="auto">Detect language</option><option value="pt">Portuguese</option><option value="en">English</option></select>
            <select v-model="model" aria-label="Model" :title="STT_MODELS.find((x) => x.id === model)?.hint"><option v-for="x in STT_MODELS" :key="x.id" :value="x.id">{{ x.label }}</option></select>
            <button v-if="m.transcript === 'running'" type="button" class="mt-btn" @click="cancel">Cancel</button>
            <button v-else type="button" class="mt-btn primary" @click="transcribe">{{ m.transcript === 'none' ? 'Transcribe' : 'Transcribe again' }}</button>
            <select v-if="detail!.segments.length" aria-label="Export" @change="exportAs"><option value="">Export…</option><option value="md">Markdown</option><option value="txt">Text</option><option value="srt">SRT</option></select>
          </div>
          <div v-if="m.transcript === 'running'" class="mt-progress" role="status">
            <i><b :style="{ width: (progress ?? 0) + '%' }"></b></i>
            <small>{{ progress === null ? 'Loading the model (the first time it is downloaded)…' : `Transcribing on this computer… ${progress}%` }}</small>
          </div>
          <p v-if="m.transcript === 'error'" class="mt-warning">{{ m.transcriptError }}</p>
          <ol class="mt-transcript">
            <li v-for="s in lines" :key="s.id" :data-seg="s.id" :class="[s.track, { now: current === s.id }]">
              <button type="button" class="mt-at" @click="seek(s.startMs)">{{ clock(s.startMs) }}</button>
              <strong>{{ TRACK_LABEL[s.track] }}</strong>
              <textarea v-if="editing === s.id" :value="s.text" rows="3" autofocus @blur="saveSegment(s, ($event.target as HTMLTextAreaElement).value)" @keydown.enter.exact.prevent="($event.target as HTMLTextAreaElement).blur()" @keydown.esc="editing = null"></textarea>
              <span v-else title="Click to go there, double-click to correct" @click="seek(s.startMs)" @dblclick="editing = s.id">{{ s.text }}</span>
            </li>
          </ol>
          <p v-if="!lines.length && m.transcript !== 'running'" class="mt-hint">{{ query ? 'Nothing found.' : m.transcript === 'done' ? 'No speech was recognised.' : 'Transcription runs on this computer, after the recording.' }}</p>
        </template>

        <template v-else-if="tab === 'analysis'">
          <div class="mt-tools">
            <button v-for="a in detail!.analyses" :key="a.name" type="button" class="mt-chip link" :class="{ on: analysis?.name === a.name }" @click="openAnalysis(a.name)">{{ a.name.replace(/\.md$/, '') }}</button>
          </div>
          <template v-if="analysis">
            <div class="mt-tools">
              <button type="button" class="mt-btn" @click="analysis.mode === 'edit' ? (saveAnalysis(), (analysis.mode = 'read')) : (analysis.mode = 'edit')">{{ analysis.mode === 'edit' ? 'Save' : 'Edit' }}</button>
              <button v-if="m.projectId" type="button" class="mt-btn" @click="toKnowledge">Save to knowledge base</button>
              <button type="button" class="mt-btn danger" @click="removeAnalysis">Delete</button>
            </div>
            <textarea v-if="analysis.mode === 'edit'" v-model="analysis.text" class="mt-editor" aria-label="Analysis"></textarea>
            <!-- eslint-disable-next-line vue/no-v-html -- markdown-it with raw HTML off: the text can only become Markdown's own tags -->
            <article v-else class="md-preview mt-doc" @click="clickAnalysis" v-html="html"></article>
          </template>
          <p v-else class="mt-hint">{{ detail!.analyses.length ? 'Pick a document.' : 'Ask an agent with “Review with agent”: what it writes shows up here, for you to check and edit.' }}</p>
        </template>

        <template v-else>
          <h4 v-if="openSuggestions.length">Suggested by an agent</h4>
          <ul class="mt-suggestions">
            <li v-for="s in openSuggestions" :key="s.id">
              <div><strong>{{ s.title }}</strong><small v-if="s.description">{{ s.description }}</small></div>
              <button v-if="s.atMs !== null" type="button" class="mt-at" @click="seek(s.atMs)">{{ clock(s.atMs) }}</button>
              <button type="button" class="mt-btn primary" @click="suggestion(s.id, true)">Create task</button>
              <button type="button" class="mt-btn" @click="suggestion(s.id, false)">Dismiss</button>
            </li>
          </ul>
          <h4>Related tasks</h4>
          <ul class="mt-suggestions">
            <li v-for="t in linked" :key="t.id"><button type="button" class="mt-link" @click="openTask(t.id)">{{ t.title }}</button><span class="mt-grow"></span><button type="button" class="mt-x" aria-label="Unlink" @click="linkTask(t.id, false)">×</button></li>
          </ul>
          <select aria-label="Link a task" @change="linkTask(($event.target as HTMLSelectElement).value, true); ($event.target as HTMLSelectElement).value = ''">
            <option value="">Link an existing task…</option><option v-for="t in linkable" :key="t.id" :value="t.id">{{ t.title }}</option>
          </select>
        </template>
      </div>
    </div>

    <div v-if="zoomed" class="modal-backdrop" @click.self="zoomed = null; crop = null" @keydown.esc="zoomed = null">
      <div class="modal mt-zoom">
        <div class="mt-image" @pointerdown="down" @pointermove="move" @pointerup="origin = null">
          <img :src="url(zoomed.file!)" :alt="zoomed.title || 'Screenshot'" draggable="false" />
          <i v-if="crop" :style="{ left: crop.x * 100 + '%', top: crop.y * 100 + '%', width: crop.w * 100 + '%', height: crop.h * 100 + '%' }"></i>
        </div>
        <input :value="zoomed.title" placeholder="Title" maxlength="200" aria-label="Title" @change="edit(zoomed!, { title: ($event.target as HTMLInputElement).value })" />
        <textarea :value="zoomed.text" placeholder="Description" rows="2" aria-label="Description" @change="edit(zoomed!, { text: ($event.target as HTMLTextAreaElement).value })"></textarea>
        <div class="modal-actions">
          <small>Drag over the picture to keep only a region.</small>
          <button v-if="crop && crop.w > 0.02 && crop.h > 0.02" type="button" class="btn primary" @click="saveCrop">Keep region</button>
          <button type="button" class="btn ghost" @click="zoomed = null; crop = null">Close</button>
        </div>
      </div>
    </div>
  </div>
</template>
