import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { CONTEXT_DOC, buildGraph, cleanRelPath, isAttachment, isMarkdown, MAX_ATTACHMENT_BYTES, MAX_DOC_BYTES, parseLinks, resolveWiki, rewriteLinks, stem, type Graph, type KbContent, type KbDoc, type KbHit, type KbLinks, type KbListing } from '@shared/projects'
import type { DocRow, SqliteProjectStore } from './store'

export const hashOf = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')

/**
 * A path under `root` that really stays under it: the text is checked, and so is where the nearest existing part of it leads, so a
 * symbolic link cannot carry a read or a write outside the folder.
 */
export function insideRoot(root: string, rel: string): string {
  const clean = cleanRelPath(rel)
  if (!clean) throw new Error(`Not a path inside the folder: ${rel}`)
  const full = join(root, ...clean.split('/'))
  const base = realpathSync(root)
  let at = full
  while (!existsSync(at) && dirname(at) !== at) at = dirname(at)
  const real = realpathSync(at)
  if (real !== base && !real.startsWith(base + sep)) throw new Error(`That path leads outside the folder: ${rel}`)
  return full
}

export function writeAtomic(file: string, data: Buffer | string): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = join(dirname(file), `.uterm-${randomUUID()}.tmp`)
  try { writeFileSync(tmp, data); renameSync(tmp, file) } catch (e) { rmSync(tmp, { force: true }); throw e }
}

export class ChangedOnDisk extends Error {
  constructor() { super('The file changed on disk since you opened it.') }
}

/**
 * One knowledge base: real files in a folder, and an index of them in the database. The files are the content; the index (ids, links,
 * search) follows them, whoever wrote them (uTerm, an agent or another editor).
 */
export class KnowledgeBase {
  constructor(private store: SqliteProjectStore, readonly projectId: string, readonly root: string, private trash: (path: string) => Promise<void>) {}

  ready(): boolean { try { return statSync(this.root).isDirectory() } catch { return false } }
  private need(): void { if (!this.ready()) throw new Error(`The knowledge base folder is not there: ${this.root}`) }
  path(rel: string): string { this.need(); return insideRoot(this.root, rel) }

