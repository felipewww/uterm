import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, statSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import OpusScript from 'opusscript'
import { LocalDb } from '../src/main/db/sqliteStore'
import { MeetingService, type MeetingDeps } from '../src/main/meetings/service'
import { Recorder } from '../src/main/meetings/recorder'
import { oggDurationMs, oggPackets } from '../src/main/meetings/ogg'
import { parsePwDump, PushSource, RATE } from '../src/main/meetings/sources'
import { windows } from '../src/main/meetings/windows'
import { clock, dropEcho, exportTranscript, parseClock, type Track } from '../src/shared/meetings'

const dirs: string[] = []
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function make(db = new LocalDb(':memory:'), root = mkdtempSync(join(tmpdir(), 'meet-'))) {
  dirs.push(root)
  const sources = new Map<Track, PushSource>()
  let time = 0
  let free = 10e9
  const deps: MeetingDeps = {
    db, defaultDir: root, changed: () => {}, status: () => {}, now: () => time, freeBytes: () => free,
    sources: (t) => { const s = new PushSource(); sources.set(t, s); return s }
  }
  const service = new MeetingService(deps)
  /** `ms` of sound on the given tracks, the clock moving with it */
  const hear = (ms: number, tracks: Track[] = ['system', 'mic']) => {
    for (let i = 0; i < ms / 100; i++) {
      time += 100
      for (const t of tracks) sources.get(t)!.push(Int16Array.from({ length: RATE / 10 }, (_, n) => Math.round(6000 * Math.sin((2 * Math.PI * 440 * n) / RATE))))
      vi.advanceTimersByTime(100)
    }
  }
  return { service, db, root, hear, sources, advance: (ms: number) => { time += ms; vi.advanceTimersByTime(ms) }, setFree: (n: number) => { free = n } }
}
const start = (s: MeetingService, projectId: string | null = null) => s.start({ title: 'Planning', projectId, folderId: null, mode: 'both', micId: '', outputId: '', language: 'auto' })

describe('recording', () => {
  it('writes two playable tracks on one time line, not counting pauses', () => {
    vi.useFakeTimers()
    const { service, hear, advance } = make()
    const m = start(service)
    hear(3000)
    service.pause()
    hear(2000) // sound during a pause is not kept
    service.resume()
    hear(1000, ['system']) // the microphone goes away
    advance(2000)
    expect(service.status()!.tracks.find((t) => t.track === 'mic')!.stalled).toBe(false)
    advance(1500)
    expect(service.status()!.warning).toContain('nothing is arriving')
    const done = service.stop()!
    expect(done.state).toBe('ready')
    expect(done.durationMs).toBe(7500)
    for (const t of ['system', 'mic']) expect(Math.abs(oggDurationMs(join(m.dir, `${t}.opus`)) - 7500)).toBeLessThanOrEqual(40)
    expect(service.peaks(m.id).system!.length).toBeGreaterThanOrEqual(74)

    const decoder = new OpusScript(16000, 1)
    let peak = 0
    for (const p of oggPackets(join(m.dir, 'system.opus'))) { const o = decoder.decode(p); for (let i = 0; i < o.length; i += 2) peak = Math.max(peak, Math.abs(o.readInt16LE(i))) }
    decoder.delete()
    expect(peak).toBeGreaterThan(3000)
  })

  it('keeps what reached the disk when the app dies, even with a page cut in half', () => {
    vi.useFakeTimers()
    const first = make()
    const m = start(first.service)
    first.hear(25_000)
    vi.clearAllTimers() // the process is gone: nothing is closed
    const file = join(m.dir, 'system.opus')
    truncateSync(file, statSync(file).size - 7)
    const second = new MeetingService({ db: first.db, defaultDir: first.root, changed: () => {}, status: () => {}, sources: () => new PushSource() })
    const back = second.store.get(m.id)!
    expect(back.state).toBe('recovered')
    expect(back.durationMs).toBeGreaterThanOrEqual(23_000)
  })

  it('stops by itself when the disk is full, and places marks where the audio was', () => {
    vi.useFakeTimers()
    const { service, hear, setFree } = make()
    const m = start(service)
    hear(2000)
    expect(service.addEvent({ meetingId: m.id, type: 'bookmark' }).atMs).toBe(2000)
    setFree(1000)
    hear(300)
    expect(service.recording()).toBe(false)
    expect(service.store.get(m.id)!.state).toBe('ready')
    expect(service.store.get(m.id)!.stoppedBy).toBe('disk')
  })

  it('mutes only the microphone track, without warning about the silence asked for', () => {
    vi.useFakeTimers()
    const { service, hear } = make()
    start(service)
    service.toggleMic()
    hear(40_000)
    const st = service.status()!
    expect(st.micMuted).toBe(true)
    expect(st.tracks.find((t) => t.track === 'mic')).toMatchObject({ level: 0, silent: false })
    expect(st.tracks.find((t) => t.track === 'system')!.level).toBeGreaterThan(0)
    expect(st.warning).toBe('')
    service.toggleMic()
    hear(300)
    expect(service.status()!.tracks.find((t) => t.track === 'mic')!.level).toBeGreaterThan(0)
    service.stop()
  })

  it('can start already muted', () => {
    vi.useFakeTimers()
    const { service, hear } = make()
    service.start({ title: '', projectId: null, folderId: null, mode: 'both', micId: '', outputId: '', language: 'auto', micMuted: true })
    hear(500)
    expect(service.status()).toMatchObject({ micMuted: true })
    expect(service.status()!.tracks.find((t) => t.track === 'mic')!.level).toBe(0)
    service.stop()
  })

  it('removes a meeting with all its files', () => {
    vi.useFakeTimers()
    const { service, hear } = make()
    const m = start(service)
    hear(1000)
    expect(() => service.remove(m.id)).toThrow()
    service.stop()
    service.addScreenshot({ meetingId: m.id, atMs: 500, data: Uint8Array.of(0x89, 0x50, 1) })
    service.remove(m.id)
    expect(existsSync(m.dir)).toBe(false)
    expect(service.store.list()).toEqual([])
    expect(service.store.events(m.id)).toEqual([])
  })
})

