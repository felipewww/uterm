import { appendFileSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import OpusScript from 'opusscript'
import type { Track, TrackStatus } from '@shared/meetings'
import { OggOpusWriter } from './ogg'
import { RATE, type Source, type SourceFactory } from './sources'

const FRAME = RATE / 50 // 20 ms
const PEAK = RATE / 10 // one waveform value per 100 ms
/** Below this the track is silence: a muted or wrong device, not a quiet room. */
const SILENCE = 60
const SILENT_AFTER = 30_000
const STALLED_AFTER = 3000
/** How loud (RMS, 16-bit samples, over the last ~300 ms) sound must be to count as someone talking or something playing; below it, hiss and room noise. */
export const ACTIVITY_RMS = { high: 250, normal: 450, low: 900 } as const
const SMOOTHING = 0.3 // seconds
/** Nothing on any track for this long: the recording may have been forgotten. Asked again after each further stretch. */
export const IDLE_STEP = 120_000 // the default; MeetingPrefs.idleSeconds changes it

interface Line {
  track: Track
  device: string
  source: Source | null
  encoder: OpusScript
  writer: OggOpusWriter
  frame: Int16Array
  fill: number
  /** samples of the track so far, including padding */
  written: number
  peakMax: number
  /** mean square of the sound over the last ~300 ms */
  energy: number
  peakCount: number
  level: number
  lastData: number
  lastSound: number
  failure: string
  retryAt: number
}

export interface RecorderDeps {
  sources: SourceFactory
  now?: () => number
  freeBytes?: (dir: string) => number
}

/**
 * One recording. Its time is milliseconds of recorded audio: pauses do not count, and a track that falls behind (a device that went
 * away) is filled with silence, so both tracks and every mark stay on the same line.
 */
export class Recorder {
  private lines: Line[] = []
  private activeSince: number | null = null
  private before = 0
  private readonly now: () => number
  private done = false
  private heardAt: number
  /** the alert itself is picked up by the system track: it must not count as activity */
  private deafUntil = 0
  private idleSteps = 0
  /** the person muted themselves here: the mic track gets silence, the device and the other apps are not touched */
  micMuted = false
  /** the loudness that counts as sound, see ACTIVITY_RMS */
  activeRms: number = ACTIVITY_RMS.normal

  constructor(readonly dir: string, devices: Array<{ track: Track; device: string }>, private deps: RecorderDeps) {
    this.now = deps.now ?? (() => performance.now())
    const t = this.now()
    this.heardAt = t
    for (const d of devices) {
      const encoder = new OpusScript(RATE, 1, OpusScript.Application.VOIP)
      encoder.setBitrate(32000)
      this.lines.push({
        track: d.track, device: d.device, source: null, encoder, writer: new OggOpusWriter(join(dir, `${d.track}.opus`), RATE), frame: new Int16Array(FRAME), fill: 0, written: 0,
        peakMax: 0, peakCount: 0, energy: 0, level: 0, lastData: t, lastSound: t, failure: '', retryAt: 0
      })
    }
    this.activeSince = t
    for (const l of this.lines) this.open(l)
  }

  get paused(): boolean { return this.activeSince === null }
  elapsedMs(): number { return Math.round(this.before + (this.activeSince === null ? 0 : this.now() - this.activeSince)) }

  private open(l: Line): void {
    const source = this.deps.sources(l.track, l.device)
    l.source = source
    source.start(
      (samples) => { if (l.source === source) this.feed(l, samples) },
      (why) => { if (l.source === source) { l.failure = why; l.source = null; source.stop(); l.retryAt = this.now() + 2000 } }
    )
  }

  private feed(l: Line, heard: Int16Array): void {
    const samples = this.micMuted && l.track === 'mic' ? new Int16Array(heard.length) : heard
    const t = this.now()
    l.lastData = t
    l.failure = ''
    let max = 0
    let sum = 0
    for (let i = 0; i < samples.length; i++) { const x = samples[i]!; const v = Math.abs(x); if (v > max) max = v; sum += x * x }
    l.level = Math.min(1, max / 32767)
    if (max > SILENCE) l.lastSound = t
    // loudness over a few hundred ms, not the highest sample: a hissing microphone has the odd high sample but little energy, speech has both
    if (samples.length) l.energy += (sum / samples.length - l.energy) * Math.min(1, samples.length / (RATE * SMOOTHING))
    if (Math.sqrt(l.energy) > this.activeRms && t >= this.deafUntil) this.heardAt = t
    if (this.done || this.paused) return
    this.write(l, samples)
  }

  private write(l: Line, samples: Int16Array): void {
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]!
      l.frame[l.fill++] = s
      const v = Math.abs(s)
      if (v > l.peakMax) l.peakMax = v
      if (++l.peakCount === PEAK) {
        appendFileSync(join(this.dir, `${l.track}.peaks`), Uint8Array.of(Math.min(255, Math.round((l.peakMax / 32767) * 255))))
        l.peakMax = 0; l.peakCount = 0
      }
      if (l.fill === FRAME) {
        const pcm = Buffer.from(l.frame.buffer, 0, FRAME * 2)
        l.writer.write(l.encoder.encode(pcm, FRAME), 960)
        l.fill = 0
      }
    }
    l.written += samples.length
  }

  private pad(l: Line, toMs: number, slackMs: number): void {
    const missing = Math.floor((toMs / 1000) * RATE) - l.written
    if (missing <= (slackMs / 1000) * RATE) return
    for (let left = missing; left > 0; left -= RATE) this.write(l, new Int16Array(Math.min(left, RATE)))
  }

  /** how long without a sound before asking whether it was forgotten; 0 = never */
  idleAfterMs = IDLE_STEP

  /** Called a few times a second: keeps the tracks in time, restarts what died, and says how each source is doing. */
  tick(): { tracks: TrackStatus[]; warning: string; mustStop: boolean; idleSeconds: number } {
    const t = this.now()
    let warning = ''
    const tracks = this.lines.map((l) => {
      if (!l.source && t >= l.retryAt && !this.done) this.open(l)
      const stalled = t - l.lastData > STALLED_AFTER
      const muted = this.micMuted && l.track === 'mic'
      if (muted) l.lastSound = t // silence asked for is not a problem to warn about
      const silent = !stalled && t - l.lastSound > SILENT_AFTER
      if (!this.paused) this.pad(l, this.elapsedMs(), 1000)
      const name = l.track === 'mic' ? 'Microphone' : 'System audio'
      if (stalled) warning ||= `${name}: nothing is arriving. ${l.failure}`.trim()
      else if (silent && l.track === 'mic') warning ||= `${name}: only silence for a while. Is it muted or the wrong device?`
      return { track: l.track, level: stalled ? 0 : l.level, stalled, silent }
    })
    // the others may be quiet for a long stretch; it matters when nothing at all is being heard
    if (!warning && tracks.every((x) => x.silent)) warning = 'Only silence on every source for a while. Check the devices.'
    if (this.paused) this.heardAt = t
    const steps = this.idleAfterMs > 0 ? Math.floor((t - this.heardAt) / this.idleAfterMs) : 0
    if (steps > this.idleSteps) this.deafUntil = t + 4000
    this.idleSteps = steps
    const idleSeconds = Math.round((steps * this.idleAfterMs) / 1000)
    if (idleSeconds) warning = `Nothing heard for ${idleSeconds < 60 || idleSeconds % 60 ? `${idleSeconds} seconds` : `${idleSeconds / 60} minute${idleSeconds === 60 ? '' : 's'}`}. Did you forget to stop the recording?`
    const free = (this.deps.freeBytes ?? ((d: string) => { const s = statfsSync(d); return s.bavail * s.bsize }))(this.dir)
    const mustStop = free < 100 * 1024 * 1024
    if (free < 500 * 1024 * 1024) warning = mustStop ? 'The disk is full: the recording was stopped.' : 'The disk is almost full.'
    return { tracks, warning, mustStop, idleSeconds }
  }

  /** "I am here": whatever the sources said, start counting again; or `forGood`: no more questions in this recording */
  acknowledge(forGood = false): void {
    this.heardAt = this.now()
    this.idleSteps = 0
    if (forGood) this.idleAfterMs = 0
  }

  pause(): void {
    if (this.activeSince === null) return
    this.before += this.now() - this.activeSince
    this.activeSince = null
    for (const l of this.lines) { this.pad(l, this.before, 0); l.writer.flush() }
  }
  resume(): void { if (this.activeSince === null) this.activeSince = this.now() }

  /** Ends the files. Returns the duration. */
  stop(): number {
    const ms = this.elapsedMs()
    this.pause()
    this.done = true
    for (const l of this.lines) { const s = l.source; l.source = null; s?.stop(); l.writer.close(); l.encoder.delete() }
    return ms
  }
}
