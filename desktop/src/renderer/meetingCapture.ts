/** What only the window can capture: the screen (stills and clips), and on macOS the audio. Nothing starts without the user. */
import type { CaptureMode, MeetingEvent, Track } from '@shared/meetings'
import { meetings } from './meetings'

let screen: MediaStream | null = null
let video: HTMLVideoElement | null = null

/** One choice of screen or window per meeting: the same stream serves every screenshot and clip after it. */
async function ensureScreen(): Promise<MediaStream | null> {
  if (screen?.getVideoTracks()[0]?.readyState === 'live') return screen
  if (!meetings.wayland) {
    const screens = await window.echo.meetings.screens() as Array<{ id: string; name: string; thumbnail: string }>
    const id = await new Promise<string | null>((done) => { meetings.picker = { screens, done } })
    meetings.picker = null
    if (!id) return null
    await window.echo.meetings.chooseScreen(id)
  }
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { height: { max: meetings.prefs.videoHeight }, frameRate: { max: 15 } }, audio: false })
  screen = stream
  video = document.createElement('video')
  video.muted = true
  video.srcObject = stream
  await video.play()
  stream.getVideoTracks()[0]!.addEventListener('ended', () => { if (screen === stream) stopScreen() })
  return stream
}
export function stopScreen(): void {
  void endClip()
  screen?.getTracks().forEach((t) => t.stop())
  screen = null
  video = null
}
export const hasScreen = (): boolean => !!screen
/** Forget the chosen screen, so the next capture asks again. */
export const changeScreen = (): void => stopScreen()

async function frame(type: 'image/png' | 'image/jpeg'): Promise<Uint8Array | null> {
  if (!video) return null
  // a stream that has just started may not have a picture yet
  for (let i = 0; i < 40 && !video.videoWidth; i++) await new Promise((r) => setTimeout(r, 50))
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  if (!canvas.width) throw new Error('The screen is not delivering a picture.')
  canvas.getContext('2d')!.drawImage(video, 0, 0)
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.8))
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null
}
export async function takeFrame(): Promise<Uint8Array | null> { return (await ensureScreen()) ? frame('image/png') : null }

let clipRec: { id: string; media: MediaRecorder; timer: number; sent: Promise<unknown> } | null = null
export async function toggleClip(meetingId: string): Promise<void> {
  if (clipRec) return endClip()
  const stream = await ensureScreen()
  if (!stream) return
  const event = await window.echo.meetings.clipStart({ meetingId }) as MeetingEvent
  // video only: the sound is the meeting's own tracks
  const media = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: meetings.prefs.videoHeight === 1080 ? 2_500_000 : 1_200_000 })
  const rec = { id: event.id, media, timer: 0, sent: Promise.resolve() as Promise<unknown> }
  media.ondataavailable = (e) => {
    if (!e.data.size) return
    rec.sent = rec.sent.then(async () => window.echo.meetings.clipChunk({ id: rec.id, data: new Uint8Array(await e.data.arrayBuffer()) }))
  }
  const still = async (): Promise<void> => {
    const data = await frame('image/jpeg').catch(() => null)
    if (data && clipRec === rec && meetings.status) await window.echo.meetings.clipFrame({ id: rec.id, atMs: meetings.status.elapsedMs, data })
  }
  clipRec = rec
  media.start(1000)
  rec.timer = window.setInterval(() => { void still() }, 10_000)
  void still()
}
export async function endClip(): Promise<void> {
  const rec = clipRec
  if (!rec) return
  clipRec = null
  clearInterval(rec.timer)
  if (rec.media.state !== 'inactive') await new Promise<void>((r) => { rec.media.onstop = () => r(); rec.media.stop() })
  await rec.sent
  await window.echo.meetings.clipEnd(rec.id)
}

// ---------- macOS audio: the window captures and hands 24 kHz samples to the app
let audio: { ctx: AudioContext; streams: MediaStream[] } | null = null
export async function startAudio(mode: CaptureMode, micId: string): Promise<string | null> {
  stopAudio()
  const ctx = new AudioContext({ sampleRate: 24000 })
  const streams: MediaStream[] = []
  audio = { ctx, streams }
  const tap = (track: Track, stream: MediaStream): void => {
    streams.push(stream)
    const node = ctx.createScriptProcessor(4096, 1, 1)
    node.onaudioprocess = (e) => {
      const input = e.inputBuffer.getChannelData(0)
      const out = new Int16Array(input.length)
      for (let i = 0; i < input.length; i++) out[i] = Math.max(-1, Math.min(1, input[i]!)) * 32767
      window.echo.meetings.pcm({ track, data: new Uint8Array(out.buffer) })
    }
    ctx.createMediaStreamSource(stream).connect(node)
    node.connect(ctx.destination) // the processor only runs when connected; its output is silence
  }
  try {
    if (mode !== 'system') tap('mic', await navigator.mediaDevices.getUserMedia({ audio: { deviceId: micId ? { exact: micId } : undefined, channelCount: 1 } }))
    if (mode !== 'mic') {
      const all = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
      all.getVideoTracks().forEach((t) => t.stop())
      if (!all.getAudioTracks().length) throw new Error('macOS did not give the system audio. Check Privacy & Security → Screen & System Audio Recording.')
      tap('system', new MediaStream(all.getAudioTracks()))
    }
  } catch (e) { stopAudio(); return `Audio capture failed: ${(e as Error).message}` }
  return null
}
export function stopAudio(): void {
  if (!audio) return
  audio.streams.forEach((s) => s.getTracks().forEach((t) => t.stop()))
  void audio.ctx.close()
  audio = null
}
