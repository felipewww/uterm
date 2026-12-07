/**
 * Transcribes one meeting in its own process, so a long job never blocks the app and cancelling is just ending the process.
 * Nothing is sent anywhere; the only network use is fetching a model the user chose and does not have yet.
 */
import OpusScript from 'opusscript'
import { oggPackets, PRE_SKIP } from './ogg'
import { isSilent, STT_RATE, windows } from './windows'
import { groupVoices, SEGMENTATION_REPO, VOICE_REPO, type Print, type Turn } from './speakers'
import { cleanTranscript } from '../voice/nativeStt'
import type { Track } from '@shared/meetings'

export interface SttJob {
  cacheDir: string
  repo: string
  language: 'pt' | 'en' | 'auto'
  tracks: Array<{ track: Track; file: string }>
  totalMs: number
  /** where the two models that tell voices apart are kept */
  voiceCacheDir: string
  /** only listening to find where an imported transcript falls: voices are not told apart */
  textOnly?: boolean
}
export type SttMessage =
  | { type: 'progress'; done: number; total: number; stage: 'model' | 'text' }
  | { type: 'segment'; track: Track; startMs: number; endMs: number; text: string }
  | { type: 'voices'; turns: Turn[] }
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

async function voices(job: SttJob, file: string): Promise<Turn[]> {
  const T = await import('@huggingface/transformers')
  T.env.cacheDir = job.voiceCacheDir
  const [segModel, segProc, voiceModel, voiceProc] = await Promise.all([
    T.AutoModelForAudioFrameClassification.from_pretrained(SEGMENTATION_REPO, { dtype: 'fp32' }), T.AutoProcessor.from_pretrained(SEGMENTATION_REPO),
    T.AutoModel.from_pretrained(VOICE_REPO, { dtype: 'fp32' }), T.AutoProcessor.from_pretrained(VOICE_REPO)
  ])
  type Part = { id: number; start: number; end: number }
  const segmentation = segProc as unknown as { (a: Float32Array): Promise<unknown>; post_process_speaker_diarization(l: unknown, n: number): Part[][] }
  const prints: Print[] = []
  // ten seconds at a time, which is what the segmentation model was made for
  const size = 10 * STT_RATE
  const buf = new Float32Array(size)
  let fill = 0
  let before = 0
  const look = async (audio: Float32Array): Promise<void> => {
    if (audio.length < STT_RATE || isSilent(audio)) return
    const { logits } = await (segModel as unknown as (i: unknown) => Promise<{ logits: unknown }>)(await segmentation(audio))
    for (const part of segmentation.post_process_speaker_diarization(logits, audio.length)[0]!) {
      // 0 is nobody, 1-3 one voice, above that several at once
      if (part.id < 1 || part.id > 3 || part.end - part.start < 0.4) continue
      const input = await (voiceProc as unknown as (a: Float32Array) => Promise<unknown>)(audio.slice(Math.floor(part.start * STT_RATE), Math.floor(part.end * STT_RATE)))
      const out = await (voiceModel as unknown as (i: unknown) => Promise<Record<string, { data: Float32Array }>>)(input)
      const v = Array.from(Object.values(out)[0]!.data)
      const norm = Math.hypot(...v) || 1
      prints.push({ startMs: before + Math.round(part.start * 1000), endMs: before + Math.round(part.end * 1000), v: v.map((x) => x / norm) })
    }
  }
  for (const chunk of pcm(file)) {
    for (let i = 0; i < chunk.length; i++) {
      buf[fill++] = chunk[i]!
      if (fill === size) { await look(buf.slice()); fill = 0; before += 10_000 }
    }
  }
  await look(buf.slice(0, fill))
  return groupVoices(prints)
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
  const system = job.tracks.find((t) => t.track === 'system')
  // the transcript is worth keeping even if the voices cannot be told apart (no network for the models, for one)
  if (system && !job.textOnly) {
    try { port.postMessage({ type: 'voices', turns: await voices(job, system.file) }) } catch (e) { console.warn('Voices were not told apart:', e) }
  }
  port.postMessage({ type: 'done' })
}

port.on('message', (m) => { run(m.data).catch((e: Error) => port.postMessage({ type: 'error', message: e.message })) })
