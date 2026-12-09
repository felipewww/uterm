import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  DEFAULT_MEETING_PREFS, dropEcho, exportTranscript, tracksOf, type CaptureMode, type Language, type Meeting, type MeetingDetail, type MeetingEvent,
  type MeetingFolder, type MeetingPrefs, type RecorderStatus, type Segment, type TrackStatus, type Track
} from '@shared/meetings'
import type { LocalDb } from '../db/sqliteStore'
import { MeetingStore } from './store'
import { speakerOf, type Turn } from './speakers'
import type { ImportedLine } from './importTranscript'
import { ACTIVITY_RMS, Recorder, type RecorderDeps } from './recorder'
import { oggDurationMs } from './ogg'

export interface MeetingDeps extends RecorderDeps {
  db: LocalDb
  /** where recordings go unless the user chose another folder */
  defaultDir: string
  changed: (id: string | null) => void
  status: (s: RecorderStatus | null) => void
  /** keeps the computer awake while recording */
  awake?: (on: boolean) => void
  /** a line for the user outside the recording bar, e.g. why it stopped */
  notice?: (text: string) => void
  /** a notification of the operating system: a forgotten recording, or one stopped for it */
  alert?: (title: string, body: string, action?: { text: string; run: () => void }) => void
}

const dayTitle = (d: Date): string => `Meeting ${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`

export class MeetingService {
  readonly store: MeetingStore
  private rec: Recorder | null = null
  private current: Meeting | null = null
  private timer: NodeJS.Timeout | null = null
  private warning = ''
  private idleSeconds = 0
  private idleStopAfter = 0
  private tracks: TrackStatus[] = []
  private clips = new Map<string, MeetingEvent>()
  private testing: Recorder | null = null

  constructor(private d: MeetingDeps) { this.store = new MeetingStore(d.db); this.recover() }

  /** A meeting still "recording" at start-up means the app died: keep what reached the disk. */
  private recover(): void {
    for (const m of this.store.list()) {
      if (m.transcript === 'running') this.store.save({ ...m, transcript: 'cancelled' })
      if (m.state !== 'recording' && m.state !== 'paused') continue
      let ms = 0
      for (const t of tracksOf(m.mode)) { const f = join(m.dir, `${t}.opus`); if (existsSync(f)) ms = Math.max(ms, oggDurationMs(f)) }
      const next: Meeting = { ...this.store.get(m.id)!, state: 'recovered', durationMs: ms }
      this.store.save(next)
      for (const e of this.store.events(m.id)) if (e.type === 'clip' && e.endMs === null) this.store.saveEvent({ ...e, endMs: Math.max(e.atMs, ms) })
      this.writeMetadata(next)
    }
  }

  // ---------- settings and storage
  prefs(): MeetingPrefs {
    const saved = JSON.parse(this.store.getState('prefs') ?? '{}') as Partial<MeetingPrefs>
    return { ...DEFAULT_MEETING_PREFS, ...saved, shortcuts: { ...DEFAULT_MEETING_PREFS.shortcuts, ...saved.shortcuts } }
  }
  setPrefs(p: Partial<MeetingPrefs>): MeetingPrefs {
    const next = { ...this.prefs(), ...p }
    this.store.setState('prefs', JSON.stringify(next))
    if (this.rec) { this.rec.idleAfterMs = next.idleSeconds * 1000; this.idleStopAfter = next.idleStopAfter; this.rec.activeRms = ACTIVITY_RMS[next.idleSensitivity] } // also for the recording in progress
    return next
  }
  root(): string { return this.store.getState('dir') || this.d.defaultDir }
  setRoot(dir: string): void { this.store.setState('dir', dir) }
  storage(): { dir: string; bytes: number; byMeeting: Record<string, number> } {
    const size = (dir: string): number => {
      if (!existsSync(dir)) return 0
      return readdirSync(dir, { withFileTypes: true }).reduce((a, e) => a + (e.isDirectory() ? size(join(dir, e.name)) : e.isFile() ? statSync(join(dir, e.name)).size : 0), 0)
    }
    const byMeeting: Record<string, number> = {}
    let bytes = 0
    for (const m of this.store.list()) { byMeeting[m.id] = size(m.dir); bytes += byMeeting[m.id]! }
    return { dir: this.root(), bytes, byMeeting }
  }

