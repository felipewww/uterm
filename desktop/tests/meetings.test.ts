import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, statSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import OpusScript from 'opusscript'
import { LocalDb } from '../src/main/db/sqliteStore'
import { MeetingService, type MeetingDeps } from '../src/main/meetings/service'
import { oggDurationMs, oggPackets } from '../src/main/meetings/ogg'
import { parsePwDump, PushSource, RATE } from '../src/main/meetings/sources'
import { windows } from '../src/main/meetings/windows'
import { buildMeetingTools, ImageResult, visibleMeetings } from '../src/main/mcp/meetingTools'
import type { McpToolDeps } from '../src/main/mcp/tools'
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

describe('agents', () => {
  const setup = () => {
    vi.useFakeTimers()
    const { service, hear } = make()
    const meetings = ['p1', 'p2', null].map((p) => { const m = start(service, p); hear(1000); service.stop(); return m })
    const deps = {
      meetings: () => service,
      projects: () => ({ store: { sessionProject: (id: string) => (id === 'in-p1' ? 'p1' : null) }, view: () => null })
    } as unknown as McpToolDeps
    const run = (name: string, args: Record<string, unknown>, sessionId: string) => {
      const t = buildMeetingTools(deps).find((x) => x.name === name)!
      return t.run(t.schema.parse(args), { sessionId })
    }
    return { service, meetings, deps, run }
  }

  it('sees nothing until the user allows a meeting, and then only of its own project or the one it was started from', async () => {
    const { service, meetings: [one, two, loose], deps, run } = setup()
    expect(visibleMeetings(deps, 'in-p1')).toEqual([])
    for (const m of [one!, two!, loose!]) service.update({ id: m.id, agentsAllowed: true })
    expect(visibleMeetings(deps, 'in-p1').map((m) => m.id)).toEqual([one!.id])
    expect(visibleMeetings(deps, 'other')).toEqual([])
    await expect(run('get_meeting', { meeting: two!.id }, 'in-p1')).rejects.toThrow('No such meeting')
    service.linkSession(loose!.id, 'discuss')
    expect(visibleMeetings(deps, 'discuss').map((m) => m.id)).toEqual([loose!.id])
    expect(visibleMeetings(deps, null)).toEqual([])
  })

  it('reads the transcript by range and search, sees screenshots, and only proposes tasks', async () => {
    const { service, meetings: [one], run } = setup()
    const id = one!.id
    service.update({ id, agentsAllowed: true })
    service.addSegment({ meetingId: id, track: 'system', startMs: 1000, endMs: 4000, text: 'Vamos usar autenticação por token' })
    service.addSegment({ meetingId: id, track: 'mic', startMs: 65_000, endMs: 66_000, text: 'Agreed' })
    expect(await run('search_transcript', { meeting: id, query: 'AUTENTICACAO' }, 'in-p1')).toContain('token')
    expect(await run('get_transcript', { meeting: id, from: '01:00' }, 'in-p1')).toBe('[01:05 | 65000] You: Agreed')
    service.addScreenshot({ meetingId: id, atMs: 500, data: Uint8Array.of(0xff, 0xd8, 1) })
    expect(await run('get_meeting_image', { meeting: id, at: '00:03' }, 'in-p1')).toBeInstanceOf(ImageResult)
    await run('suggest_tasks', { meeting: id, tasks: [{ title: 'Write the ADR', at: '1:05' }] }, 'in-p1')
    expect(service.store.suggestions(id)[0]).toMatchObject({ state: 'open', atMs: 65_000, taskId: null })
    await run('save_meeting_analysis', { meeting: id, name: '../../Summary', content: '# Summary\nok' }, 'in-p1')
    expect(service.analyses(id).map((a) => a.name)).toEqual(['Summary.md'])
    expect(() => service.readAnalysis(id, '../metadata.json')).toThrow()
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
