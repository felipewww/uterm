import { randomUUID } from 'node:crypto'
import { type Project, type ProjectLocal, type ProjectTabs } from '@shared/projects'
import type { LocalDb } from '../db/sqliteStore'

type Row = Record<string, unknown>
const projectOf = (r: Row): Project => ({ id: r.id as string, name: r.name as string, description: r.description as string, badge: (r.badge as string | null) ?? '', color: (r.color as string | null) ?? '', createdAt: Number(r.created_at), updatedAt: Number(r.updated_at) })
const NO_LOCAL: ProjectLocal = { dir: null, shareHistory: true, sync: false, syncAttachments: false }

export interface DocRow { id: string; projectId: string; path: string; kind: 'doc' | 'attachment'; hash: string; size: number; mtime: number }
const docOf = (r: Row): DocRow => ({ id: r.id as string, projectId: r.project_id as string, path: r.path as string, kind: r.kind === 'attachment' ? 'attachment' : 'doc', hash: r.hash as string, size: Number(r.size), mtime: Number(r.mtime) })

/**
 * Projects in the one database: what travels (`projects`, the diagrams they hold), what stays on this computer (folders, database
 * connections, tabs), and the index of each knowledge base. The index can be rebuilt from the files; only the document ids cannot.
 */
/** What one destination and this computer last agreed on, for a project or one of its documents. */
export interface SyncLink {
  target: 'cloud' | 'folder'; id: string; projectId: string; kind: 'project' | 'document' | 'attachment'; version: number; metaRev: number
  hash: string | null; path: string | null; base: string | null; conflict: { version: number; data: string } | null; updatedAt?: number
}
const syncLinkOf = (r: Record<string, unknown>): SyncLink => ({
  target: r.target as SyncLink['target'], id: r.id as string, projectId: r.project_id as string, kind: r.kind as SyncLink['kind'], version: Number(r.version), metaRev: Number(r.meta_rev),
  hash: (r.hash as string | null) ?? null, path: (r.path as string | null) ?? null, base: (r.base as string | null) ?? null, conflict: r.conflict ? JSON.parse(r.conflict as string) as SyncLink['conflict'] : null, updatedAt: Number(r.updated_at)
})

export class SqliteProjectStore {
  constructor(readonly db: LocalDb) {}

  list(): Project[] { return this.db.all('SELECT * FROM projects ORDER BY name COLLATE NOCASE').map(projectOf) }
  get(id: string): Project | null { const r = this.db.one('SELECT * FROM projects WHERE id = ?', id); return r ? projectOf(r) : null }
  create(p: { name: string; description?: string; id?: string; createdAt?: number }): Project {
    const id = p.id ?? randomUUID(); const now = Date.now()
    this.db.run('INSERT INTO projects (id, name, description, created_at, updated_at) VALUES (?,?,?,?,?)', id, p.name, p.description ?? '', p.createdAt ?? now, now)
    return this.get(id)!
  }
  update(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'badge' | 'color'>>): void {
    const p = this.get(id); if (!p) return
    const n = { ...p, ...patch }
    this.db.run('UPDATE projects SET name = ?, description = ?, badge = ?, color = ?, updated_at = ? WHERE id = ?', n.name, n.description, n.badge, n.color, Date.now(), id)
  }
  /** Forgets the project. Files on disk are never touched; its diagrams and sessions stay, no longer tied to it. */
  remove(id: string): void {
    for (const d of this.docs(id)) this.removeDoc(d.id)
    for (const t of ['project_local', 'project_links', 'project_db_links', 'project_tabs', 'project_folders']) this.db.run(`DELETE FROM ${t} WHERE project_id = ?`, id)
    this.db.run('UPDATE sessions SET project_id = NULL WHERE project_id = ?', id)
    this.db.run('DELETE FROM projects WHERE id = ?', id)
  }

  local(id: string): ProjectLocal {
    const r = this.db.one('SELECT * FROM project_local WHERE project_id = ?', id)
    return r ? { dir: (r.dir as string) ?? null, shareHistory: !!r.share_history, sync: !!r.sync, syncAttachments: !!r.sync_attachments } : { ...NO_LOCAL }
  }
  setLocal(id: string, patch: Partial<ProjectLocal>): void {
    const n = { ...this.local(id), ...patch }
    this.db.run('INSERT INTO project_local (project_id, dir, share_history, sync, sync_attachments) VALUES (?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET dir=excluded.dir, share_history=excluded.share_history, sync=excluded.sync, sync_attachments=excluded.sync_attachments',
      id, n.dir, n.shareHistory ? 1 : 0, n.sync ? 1 : 0, n.syncAttachments ? 1 : 0)
  }