describe('text', () => {
  it('formats times and exports', () => {
    expect(clock(3_723_000)).toBe('1:02:03')
    expect(parseClock('23:10')).toBe(1_390_000)
    expect(parseClock('x')).toBeNull()
    const seg = { id: 's', meetingId: 'm', track: 'mic' as const, startMs: 61_500, endMs: 63_000, text: 'Hello', edited: false }
    expect(exportTranscript({ id: 'm', title: 'T', createdAt: 0 }, [seg], 'srt')).toBe('1\n00:01:01,500 --> 00:01:03,000\nYou: Hello\n')
    expect(exportTranscript({ id: 'm', title: 'T', createdAt: 0 }, [seg], 'md')).toContain('uterm://meeting/m?t=61500')
  })
  it('drops what the microphone only repeats from the speakers', () => {
    const s = (track: Track, text: string) => ({ track, startMs: 0, endMs: 5000, text })
    expect(dropEcho([s('system', 'we should ship the release on friday'), s('mic', 'we should ship the release on friday'), s('mic', 'I disagree, monday is much safer')])).toHaveLength(2)
  })
  it('cuts long audio into windows of at most 30 s that cover all of it', () => {
    const chunks = Array.from({ length: 700 }, () => new Float32Array(1600).fill(0.1))
    const out = [...windows(chunks)]
    expect(out.every((w) => w.audio.length <= 480_000)).toBe(true)
    expect(out.reduce((a, w) => a + w.audio.length, 0)).toBe(700 * 1600)
    expect(out[1]!.startMs).toBeGreaterThan(19_000)
  })
  it('lists the audio devices of PipeWire', () => {
    const node = (cls: string, name: string) => ({ info: { props: { 'media.class': cls, 'node.name': name, 'node.description': name.toUpperCase() } } })
    const out = parsePwDump(JSON.stringify([node('Audio/Sink', 'out'), node('Audio/Source', 'in'), node('Stream/Output/Audio', 'x'), { metadata: [{ key: 'default.audio.sink', value: { name: 'out' } }] }]))
    expect(out).toEqual([{ id: 'out', label: 'OUT', kind: 'output', isDefault: true }, { id: 'in', label: 'IN', kind: 'input', isDefault: false }])
  })
})

