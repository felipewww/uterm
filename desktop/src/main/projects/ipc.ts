import type { AgentType } from '@shared/types'
import { basename, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { shell, type IpcMain, type Protocol } from 'electron'
import type { SessionView } from '@shared/types'
import { projectSchemas as s } from '@shared/projects'
import type { z } from 'zod'
import type { SqliteDiagramStore } from '../db/sqliteStore'
import { ChangedOnDisk } from './kb'
import type { ProjectService } from './service'

export const KB_SCHEME = 'uterm-kb'
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf' }

/** Images of a knowledge base for the preview: only files inside that folder, only the attachment types. */
export function serveKnowledgeImages(protocol: Protocol, projects: () => ProjectService | null): void {
  protocol.handle(KB_SCHEME, (req) => {
    try {
      const url = new URL(req.url)
      const kb = projects()!.kb(url.hostname)
      const rel = decodeURIComponent(url.pathname.slice(1))
      const type = MIME[basename(rel).split('.').pop()!.toLowerCase()]
      if (!type) return new Response('', { status: 404 })
      return new Response(new Uint8Array(readFileSync(kb.path(rel))), { headers: { 'content-type': type, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'x-content-type-options': 'nosniff' } })
    } catch { return new Response('', { status: 404 }) }
  })
}

export interface ProjectIpcDeps {
  ipcMain: IpcMain
  projects: ProjectService | null
  diagrams: SqliteDiagramStore | null
  createSession: (i: { agentType: AgentType; title: string; workingDirectory: string; configDir: string | null; projectId: string }) => Promise<SessionView>
  /** The project is gone: its sessions belong to none from now on. */
  detachSessions: (projectId: string) => void
}

export function registerProjectIpc(d: ProjectIpcDeps): void {
  const p = (): ProjectService => { if (!d.projects) throw new Error('Projects need the local database, which is not available.'); return d.projects }
  const on = <T extends z.ZodType>(channel: string, schema: T, fn: (a: z.infer<T>) => unknown): void => {
    d.ipcMain.handle(channel, (_e, payload) => {
      const r = schema.safeParse(payload)
      if (!r.success) throw new Error('Invalid request')
      return fn(r.data as z.infer<T>)
    })
  }
  const saved = (fn: () => { hash: string }): { hash: string } | { conflict: true } => {
    try { return fn() } catch (e) { if (e instanceof ChangedOnDisk) return { conflict: true }; throw e }
  }

  d.ipcMain.handle('projects:list', () => d.projects?.list() ?? [])
  on('projects:create', s.projectCreate, (a) => p().create(a))
  on('projects:update', s.projectUpdate, (a) => p().update(a))
  on('projects:remove', s.projectId, (a) => { p().remove(a.id); d.detachSessions(a.id) })
  on('projects:link', s.projectLink, (a) => p().link(a.id, a.kind, a.ref, a.on))
  on('projects:tabs', s.projectId, (a) => p().store.tabs(a.id))
  on('projects:setTabs', s.projectTabs, (a) => p().store.setTabs(a.id, { tabs: a.tabs, active: a.active }))
  on('projects:open', s.projectId, (a) => p().open(a.id))
  on('projects:newSession', s.projectSession, (a) => {
    const dir = p().folderOf(a.id)
    p().open(a.id)
    return d.createSession({ agentType: a.agentType, title: a.title, workingDirectory: dir, configDir: a.configDir ?? null, projectId: a.id })
  })

  on('kb:list', s.projectId, (a) => (p().require(a.id).kbReady ? p().kb(a.id).list() : { docs: [], folders: [] }))
  on('kb:read', s.kbRead, (a) => p().kb(a.id).read(a.doc))
  on('kb:write', s.kbWrite, (a) => { const r = saved(() => p().kb(a.id).write(a.doc, a.text, a.baseHash)); if ('hash' in r) p().touched(a.id); return r })
  on('kb:create', s.kbPath, (a) => { const doc = p().kb(a.id).create(a.path); p().touched(a.id); return { id: doc.id, path: doc.path } })
  on('kb:mkdir', s.kbPath, (a) => { p().kb(a.id).mkdir(a.path); p().store.setFolders(a.id, [...p().store.folders(a.id), a.path]); p().touched(a.id) })
  on('kb:move', s.kbMove, (a) => { const r = p().kb(a.id).move(a.from, a.to); p().touched(a.id); return r })
  on('kb:remove', s.kbPath, async (a) => { await p().kb(a.id).remove(a.path); p().store.setFolders(a.id, p().store.folders(a.id).filter((f) => f !== a.path && !f.startsWith(`${a.path}/`))); p().touched(a.id) })
  on('kb:attach', s.kbAttach, (a) => { const path = p().kb(a.id).attach(a.name, Buffer.from(a.data)); p().touched(a.id); return { path } })
  on('kb:search', s.kbSearch, (a) => p().kb(a.id).search(a.query))
  on('kb:links', s.kbRead, (a) => p().kb(a.id).links(a.doc))
  on('kb:graph', s.projectId, (a) => p().kb(a.id).graph((d.diagrams?.list() ?? []).map((m) => ({ id: m.id, name: m.name, kind: m.kind === 'er' ? 'er' as const : 'flow' as const })), p().store.diagramIds(a.id)))
  on('kb:reveal', s.kbPath, (a) => shell.showItemInFolder(join(p().kb(a.id).root, a.path)))
}