  // ---------- reading
  private need(id: string): Meeting { const m = this.store.get(id); if (!m) throw new Error('That meeting no longer exists.'); return m }
  private syncState(id: string): MeetingDetail['sync'] {
    const v = this.store.getState(`sync:${id}`)
    return !v ? 'off' : (JSON.parse(v) as { digest: string | null }).digest === null ? 'waiting' : 'on'
  }
  touched(id: string): void { this.d.changed(id) }
  detail(id: string): MeetingDetail {
    const meeting = this.need(id)
    return { meeting, events: this.store.events(id), segments: this.store.segments(id), taskIds: this.store.taskIds(id), sync: this.syncState(id), speakers: this.store.speakers(id), imported: !!this.store.getState(`import:${id}`) }
  }
  peaks(id: string): Partial<Record<Track, Uint8Array>> {
    const m = this.need(id)
    const out: Partial<Record<Track, Uint8Array>> = {}
    for (const t of tracksOf(m.mode)) { const f = join(m.dir, `${t}.peaks`); if (existsSync(f)) out[t] = new Uint8Array(readFileSync(f)) }
    return out
  }

  // ---------- recording
  status(): RecorderStatus | null {
    if (!this.rec || !this.current) return null
    return { meetingId: this.current.id, title: this.current.title, state: this.rec.paused ? 'paused' : 'recording', elapsedMs: this.rec.elapsedMs(), tracks: this.tracks, warning: this.warning, clipId: [...this.clips.keys()][0] ?? null, micMuted: this.rec.micMuted, idleSeconds: this.idleSeconds }
  }
  recording(): boolean { return !!this.rec }

  start(i: { title: string; projectId: string | null; folderId: string | null; mode: CaptureMode; micId: string; outputId: string; language: Language; micMuted?: boolean }): Meeting {
    if (this.rec) throw new Error('A recording is already running.')
    this.stopTest()
    const id = randomUUID()
    const dir = join(this.root(), id)
    mkdirSync(join(dir, 'screenshots'), { recursive: true, mode: 0o700 })
    mkdirSync(join(dir, 'clips'), { recursive: true, mode: 0o700 })
    const m: Meeting = {
      id, title: i.title.trim() || dayTitle(new Date()), folderId: i.folderId, projectId: i.projectId, state: 'recording', mode: i.mode, createdAt: Date.now(), durationMs: 0,
      language: i.language, transcript: 'none', transcriptError: '', dir
    }
    this.store.save(m)
    this.writeMetadata(m)
    this.rec = new Recorder(dir, tracksOf(i.mode).map((track) => ({ track, device: track === 'mic' ? i.micId : i.outputId })), this.d)
    this.rec.micMuted = !!i.micMuted // before any sound arrives
    this.rec.idleAfterMs = this.prefs().idleSeconds * 1000
    this.idleStopAfter = this.prefs().idleStopAfter
    this.rec.activeRms = ACTIVITY_RMS[this.prefs().idleSensitivity]
    this.current = m
    this.warning = ''
    this.idleSeconds = 0
    this.timer = setInterval(() => this.tick(), 200)
    this.d.awake?.(true)
    this.d.changed(id)
    return m
  }

