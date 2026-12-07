import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { STT_MODELS, tracksOf, type Language, type SttModel, type TranscribeProgress } from '@shared/meetings'
import type { MeetingService } from './service'
import type { SttJob, SttMessage } from './sttWorker'

export interface Worker {
  postMessage(job: SttJob): void
  on(event: 'message', cb: (m: SttMessage) => void): void
  on(event: 'exit', cb: (code: number) => void): void
  kill(): void
}

/** One transcription at a time; the rest wait. */
export class Transcriber {
  private queue: Array<{ id: string; model: SttModel; language: Language }> = []
  private running: { id: string; worker: Worker } | null = null

  constructor(private d: { meetings: MeetingService; spawn: () => Worker; cacheDir: (repo: string) => string; progress: (p: TranscribeProgress) => void }) {}

  start(id: string, model: SttModel, language: Language): void {
    const { meeting } = this.d.meetings.detail(id)
    if (meeting.state === 'recording' || meeting.state === 'paused') throw new Error('Stop the recording first.')
    if (this.running?.id === id || this.queue.some((q) => q.id === id)) return
    this.d.meetings.update({ id, language })
    this.d.meetings.store.clearSegments(id)
    this.d.meetings.setTranscript(id, 'running')
    this.queue.push({ id, model, language })
    this.next()
  }

  cancel(id: string): void {
    this.queue = this.queue.filter((q) => q.id !== id)
    if (this.running?.id === id) { const w = this.running.worker; this.running = null; w.kill() }
    this.d.meetings.setTranscript(id, 'cancelled')
    this.next()
  }
  stop(): void { this.queue = []; const w = this.running?.worker; this.running = null; w?.kill() }

  private next(): void {
    if (this.running) return
    const job = this.queue.shift()
    if (!job) return
    const meeting = this.d.meetings.store.get(job.id)
    if (!meeting) return this.next()
    const repo = STT_MODELS.find((m) => m.id === job.model)!.repo
    const tracks = tracksOf(meeting.mode).map((track) => ({ track, file: join(meeting.dir, `${track}.opus`) })).filter((t) => existsSync(t.file))
    const worker = this.d.spawn()
    this.running = { id: job.id, worker }
    const finish = (state: 'done' | 'error', error = '') => {
      if (this.running?.worker !== worker) return
      this.running = null
      if (state === 'done') this.d.meetings.cleanEcho(job.id)
      this.d.meetings.setTranscript(job.id, state, error)
      worker.kill()
      this.next()
    }
    worker.on('message', (m) => {
      if (this.running?.worker !== worker) return
      if (m.type === 'segment') this.d.meetings.addSegment({ meetingId: job.id, track: m.track, startMs: m.startMs, endMs: m.endMs, text: m.text })
      else if (m.type === 'progress') this.d.progress({ meetingId: job.id, done: m.done, total: m.total, stage: m.stage })
      else if (m.type === 'done') finish('done')
      else finish('error', m.message)
    })
    worker.on('exit', (code) => finish('error', `Transcription stopped unexpectedly (${code}).`))
    worker.postMessage({ cacheDir: this.d.cacheDir(repo), repo, language: job.language, tracks, totalMs: meeting.durationMs })
  }
}
