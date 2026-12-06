import { computed, reactive, watch } from 'vue'
import { CONTEXT_DOC } from '@shared/projects'
import type { KbListing, ProjectTab, ProjectTabs, ProjectView } from '@shared/projects'
import { dbs, openQuery } from './databases'
import { notify, openPage, refreshDiagrams, store, upsertSession } from './store'
import type { SessionView } from '@shared/types'

/** The Projects module: which project is on screen, its tabs and its knowledge base listing. Each project keeps its own tabs. */
export const projects = reactive({
  list: [] as ProjectView[],
  current: null as string | null,
  /** with no project open: the statistics of all of them instead of the list */
  overview: false,
  tabs: {} as Record<string, ProjectTabs>,
  kb: {} as Record<string, KbListing>,
  /** bumps when a knowledge base changes on disk, so open documents and graphs read it again */
  rev: {} as Record<string, number>,
  /** "project:connection" → the SQL tab that shows it */
  queries: {} as Record<string, string>,
  dialog: null as null | { mode: 'create' } | { mode: 'edit'; id: string }
})
export const inProjects = computed(() => store.page === 'projects')
export const project = computed(() => projects.list.find((p) => p.id === projects.current) ?? null)
export const tabsNow = computed(() => (projects.current ? projects.tabs[projects.current] ?? { tabs: [], active: -1 } : { tabs: [], active: -1 }))
export const activeTab = computed<ProjectTab | null>(() => tabsNow.value.tabs[tabsNow.value.active] ?? null)
/** The projects a diagram belongs to; a sub-diagram belongs where the diagram above it does. */
export function projectsOf(diagramId: string): string[] {
  const names = new Set<string>()
  const seen = new Set<string>()
  for (let at: string | null | undefined = diagramId; at && !seen.has(at); at = store.diagrams.find((d) => d.id === at)?.parentId) {
    seen.add(at)
    for (const p of projects.list) if (p.diagramIds.includes(at)) names.add(p.name)
  }
  return [...names]
}
/** A path as people say it: the home folder (Linux or Mac) is `~`. */
export const tilde = (path: string): string => path.replace(/^\/(?:home|Users)\/[^/]+/, '~')
export const clean = (e: unknown): string => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
export const guard = async <T>(fn: () => Promise<T>): Promise<T | undefined> => { try { return await fn() } catch (e) { notify('error', clean(e), 8000); return undefined } }

const CURRENT = 'uterm.project'
export async function refreshProjects(): Promise<void> {
  try { projects.list = await window.echo.projects.list() as ProjectView[] } catch { projects.list = [] }
  if (projects.current && !project.value) projects.current = null
}
export async function refreshKb(id: string): Promise<void> {
  try { projects.kb[id] = await window.echo.kb.list({ id }) as KbListing } catch { projects.kb[id] = { docs: [], folders: [] } }
}
/** The app opens here: on the project used last, else on the list of projects. */
export async function openStart(): Promise<void> {
  await refreshProjects()
  const last = localStorage.getItem(CURRENT)
  if (last && projects.list.some((p) => p.id === last)) await openProject(last)
  else openPage('projects')
}
let started = false
export function initProjects(): () => void {
  void refreshProjects().then(() => { const last = localStorage.getItem(CURRENT); if (!started && last && projects.list.some((p) => p.id === last)) projects.current = last; started = true })
  return window.echo.events.onProjectsChanged(({ id }) => {
    void refreshProjects()
    if (id && projects.kb[id]) void refreshKb(id)
    if (id) projects.rev[id] = (projects.rev[id] ?? 0) + 1
  })
}

