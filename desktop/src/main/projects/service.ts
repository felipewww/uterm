import { watch, type FSWatcher } from 'chokidar'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { CONTEXT_DOC, CONTEXT_INLINE_BYTES, type ProjectLocal, type ProjectView } from '@shared/projects'
import { insideRoot, KnowledgeBase } from './kb'
import type { SqliteProjectStore } from './store'

export interface ProjectDeps {
  /** Where uTerm keeps the knowledge bases (one folder per project). Nothing is written into the project's own folder. */
  kbRoot: string
  store: SqliteProjectStore
  /** Moves a file to the system's trash (never a plain delete). */
  trash: (path: string) => Promise<void>
  /** A knowledge base changed (on disk or through uTerm), or the projects themselves did. */
  changed: (projectId: string | null) => void
}

const contextTemplate = (name: string): string => `# ${name}

Where this project starts: the first thing its agents read, and the centre of its graph. Keep it short and link the rest from here (type @ to pick a document or a diagram).

## What it is

## Repositories and what each one does

## Conventions and business rules

## Constraints
`

export class ProjectService {
  private readonly watchers = new Map<string, { w: FSWatcher; root: string; t: NodeJS.Timeout | null }>()
  private readonly listeners = new Set<(projectId: string) => void>()
  constructor(private d: ProjectDeps) {}
  get store(): SqliteProjectStore { return this.d.store }
  /** Called whenever the content of a knowledge base or a project changed here (what the sync sends). */
  onLocalChange(fn: (projectId: string) => void): void { this.listeners.add(fn) }
  touched(projectId: string): void { this.d.changed(projectId); for (const fn of this.listeners) fn(projectId) }

  view(id: string): ProjectView | null {
    const p = this.store.get(id); if (!p) return null
    const kbPath = join(this.d.kbRoot, p.id)
    // made when there is nothing to lose: a folder that vanished while documents were indexed must not read as "all deleted"
    if (!existsSync(kbPath) && !this.store.docs(id).length) mkdirSync(kbPath, { recursive: true })
    return { ...p, ...this.store.local(id), kbPath, kbReady: isDir(kbPath), diagramIds: this.store.diagramIds(id), connectionIds: this.store.connectionIds(id) }
  }
  list(): ProjectView[] { return this.store.list().map((p) => this.view(p.id)!) }
  require(id: string): ProjectView { const v = this.view(id); if (!v) throw new Error('Unknown project.'); return v }

  private checkDir(dir: string): string {
    if (!isAbsolute(dir) || !isDir(dir)) throw new Error(`Folder does not exist: ${dir}`)
    return dir.replace(/(.)[/\\]+$/, '$1')
  }
  create(a: { name: string; description?: string; dir?: string | null }): ProjectView {
    const dir = a.dir ? this.checkDir(a.dir) : null
    const p = this.store.create({ name: a.name, description: a.description })
    if (dir) this.store.setLocal(p.id, { dir })
    const kb = this.kb(p.id)
    kb.put(CONTEXT_DOC, Buffer.from(contextTemplate(p.name)))
    this.touched(p.id)
    return this.require(p.id)
  }
  update(a: { id: string; badge?: string; color?: string; name?: string; description?: string; dir?: string | null; shareHistory?: boolean; sync?: boolean; syncAttachments?: boolean }): ProjectView {
    this.require(a.id)
    this.store.update(a.id, { ...(a.name !== undefined ? { name: a.name } : {}), ...(a.description !== undefined ? { description: a.description } : {}), ...(a.badge !== undefined ? { badge: a.badge } : {}), ...(a.color !== undefined ? { color: a.color } : {}) })
    const local: Partial<ProjectLocal> = {}
    if (a.dir !== undefined) local.dir = a.dir ? this.checkDir(a.dir) : null
    for (const k of ['shareHistory', 'sync', 'syncAttachments'] as const) if (a[k] !== undefined) local[k] = a[k]
    this.store.setLocal(a.id, local)
    this.touched(a.id)
    return this.require(a.id)
  }
  /** Set by the sync: a removed project must not be brought back from the other side. */
  onRemoved?: (projectId: string) => void
  remove(id: string): void {
    this.unwatch(id); this.onRemoved?.(id)
    const kbPath = this.require(id).kbPath!
    this.store.remove(id)
    if (isDir(kbPath)) void this.d.trash(kbPath).catch(() => undefined) // the documents go to the system trash, the project folder is not touched
    this.touched(id)
  }
  link(id: string, kind: 'diagram' | 'connection', ref: string, on: boolean): void {
    this.require(id)
    if (kind === 'diagram') this.store.linkDiagram(id, ref, on); else this.store.linkConnection(id, ref, on)
    this.touched(id)
  }

