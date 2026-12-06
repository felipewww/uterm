import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { CloudConflict } from '@shared/cloud'
import { baseName, cleanRelPath, CONTEXT_DOC, dirName, isAttachment, isMarkdown, MAX_ATTACHMENT_BYTES, MAX_DOC_BYTES, stem, type ProjectView } from '@shared/projects'
import type { DocRow, SqliteProjectStore, SyncLink } from '../projects/store'
import type { ProjectService } from '../projects/service'
import { CloudHttpError, type RemoteApi, type RemoteItem } from './api'

/** What travels for a project itself. Folders of this computer, connections, sessions and tabs never do. */
interface Meta { name: string; description: string; badge: string; color: string; folders: string[]; diagrams: string[] }

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
const gone = (e: unknown): boolean => e instanceof CloudHttpError && (e.status === 404 || e.status === 410)
const stale = (e: unknown): boolean => e instanceof CloudHttpError && e.status === 409
const TYPES = new Set(['project', 'document', 'attachment'])

export interface ProjectSyncDeps {
  target: 'cloud' | 'folder'
  projects: ProjectService
  api: RemoteApi
  online: () => boolean
  /** Associated diagrams go with a synced project. */
  syncDiagrams: (ids: string[]) => void
  say: (text: string) => void
  changed: () => void
  debounceMs?: number
}

/**
 * Keeps synced projects and their documents in step with one destination. The Markdown file on disk is the local content; a link only
 * remembers the version and hash both sides agreed on. A pass compares the three (file, link, remote) and moves what changed on one
 * side to the other; what changed on both becomes a conflict. Because it compares states, running it twice changes nothing, which is
 * what keeps the folder watcher and the remote events from feeding each other.
 */
export class ProjectSync {
  private chain: Promise<void> = Promise.resolve()
  private timer: NodeJS.Timeout | null = null
  constructor(private d: ProjectSyncDeps) {}
  private get store(): SqliteProjectStore { return this.d.projects.store }
  private get t(): 'cloud' | 'folder' { return this.d.target }