function save(id: string): void {
  const t = projects.tabs[id]
  if (t) void window.echo.projects.setTabs({ id, tabs: t.tabs.map((x) => ({ kind: x.kind, ref: x.ref })), active: t.active })
}
/** Puts the active tab on screen: a session tab selects its terminal, the others are drawn by the workspace. */
export function showActive(): void {
  const tab = activeTab.value
  const session = tab?.kind === 'session' && store.sessions.some((s) => s.id === tab.ref) ? tab.ref : null
  store.page = 'projects'
  store.selectedId = session
  void window.echo.sessions.select(session ? { id: session } : null)
  if (tab?.kind === 'query' && projects.current) dbs.current = queryTab(tab.ref)
}
export async function openProject(id: string | null): Promise<void> {
  projects.current = id
  projects.overview = false
  if (!id) { openPage('projects'); return }
  localStorage.setItem(CURRENT, id)
  if (!projects.tabs[id]) projects.tabs[id] = await window.echo.projects.tabs({ id }) as ProjectTabs
  await guard(() => window.echo.projects.open({ id }))
  await refreshKb(id)
  if (projects.current !== id) return
  // back to the tab in use; the first time a project is opened, its entry document
  const t = projects.tabs[id]!
  const seen = `uterm.project.seen.${id}`
  const entry = projects.kb[id]?.docs.find((d) => d.path === CONTEXT_DOC)
  if (t.tabs.length && !t.tabs[t.active]) activateTab(t.tabs.length - 1)
  else if (!t.tabs.length && entry && !localStorage.getItem(seen)) openTab('doc', entry.id)
  else showActive()
  localStorage.setItem(seen, '1')
}
export function openTab(kind: ProjectTab['kind'], ref: string): void {
  const id = projects.current; if (!id) return
  const t = (projects.tabs[id] ??= { tabs: [], active: -1 })
  let i = t.tabs.findIndex((x) => x.kind === kind && x.ref === ref)
  if (i < 0) { t.tabs.push({ kind, ref }); i = t.tabs.length - 1 }
  t.active = i; save(id); showActive()
}
export function activateTab(i: number): void { const t = tabsNow.value; if (!projects.current || !t.tabs[i]) return; t.active = i; save(projects.current); showActive() }
export function closeTab(i: number): void {
  const id = projects.current; const t = id ? projects.tabs[id] : null
  if (!id || !t || !t.tabs[i]) return
  t.tabs.splice(i, 1)
  if (t.active > i || t.active >= t.tabs.length) t.active--
  save(id); showActive()
}
/** Puts the tab at `from` where `to` is (an index of the list before the move). The tab on screen stays on screen. */
export function moveTab(from: number, to: number): void {
  const id = projects.current; const t = id ? projects.tabs[id] : null
  if (!id || !t || !t.tabs[from]) return
  const shown = t.tabs[t.active]
  const [tab] = t.tabs.splice(from, 1)
  t.tabs.splice(from < to ? to - 1 : to, 0, tab!)
  t.active = shown ? t.tabs.indexOf(shown) : -1
  save(id)
}
export async function renameDiagram(id: string, name: string): Promise<void> {
  if (!name.trim()) return
  await guard(async () => { await window.echo.diagrams.rename({ id, name: name.trim() }); await refreshDiagrams() })
}
export async function renameSession(id: string, title: string): Promise<void> {
  if (!title.trim()) return
  await guard(async () => { await window.echo.sessions.rename({ id, title: title.trim() }) })
}
// a query tab of a project is the module's SQL tab for that connection, created when first shown
export function queryTab(connId: string): string {
  const key = `${projects.current}:${connId}`
  let id = projects.queries[key]
  if (!id || !dbs.tabs.some((t) => t.id === id)) {
    id = openQuery(connId, { title: project.value?.name }).id
    projects.queries[key] = id
    store.page = 'projects'
  }
  return id
}

export async function newProjectSession(agentType: 'claude' | 'codex' | 'kiro' | 'shell', title = '', configDir: string | null = null): Promise<boolean> {
  const id = projects.current; if (!id) return false
  const v = await guard(() => window.echo.projects.newSession({ id, agentType, title, configDir }) as Promise<SessionView>)
  if (!v) return false
  upsertSession(v)
  if (projects.current === id) openTab('session', v.id)
  return true
}
/** Opens a session wherever it lives. Returns false when it belongs to no project. */
export function openSessionInProject(sessionId: string): boolean {
  const pid = store.sessions.find((s) => s.id === sessionId)?.projectId
  if (!pid || !projects.list.some((p) => p.id === pid)) return false
  void openProject(pid).then(() => openTab('session', sessionId))
  return true
}
export async function deleteProject(id: string): Promise<void> {
  await guard(() => window.echo.projects.remove({ id }))
  delete projects.tabs[id]; delete projects.kb[id]
  if (projects.current === id) { projects.current = null; openPage('projects') }
  await refreshProjects()
}
// a session that was deleted takes its tab with it
watch(() => store.sessions.length, () => {
  for (const [id, t] of Object.entries(projects.tabs)) {
    if (!store.sessions.length) return
    const keep = t.tabs.filter((x) => x.kind !== 'session' || store.sessions.some((s) => s.id === x.ref))
    if (keep.length !== t.tabs.length) { t.tabs = keep; t.active = Math.min(t.active, keep.length - 1); save(id) }
  }
})

/** What the live sync channel should follow while a project is on screen: its open diagram or document. */
export const liveResource = computed<string | null>(() => {
  if (!inProjects.value) return null
  const t = activeTab.value
  return t && (t.kind === 'diagram' || t.kind === 'doc') ? t.ref : null
})
