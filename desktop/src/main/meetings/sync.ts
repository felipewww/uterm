import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import type { Meeting } from '@shared/meetings'
import type { MeetingService } from './service'

/**
 * The meetings the person marked, copied through the shared folder (never the cloud):
 *
 *   <root>/meetings/<id>/meeting.json   what describes it, and the list of its files; written last
 *   <root>/meetings/<id>/files/...      audio, peaks, screenshots, clips
 *
 * What is about this computer stays here: its project and folder and linked tasks.
 */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** a path inside a meeting: no "..", no absolute path, no hidden files */
const safe = (p: string): boolean => p.length < 300 && !p.includes('\\') && p.split('/').every((part) => !!part && !part.startsWith('.'))
const LOCAL_ONLY = /^(metadata\.json|my-version-.*\.json)$|\.tmp$/

const ms = z.number().int().min(0)
const text = z.string().max(100_000)
const Manifest = z.object({
  deleted: z.literal(false),
  digest: z.string(),
  meeting: z.object({
    title: z.string().max(300), state: z.enum(['ready', 'recovered']), mode: z.enum(['system', 'mic', 'both', 'none']), createdAt: ms, durationMs: ms,
    language: z.enum(['pt', 'en', 'auto']), transcript: z.enum(['none', 'running', 'done', 'cancelled', 'error'])
  }),
  events: z.array(z.object({ id: z.string().regex(ID), type: z.enum(['screenshot', 'clip', 'bookmark', 'note']), atMs: ms, endMs: ms.nullable(), title: text, text, file: z.string().refine(safe).nullable() })),
  segments: z.array(z.object({ id: z.string().regex(ID), track: z.enum(['system', 'mic']), startMs: ms, endMs: ms, text, edited: z.boolean(), speaker: z.number().int().min(1).max(999).nullable() })),
  speakers: z.record(z.string().regex(/^\d{1,3}$/), z.string().max(80)),
  files: z.array(z.object({ path: z.string().refine(safe), sig: z.string() }))
})
type Manifest = z.infer<typeof Manifest>
type Content = Omit<Manifest, 'deleted' | 'digest'>
interface Mark { /** what both sides held after the last exchange; null until the first */ digest: string | null; files: string[] }

const sha = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')
const digestOf = (c: Content): string => sha(JSON.stringify(c))
const missing = (e: unknown): boolean => (e as { code?: string }).code === 'ENOENT'