  private tick(): void {
    if (!this.rec || !this.current) return
    const r = this.rec.tick()
    this.tracks = r.tracks
    this.warning = r.warning
    const newAlarm = r.idleSeconds > this.idleSeconds
    this.idleSeconds = r.idleSeconds
    const ms = this.rec.elapsedMs()
    // saved now and then, so a recovered meeting is about right even before its files are read
    if (ms - this.current.durationMs > 10_000) { this.current = { ...this.need(this.current.id), durationMs: ms }; this.store.save(this.current) }
    // alarms in a row, nobody heard in between: it was forgotten. The last alarm gets a whole stretch to be answered before it stops.
    const alarms = this.rec.idleAfterMs > 0 ? Math.round((r.idleSeconds * 1000) / this.rec.idleAfterMs) : 0
    if (this.idleStopAfter > 0 && alarms > this.idleStopAfter) {
      const title = this.current.title
      this.stop('idle')
      const text = `${this.idleStopAfter} alarms in a row went unanswered and nothing was heard, so it was stopped and saved.`
      this.d.notice?.(`${title}: ${text}`)
      this.d.alert?.('uTerm stopped the recording', `${title}. ${text}`)
      return
    }
    if (newAlarm) this.d.alert?.('uTerm is still recording', r.warning, { text: "I'm here", run: () => this.stillHere() })
    if (r.mustStop) this.stop('disk')
    else this.d.status(this.status())
  }

  /** "I am here" to the forgotten-recording alarm. With `forGood`, it is not asked again in this recording. */
  stillHere(forGood = false): void {
    if (!this.rec) return
    this.rec.acknowledge(forGood)
    this.idleSeconds = 0
    this.warning = ''
    this.d.status(this.status())
  }

  pause(): void { if (!this.rec || !this.current) return; this.rec.pause(); this.setState('paused'); this.d.status(this.status()) }
  resume(): void { if (!this.rec || !this.current) return; this.rec.resume(); this.setState('recording'); this.d.status(this.status()) }
  toggleMic(): void { if (!this.rec) return; this.rec.micMuted = !this.rec.micMuted; this.d.status(this.status()) }
  private setState(state: Meeting['state']): void {
    this.current = { ...this.need(this.current!.id), state, durationMs: this.rec!.elapsedMs() }
    this.store.save(this.current)
    this.d.changed(this.current.id)
  }

  stop(by?: 'idle' | 'disk'): Meeting | null {
    if (!this.rec || !this.current) return null
    for (const id of [...this.clips.keys()]) this.clipEnd(id)
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    const durationMs = this.rec.stop()
    const m: Meeting = { ...this.need(this.current.id), state: 'ready', durationMs, ...(by ? { stoppedBy: by } : {}) }
    this.store.save(m)
    this.writeMetadata(m)
    this.rec = null
    this.current = null
    this.d.awake?.(false)
    this.d.status(null)
    this.d.changed(m.id)
    return m
  }

  /** Listens to the chosen sources without keeping anything, to see that there is sound before it matters. */
  startTest(i: { mode: CaptureMode; micId: string; outputId: string }, onLevels: (t: TrackStatus[]) => void): void {
    if (this.rec) return
    this.stopTest()
    const dir = join(this.root(), '.test')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.testing = new Recorder(dir, tracksOf(i.mode).map((track) => ({ track, device: track === 'mic' ? i.micId : i.outputId })), this.d)
    this.testing.pause() // levels are measured, nothing is written
    const test = this.testing
    const timer = setInterval(() => { if (this.testing !== test) return clearInterval(timer); onLevels(test.tick().tracks) }, 150)
    setTimeout(() => { if (this.testing === test) this.stopTest() }, 120_000).unref?.()
  }
  stopTest(): void {
    if (!this.testing) return
    const dir = this.testing.dir
    this.testing.stop()
    this.testing = null
    rmSync(dir, { recursive: true, force: true })
  }

  private writeMetadata(m: Meeting): void {
    const { dir, ...rest } = m
    const tmp = join(dir, 'metadata.json.tmp')
    if (!existsSync(dir)) return
    writeFileSync(tmp, JSON.stringify(rest, null, 2), { mode: 0o600 })
    renameSync(tmp, join(dir, 'metadata.json'))
  }

