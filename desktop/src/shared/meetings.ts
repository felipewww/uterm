import { z } from 'zod'

/** Meetings are local to this computer and never go to the cloud; the ones the person marks are copied through the shared folder. */
export type Track = 'system' | 'mic'
/** `none`: a transcript imported without a recording. */
export type CaptureMode = 'system' | 'mic' | 'both' | 'none'
export type MeetingState = 'recording' | 'paused' | 'ready' | 'recovered'
export type MeetingEventType = 'screenshot' | 'clip' | 'bookmark' | 'note'
export type Language = 'pt' | 'en' | 'auto'
export type SttModel = 'base' | 'small' | 'turbo'
export type TranscriptState = 'none' | 'running' | 'done' | 'cancelled' | 'error'

export const tracksOf = (m: CaptureMode): Track[] => (m === 'both' ? ['system', 'mic'] : m === 'none' ? [] : [m])
export const TRACK_LABEL: Record<Track, string> = { system: 'Others', mic: 'You' }

export const STT_MODELS: Array<{ id: SttModel; repo: string; label: string; hint: string }> = [
  { id: 'base', repo: 'onnx-community/whisper-base', label: 'Fast', hint: 'Whisper base. Comes with the app. Quickest, with the most mistakes.' },
  { id: 'small', repo: 'onnx-community/whisper-small', label: 'Balanced', hint: 'Whisper small. Fewer mistakes, takes longer. Downloaded once.' },
  { id: 'turbo', repo: 'onnx-community/whisper-large-v3-turbo', label: 'Accurate', hint: 'Whisper large v3 turbo. Fewest mistakes, slowest. Large download, once.' }
]

export interface Meeting {
  id: string
  title: string
  folderId: string | null
  projectId: string | null
  state: MeetingState
  mode: CaptureMode
  createdAt: number
  durationMs: number
  language: Language
  transcript: TranscriptState
  transcriptError: string
  dir: string
  /** set when uTerm ended the recording, not the person: nobody answered the alarms, or the disk was full */
  stoppedBy?: 'idle' | 'disk'
}
export interface MeetingFolder { id: string; name: string }
export interface MeetingEvent { id: string; meetingId: string; type: MeetingEventType; atMs: number; endMs: number | null; title: string; text: string; file: string | null }
export interface Segment { id: string; meetingId: string; track: Track; startMs: number; endMs: number; text: string; edited: boolean; /** which voice of the system track, when they were told apart */ speaker?: number | null }

export interface MeetingDetail {
  meeting: Meeting
  events: MeetingEvent[]
  segments: Segment[]
  taskIds: string[]
  /** names the user gave to the voices, by speaker number */
  speakers: Record<string, string>
  /** the lines came from a file made elsewhere, so they can be moved along the audio */
  imported: boolean
  /** the shared folder: not marked, marked but not there yet, or there */
  sync: 'off' | 'waiting' | 'on'
}

export interface AudioDevice { id: string; label: string; kind: 'input' | 'output'; isDefault: boolean }
export interface TrackStatus { track: Track; level: number; /** no data is arriving */ stalled: boolean; /** data arrives but it is silence */ silent: boolean }
export interface RecorderStatus {
  meetingId: string
  title: string
  state: 'recording' | 'paused'
  elapsedMs: number
  tracks: TrackStatus[]
  warning: string
  clipId: string | null
  micMuted: boolean
  /** seconds with nothing heard on any source, in steps of the alarm time; 0 while there is sound */
  idleSeconds: number
}
export interface TranscribeProgress { meetingId: string; done: number; total: number; stage: 'model' | 'text' }

export interface MeetingPrefs {
  model: SttModel
  language: Language
  mode: CaptureMode
  micId: string
  outputId: string
  videoHeight: 720 | 1080
  /** a recording nobody is heard on for this many seconds (20 to 900) asks if it was forgotten; 0 turns it off */
  idleSeconds: number
  /** after this many alarms (2 at least) in a row with nothing heard the recording is stopped; 0 = never */
  idleStopAfter: number
  /** how loud sound must be to count as someone being there: quiet speech counts / normal / only clear sound counts (ignores hiss) */
  idleSensitivity: 'high' | 'normal' | 'low'
  /** the last choice in the new-recording dialog, also used by the shortcut */
  startMuted: boolean
  shortcuts: { record: string; screenshot: string; bookmark: string; clip: string }
  consentSeen: boolean
}
export const DEFAULT_MEETING_PREFS: MeetingPrefs = {
  model: 'base', language: 'auto', mode: 'both', micId: '', outputId: '', videoHeight: 720, idleSeconds: 120, idleStopAfter: 0, idleSensitivity: 'normal', startMuted: false,
  shortcuts: { record: 'CommandOrControl+Alt+R', screenshot: 'CommandOrControl+Alt+S', bookmark: 'CommandOrControl+Alt+B', clip: 'CommandOrControl+Alt+V' },
  consentSeen: false
}
/** why uTerm ended a recording itself, as said to the person */
export const STOPPED_BY = { idle: 'nobody answered the alarms and nothing was heard, so it was stopped and saved.', disk: 'the disk was almost full, so it was stopped and saved.' } as const
export type ShortcutAction = keyof MeetingPrefs['shortcuts']