export class MeetingSync {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private service: MeetingService, private folder: () => string | null, private say: (text: string) => void = () => {}) {}

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.catch(() => undefined)
    return next
  }
  private get store(): MeetingService['store'] { return this.service.store }
  private mark(id: string): Mark | null { const v = this.store.getState(`sync:${id}`); return v ? (JSON.parse(v) as Mark) : null }
  private setMark(id: string, m: Mark | null): void { this.store.setState(`sync:${id}`, m ? JSON.stringify(m) : '') }

  /** Marks a meeting to be synced, or takes it out of the folder. The copy on this computer stays either way. */
  async set(id: string, on: boolean): Promise<void> {
    if (on) {
      if (!this.folder()) throw new Error('Choose a shared folder first (account button).')
      this.setMark(id, { digest: null, files: [] })
      this.store.setState(`drop:${id}`, '')
    } else this.drop(id)
    this.service.touched(id)
    await this.pass()
  }
  /** The folder's copy is to be removed (now, or as soon as the folder can be reached). */
  drop(id: string): void {
    if (!this.mark(id)) return
    this.setMark(id, null)
    this.store.setState(`drop:${id}`, '1')
  }

  /** One exchange with the folder, both ways. */
  pass(): Promise<void> {
    return this.run(async () => {
      const root = this.folder()
      if (!root) return
      await fs.access(join(root, '.uterm-sync.json')).catch(() => { throw new Error('The shared folder cannot be reached.') })
      const base = join(root, 'meetings')
      await fs.mkdir(base, { recursive: true })
      for (const id of this.store.stateKeys('drop:')) {
        await fs.rm(join(base, id, 'files'), { recursive: true, force: true })
        await fs.mkdir(join(base, id), { recursive: true })
        await this.writeJson(join(base, id, 'meeting.json'), { deleted: true })
        this.store.setState(`drop:${id}`, '')
      }
      const ids = new Set([...(await fs.readdir(base)).filter((n) => ID.test(n)), ...this.store.stateKeys('sync:')])
      let failed = ''
      for (const id of ids) {
        try { await this.one(join(base, id), id) } catch (e) { failed = `A meeting could not be synced: ${e instanceof Error ? e.message : String(e)}` }
      }
      if (failed) throw new Error(failed)
    })
  }

  private async one(there: string, id: string): Promise<void> {
    let raw: unknown = null
    try { raw = JSON.parse(await fs.readFile(join(there, 'meeting.json'), 'utf8')) } catch (e) { if (!missing(e)) throw e }
    const mark = this.mark(id)
    const meeting = this.store.get(id)
    if (meeting?.state === 'recording' || meeting?.state === 'paused' || meeting?.transcript === 'running') return
    if ((raw as { deleted?: boolean } | null)?.deleted) {
      // removed on the other computer: this one keeps its copy and stops syncing it
      if (mark && mark.digest !== null) { this.setMark(id, null); this.service.touched(id); return }
      raw = null
    }
    const remote = raw ? Manifest.parse(raw) : null
    if (!remote) {
      if (mark && meeting) await this.push(there, meeting, await this.read(meeting), null)
      return
    }
    if (!meeting) return this.pull(there, id, null, remote)
    const local = await this.read(meeting)
    const digest = digestOf(local)
    if (digest === remote.digest) {
      if (mark?.digest !== digest) { this.setMark(id, { digest, files: local.files.map((f) => f.path) }); this.service.touched(id) }
    } else if (mark?.digest === digest) await this.pull(there, id, meeting, remote)
    else if (mark && mark.digest === remote.digest) await this.push(there, meeting, local, remote)
    else {
      // both changed: the folder's version is taken, and this computer's text is kept beside the meeting
      await this.writeJson(join(meeting.dir, `my-version-${Date.now()}.json`), local)
      await this.pull(there, id, meeting, remote)
      this.say(`"${meeting.title}" had changed on both computers. The other version was taken; yours is in the meeting's files.`)
    }
  }

  private async read(m: Meeting): Promise<Content> {
    const files: Content['files'] = []
    const walk = async (rel: string): Promise<void> => {
      const entries = await fs.readdir(join(m.dir, rel), { withFileTypes: true }).catch((e) => { if (missing(e)) return []; throw e })
      for (const e of entries) {
        const path = rel ? `${rel}/${e.name}` : e.name
        if (e.isDirectory()) await walk(path)
        else if (e.isFile() && safe(path) && !LOCAL_ONLY.test(path)) {
          // documents can change without changing size; the media files only grow while recording
          files.push({ path, sig: path.endsWith('.md') ? sha(await fs.readFile(join(m.dir, path))) : String((await fs.stat(join(m.dir, path))).size) })
        }
      }
    }
    await walk('')
    files.sort((a, b) => (a.path < b.path ? -1 : 1))
    const byId = <T extends { id: string }>(list: T[]): T[] => list.sort((a, b) => (a.id < b.id ? -1 : 1))
    return {
      meeting: { title: m.title, state: m.state as 'ready' | 'recovered', mode: m.mode, createdAt: m.createdAt, durationMs: m.durationMs, language: m.language, transcript: m.transcript },
      events: byId(this.store.events(m.id)).map((e) => ({ id: e.id, type: e.type, atMs: e.atMs, endMs: e.endMs, title: e.title, text: e.text, file: e.file })),
      segments: byId(this.store.segments(m.id)).map((s) => ({ id: s.id, track: s.track, startMs: s.startMs, endMs: s.endMs, text: s.text, edited: s.edited, speaker: s.speaker ?? null })),
      speakers: this.store.speakers(m.id),
      files
    }
  }

  private async copy(from: string, to: string): Promise<void> {
    if (!(await fs.lstat(from)).isFile()) throw new Error(`${basename(from)} is not a file.`)
    await fs.mkdir(dirname(to), { recursive: true, mode: 0o700 })
    await fs.copyFile(from, `${to}.tmp`)
    await fs.rename(`${to}.tmp`, to)
  }
  private async writeJson(path: string, value: unknown): Promise<void> {
    await fs.writeFile(`${path}.tmp`, JSON.stringify(value), { mode: 0o600 })
    await fs.rename(`${path}.tmp`, path)
  }

  private async push(there: string, m: Meeting, local: Content, remote: Manifest | null): Promise<void> {
    await fs.mkdir(there, { recursive: true })
    const had = new Map(remote?.files.map((f) => [f.path, f.sig]))
    for (const f of local.files) if (had.get(f.path) !== f.sig) await this.copy(join(m.dir, f.path), join(there, 'files', f.path))
    const digest = digestOf(local)
    await this.writeJson(join(there, 'meeting.json'), { deleted: false, digest, ...local })
    const kept = new Set(local.files.map((f) => f.path))
    for (const path of had.keys()) if (!kept.has(path)) await fs.rm(join(there, 'files', path), { force: true })
    this.setMark(m.id, { digest, files: [...kept] })
    this.service.touched(m.id)
  }

  private async pull(there: string, id: string, meeting: Meeting | null, remote: Manifest): Promise<void> {
    const dir = meeting?.dir ?? join(this.service.root(), id)
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    const mine = new Map((meeting ? (await this.read(meeting)).files : []).map((f) => [f.path, f.sig]))
    for (const f of remote.files) if (mine.get(f.path) !== f.sig) await this.copy(join(there, 'files', f.path), join(dir, f.path))
    // only what was shared before and is gone now is removed here
    const kept = new Set(remote.files.map((f) => f.path))
    for (const path of this.mark(id)?.files ?? []) if (safe(path) && !kept.has(path)) await fs.rm(join(dir, path), { force: true })
    const r = remote.meeting
    this.store.save({
      ...(meeting ?? { id, folderId: null, projectId: null, transcriptError: '', dir }),
      title: r.title, state: r.state, mode: r.mode, createdAt: r.createdAt, durationMs: r.durationMs, language: r.language, transcript: r.transcript === 'running' ? 'cancelled' : r.transcript
    })
    const events = new Set(remote.events.map((e) => e.id))
    for (const e of this.store.events(id)) if (!events.has(e.id)) this.store.removeEvent(e.id)
    for (const e of remote.events) this.store.saveEvent({ ...e, meetingId: id })
    this.store.clearSegments(id)
    for (const s of remote.segments) this.store.saveSegment({ ...s, meetingId: id })
    this.store.setSpeakers(id, remote.speakers)
    this.setMark(id, { digest: remote.digest, files: [...kept] })
    this.service.touched(id)
  }
}
