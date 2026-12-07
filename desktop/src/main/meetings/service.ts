import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
  DEFAULT_MEETING_PREFS, dropEcho, exportTranscript, tracksOf, type Analysis, type CaptureMode, type Language, type Meeting, type MeetingDetail, type MeetingEvent,
  type MeetingFolder, type MeetingPrefs, type RecorderStatus, type Segment, type Suggestion, type TrackStatus, type Track
} from '@shared/meetings'
import type { LocalDb } from '../db/sqliteStore'
import { MeetingStore } from './store'
import { Recorder, type RecorderDeps } from './recorder'
import { oggDurationMs } from './ogg'

export interface MeetingDeps extends RecorderDeps {
  db: LocalDb
  /** where recordings go unless the user chose another folder */
  defaultDir: string
  changed: (id: string | null) => void
  status: (s: RecorderStatus | null) => void
  /** keeps the computer awake while recording */
  awake?: (on: boolean) => void
}

const dayTitle = (d: Date): string => `Meeting ${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`

export class MeetingService {
  readonly store: MeetingStore
  private rec: Recorder | null = null
  private current: Meeting | null = null
  private timer: NodeJS.Timeout | null = null
  private warning = ''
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
  setPrefs(p: Partial<MeetingPrefs>): MeetingPrefs { const next = { ...this.prefs(), ...p }; this.store.setState('prefs', JSON.stringify(next)); return next }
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
  detail(id: string): MeetingDetail {
    const meeting = this.need(id)
    return { meeting, events: this.store.events(id), segments: this.store.segments(id), suggestions: this.store.suggestions(id), analyses: this.analyses(id), taskIds: this.store.taskIds(id), sessionIds: this.store.sessionIds(id) }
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
    return { meetingId: this.current.id, title: this.current.title, state: this.rec.paused ? 'paused' : 'recording', elapsedMs: this.rec.elapsedMs(), tracks: this.tracks, warning: this.warning, clipId: [...this.clips.keys()][0] ?? null }
  }
  recording(): boolean { return !!this.rec }

  start(i: { title: string; projectId: string | null; folderId: string | null; mode: CaptureMode; micId: string; outputId: string; language: Language }): Meeting {
    if (this.rec) throw new Error('A recording is already running.')
    this.stopTest()
    const id = randomUUID()
    const dir = join(this.root(), id)
    mkdirSync(join(dir, 'screenshots'), { recursive: true, mode: 0o700 })
    mkdirSync(join(dir, 'clips'), { recursive: true, mode: 0o700 })
    const m: Meeting = {
      id, title: i.title.trim() || dayTitle(new Date()), folderId: i.folderId, projectId: i.projectId, state: 'recording', mode: i.mode, createdAt: Date.now(), durationMs: 0,
      language: i.language, agentsAllowed: false, transcript: 'none', transcriptError: '', dir
    }
    this.store.save(m)
    this.writeMetadata(m)
    this.rec = new Recorder(dir, tracksOf(i.mode).map((track) => ({ track, device: track === 'mic' ? i.micId : i.outputId })), this.d)
    this.current = m
    this.warning = ''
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
    const ms = this.rec.elapsedMs()
    // saved now and then, so a recovered meeting is about right even before its files are read
    if (ms - this.current.durationMs > 10_000) { this.current = { ...this.need(this.current.id), durationMs: ms }; this.store.save(this.current) }
    if (r.mustStop) this.stop()
    else this.d.status(this.status())
  }

  pause(): void { if (!this.rec || !this.current) return; this.rec.pause(); this.setState('paused'); this.d.status(this.status()) }
  resume(): void { if (!this.rec || !this.current) return; this.rec.resume(); this.setState('recording'); this.d.status(this.status()) }
  private setState(state: Meeting['state']): void {
    this.current = { ...this.need(this.current!.id), state, durationMs: this.rec!.elapsedMs() }
    this.store.save(this.current)
    this.d.changed(this.current.id)
  }

