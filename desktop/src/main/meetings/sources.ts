import { execFile, spawn, type ChildProcess } from 'node:child_process'
import type { AudioDevice, Track } from '@shared/meetings'

export const RATE = 24000

export interface Source {
  start(onPcm: (samples: Int16Array) => void, onFail: (why: string) => void): void
  stop(): void
}
export type SourceFactory = (track: Track, deviceId: string) => Source

/** Linux: `pw-record` for both tracks, so they share one clock. "System audio" is the monitor of an output. */
export class PwSource implements Source {
  private child: ChildProcess | null = null
  constructor(private track: Track, private deviceId: string) {}
  start(onPcm: (s: Int16Array) => void, onFail: (why: string) => void): void {
    const args = ['--rate', String(RATE), '--channels', '1', '--format', 's16', '--raw']
    if (this.deviceId) args.push('--target', this.deviceId)
    if (this.track === 'system') args.push('-P', '{ stream.capture.sink=true }')
    const child = spawn('pw-record', [...args, '-'], { stdio: ['ignore', 'pipe', 'pipe'] })
    this.child = child
    let rest: Buffer = Buffer.alloc(0)
    let err = ''
    child.stdout!.on('data', (d: Buffer) => {
      const all = rest.length ? Buffer.concat([rest, d]) : d
      const even = all.length - (all.length % 2)
      rest = Buffer.from(all.subarray(even))
      const copy = new Int16Array(even / 2)
      for (let i = 0; i < copy.length; i++) copy[i] = all.readInt16LE(i * 2)
      onPcm(copy)
    })
    child.stderr!.on('data', (d) => { err = (err + String(d)).slice(-400) })
    child.on('error', (e) => { if (this.child === child) onFail((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'pw-record is not installed (package pipewire-bin).' : e.message) })
    child.on('exit', (code) => { if (this.child === child) onFail(err.trim() || `The recorder stopped (${code}).`) })
  }
  stop(): void { const c = this.child; this.child = null; c?.kill('SIGTERM') }
}

/** macOS: the window captures (system loopback and microphone) and hands the samples over. */
export class PushSource implements Source {
  private sink: ((s: Int16Array) => void) | null = null
  start(onPcm: (s: Int16Array) => void): void { this.sink = onPcm }
  push(samples: Int16Array): void { this.sink?.(samples) }
  stop(): void { this.sink = null }
}

interface PwObject { type?: string; props?: Record<string, unknown>; info?: { props?: Record<string, unknown> }; metadata?: Array<{ key: string; value: { name?: string } }> }

export function parsePwDump(json: string): AudioDevice[] {
  const objects = JSON.parse(json) as PwObject[]
  const defaults = new Map<string, string>()
  for (const o of objects) for (const m of o.metadata ?? []) if (m.key === 'default.audio.sink' || m.key === 'default.audio.source') if (m.value?.name) defaults.set(m.key, m.value.name)
  const out: AudioDevice[] = []
  for (const o of objects) {
    const p = o.info?.props
    const cls = p?.['media.class']
    if (cls !== 'Audio/Sink' && cls !== 'Audio/Source') continue
    const id = String(p!['node.name'])
    const kind = cls === 'Audio/Sink' ? 'output' : 'input'
    out.push({ id, label: String(p!['node.description'] ?? id), kind, isDefault: defaults.get(kind === 'output' ? 'default.audio.sink' : 'default.audio.source') === id })
  }
  return out
}

export const pwDevices = (): Promise<AudioDevice[]> =>
  new Promise((resolve) => execFile('pw-dump', { maxBuffer: 32 * 1024 * 1024 }, (e, out) => { try { resolve(e ? [] : parsePwDump(out)) } catch { resolve([]) } }))