  diagramIds(id: string): string[] { return this.db.all('SELECT diagram_id FROM project_links WHERE project_id = ? ORDER BY diagram_id', id).map((r) => r.diagram_id as string) }
  linkDiagram(id: string, diagram: string, on: boolean): void {
    if (on) this.db.run('INSERT OR IGNORE INTO project_links (project_id, diagram_id) VALUES (?,?)', id, diagram)
    else this.db.run('DELETE FROM project_links WHERE project_id = ? AND diagram_id = ?', id, diagram)
  }
  setDiagrams(id: string, ids: string[]): void { this.db.run('DELETE FROM project_links WHERE project_id = ?', id); for (const d of ids) this.linkDiagram(id, d, true) }
  connectionIds(id: string): string[] { return this.db.all('SELECT connection_id FROM project_db_links WHERE project_id = ?', id).map((r) => r.connection_id as string) }
  linkConnection(id: string, conn: string, on: boolean): void {
    if (on) this.db.run('INSERT OR IGNORE INTO project_db_links (project_id, connection_id) VALUES (?,?)', id, conn)
    else this.db.run('DELETE FROM project_db_links WHERE project_id = ? AND connection_id = ?', id, conn)
  }

  /** Folders of the knowledge base that travel even when empty. */
  folders(id: string): string[] { return this.db.all('SELECT path FROM project_folders WHERE project_id = ? ORDER BY path', id).map((r) => r.path as string) }
  setFolders(id: string, paths: string[]): void { this.db.run('DELETE FROM project_folders WHERE project_id = ?', id); for (const p of new Set(paths)) this.db.run('INSERT INTO project_folders (project_id, path) VALUES (?,?)', id, p) }

  tabs(id: string): ProjectTabs {
    try { const r = this.db.one('SELECT state FROM project_tabs WHERE project_id = ?', id); if (r) { const t = JSON.parse(r.state as string) as ProjectTabs; const tabs = t.tabs.filter((x) => (x.kind as string) !== 'task'); return tabs.length === t.tabs.length ? t : { tabs, active: Math.min(t.active, tabs.length - 1) } } } catch { /* start clean */ }
    return { tabs: [], active: -1 }
  }
  setTabs(id: string, t: ProjectTabs): void { this.db.run('INSERT INTO project_tabs (project_id, state) VALUES (?,?) ON CONFLICT(project_id) DO UPDATE SET state = excluded.state', id, JSON.stringify(t)) }