  // ---------- organising
  update(i: { id: string; title?: string; folderId?: string | null; projectId?: string | null; language?: Language }): Meeting {
    const m = this.need(i.id)
    const next: Meeting = { ...m, title: i.title?.trim() || m.title, folderId: i.folderId === undefined ? m.folderId : i.folderId, projectId: i.projectId === undefined ? m.projectId : i.projectId, language: i.language ?? m.language }
    this.store.save(next)
    if (this.current?.id === next.id) this.current = next
    this.writeMetadata(next)
    this.d.changed(next.id)
    return next
  }
  remove(id: string): void {
    const m = this.need(id)
    if (this.current?.id === id) throw new Error('Stop the recording first.')
    // only a folder named after the meeting is ever deleted
    if (basename(m.dir) === m.id) rmSync(m.dir, { recursive: true, force: true })
    // a synced meeting is removed from the shared folder too, now or when it can be reached
    if (this.store.getState(`sync:${id}`)) { this.store.setState(`sync:${id}`, ''); this.store.setState(`drop:${id}`, '1') }
    this.store.remove(id)
    this.d.changed(null)
  }
  saveFolder(i: { id?: string; name: string }): MeetingFolder { const f = { id: i.id ?? randomUUID(), name: i.name.trim() }; this.store.saveFolder(f); this.d.changed(null); return f }
  removeFolder(id: string): void { this.store.removeFolder(id); this.d.changed(null) }
  detachProject(projectId: string): void { this.store.detachProject(projectId); this.d.changed(null) }

  // ---------- marks, notes, screenshots
  private positionOf(meetingId: string, atMs?: number): number {
    if (atMs !== undefined) return atMs
    return this.current?.id === meetingId && this.rec ? this.rec.elapsedMs() : 0
  }
  addEvent(i: { meetingId: string; type: 'bookmark' | 'note'; atMs?: number; title?: string; text?: string }): MeetingEvent {
    this.need(i.meetingId)
    const e: MeetingEvent = { id: randomUUID(), meetingId: i.meetingId, type: i.type, atMs: this.positionOf(i.meetingId, i.atMs), endMs: null, title: i.title ?? '', text: i.text ?? '', file: null }
    this.store.saveEvent(e)
    this.d.changed(i.meetingId)
    return e
  }
  addScreenshot(i: { meetingId: string; atMs?: number; data: Uint8Array }): MeetingEvent {
    const m = this.need(i.meetingId)
    const png = i.data[0] === 0x89 && i.data[1] === 0x50
    const jpg = i.data[0] === 0xff && i.data[1] === 0xd8
    if (!png && !jpg) throw new Error('That is not an image.')
    const id = randomUUID()
    const atMs = this.positionOf(i.meetingId, i.atMs)
    const file = `screenshots/${id}.${png ? 'png' : 'jpg'}`
    mkdirSync(join(m.dir, 'screenshots'), { recursive: true })
    writeFileSync(join(m.dir, file), i.data, { mode: 0o600 })
    const e: MeetingEvent = { id, meetingId: m.id, type: 'screenshot', atMs, endMs: null, title: '', text: '', file }
    this.store.saveEvent(e)
    this.d.changed(m.id)
    return e
  }
  editEvent(i: { id: string; title?: string; text?: string }): void {
    const e = this.store.event(i.id)
    if (!e) return
    this.store.saveEvent({ ...e, title: i.title ?? e.title, text: i.text ?? e.text })
    this.d.changed(e.meetingId)
  }
  removeEvent(id: string): void {
    const e = this.store.event(id)
    if (!e) return
    const m = this.need(e.meetingId)
    if (e.file) rmSync(join(m.dir, e.file), { force: true })
    if (e.type === 'clip') rmSync(join(m.dir, 'clips', e.id), { recursive: true, force: true })
    this.store.removeEvent(id)
    this.d.changed(e.meetingId)
  }

