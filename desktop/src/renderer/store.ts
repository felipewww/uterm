import { subtree, type DiagramMeta } from '@shared/diagrams'
import { computed, reactive, watch } from 'vue'
import type { AnyAgentEvent } from '@shared/events'
import { extractVoiceSummary, stripSpeechTags, stripVoiceTags } from '@shared/voiceTag'
import { DEFAULT_SETTINGS, type AppSettings, type AudioState, type FolderRecord, type ServiceStatus, type SessionView, type VoiceProfile } from '@shared/types'

export interface ActivityItem {
  id: string; at: number; kind: 'prompt' | 'progress' | 'tool' | 'question' | 'permission' | 'error' | 'final' | 'attention'
  text: string
  /** What "Listen" reads when it differs from `text` (the summary with its expressive tags). */
  speech?: string
  /** Agent messages that carry a <voice> summary: `text` is the summary, `full` the whole response. */
  full?: string
  /** the app spoke this message aloud */
  spoken?: boolean
  /** English coach: a more natural way to say this prompt */
  natural?: string
}
export interface Notice { id: number; level: 'info' | 'warn' | 'error'; message: string }
export interface AgentInfo { installed: boolean; version?: string; path?: string }

export const store = reactive({
  sessions: [] as SessionView[],
  folders: [] as FolderRecord[],
  selectedId: null as string | null,
  /** containers with a panel in the Logs tab (not remembered between runs) */
  logs: [] as string[],
  /** a tab that is not a session, on screen instead of one */
  page: null as 'logs' | 'diagrams' | 'databases' | 'projects' | 'tasks' | 'meetings' | null,
  /** the diagram on screen (one of diagramTabs) */
  diagramId: null as string | null,
  /** diagrams open as tabs, in order; the picker lists and creates them */
  diagramTabs: [] as string[],
  diagrams: [] as DiagramMeta[],
  activity: {} as Record<string, ActivityItem[]>,
  currentOp: {} as Record<string, string>,
  settings: { ...DEFAULT_SETTINGS } as AppSettings,
  status: { stt: false, tts: false, ttsReady: false, db: false, systemVoice: false, chatterbox: false } as ServiceStatus,
  /** which cloud API keys are saved in the app (the keys themselves never reach the renderer) */
  keys: { openai: false, gemini: false },
  /** can keys be kept across restarts here (OS key storage present)? */
  keysPersist: true,
  /** estimated cloud spend in USD (all providers), for the sidebar footer */
  spend: { today: 0, month: 0, all: 0 },
  agents: {} as Record<string, AgentInfo>,
  capabilities: {} as Record<string, { notes: string[] }>,
  voices: [{ id: 'default', name: 'Default' }] as VoiceProfile[],
  audio: { speakingSessionId: null, speakingEventId: null, queued: 0, phase: 'idle', since: 0, queuedEventIds: [] } as AudioState,
  notices: [] as Notice[],
  confirmQuit: false,
  /** session waiting for the user to confirm its deletion */
  confirmDelete: null as SessionView | null,
  showActivity: true,
  /** the sessions panel on the left (false: only a thin strip to bring it back) */
  showSessions: true,
  /** the right-hand panel: the agent's activity, or the computer's resources */
  /** tabs brought back from the last run: agent sessions wait here (closed) until you resume them */
  restoredTabs: [] as string[],
  sideTab: 'activity' as 'activity' | 'computer' | 'commands' | 'docker'
})

// Panel sizes, remembered per machine.
export const PANEL_LIMITS = { sidebar: { min: 200, max: 520, def: 290 }, activity: { min: 260, max: 680, def: 340 } } as const
const LAYOUT_KEY = 'echo-term.layout.v2'
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
export const layout = reactive({ sidebarW: PANEL_LIMITS.sidebar.def as number, activityW: PANEL_LIMITS.activity.def as number })
try {
  const r = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') as Partial<typeof layout>
  if (typeof r.sidebarW === 'number') layout.sidebarW = clamp(r.sidebarW, PANEL_LIMITS.sidebar.min, PANEL_LIMITS.sidebar.max)
  if (typeof r.activityW === 'number') layout.activityW = clamp(r.activityW, PANEL_LIMITS.activity.min, PANEL_LIMITS.activity.max)
} catch { /* storage unavailable: defaults */ }
watch(layout, (l) => { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(l)) } catch { /* ignore */ } }, { deep: true })
export const resizeSidebar = (d: number): void => { layout.sidebarW = clamp(layout.sidebarW + d, PANEL_LIMITS.sidebar.min, PANEL_LIMITS.sidebar.max) }
export const resizeActivity = (d: number): void => { layout.activityW = clamp(layout.activityW - d, PANEL_LIMITS.activity.min, PANEL_LIMITS.activity.max) } // handle sits left of the panel
export const resetSidebar = (): void => { layout.sidebarW = PANEL_LIMITS.sidebar.def }
export const resetActivity = (): void => { layout.activityW = PANEL_LIMITS.activity.def }