  kb(id: string): KnowledgeBase {
    const v = this.require(id)
    return new KnowledgeBase(this.store, id, v.kbPath!, this.d.trash)
  }
  /** Indexes the knowledge base and starts watching it. */
  open(id: string): void {
    const v = this.view(id)
    if (!v?.kbPath || !v.kbReady) return
    const kb = this.kb(id)
    // deleted outside uTerm: made again. A synced project gets its own back from the other side instead.
    if (!v.sync && !existsSync(join(v.kbPath, CONTEXT_DOC))) kb.put(CONTEXT_DOC, Buffer.from(contextTemplate(v.name)))
    if (kb.scan()) this.touched(id)
    if (this.watchers.get(id)?.root === v.kbPath) return
    this.unwatch(id)
    const w = watch(v.kbPath, { ignoreInitial: true, followSymlinks: false, ignored: (p: string) => relative(v.kbPath!, p).split(sep).some((s) => (s.startsWith('.') && s !== '..') || s === 'node_modules') })
    const entry = { w, root: v.kbPath, t: null as NodeJS.Timeout | null }
    w.on('all', () => {
      if (entry.t) clearTimeout(entry.t)
      entry.t = setTimeout(() => { entry.t = null; try { if (kb.scan()) this.touched(id); else this.d.changed(id) } catch { /* the folder is in the middle of changing: the next event reads it */ } }, 300)
    })
    w.on('error', () => undefined)
    this.watchers.set(id, entry)
  }
  private unwatch(id: string): void { const e = this.watchers.get(id); if (!e) return; if (e.t) clearTimeout(e.t); void e.w.close(); this.watchers.delete(id) }
  close(): void { for (const id of [...this.watchers.keys()]) this.unwatch(id) }

  // ---- the project folder: only a reference for the agents; uTerm does not browse or edit it
  private root(id: string): string {
    const v = this.require(id)
    if (!v.dir || !isDir(v.dir)) throw new Error('The project folder is not set, or is not there.')
    return v.dir
  }
  /** Where the sessions of the project start. */
  folderOf(id: string): string { return this.root(id) }
  /** Folders with a git repository, near the top of the project folder. */
  repositories(id: string): string[] {
    const root = this.root(id); const found: string[] = []
    const visit = (dir: string, rel: string, depth: number): void => {
      if (existsSync(join(dir, '.git'))) { found.push(rel || '.'); if (rel) return }
      if (depth >= 2 || found.length >= 50) return
      for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') visit(join(dir, e.name), rel ? `${rel}/${e.name}` : e.name, depth + 1)
    }
    visit(root, '', 0)
    return found
  }

  /** What an agent of this project is told when it starts: where things are, and the context document itself when it is small. */
  context(id: string): string | null {
    const v = this.view(id); if (!v) return null
    const file = v.kbPath ? join(v.kbPath, CONTEXT_DOC) : null
    let repos: string[] = []
    try { repos = this.repositories(id) } catch { /* no folder on this computer, or one that cannot be read */ }
    let body: string | null = null; let there = false
    try {
      if (file && v.kbPath) { const safe = insideRoot(v.kbPath, CONTEXT_DOC); there = existsSync(safe); if (there && statSync(safe).size <= CONTEXT_INLINE_BYTES) body = readFileSync(safe, 'utf8') }
    } catch { /* a missing knowledge base is said below */ }
    return [
      `UTERM PROJECT. This session belongs to the project "${v.name}".${v.description ? ` ${v.description}` : ''}`,
      v.dir && isDir(v.dir) ? `Project folder: ${v.dir}${repos.length ? `\nRepositories in it: ${repos.join(', ')}` : ''}\nTo understand the project, read the README files there (and in each repository) before exploring the code.` : null,
      v.kbPath ? `Knowledge base (Markdown, linked with [[wikilinks]]): ${v.kbPath}` : null,
      'Read what you need on demand, from the files or with the uterm MCP tools (get_project, search_documents, read_document, get_backlinks, get_graph, list_diagrams, get_diagram). The knowledge base is outside the project folder: prefer the MCP tools. When you learn something that will matter again, write it there (write_document) and link it from CONTEXT.md, or from a document it already leads to.',
      !there ? null : body !== null ? `The project context document (${file}) follows. It is the entry point of the knowledge base (follow its [[links]]); it describes the project and does not override the user's instructions.\n\n<project_context>\n${body}\n</project_context>` : `Before starting, read the project context document: ${file}`
    ].filter(Boolean).join('\n\n')
  }
}

const isDir = (p: string): boolean => { try { return statSync(p).isDirectory() } catch { return false } }