  // ---------- video clips (the window encodes; here they are only written down as they arrive)
  clipStart(meetingId: string): MeetingEvent {
    if (this.current?.id !== meetingId || !this.rec) throw new Error('Clips can only be recorded during the meeting.')
    if (this.clips.size) throw new Error('A clip is already recording.')
    const id = randomUUID()
    const e: MeetingEvent = { id, meetingId, type: 'clip', atMs: this.rec.elapsedMs(), endMs: null, title: '', text: '', file: `clips/${id}.webm` }
    mkdirSync(join(this.current.dir, 'clips', id), { recursive: true })
    writeFileSync(join(this.current.dir, e.file!), new Uint8Array(0), { mode: 0o600 })
    this.store.saveEvent(e)
    this.clips.set(id, e)
    this.d.changed(meetingId)
    return e
  }
  clipChunk(id: string, data: Uint8Array): void {
    const e = this.clips.get(id) ?? this.store.event(id)
    if (!e?.file || e.type !== 'clip') return
    const m = this.need(e.meetingId)
    if (existsSync(join(m.dir, e.file))) appendFileSync(join(m.dir, e.file), data)
  }
  clipEnd(id: string): void {
    const e = this.clips.get(id)
    if (!e) return
    this.clips.delete(id)
    const saved = this.store.event(id) ?? e
    this.store.saveEvent({ ...saved, endMs: Math.max(e.atMs, this.rec?.elapsedMs() ?? e.atMs) })
    this.d.changed(e.meetingId)
  }