  /** Something changed, here or there. */
  poke(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = null; void this.pass() }, this.d.debounceMs ?? 1200)
    this.timer.unref?.()
  }
  dispose(): void { if (this.timer) clearTimeout(this.timer) }
  pass(): Promise<void> {
    this.chain = this.chain.then(() => this.once()).catch((e) => this.d.say(`Syncing a project failed: ${(e as Error).message}`))
    return this.chain
  }
  /** The version held of a document, when it is one of ours (the live channel starts from it). */
  since(id: string): number | null { return this.store.syncLink(this.t, id)?.version ?? null }
  forgetAll(): void { this.store.dropSync(this.t); this.setIgnored(new Set()) }
  /** The project was removed here: the remote copy stays, and must not come back by itself. */
  removed(projectId: string): void {
    if (this.store.syncLink(this.t, projectId)) this.setIgnored(this.ignored().add(projectId))
    this.store.dropSync(this.t, projectId)
  }
  private ignored(): Set<string> { return new Set(this.store.ignoredSync(this.t)) }
  private setIgnored(s: Set<string>): void { this.store.setIgnoredSync(this.t, [...s]) }

  private async once(): Promise<void> {
    if (!this.d.online()) return
    const items = (await this.d.api.index()).items.filter((i) => TYPES.has(i.type))
    const remoteProjects = new Map(items.filter((i) => i.type === 'project').map((i) => [i.id, i]))
    const ignored = this.ignored()
    // a project made on another computer appears here, with no folder until one is chosen
    for (const it of remoteProjects.values()) {
      if (it.deletedAt || ignored.has(it.id) || this.store.get(it.id)) continue
      this.store.create({ id: it.id, name: it.name, createdAt: it.createdAt })
      this.store.setLocal(it.id, { sync: true })
      this.d.projects.touched(it.id)
    }
    for (const p of this.d.projects.list()) {
      if (!p.sync) { if (this.store.syncLink(this.t, p.id)) this.store.dropSync(this.t, p.id); continue }
      if (ignored.delete(p.id)) this.setIgnored(ignored)
      const remote = remoteProjects.get(p.id)
      if (remote?.deletedAt) {
        this.store.dropSync(this.t, p.id); this.store.setLocal(p.id, { sync: false }); this.d.projects.touched(p.id)
        this.d.say(`“${p.name}” was removed from sync elsewhere. Everything stays on this computer.`)
        continue
      }
      try {
        if (p.kbReady) this.d.projects.open(p.id) // indexes, and watches what agents and other editors write
        await this.project(p.id, remote)
        if (this.d.projects.require(p.id).kbReady) await this.documents(p.id, items.filter((i) => i.type !== 'project' && i.meta.projectId === p.id))
      } catch (e) {
        if (!(e instanceof CloudHttpError)) throw e
        this.d.say(`“${p.name}” could not be synced: ${e.message}`)
      }
    }
    this.d.changed()
  }

  // ---- the project itself: merged field by field against what both sides last agreed on
  private localMeta(v: ProjectView): Meta {
    const folders = v.kbReady ? this.d.projects.kb(v.id).list().folders : this.store.folders(v.id)
    return { name: v.name, description: v.description, badge: v.badge, color: v.color, folders: [...folders].sort(), diagrams: [...v.diagramIds].sort() }
  }
  private async project(id: string, remote: RemoteItem | undefined): Promise<void> {
    const v = this.d.projects.require(id)
    const link = this.store.syncLink(this.t, id)
    const mine = this.localMeta(v)
    const body = (m: Meta) => ({ description: m.description, badge: m.badge, color: m.color, folders: m.folders, diagrams: m.diagrams })
    const put = (version: number, base: Meta): void => this.store.putSyncLink({ target: this.t, id, projectId: id, kind: 'project', version, hash: null, path: null, base: JSON.stringify(base) })
    if (mine.diagrams.length) this.d.syncDiagrams(mine.diagrams)
    if (!remote) {
      if (link) return // not listed (an old removal): nothing is recreated behind your back
      const r = await this.d.api.create({ id, type: 'project', name: mine.name, meta: {}, content: body(mine) })
      put(r.version, mine)
      return
    }
    const base = link?.base ? JSON.parse(link.base) as Meta : null
    let theirs = base
    let version = link?.version ?? 0
    if (!link || remote.version > link.version || (base && remote.name !== base.name)) {
      const full = await this.d.api.get(id)
      const c = (full.content ?? {}) as Partial<Meta>
      theirs = {
        name: full.name, description: String(c.description ?? ''), badge: String(c.badge ?? '').slice(0, 24), color: /^#[0-9a-fA-F]{6}$/.test(String(c.color)) ? String(c.color) : '',
        folders: (Array.isArray(c.folders) ? c.folders : []).map((f) => cleanRelPath(String(f))).filter((f): f is string => !!f).sort(),
        diagrams: (Array.isArray(c.diagrams) ? c.diagrams : []).map(String).sort()
      }
      version = full.version
    }
    const pick = <K extends 'name' | 'description' | 'badge' | 'color'>(k: K): string => (!theirs ? mine[k] : !base || mine[k] === (base[k] ?? '') ? theirs[k] : mine[k])
    const list = (k: 'folders' | 'diagrams'): string[] => {
      const b = new Set(base?.[k] ?? []); const m = new Set(mine[k]); const th = new Set(theirs?.[k] ?? [])
      return [...new Set([...m, ...th])].filter((x) => (b.has(x) ? m.has(x) && th.has(x) : true)).sort()
    }
    const merged: Meta = { name: pick('name'), description: pick('description'), badge: pick('badge'), color: pick('color'), folders: list('folders'), diagrams: list('diagrams') }
    if (JSON.stringify(merged) !== JSON.stringify(mine)) {
      this.store.update(id, { name: merged.name, description: merged.description, badge: merged.badge, color: merged.color })
      this.store.setDiagrams(id, merged.diagrams)
      this.store.setFolders(id, merged.folders)
      if (v.kbReady) {
        const kb = this.d.projects.kb(id)
        for (const f of merged.folders) if (!mine.folders.includes(f)) kb.mkdir(f)
        for (const f of mine.folders.filter((x) => !merged.folders.includes(x)).reverse()) { try { rmdirSync(kb.path(f)) } catch { /* not empty: it stays */ } }
      }
      if (merged.diagrams.length) this.d.syncDiagrams(merged.diagrams)
      this.d.projects.touched(id)
    }
    if (theirs && JSON.stringify(body(merged)) !== JSON.stringify(body(theirs))) version = (await this.d.api.put(id, version, body(merged))).version
    if (theirs && merged.name !== theirs.name) await this.d.api.patch(id, { name: merged.name })
    put(version, merged)
  }

  // ---- documents and attachments
  private bytesOf(content: unknown, kind: string): Buffer {
    const c = (content ?? {}) as { text?: unknown; base64?: unknown }
    return kind === 'attachment' ? Buffer.from(String(c.base64 ?? ''), 'base64') : Buffer.from(String(c.text ?? ''), 'utf8')
  }
  private contentOf(data: Buffer, kind: string): unknown { return kind === 'attachment' ? { base64: data.toString('base64') } : { text: data.toString('utf8') } }
  private link(doc: DocRow, version: number, metaRev: number, hash: string | null, conflict: SyncLink['conflict'] = null): void {
    this.store.putSyncLink({ target: this.t, id: doc.id, projectId: doc.projectId, kind: doc.kind === 'attachment' ? 'attachment' : 'document', version, metaRev, hash, path: doc.path, conflict })
  }

  private async documents(projectId: string, items: RemoteItem[]): Promise<void> {
    const kb = this.d.projects.kb(projectId)
    const attachments = this.d.projects.require(projectId).syncAttachments
    const carries = (d: { kind: string; size: number }) => (d.kind === 'attachment' ? attachments && d.size <= MAX_ATTACHMENT_BYTES : d.size <= MAX_DOC_BYTES)
    const remote = new Map(items.map((i) => [i.id, i]))
    const links = this.store.syncLinks(this.t, projectId).filter((l) => l.kind !== 'project')
    let touched = false
    // many files gone at once looks like a branch switch or a moved folder, not like someone deleting documents
    const missing = links.filter((l) => !this.store.doc(l.id)).length
    const massive = missing > 10 && missing > links.length / 2
    if (massive) this.d.say(`${missing} synced documents are missing from the knowledge base. Their removal was not sent.`)

    for (const l of links) {
      const it = remote.get(l.id)
      const local = this.store.doc(l.id)
      if (!it) continue
      if (it.deletedAt) {
        this.store.removeSync(this.t, l.id)
        if (!local) continue
        if (local.hash === l.hash) { await kb.remove(local.path); touched = true }
        else { this.store.rekey(local.id, randomUUID()); this.d.say(`“${local.path}” was removed elsewhere but has changes here, so it was kept.`) }
        continue
      }
      if (!local) {
        // edited there after being removed here, or the entry document, which is never removed: fetched again below
        if (it.version > l.version || l.path === CONTEXT_DOC) this.store.removeSync(this.t, l.id)
        else if (!massive) { await this.d.api.remove(l.id).catch((e) => { if (!gone(e)) throw e }); this.store.removeSync(this.t, l.id) }
        continue
      }
      if (!carries(local)) continue
      let path = local.path
      let metaRev = l.metaRev
      if (l.path && local.path !== l.path) metaRev = (await this.d.api.patch(l.id, { name: baseName(local.path), meta: { projectId, path: local.path } })).metaRev
      else if (it.metaRev > l.metaRev) {
        const to = cleanRelPath(String(it.meta.path ?? ''))
        if (to && to !== path && this.allowed(to, l.kind) && !existsSync(kb.path(to))) {
          mkdirSync(dirname(kb.path(to)), { recursive: true }); renameSync(kb.path(path), kb.path(to)); this.store.movePath(local.id, to); path = to; touched = true
        }
        metaRev = it.metaRev
      }
      const doc = { ...local, path }
      const dirty = local.hash !== l.hash
      if (l.conflict) {
        if (it.version > l.conflict.version) { const f = await this.d.api.get(l.id); this.link(doc, l.version, metaRev, l.hash, { version: f.version, data: this.bytesOf(f.content, l.kind).toString('base64') }) }
        continue
      }
      if (it.version > l.version) {
        const full = await this.d.api.get(l.id)
        const data = this.bytesOf(full.content, l.kind)
        const now = sha(readFileSync(kb.path(path))) // read again, right before writing: an agent may be at work
        if (sha(data) === now) this.link(doc, full.version, metaRev, now)
        else if (now !== l.hash) this.conflict(doc, full.version, metaRev, l.hash, data)
        else { kb.put(path, data, l.id); this.link(doc, full.version, metaRev, sha(data)); touched = true }
      } else if (dirty) {
        const data = readFileSync(kb.path(path))
        try { const r = await this.d.api.put(l.id, l.version, this.contentOf(data, l.kind)); this.link(doc, r.version, metaRev, sha(data)) } catch (e) {
          if (!stale(e)) throw e
          const full = await this.d.api.get(l.id)
          this.conflict(doc, full.version, metaRev, l.hash, this.bytesOf(full.content, l.kind))
        }
      } else if (path !== l.path || metaRev !== l.metaRev) this.link(doc, l.version, metaRev, l.hash)
    }

    // made elsewhere
    for (const it of items) {
      if (it.deletedAt || this.store.syncLink(this.t, it.id)) continue
      const path = cleanRelPath(String(it.meta.path ?? ''))
      if (!path || !this.allowed(path, it.type) || (it.type === 'attachment' && !attachments)) continue
      if (this.store.docs(projectId).some((d) => d.path !== path && d.path.toLowerCase() === path.toLowerCase())) { this.d.say(`“${path}” differs only in letter case from a file here, so it was not brought in.`); continue }
      const full = await this.d.api.get(it.id)
      const data = this.bytesOf(full.content, it.type)
      const same = this.store.docAt(projectId, path)
      const byId = this.store.doc(it.id)
      if (byId && byId.path !== path) { this.link(byId, 0, it.metaRev, null); continue } // known under another name: compared on the next pass
      if (same) {
        if (same.id !== it.id) this.store.rekey(same.id, it.id)
        const doc = { ...same, id: it.id }
        if (same.hash === sha(data)) this.link(doc, full.version, full.metaRev, same.hash)
        else this.conflict(doc, full.version, full.metaRev, null, data)
      } else if (existsSync(kb.path(path))) continue
      else { const doc = kb.put(path, data, it.id); this.link(doc, full.version, full.metaRev, sha(data)); touched = true }
    }

    // made here
    for (const doc of this.store.docs(projectId)) {
      if (this.store.syncLink(this.t, doc.id) || !carries(doc)) continue
      const data = readFileSync(kb.path(doc.path))
      const type = doc.kind === 'attachment' ? 'attachment' : 'document'
      try {
        const r = await this.d.api.create({ id: doc.id, type, name: baseName(doc.path), meta: { projectId, path: doc.path }, content: this.contentOf(data, type) })
        this.link(doc, r.version, r.metaRev, sha(data))
      } catch (e) {
        if (!stale(e)) { if (!(e instanceof CloudHttpError)) throw e; this.d.say(`“${doc.path}” was not accepted: ${e.message}`); continue }
        this.store.rekey(doc.id, randomUUID()); this.poke() // the id is taken (a copied folder): a new one, next pass
      }
    }
    if (touched) this.d.projects.touched(projectId)
  }
  private allowed(path: string, type: string): boolean { return type === 'attachment' ? isAttachment(path) : isMarkdown(path) }

  // ---- conflicts
  private conflict(doc: DocRow, version: number, metaRev: number, hash: string | null, remote: Buffer): void {
    this.link(doc, version, metaRev, hash, { version, data: remote.toString('base64') })
    this.d.say(`“${doc.path}” was changed in two places. The file here was not touched; choose which version stays.`)
  }
  conflicts(): CloudConflict[] {
    return this.store.syncLinks(this.t).flatMap((l) => (l.conflict ? [{ id: l.id, name: l.path ?? 'document', kind: 'doc' as const, remoteVersion: l.conflict.version, since: l.updatedAt ?? Date.now() }] : []))
  }
  async resolve(id: string, keep: 'mine' | 'cloud'): Promise<void> {
    const l = this.store.syncLink(this.t, id); const doc = this.store.doc(id)
    if (!l?.conflict || !doc) return
    const kb = this.d.projects.kb(doc.projectId)
    const mine = readFileSync(kb.path(doc.path))
    if (keep === 'mine') {
      const r = await this.d.api.put(id, l.conflict.version, this.contentOf(mine, l.kind))
      this.link(doc, r.version, l.metaRev, sha(mine))
    } else {
      const theirs = Buffer.from(l.conflict.data, 'base64')
      const dir = dirName(doc.path)
      const ext = baseName(doc.path).slice(stem(doc.path).length) || '.md'
      let copy = ''
      for (let n = 1; ; n++) { copy = `${dir ? `${dir}/` : ''}${stem(doc.path)} (my copy${n > 1 ? ` ${n}` : ''})${ext}`; if (!existsSync(kb.path(copy))) break }
      kb.put(copy, mine)
      kb.put(doc.path, theirs, id)
      this.link(doc, l.conflict.version, l.metaRev, sha(theirs))
    }
    this.d.projects.touched(doc.projectId)
    this.d.changed()
  }
}
