/**
 * Transcribes one meeting in its own process, so a long job never blocks the app and cancelling is just ending the process.
 * Nothing is sent anywhere; the only network use is fetching a model the user chose and does not have yet.
 */
import OpusScript from 'opusscript'
import { oggPackets, PRE_SKIP } from './ogg'
import { isSilent, STT_RATE, windows } from './windows'
import { cleanTranscript } from '../voice/nativeStt'
import type { Track } from '@shared/meetings'

export interface SttJob {
  cacheDir: string
  repo: string
  language: 'pt' | 'en' | 'auto'
  tracks: Array<{ track: Track; file: string }>
  totalMs: number
}
export type SttMessage =
  | { type: 'progress'; done: number; total: number; stage: 'model' | 'text' }
  | { type: 'segment'; track: Track; startMs: number; endMs: number; text: string }
  | { type: 'done' }
  | { type: 'error'; message: string }

const port = (process as unknown as { parentPort: { on(e: 'message', cb: (m: { data: SttJob }) => void): void; postMessage(m: SttMessage): void } }).parentPort

function* pcm(file: string): Generator<Float32Array> {
  const decoder = new OpusScript(STT_RATE, 1)
  let skip = PRE_SKIP / 3
  try {
    for (const packet of oggPackets(file)) {
      const out = decoder.decode(packet)
      const samples = new Float32Array(out.length / 2)
      for (let i = 0; i < samples.length; i++) samples[i] = out.readInt16LE(i * 2) / 32768
      const cut = Math.min(skip, samples.length)
      skip -= cut
      yield cut ? samples.subarray(cut) : samples
    }
  } finally { decoder.delete() }
}

type Asr = (a: Float32Array, o: Record<string, unknown>) => Promise<{ text?: string; chunks?: Array<{ timestamp: [number, number | null]; text: string }> }>

async function run(job: SttJob): Promise<void> {
  const total = Math.max(1, job.totalMs * job.tracks.length)
  port.postMessage({ type: 'progress', done: 0, total, stage: 'model' })
  const { pipeline, env } = await import('@huggingface/transformers')
  env.cacheDir = job.cacheDir
  const asr = (await pipeline('automatic-speech-recognition', job.repo, { dtype: 'q8' })) as unknown as Asr
  const language = job.language === 'pt' ? 'portuguese' : job.language === 'en' ? 'english' : undefined
  let before = 0
  for (const t of job.tracks) {
    for (const w of windows(pcm(t.file))) {
      const lengthMs = Math.round((w.audio.length / STT_RATE) * 1000)
      if (!isSilent(w.audio)) {
        const out = await asr(w.audio, { task: 'transcribe', return_timestamps: true, ...(language ? { language } : {}) })
        for (const c of out.chunks ?? [{ timestamp: [0, lengthMs / 1000] as [number, number], text: out.text ?? '' }]) {
          const text = cleanTranscript(c.text)
          if (!text) continue
          const startMs = w.startMs + Math.round((c.timestamp[0] ?? 0) * 1000)
          const endMs = w.startMs + Math.min(lengthMs, Math.round((c.timestamp[1] ?? lengthMs / 1000) * 1000))
          port.postMessage({ type: 'segment', track: t.track, startMs, endMs: Math.max(startMs, endMs), text })
        }
      }
      port.postMessage({ type: 'progress', done: Math.min(total, before + w.startMs + lengthMs), total, stage: 'text' })
    }
    before += job.totalMs
  }
  port.postMessage({ type: 'done' })
}

port.on('message', (m) => { run(m.data).catch((e: Error) => port.postMessage({ type: 'error', message: e.message })) })