  /** Every file and folder under the root; hidden ones and symbolic links are left alone. */
  private walk(): { files: Array<{ path: string; size: number; mtime: number }>; folders: string[] } {
    const files: Array<{ path: string; size: number; mtime: number }> = []; const folders: string[] = []
    const visit = (dir: string, rel: string, depth: number): void => {
      if (depth > 12 || files.length > 5000) return
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.name === 'node_modules' || e.isSymbolicLink()) continue
        const path = cleanRelPath(rel ? `${rel}/${e.name}` : e.name)
        if (!path) continue
        const full = join(dir, e.name)
        if (e.isDirectory()) { folders.push(path); visit(full, path, depth + 1); continue }
        if (!e.isFile() || (!isMarkdown(path) && !isAttachment(path))) continue
        const st = statSync(full)
        if (st.size > (isMarkdown(path) ? MAX_DOC_BYTES : MAX_ATTACHMENT_BYTES)) continue
        files.push({ path, size: st.size, mtime: Math.round(st.mtimeMs) })
      }
    }
    visit(this.root, '', 0)
    return { files, folders }
  }

  private index(id: string, path: string, data: Buffer, mtime: number): void {
    const doc = isMarkdown(path); const text = doc ? data.toString('utf8') : null
    this.store.putDoc({ id, projectId: this.projectId, path, kind: doc ? 'doc' : 'attachment', hash: hashOf(data), size: data.length, mtime }, text, text === null ? [] : parseLinks(text, path))
  }

  /** Brings the index in line with the folder. A folder that is not there changes nothing: it is unreachable, not emptied. */
  scan(): boolean {
    if (!this.ready()) return false
    const { files } = this.walk()
    const rows = new Map(this.store.docs(this.projectId).map((d) => [d.path, d]))
    const present = new Set(files.map((f) => f.path))
    const gone = [...rows.values()].filter((d) => !present.has(d.path))
    let changed = false
    for (const f of files) {
      const row = rows.get(f.path)
      if (row && row.size === f.size && row.mtime === f.mtime) continue
      const data = readFileSync(join(this.root, f.path))
      if (row && row.hash === hashOf(data)) { this.store.putDoc({ ...row, mtime: f.mtime, size: f.size }, row.kind === 'doc' ? data.toString('utf8') : null, row.kind === 'doc' ? parseLinks(data.toString('utf8'), f.path) : []); continue }
      // a new path with the content of a file that vanished is that file, renamed: it keeps its id
      const moved = row ? -1 : gone.findIndex((g) => g.hash === hashOf(data))
      const id = row?.id ?? (moved >= 0 ? gone.splice(moved, 1)[0]!.id : randomUUID())
      this.index(id, f.path, data, f.mtime); changed = true
    }
    for (const g of gone) { this.store.removeDoc(g.id); changed = true }
    return changed
  }

  private info(d: DocRow): KbDoc { return { id: d.id, path: d.path, kind: d.kind, title: stem(d.path), size: d.size, mtime: d.mtime } }
  list(): KbListing { return { docs: this.store.docs(this.projectId).map((d) => this.info(d)), folders: this.ready() ? this.walk().folders.sort() : [] } }
  private row(id: string): DocRow { const d = this.store.doc(id); if (!d || d.projectId !== this.projectId) throw new Error('That document is not in this knowledge base.'); return d }

  read(id: string): KbContent {
    const d = this.row(id)
    const data = readFileSync(this.path(d.path))
    return { id, path: d.path, text: data.toString('utf8'), hash: hashOf(data) }
  }
  /** Saves over the version the editor was showing, and only over that one. */
  write(id: string, text: string, baseHash: string): { hash: string } {
    const d = this.row(id); const file = this.path(d.path)
    const now = existsSync(file) ? hashOf(readFileSync(file)) : null
    const next = hashOf(text)
    if (now !== next) {
      if (now !== null && now !== baseHash) throw new ChangedOnDisk()
      writeAtomic(file, text)
    }
    this.index(id, d.path, Buffer.from(text), Math.round(statSync(file).mtimeMs))
    return { hash: next }
  }
  create(rel: string, text = ''): DocRow {
    const path = isMarkdown(rel) ? rel : `${rel}.md`
    const file = this.path(path); const clean = cleanRelPath(path)!
    if (existsSync(file)) throw new Error(`There is already a file at ${clean}.`)
    return this.put(clean, Buffer.from(text))
  }
  /** Writes a file (new or not) and indexes it. `id` keeps the identity another computer gave it. */
  put(rel: string, data: Buffer, id?: string): DocRow {
    const file = this.path(rel); const path = cleanRelPath(rel)!
    writeAtomic(file, data)
    const existing = this.store.docAt(this.projectId, path)
    if (existing && id && existing.id !== id) this.store.rekey(existing.id, id)
    const useId = id ?? existing?.id ?? randomUUID()
    this.index(useId, path, data, Math.round(statSync(file).mtimeMs))
    return this.store.doc(useId)!
  }
  mkdir(rel: string): void { mkdirSync(this.path(rel), { recursive: true }) }

  /** Renames or moves a document, attachment or folder, and rewrites the wikilinks that would otherwise break. */
  private keep(rel: string): void { if (cleanRelPath(rel)?.toLowerCase() === CONTEXT_DOC.toLowerCase()) throw new Error(`${CONTEXT_DOC} is where the project starts: it cannot be renamed, moved or deleted.`) }
  move(from: string, to: string): { rewritten: number } {
    this.keep(from)
    const src = this.path(from); const a = cleanRelPath(from)!
    const isDir = lstatSync(src).isDirectory()
    const b = cleanRelPath(!isDir && isMarkdown(a) && !isMarkdown(to) ? `${to}.md` : to)
    if (!b) throw new Error(`Not a valid name: ${to}`)
    if (a === b) return { rewritten: 0 }
    const dst = this.path(b)
    if (existsSync(dst) && a.toLowerCase() !== b.toLowerCase()) throw new Error(`There is already something at ${b}.`)
    if (isDir && b.startsWith(`${a}/`)) throw new Error('A folder cannot go inside itself.')
    this.scan()
    const before = this.store.docs(this.projectId).map((d) => ({ id: d.id, path: d.path }))
    const after = before.map((d) => ({ id: d.id, path: d.path === a ? b : isDir && d.path.startsWith(`${a}/`) ? b + d.path.slice(a.length) : d.path }))
    mkdirSync(dirname(dst), { recursive: true })
    renameSync(src, dst)
    for (const d of after) if (d.path !== before.find((x) => x.id === d.id)!.path) this.store.movePath(d.id, d.path)
    let rewritten = 0
    for (const d of after) {
      if (!isMarkdown(d.path)) continue
      const file = join(this.root, d.path)
      const was = before.find((x) => x.id === d.id)!.path
      const r = rewriteLinks(readFileSync(file, 'utf8'), before, after, was, d.path)
      if (!r.changed) { if (was !== d.path) this.index(d.id, d.path, readFileSync(file), Math.round(statSync(file).mtimeMs)); continue }
      writeAtomic(file, r.text); rewritten += r.changed
      this.index(d.id, d.path, Buffer.from(r.text), Math.round(statSync(file).mtimeMs))
    }
    return { rewritten }
  }
  /** Sends a file or folder to the system's trash. */
  async remove(rel: string): Promise<void> { this.keep(rel); const p = this.path(rel); if (existsSync(p)) await this.trash(p); this.scan() }

  attach(name: string, data: Buffer): string {
    const safe = name.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+/, '') || 'file.png'
    if (!isAttachment(safe)) throw new Error('Only images and PDF files can be attached.')
    if (data.length > MAX_ATTACHMENT_BYTES) throw new Error(`An attachment can be up to ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`)
    const dot = safe.lastIndexOf('.')
    let path = `attachments/${safe}`
    for (let n = 2; existsSync(this.path(path)); n++) path = `attachments/${safe.slice(0, dot)}-${n}${safe.slice(dot)}`
    this.put(path, data)
    return path
  }

  search(query: string): KbHit[] { return this.store.search(this.projectId, query).map((h) => ({ ...h, title: stem(h.path) })) }

  links(id: string): KbLinks {
    const me = this.row(id)
    const docs = this.store.docs(this.projectId); const all = this.store.links(this.projectId)
    const outgoing = all.filter((l) => l.docId === id).map((l) => {
      if (l.kind === 'diagram') return { target: l.target, kind: 'diagram' as const, id: l.target, status: 'ok' as const, line: l.line, excerpt: l.excerpt }
      const r = resolveWiki(l.target, docs)
      return { target: l.target.replace(/^\//, ''), kind: 'doc' as const, id: r.doc?.id ?? null, status: r.status, line: l.line, excerpt: l.excerpt }
    })
    const backlinks = all.filter((l) => l.kind === 'wiki' && l.docId !== id && resolveWiki(l.target, docs).doc?.id === me.id).map((l) => {
      const d = docs.find((x) => x.id === l.docId)!
      return { id: d.id, path: d.path, title: stem(d.path), line: l.line, excerpt: l.excerpt }
    })
    return { backlinks, outgoing }
  }

  graph(diagrams: Array<{ id: string; name: string; kind: 'flow' | 'er' }>, projectDiagrams: string[]): Graph {
    const links = this.store.links(this.projectId)
    const docs = this.store.docs(this.projectId).filter((d) => d.kind === 'doc').map((d) => ({ id: d.id, path: d.path, links: links.filter((l) => l.docId === d.id) }))
    const shown = new Set([...projectDiagrams, ...links.filter((l) => l.kind === 'diagram').map((l) => l.target)])
    return buildGraph(docs, diagrams.filter((d) => shown.has(d.id)))
  }
}