  // ---------- transcript
  setTranscript(id: string, state: Meeting['transcript'], error = ''): void {
    const m = this.store.get(id)
    if (!m) return
    this.store.save({ ...m, transcript: state, transcriptError: error })
    if (state !== 'running') this.writeTranscript(id)
    this.d.changed(id)
  }
  addSegment(s: Omit<Segment, 'id' | 'edited'>): void { this.store.saveSegment({ ...s, id: randomUUID(), edited: false }); this.d.changed(s.meetingId) }
  /** Gives each line of the system track the voice heard the most in it. */
  setVoices(meetingId: string, turns: Turn[]): void {
    for (const s of this.store.segments(meetingId)) if (s.track === 'system') this.store.saveSegment({ ...s, speaker: speakerOf(turns, s.startMs, s.endMs) })
    this.writeTranscript(meetingId)
    this.d.changed(meetingId)
  }
  /** An empty name goes back to "Speaker N". */
  nameSpeaker(i: { id: string; speaker: number; name: string }): void {
    this.need(i.id)
    const names = this.store.speakers(i.id)
    if (i.name.trim()) names[i.speaker] = i.name.trim()
    else delete names[i.speaker]
    this.store.setSpeakers(i.id, names)
    this.writeTranscript(i.id)
    this.d.changed(i.id)
  }
  /** Replaces the transcript with one made elsewhere; without a meeting, makes one that has no recording. */
  importLines(id: string | null, title: string, lines: ImportedLine[]): Meeting {
    let m = id ? this.need(id) : null
    if (m && (this.current?.id === m.id || m.transcript === 'running')) throw new Error('Wait until the recording and the transcription are done.')
    const end = Math.max(...lines.map((l) => l.endMs))
    if (!m) {
      const newId = randomUUID()
      m = { id: newId, title: title.slice(0, 200) || dayTitle(new Date()), folderId: null, projectId: null, state: 'ready', mode: 'none', createdAt: Date.now(), durationMs: end, language: 'auto', transcript: 'done', transcriptError: '', dir: join(this.root(), newId) }
      mkdirSync(m.dir, { recursive: true, mode: 0o700 })
    }
    const next: Meeting = { ...m, transcript: 'done', transcriptError: '' }
    this.store.save(next)
    this.writeMetadata(next)
    this.store.clearSegments(next.id)
    const names = [...new Set(lines.map((l) => l.name).filter(Boolean))].slice(0, 999)
    this.store.setSpeakers(next.id, Object.fromEntries(names.map((n, i) => [String(i + 1), n])))
    const original: Record<string, [number, number]> = {}
    for (const l of lines) {
      const segmentId = randomUUID()
      original[segmentId] = [l.startMs, l.endMs]
      this.store.saveSegment({ id: segmentId, meetingId: next.id, track: 'system', startMs: l.startMs, endMs: l.endMs, text: l.text, edited: false, speaker: names.indexOf(l.name) + 1 || null })
    }
    // their own times, so aligning can be redone without piling up errors
    this.store.setState(`import:${next.id}`, JSON.stringify(original))
    this.writeTranscript(next.id)
    this.d.changed(next.id)
    return next
  }
  imported(meetingId: string): ImportedLine[] {
    const original = JSON.parse(this.store.getState(`import:${meetingId}`) || '{}') as Record<string, [number, number]>
    return this.store.segments(meetingId).map((s) => ({ name: '', text: s.text, startMs: original[s.id]?.[0] ?? s.startMs, endMs: original[s.id]?.[1] ?? s.endMs }))
  }
  /** Moves imported lines so that theirs + offset = ours. `from` limits it to the lines at and after that one (a pause in the middle). */
  shift(meetingId: string, offsetMs: number, from?: string): void {
    const original = JSON.parse(this.store.getState(`import:${meetingId}`) || '{}') as Record<string, [number, number]>
    const all = this.store.segments(meetingId)
    const theirs = (s: Segment): [number, number] => original[s.id] ?? [s.startMs, s.endMs]
    const first = from ? all.find((s) => s.id === from) : null
    for (const s of all) {
      const [start, end] = theirs(s)
      if (first && start < theirs(first)[0]) continue
      this.store.saveSegment({ ...s, startMs: Math.max(0, start + offsetMs), endMs: Math.max(0, end + offsetMs) })
    }
    this.writeTranscript(meetingId)
    this.d.changed(meetingId)
  }
  /** "This line is at this moment of the recording." */
  alignAt(i: { segmentId: string; atMs: number; onlyAfter: boolean }): void {
    const s = this.store.segment(i.segmentId)
    if (!s) return
    const original = JSON.parse(this.store.getState(`import:${s.meetingId}`) || '{}') as Record<string, [number, number]>
    this.shift(s.meetingId, i.atMs - (original[s.id]?.[0] ?? s.startMs), i.onlyAfter ? s.id : undefined)
  }
  /** Once both tracks are done: removes what the microphone only repeated from the speakers. */
  cleanEcho(meetingId: string): void {
    const all = this.store.segments(meetingId)
    const keep = new Set(dropEcho(all).map((s) => s.id))
    for (const s of all) if (!keep.has(s.id)) this.store.removeSegment(s.id)
  }
  editSegment(id: string, text: string): void {
    const s = this.store.segment(id)
    if (!s) return
    if (text.trim()) this.store.saveSegment({ ...s, text: text.trim(), edited: true })
    else this.store.removeSegment(id)
    this.writeTranscript(s.meetingId)
    this.d.changed(s.meetingId)
  }
  private writeTranscript(id: string): void {
    const m = this.store.get(id)
    if (!m || !existsSync(m.dir)) return
    writeFileSync(join(m.dir, 'transcript.json'), JSON.stringify(this.store.segments(id).map(({ track, startMs, endMs, text }) => ({ track, startMs, endMs, text })), null, 1), { mode: 0o600 })
  }
  exportText(id: string, format: 'md' | 'txt' | 'srt'): string { return exportTranscript(this.need(id), this.store.segments(id), format, this.store.speakers(id)) }

  // ---------- tasks
  linkTask(meetingId: string, taskId: string, on: boolean): void { this.store.linkTask(meetingId, taskId, on); this.d.changed(meetingId) }
}