  stop(): Meeting | null {
    if (!this.rec || !this.current) return null
    for (const id of [...this.clips.keys()]) this.clipEnd(id)
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    const durationMs = this.rec.stop()
    const m: Meeting = { ...this.need(this.current.id), state: 'ready', durationMs }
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
  update(i: { id: string; title?: string; folderId?: string | null; projectId?: string | null; language?: Language; agentsAllowed?: boolean }): Meeting {
    const m = this.need(i.id)
    const next: Meeting = { ...m, title: i.title?.trim() || m.title, folderId: i.folderId === undefined ? m.folderId : i.folderId, projectId: i.projectId === undefined ? m.projectId : i.projectId, language: i.language ?? m.language, agentsAllowed: i.agentsAllowed ?? m.agentsAllowed }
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
  /** A still of the clip, so agents that cannot watch video can still see it. */
  clipFrame(i: { id: string; atMs: number; data: Uint8Array }): void {
    const e = this.store.event(i.id)
    if (!e || e.type !== 'clip' || !(i.data[0] === 0xff && i.data[1] === 0xd8)) return
    const dir = join(this.need(e.meetingId).dir, 'clips', e.id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${i.atMs}.jpg`), i.data, { mode: 0o600 })
  }
  clipEnd(id: string): void {
    const e = this.clips.get(id)
    if (!e) return
    this.clips.delete(id)
    const saved = this.store.event(id) ?? e
    this.store.saveEvent({ ...saved, endMs: Math.max(e.atMs, this.rec?.elapsedMs() ?? e.atMs) })
    this.d.changed(e.meetingId)
  }

  /** The picture on screen at a moment: a screenshot taken then, or a still of a clip that was running. */
  imageAt(meetingId: string, at: { atMs?: number; eventId?: string }): { data: Buffer; mime: string; atMs: number } | null {
    const m = this.need(meetingId)
    const events = this.store.events(meetingId)
    const read = (file: string, atMs: number) => ({ data: readFileSync(join(m.dir, file)), mime: file.endsWith('.png') ? 'image/png' : 'image/jpeg', atMs })
    const frameOf = (clip: MeetingEvent, t: number) => {
      const dir = join(m.dir, 'clips', clip.id)
      const frames = existsSync(dir) ? readdirSync(dir).map((f) => Number(f.replace('.jpg', ''))).filter((n) => !Number.isNaN(n)).sort((a, b) => a - b) : []
      const best = [...frames].reverse().find((n) => n <= t) ?? frames[0]
      return best === undefined ? null : read(`clips/${clip.id}/${best}.jpg`, best)
    }
    if (at.eventId) {
      const e = events.find((x) => x.id === at.eventId)
      if (e?.type === 'screenshot' && e.file) return read(e.file, e.atMs)
      return e?.type === 'clip' ? frameOf(e, at.atMs ?? e.atMs) : null
    }
    const t = at.atMs ?? 0
    const clip = events.find((e) => e.type === 'clip' && e.atMs <= t && (e.endMs ?? e.atMs) >= t)
    if (clip) { const f = frameOf(clip, t); if (f) return f }
    const shots = events.filter((e) => e.type === 'screenshot')
    const shot = [...shots].reverse().find((e) => e.atMs <= t + 2000)
    return shot?.file ? read(shot.file, shot.atMs) : null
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
  exportText(id: string, format: 'md' | 'txt' | 'srt'): string { return exportTranscript(this.need(id), this.store.segments(id), format) }

  // ---------- analyses (Markdown beside the recording) and suggested tasks
  private analysisFile(id: string, name: string): string {
    if (basename(name) !== name || !name.endsWith('.md') || name.startsWith('.')) throw new Error('That is not a document name.')
    return join(this.need(id).dir, 'analyses', name)
  }
  analyses(id: string): Analysis[] {
    const dir = join(this.need(id).dir, 'analyses')
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter((f) => f.endsWith('.md')).map((name) => ({
      name, title: /^#\s+(.+)$/m.exec(readFileSync(join(dir, name), 'utf8'))?.[1] ?? name.replace(/\.md$/, ''), updatedAt: statSync(join(dir, name)).mtimeMs
    })).sort((a, b) => b.updatedAt - a.updatedAt)
  }
  readAnalysis(id: string, name: string): string { return readFileSync(this.analysisFile(id, name), 'utf8') }
  saveAnalysis(id: string, name: string, content: string): void {
    const file = this.analysisFile(id, name)
    mkdirSync(join(this.need(id).dir, 'analyses'), { recursive: true })
    writeFileSync(file, content, { mode: 0o600 })
    this.d.changed(id)
  }
  removeAnalysis(id: string, name: string): void { rmSync(this.analysisFile(id, name), { force: true }); this.d.changed(id) }

  suggest(meetingId: string, items: Array<{ title: string; description: string; atMs: number | null }>): Suggestion[] {
    this.need(meetingId)
    const out = items.map((i) => ({ id: randomUUID(), meetingId, ...i, state: 'open' as const, taskId: null }))
    for (const s of out) this.store.saveSuggestion(s)
    this.d.changed(meetingId)
    return out
  }
  resolveSuggestion(id: string, taskId: string | null): void {
    const s = this.store.suggestion(id)
    if (!s) return
    this.store.saveSuggestion({ ...s, state: taskId ? 'accepted' : 'dismissed', taskId })
    if (taskId) this.store.linkTask(s.meetingId, taskId, true)
    this.d.changed(s.meetingId)
  }
  linkTask(meetingId: string, taskId: string, on: boolean): void { this.store.linkTask(meetingId, taskId, on); this.d.changed(meetingId) }
  linkSession(meetingId: string, sessionId: string): void { this.need(meetingId); this.store.linkSession(meetingId, sessionId); this.d.changed(meetingId) }
}