  // ---- the knowledge base index
  docs(projectId: string): DocRow[] { return this.db.all('SELECT * FROM kb_docs WHERE project_id = ? ORDER BY path COLLATE NOCASE', projectId).map(docOf) }
  doc(id: string): DocRow | null { const r = this.db.one('SELECT * FROM kb_docs WHERE id = ?', id); return r ? docOf(r) : null }
  docAt(projectId: string, path: string): DocRow | null { const r = this.db.one('SELECT * FROM kb_docs WHERE project_id = ? AND path = ?', projectId, path); return r ? docOf(r) : null }
  putDoc(d: DocRow, text: string | null, links: Array<{ kind: 'wiki' | 'diagram'; target: string; line: number; excerpt: string }>): void {
    this.db.run('INSERT INTO kb_docs (id, project_id, path, kind, hash, size, mtime) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET path=excluded.path, kind=excluded.kind, hash=excluded.hash, size=excluded.size, mtime=excluded.mtime',
      d.id, d.projectId, d.path, d.kind, d.hash, d.size, d.mtime)
    this.db.run('DELETE FROM kb_links WHERE doc_id = ?', d.id); this.db.run('DELETE FROM kb_fts WHERE doc_id = ?', d.id)
    for (const l of links) this.db.run('INSERT INTO kb_links (doc_id, kind, target, line, excerpt) VALUES (?,?,?,?,?)', d.id, l.kind, l.target, l.line, l.excerpt)
    if (text !== null) this.db.run('INSERT INTO kb_fts (doc_id, path, body) VALUES (?,?,?)', d.id, d.path, text)
  }
  movePath(id: string, path: string): void { this.db.run('UPDATE kb_docs SET path = ? WHERE id = ?', path, id); this.db.run('UPDATE kb_fts SET path = ? WHERE doc_id = ?', path, id) }
  /** Gives a document the id another computer knows it by. */
  rekey(oldId: string, newId: string): void {
    for (const [t, c] of [['kb_docs', 'id'], ['kb_links', 'doc_id'], ['kb_fts', 'doc_id']] as const) this.db.run(`UPDATE ${t} SET ${c} = ? WHERE ${c} = ?`, newId, oldId)
  }
  removeDoc(id: string): void { this.db.run('DELETE FROM kb_docs WHERE id = ?', id); this.db.run('DELETE FROM kb_links WHERE doc_id = ?', id); this.db.run('DELETE FROM kb_fts WHERE doc_id = ?', id) }
  links(projectId: string): Array<{ docId: string; kind: 'wiki' | 'diagram'; target: string; line: number; excerpt: string }> {
    return this.db.all('SELECT l.* FROM kb_links l JOIN kb_docs d ON d.id = l.doc_id WHERE d.project_id = ? ORDER BY l.doc_id, l.line', projectId)
      .map((r) => ({ docId: r.doc_id as string, kind: r.kind === 'diagram' ? 'diagram' as const : 'wiki' as const, target: r.target as string, line: Number(r.line), excerpt: r.excerpt as string }))
  }
  /** Every word typed must be there (the last one may be unfinished). */
  search(projectId: string, query: string, limit = 50): Array<{ id: string; path: string; snippet: string }> {
    const words = query.match(/[\p{L}\p{N}_]+/gu)
    if (!words) return []
    const match = words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' ')
    return this.db.all("SELECT d.id, d.path, snippet(kb_fts, 2, '«', '»', '…', 12) AS snippet FROM kb_fts JOIN kb_docs d ON d.id = kb_fts.doc_id WHERE kb_fts MATCH ? AND d.project_id = ? ORDER BY rank LIMIT ?", match, projectId, limit)
      .map((r) => ({ id: r.id as string, path: r.path as string, snippet: r.snippet as string }))
  }

  sessionProject(sessionId: string): string | null { return (this.db.one('SELECT project_id FROM sessions WHERE id = ?', sessionId)?.project_id as string | null | undefined) ?? null }

  // ---- sync
  syncLink(target: SyncLink['target'], id: string): SyncLink | null { const r = this.db.one('SELECT * FROM sync_links WHERE target = ? AND id = ?', target, id); return r ? syncLinkOf(r) : null }
  syncLinks(target: SyncLink['target'], projectId?: string): SyncLink[] {
    return (projectId ? this.db.all('SELECT * FROM sync_links WHERE target = ? AND project_id = ?', target, projectId) : this.db.all('SELECT * FROM sync_links WHERE target = ?', target)).map(syncLinkOf)
  }
  putSyncLink(l: Omit<SyncLink, 'metaRev' | 'base' | 'conflict' | 'updatedAt'> & Partial<Pick<SyncLink, 'metaRev' | 'base' | 'conflict'>>): void {
    this.db.run('INSERT OR REPLACE INTO sync_links (target, id, project_id, kind, version, meta_rev, hash, path, base, conflict, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      l.target, l.id, l.projectId, l.kind, l.version, l.metaRev ?? 0, l.hash, l.path, l.base ?? null, l.conflict ? JSON.stringify(l.conflict) : null, Date.now())
  }
  removeSync(target: SyncLink['target'], id: string): void { this.db.run('DELETE FROM sync_links WHERE target = ? AND id = ?', target, id) }
  dropSync(target: SyncLink['target'] | null, projectId?: string): void {
    if (target && projectId) this.db.run('DELETE FROM sync_links WHERE target = ? AND project_id = ?', target, projectId)
    else if (target) this.db.run('DELETE FROM sync_links WHERE target = ?', target)
    else if (projectId) this.db.run('DELETE FROM sync_links WHERE project_id = ?', projectId)
  }
  ignoredSync(target: SyncLink['target']): string[] {
    const v = this.db.one('SELECT v FROM cloud_state WHERE k = ?', `projectsIgnored:${target}`)?.v as string | undefined
    return v ? JSON.parse(v) as string[] : []
  }
  setIgnoredSync(target: SyncLink['target'], ids: string[]): void {
    this.db.run('INSERT INTO cloud_state (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', `projectsIgnored:${target}`, JSON.stringify(ids))
  }
}