/** Ticks once a second while a voice is being generated, so "Generating… 7s" counts up. */
export const clock = reactive({ now: Date.now() })
setInterval(() => { if (store.audio.phase === 'generating') clock.now = Date.now() }, 1000)
export const generatingFor = (): number => Math.max(0, Math.round((Math.max(clock.now, Date.now() - 999) - store.audio.since) / 1000))

let noticeId = 0
export function notify(level: Notice['level'], message: string, ttl = level === 'info' ? 8000 : 30000): void {
  const n = { id: ++noticeId, level, message }
  store.notices.push(n)
  setTimeout(() => { store.notices = store.notices.filter((x) => x.id !== n.id) }, ttl)
}

/** The session is gone for good: forget everything the UI holds about it. */
export function removeSession(id: string): void {
  store.sessions = store.sessions.filter((s) => s.id !== id)
  delete store.activity[id]; delete store.currentOp[id]
  if (store.selectedId === id) store.selectedId = null
  if (store.confirmDelete?.id === id) store.confirmDelete = null
}

/** The voice a session speaks with: its own, else the global default. */
export const voiceOf = (s?: { voiceProfileId: string | null }): string => s?.voiceProfileId || store.settings.defaultVoiceId

export const selected = (): SessionView | undefined => store.sessions.find((s) => s.id === store.selectedId)

export function upsertSession(v: SessionView): void {
  const i = store.sessions.findIndex((s) => s.id === v.id)
  if (i >= 0) store.sessions[i] = v
  else store.sessions.unshift(v)
}

/** Show the spoken summary when the agent wrote one; the full response stays one click away (and in the terminal). */
function agentMessage(base: { id: string; at: number }, kind: 'progress' | 'final', raw: string): ActivityItem {
  const summary = extractVoiceSummary(raw)
  const rest = stripSpeechTags(stripVoiceTags(raw))
  if (summary) {
    const shown = stripSpeechTags(summary)
    const item: ActivityItem = { ...base, kind, text: shown }
    if (shown !== summary) item.speech = summary // keep the tags for replays
    if (rest) item.full = rest
    return item
  }
  return { ...base, kind, text: rest || raw }
}

function toActivity(e: AnyAgentEvent): ActivityItem | null {
  const base = { id: e.id, at: e.timestamp }
  switch (e.type) {
    case 'USER_PROMPT_SUBMITTED': return { ...base, kind: 'prompt', text: e.payload.prompt }
    case 'AGENT_PROGRESS': return agentMessage(base, 'progress', e.payload.text)
    case 'QUESTION_REQUESTED': return { ...base, kind: 'question', text: e.payload.question }
    case 'PERMISSION_REQUESTED': return { ...base, kind: 'permission', text: `${e.payload.tool}${e.payload.summary ? ': ' + e.payload.summary : ''}` }
    case 'AGENT_ERROR': return { ...base, kind: 'error', text: e.payload.message }
    case 'TURN_COMPLETED': return e.payload.text ? agentMessage(base, 'final', e.payload.text) : null
    case 'ATTENTION_REQUIRED': return e.payload.message ? { ...base, kind: 'attention', text: e.payload.message } : null
    default: return null
  }
}