describe('a forgotten recording', () => {
  it('is stopped after the chosen number of alarms in a row, and only then', () => {
    vi.useFakeTimers()
    const { service, hear, advance } = make()
    service.setPrefs({ idleSeconds: 20, idleStopAfter: 3 })
    const m = start(service)
    hear(1000)
    for (let i = 0; i < 59; i++) advance(1000) // two alarms, as time really passes
    expect(service.status()).not.toBeNull()
    hear(1000) // someone speaks: the count starts over
    for (let i = 0; i < 59; i++) advance(1000)
    expect(service.status()).not.toBeNull()
    advance(2000) // the third alarm: it has a whole stretch to be answered
    expect(service.status()).not.toBeNull()
    service.stillHere() // answered: the count starts over
    for (let i = 0; i < 59; i++) advance(1000)
    expect(service.status()).not.toBeNull()
    for (let i = 0; i < 80; i++) advance(1000) // three alarms and the stretch after the last, with nobody there
    expect(service.status()).toBeNull()
    expect(service.store.get(m.id)!.state).toBe('ready')
    expect(service.store.get(m.id)!.stoppedBy).toBe('idle') // marked, to be seen in the list
  })

  it('never stops by itself when that is off', () => {
    vi.useFakeTimers()
    const { service, hear, advance } = make()
    service.setPrefs({ idleSeconds: 20, idleStopAfter: 0 })
    const m = start(service)
    hear(1000)
    advance(120_000)
    expect(service.status()!.idleSeconds).toBeGreaterThanOrEqual(100)
    service.stop() // by the person: not marked
    expect(service.store.get(m.id)!.stoppedBy).toBeUndefined()
  })

  it('is pointed out every two minutes with nothing heard, and not while there is sound', () => {
    const dir = mkdtempSync(join(tmpdir(), 'idle-'))
    let t = 0
    const sources = new Map<Track, PushSource>()
    const rec = new Recorder(dir, [{ track: 'system', device: '' }, { track: 'mic', device: '' }], { now: () => t, freeBytes: () => 1e12, sources: (k) => { const s = new PushSource(); sources.set(k, s); return s } })
    // a few seconds of sound, as it really arrives: the loudness is judged over a few hundred ms
    const hear = (peak: number) => { for (let i = 0; i < 150; i++) for (const s of sources.values()) s.push(new Int16Array(480).fill(peak)) }
    // the clock jumps here, so a quiet stretch first lets the previous loud sound die away at the old time, as it would while time passed
    const at = (ms: number, peak: number) => { if (peak < 1000) hear(peak); t = ms; hear(peak); return rec.tick().idleSeconds }
    expect(at(60_000, 8000)).toBe(0)
    expect(at(179_000, 200)).toBe(0) // room noise is not activity
    expect(at(181_000, 200)).toBe(120)
    expect(at(182_000, 8000)).toBe(120) // the alert heard back does not clear it
    expect(at(301_000, 200)).toBe(240)
    expect(at(310_000, 8000)).toBe(0)
    rec.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  it('does not take a hissing microphone for someone being there, and answers to "I am here"', () => {
    const dir = mkdtempSync(join(tmpdir(), 'idle-'))
    let t = 0
    const sources = new Map<Track, PushSource>()
    const rec = new Recorder(dir, [{ track: 'mic', device: '' }], { now: () => t, freeBytes: () => 1e12, sources: (k) => { const s = new PushSource(); sources.set(k, s); return s } })
    rec.idleAfterMs = 20_000
    // hiss: low everywhere with an odd high sample, as a real one has
    let seed = 7
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5 }
    const hiss = () => { for (let i = 0; i < 150; i++) sources.get('mic')!.push(Int16Array.from({ length: 480 }, (_, n) => Math.round(rnd() * 260 + (n === 100 ? 3500 : 0)))) }
    const talk = () => { for (let i = 0; i < 150; i++) sources.get('mic')!.push(Int16Array.from({ length: 480 }, (_, n) => Math.round(3000 * Math.sin(n / 7)))) }
    t = 5000; hiss(); rec.tick()
    t = 19_000; hiss(); expect(rec.tick().idleSeconds).toBe(0)
    t = 21_000; hiss(); expect(rec.tick().idleSeconds).toBe(20) // 21 s since the start: the hiss did not count
    rec.acknowledge()
    t = 30_000; hiss(); expect(rec.tick().idleSeconds).toBe(0)
    t = 42_000; hiss(); expect(rec.tick().idleSeconds).toBe(20)
    t = 46_000; talk(); rec.tick() // after the alarm's own sound is over
    hiss() // the talk dies away, still at that time
    t = 64_000; hiss(); expect(rec.tick().idleSeconds).toBe(0) // talking counted: only 18 s since
    rec.acknowledge(true)
    t = 200_000; expect(rec.tick().idleSeconds).toBe(0) // not asked again
    rec.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  it('follows the time chosen, down to 20 seconds, and can be turned off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'idle-'))
    let t = 0
    const rec = new Recorder(dir, [{ track: 'mic', device: '' }], { now: () => t, freeBytes: () => 1e12, sources: () => new PushSource() })
    rec.idleAfterMs = 20_000
    t = 19_000; expect(rec.tick().idleSeconds).toBe(0)
    t = 21_000; const r = rec.tick(); expect(r.idleSeconds).toBe(20); expect(r.warning).toContain('20 seconds')
    rec.idleAfterMs = 0
    t = 60_000; expect(rec.tick().idleSeconds).toBe(0)
    rec.stop()
    rmSync(dir, { recursive: true, force: true })
  })
})