/** 1:02:03, 02:03 */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}
/** "1:02:03", "23:10", "95" (seconds) → milliseconds */
export function parseClock(t: string): number | null {
  const parts = t.trim().split(':')
  if (!parts.length || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null
  return parts.reduce((a, p) => a * 60 + Number(p), 0) * 1000
}
export const meetingLink = (id: string, atMs?: number): string => `uterm://meeting/${id}${atMs ? `?t=${Math.round(atMs)}` : ''}`
export const fold = (t: string): string => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

const srtTime = (ms: number): string => {
  const t = Math.max(0, Math.round(ms))
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${p(Math.floor(t / 3600000))}:${p(Math.floor(t / 60000) % 60)}:${p(Math.floor(t / 1000) % 60)},${p(t % 1000, 3)}`
}
export function exportTranscript(m: Pick<Meeting, 'id' | 'title' | 'createdAt'>, segments: Segment[], format: 'md' | 'txt' | 'srt', names: Record<string, string> = {}): string {
  const list = [...segments].sort((a, b) => a.startMs - b.startMs)
  if (format === 'srt') return list.map((s, i) => `${i + 1}\n${srtTime(s.startMs)} --> ${srtTime(Math.max(s.endMs, s.startMs + 500))}\n${speakerLabel(s, names)}: ${s.text}\n`).join('\n')
  if (format === 'txt') return list.map((s) => `[${clock(s.startMs)}] ${speakerLabel(s, names)}: ${s.text}`).join('\n') + '\n'
  return [`# ${m.title}`, '', `Recorded ${new Date(m.createdAt).toLocaleString()}. [Open the meeting](${meetingLink(m.id)})`, '',
    ...list.map((s) => `- [${clock(s.startMs)}](${meetingLink(m.id, s.startMs)}) **${speakerLabel(s, names)}:** ${s.text}`), ''].join('\n')
}

export const speakerLabel = (s: Pick<Segment, 'track' | 'speaker'>, names: Record<string, string> = {}): string =>
  s.track === 'system' && s.speaker ? names[s.speaker] || `Speaker ${s.speaker}` : TRACK_LABEL[s.track]

/** Without headphones the microphone hears the speakers: drops what the microphone merely repeats. */
export function dropEcho<T extends { track: Track; startMs: number; endMs: number; text: string }>(segments: T[]): T[] {
  const words = (t: string) => fold(t).split(/[^a-z0-9]+/).filter((w) => w.length > 2)
  const system = segments.filter((s) => s.track === 'system')
  return segments.filter((s) => {
    if (s.track !== 'mic') return true
    const mine = words(s.text)
    if (mine.length < 4) return true
    const near = new Set(system.filter((o) => o.startMs < s.endMs + 3000 && o.endMs > s.startMs - 3000).flatMap((o) => words(o.text)))
    return mine.filter((w) => near.has(w)).length / mine.length < 0.75
  })
}

const Id = z.string().uuid()
const Title = z.string().max(200)
const Text = z.string().max(20000)
const Ms = z.number().int().min(0).max(172_800_000)
const Mode = z.enum(['system', 'mic', 'both'])
const Lang = z.enum(['pt', 'en', 'auto'])
const Device = z.string().max(300)
const Bytes = z.instanceof(Uint8Array)
export const meetingSchemas = {
  speaker: z.object({ id: z.string().uuid(), speaker: z.number().int().min(1).max(999), name: z.string().max(80) }),
  importTranscript: z.object({ id: z.string().uuid().nullable() }),
  alignAt: z.object({ segmentId: z.string().uuid(), atMs: z.number().int().min(0), onlyAfter: z.boolean() }),
  setSync: z.object({ id: z.string().uuid(), on: z.boolean() }),
  id: z.object({ id: Id }),
  start: z.object({ title: Title, projectId: Id.nullable(), folderId: Id.nullable(), mode: Mode, micId: Device, outputId: Device, language: Lang, micMuted: z.boolean().optional() }),
  test: z.object({ mode: Mode, micId: Device, outputId: Device }),
  update: z.object({ id: Id, title: Title.min(1).optional(), folderId: Id.nullable().optional(), projectId: Id.nullable().optional(), language: Lang.optional() }),
  folder: z.object({ id: Id.optional(), name: z.string().min(1).max(120) }),
  search: z.object({ query: z.string().max(200) }),
  addEvent: z.object({ meetingId: Id, type: z.enum(['bookmark', 'note']), atMs: Ms.optional(), title: Title.default(''), text: Text.default('') }),
  shot: z.object({ meetingId: Id, atMs: Ms.optional(), data: Bytes }),
  editEvent: z.object({ id: Id, title: Title.optional(), text: Text.optional() }),
  segment: z.object({ id: Id, text: Text }),
  transcribe: z.object({ id: Id, model: z.enum(['base', 'small', 'turbo']), language: Lang }),
  exportAs: z.object({ id: Id, format: z.enum(['md', 'txt', 'srt']) }),
  taskLink: z.object({ meetingId: Id, taskId: Id, on: z.boolean() }),
  pcm: z.object({ track: z.enum(['system', 'mic']), data: Bytes }),
  stillHere: z.object({ forGood: z.boolean().optional() }),
  clipStart: z.object({ meetingId: Id }),
  clipChunk: z.object({ id: Id, data: Bytes }),
  prefs: z.object({
    model: z.enum(['base', 'small', 'turbo']), language: Lang, mode: Mode, micId: Device, outputId: Device, videoHeight: z.union([z.literal(720), z.literal(1080)]), startMuted: z.boolean(), idleSeconds: z.number().int().max(900).refine((n) => n === 0 || n >= 20), idleStopAfter: z.number().int().max(50).refine((n) => n === 0 || n >= 2), idleSensitivity: z.enum(['high', 'normal', 'low']),
    shortcuts: z.object({ record: Device, screenshot: Device, bookmark: Device, clip: Device }), consentSeen: z.boolean()
  }).partial()
}