export function ingestEvent(e: AnyAgentEvent): void {
  if (e.type === 'TOOL_STARTED') store.currentOp[e.sessionId] = `${e.payload.tool}${e.payload.summary ? ' · ' + e.payload.summary : ''}`
  if (e.type === 'TOOL_COMPLETED' || e.type === 'TURN_COMPLETED' || e.type === 'USER_PROMPT_SUBMITTED') store.currentOp[e.sessionId] = ''
  const item = toActivity(e)
  if (!item) return
  const list = (store.activity[e.sessionId] ??= [])
  if (list.some((x) => x.id === item.id)) return
  list.push(item)
  if (list.length > 300) list.splice(0, list.length - 300)
}

export function ingestHistory(sessionId: string, rows: Array<{ id?: string; type: string; payload: Record<string, unknown>; at: number; spoken?: boolean; natural?: string }>): void {
  if ((store.activity[sessionId]?.length ?? 0) > 0) return
  const items = rows.map((r, i) => {
    const item = toActivity({ id: r.id ?? `h${i}-${r.at}`, sessionId, nativeSessionId: null, agent: 'claude', type: r.type, timestamp: r.at, turnId: null, payload: r.payload } as AnyAgentEvent)
    if (item && r.spoken) item.spoken = true
    if (item && r.natural) item.natural = r.natural
    return item
  }).filter(Boolean) as ActivityItem[]
  store.activity[sessionId] = items
}

/** The English coach finished: show the natural version under the prompt. */
export function setNatural(sessionId: string, eventId: string, natural: string): void {
  const item = store.activity[sessionId]?.find((x) => x.id === eventId)
  if (item) item.natural = natural
}

/** The app just spoke this event aloud: mark its activity item. */
export function markSpoken(sessionId: string, eventId: string): void {
  const item = store.activity[sessionId]?.find((x) => x.id === eventId)
  if (item) item.spoken = true
}

export async function refreshStatus(): Promise<void> {
  try {
    const s = await window.echo.status.get()
    Object.assign(store.status, { stt: s.stt, tts: s.tts, ttsReady: s.ttsReady, db: s.db, systemVoice: s.systemVoice, chatterbox: s.chatterbox })
    store.keys = { ...s.keys }
    store.keysPersist = s.keysPersist
    store.agents = s.agents
    store.capabilities = s.capabilities
  } catch { /* main may be busy; try again on the next tick */ }
}

/** Estimated cloud spend, summed over every provider and kind. */
export async function refreshUsage(): Promise<void> {
  try {
    const u = await window.echo.usage.summary() as { today: Array<{ costUsd: number }>; month: Array<{ costUsd: number }>; all: Array<{ costUsd: number }> }
    const sum = (rows: Array<{ costUsd: number }>) => rows.reduce((n, r) => n + r.costUsd, 0)
    store.spend = { today: sum(u.today), month: sum(u.month), all: sum(u.all) }
  } catch { /* the footer just keeps its last value */ }
}

export const usd = (n: number): string => (n > 0 && n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`)

/** Opens a plain shell (no agent) in the folder of the selected session, or in the home folder. Returns the new session id. */
export async function newTerminal(): Promise<string | undefined> {
  const dir = selected()?.workingDirectory ?? '~'
  try {
    const v = await window.echo.sessions.create({ agentType: 'shell', title: '', workingDirectory: dir })
    upsertSession(v)
    return v.id
  } catch (err) {
    notify('error', `Could not open a terminal: ${(err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`)
    return undefined
  }
}

export const MAX_LOG_PANELS = 6
/** Adds panels to the Logs tab and goes to it. */
export function openLogs(names: string[]): void {
  const added = names.filter((n) => !store.logs.includes(n))
  const room = MAX_LOG_PANELS - store.logs.length
  if (added.length > room) notify('warn', `The Logs tab shows up to ${MAX_LOG_PANELS} containers at once.`, 6000)
  store.logs.push(...added.slice(0, Math.max(0, room)))
  if (store.logs.length) openPage('logs')
}
/** No session is selected on a page, so voice and keys never reach a hidden terminal. */
export function openPage(page: 'logs' | 'diagrams' | 'databases' | 'projects' | 'tasks' | 'meetings'): void {
  store.selectedId = null
  void window.echo.sessions.select(null)
  store.page = page
}
export function closeLogs(name?: string): void {
  store.logs = name ? store.logs.filter((n) => n !== name) : []
  if (!store.logs.length && store.page === 'logs') store.page = null
}

// which diagrams were open as tabs is kept between runs (only their ids; the diagrams themselves are in the database)
const TABS_KEY = 'echo-term.diagram-tabs'
let tabsRestored = false
watch(() => [store.diagramTabs.slice(), store.diagramId], ([tabs, current]) => {
  if (!tabsRestored) return
  try { localStorage.setItem(TABS_KEY, JSON.stringify({ tabs, current })) } catch { /* ignore */ }
}, { deep: true })
export async function refreshDiagrams(): Promise<void> {
  try {
    store.diagrams = await window.echo.diagrams.list() as DiagramMeta[]
    if (!tabsRestored) {
      tabsRestored = true
      try {
        const r = JSON.parse(localStorage.getItem(TABS_KEY) ?? '{}') as { tabs?: unknown; current?: unknown }
        const known = new Set(store.diagrams.map((d) => d.id))
        for (const t of Array.isArray(r.tabs) ? r.tabs : []) if (typeof t === 'string' && known.has(t) && !store.diagramTabs.includes(t)) store.diagramTabs.push(t)
        if (!store.diagramId) store.diagramId = typeof r.current === 'string' && store.diagramTabs.includes(r.current) ? r.current : store.diagramTabs[0] ?? null
      } catch { /* nothing to restore */ }
    }
    // a diagram deleted elsewhere takes its tab with it
    const alive = new Set(store.diagrams.map((d) => d.id))
    for (const id of store.diagramTabs.filter((t) => !alive.has(t))) closeDiagram(id)
  } catch { /* the list stays as it was */ }
}
/** Diagrams and data models are a module of their own: its own sidebar, its own tabs. The sessions module is everything else. */
export const inDiagrams = computed(() => store.page === 'diagrams')
/** The database module: connections, their tables, and SQL tabs. */
export const inDatabases = computed(() => store.page === 'databases')
/** Agents and terminals: everything that is not one of the other two modules. */
export const inSessions = computed(() => store.page !== 'diagrams' && store.page !== 'databases' && store.page !== 'projects' && store.page !== 'tasks' && store.page !== 'meetings')
/** A session's terminal is on screen: in the sessions module, or as a tab of a project. */
export const onSession = computed(() => inSessions.value || (store.page === 'projects' && !!store.selectedId))
/** The sessions of the sessions module: the ones of a project live in that project. */
export const looseSessions = computed(() => store.sessions.filter((s) => !s.projectId))
/** The right-hand panel is on every module, but Activity and Commands belong to the session on screen: elsewhere it shows Computer or Docker. */
export const sideTabNow = computed(() => (onSession.value || store.sideTab === 'docker' || store.sideTab === 'computer' ? store.sideTab : 'computer'))
/** The folders of each list: sessions and diagrams keep separate ones. */
export const sessionFolders = computed(() => store.folders.filter((f) => f.scope !== 'diagrams'))
export const diagramFolders = computed(() => store.folders.filter((f) => f.scope === 'diagrams'))
export function openDiagram(id: string): void {
  if (!store.diagramTabs.includes(id)) store.diagramTabs.push(id)
  store.diagramId = id
  openPage('diagrams')
}
/** Going into a zoom, or back up, opens that diagram in a tab next to this one (this one stays open); if it is already open, that tab is shown. */
export function showDiagram(from: string, to: string): void {
  if (!store.diagramTabs.includes(to)) { const i = store.diagramTabs.indexOf(from); if (i >= 0) store.diagramTabs.splice(i + 1, 0, to); else store.diagramTabs.push(to) }
  store.diagramId = to
}
export function closeDiagram(id: string): void {
  const i = store.diagramTabs.indexOf(id)
  if (i < 0) return
  store.diagramTabs.splice(i, 1)
  if (store.diagramId !== id) return
  const next = store.diagramTabs[i] ?? store.diagramTabs[i - 1] ?? null
  store.diagramId = next // with none left the module stays open, on its empty page
}

/** Deletes a diagram and the zooms inside it, and closes their tabs. */
export async function deleteDiagram(id: string): Promise<void> {
  const gone = subtree(id, store.diagrams).map((d) => d.id)
  await window.echo.diagrams.remove({ id })
  for (const g of gone) closeDiagram(g)
  await refreshDiagrams()
}
