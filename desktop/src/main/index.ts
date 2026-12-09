import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, safeStorage, session, shell, protocol } from 'electron'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ZodType } from 'zod'
import type { AnyAgentEvent } from '@shared/events'
import { schemas } from '@shared/ipc'
import { DEFAULT_SETTINGS, OLD_DEFAULT_RECORD_SHORTCUT, SPEECH_PROVIDERS, TTS_ENGINES, coachOnFor, type AgentType, type AppSettings, type ServiceStatus, type SessionView } from '@shared/types'
import { ClaudeCodeAdapter } from './agents/claude'
import { CodexAdapter } from './agents/codex'
import { KiroAdapter } from './agents/kiro'
import { CopilotAdapter } from './agents/copilot'
import { findRepoRoot, readEnvFiles, readLegacyKeys, socketPath } from './config'
import type { EventRepo, SettingsRepo } from './db/miscStores'
import { CloudService } from './cloud/service'
import { LocalDb, SqliteCloudStore, SqliteCoachHistory, SqliteCommandStore, SqliteDiagramStore, SqliteDiagramLibrary, SqliteDbConnections, SqliteDbHistory, SqliteMcpStore, SqliteTimeStore, SqliteEventStore, SqliteSessionRepo, SqliteSettings, SqliteUsageStore } from './db/sqliteStore'
import type { LibraryEntry } from '@shared/diagrams'
import { folderPath } from '@shared/minutes'
import { TimeRecorder } from './activity/recorder'
import { MemorySessionRepo } from './db/memoryStore'
import type { SessionRepository } from './db/sessionStore'
import { EventBus } from './events/eventBus'
import { HookServer } from './hooks/hookServer'
import { listImportable } from './importer'
import { PtyManager } from './pty/ptyManager'
import { nodePtyFactory } from './pty/nodePtyFactory'
import { SessionManager, setEnvScrub } from './sessionManager'
import { parseVoiceId } from '@shared/voices'
import { KB_SCHEME, registerProjectIpc, serveKnowledgeImages } from './projects/ipc'
import { ProjectService } from './projects/service'
import { SqliteProjectStore } from './projects/store'
import { TaskService } from './tasks/service'
import { MEETING_SCHEME, setupMeetings, type MeetingsApp } from './meetings/app'
import { registerTaskIpc } from './tasks/ipc'
import { taskKey } from '@shared/tasks'
import { PLAIN_SPEECH_INSTRUCTIONS, SPEECH_INSTRUCTIONS, withContext } from './speechInstructions'
import { claudeProfiles } from './agents/claudeProfiles'
import { McpManager } from './mcp/manager'
import { ChatGptBridge } from './chatgpt/bridge'
import { NO_MCP } from './mcp/launch'
import { SECRET_NAMES, SecretStore, type SecretName } from './secrets'
import { DbManager, type DbTarget } from './databases'
import { MAX_MODEL_TABLES, pickTables, schemaToModel } from '@shared/reverse'
import type { DbConnection } from '@shared/databases'
import { ShellAdapter } from './agents/shell'
import { SystemSampler } from './system'
import { containerAction, containerDetails, containerStats, listContainers, projectFolder, removeContainers } from './docker'
import { LogStreams } from './dockerLogs'
import { logsCommand, openTerminalApp, popOut } from './externalTerminal'
import { readOpenTabs, writeOpenTabs } from './openTabs'
import { userShell } from './agents/shell'
import { MemoryCommandStore, type CommandRepository } from './db/commandStore'
import { NativeStt } from './voice/nativeStt'
import { SystemTts } from './voice/systemTts'
import { SpeechRouter, selfTest } from './voice/speechRouter'
import { listModels, type CloudProvider } from './voice/cloud'
import { EnglishCoach, shouldCoach } from './voice/coach'
import { MemoryCoachHistory, type CoachHistory } from './db/coachStore'
import { MemoryUsageStore, type UsageRepository } from './db/usageStore'
import { TtsClient } from './voice/ttsClient'
import { VoiceCoordinator } from './voice/voiceCoordinator'

let win: BrowserWindow | null = null
let settings: AppSettings = { ...DEFAULT_SETTINGS }
let projects: ProjectService | null = null
let tasks: TaskService | null = null
protocol.registerSchemesAsPrivileged([
  { scheme: KB_SCHEME, privileges: { standard: true, secure: true } },
  { scheme: MEETING_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }
])
let meetings: MeetingsApp | null = null
// global shortcuts under Wayland go through the desktop's portal
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal')
let chatgpt: ChatGptBridge | null = null
let mcp: McpManager | null = null // uTerm's MCP servers: set once the database and the key store are up
let quitting = false
let cloudShutdown: (() => void) | null = null // set once the cloud service exists
const pendingAudio = new Map<string, () => void>()
/** The player can report a message as finished (e.g. paused for a long time) before main has pushed its last chunk. */
const endedEarly = new Set<string>()
let speakingSessionId: string | null = null

const send = (channel: string, payload?: unknown) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload) }
const dockerLogs = new LogStreams({
  onData: (stream, data) => send('docker:logData', { stream, data }),
  onEnd: (stream, failed) => send('docker:logEnd', { stream, failed })
})
const pendingNotices: Array<{ level: 'info' | 'warn' | 'error'; message: string }> = []
// Notices raised during bootstrap (before the window exists) are delivered once the page has loaded.
const notice = (level: 'info' | 'warn' | 'error', message: string) => {
  if (win && !win.isDestroyed() && !win.webContents.isLoading()) send('notice', { level, message })
  else pendingNotices.push({ level, message })
}

function parse<T>(schema: ZodType<T>, payload: unknown): T {
  const r = schema.safeParse(payload)
  if (!r.success) throw new Error('Invalid request')
  return r.data
}

// The app was renamed (echo-term-desktop -> uterm-desktop): keep using the old user-data folder so saved theme, layout and sizes survive.
{
  const legacyData = join(app.getPath('appData'), 'echo-term-desktop')
  if (existsSync(legacyData)) app.setPath('userData', legacyData)
}

async function bootstrap(): Promise<{ onFocusChange: () => void; hasRunning: () => boolean }> {
  // Packaged builds ship hooks/ and database/ as extraResources (outside the asar).
  const root = app.isPackaged ? process.resourcesPath : findRepoRoot(app.getAppPath())
  setEnvScrub(readEnvFiles(root)) // keys from old .env files must never reach an agent or a terminal
  let repo: SessionRepository = new MemorySessionRepo()
  let settingsStore: SettingsRepo | null = null
  let localDb: LocalDb | null = null
  let eventStore: EventRepo | null = null
  let usageStore: UsageRepository = new MemoryUsageStore()
  let coachHistory: CoachHistory = new MemoryCoachHistory()
  let commandStore: CommandRepository = new MemoryCommandStore()

  // One local SQLite file, the same in development and in the installed app.
  try {
    localDb = new LocalDb(join(app.getPath('userData'), 'data', 'uterm.db'))
    repo = new SqliteSessionRepo(localDb)
    settingsStore = new SqliteSettings(localDb)
    eventStore = new SqliteEventStore(localDb)
    usageStore = new SqliteUsageStore(localDb)
    coachHistory = new SqliteCoachHistory(localDb)
    commandStore = new SqliteCommandStore(localDb)
    settings = await settingsStore.load()
    // Earlier macOS builds defaulted to Ctrl+Shift+Space: carry the unchanged default over to Cmd+Shift+Space
    if (process.platform === 'darwin' && settings.recordShortcut === OLD_DEFAULT_RECORD_SHORTCUT) { settings.recordShortcut = 'Meta+Shift+Space'; await settingsStore.save({ recordShortcut: settings.recordShortcut }) }
  } catch (err) {
    console.error('[local db] unavailable, running from memory:', (err as Error).message)
    localDb = null
    notice('warn', 'The local database could not be opened, so this run keeps its history in memory only.')
  }

  const bus = new EventBus()
  const tts = new TtsClient(() => settings.ttsUrl)
  const repoRoot = root ?? process.cwd()

  let time: TimeRecorder | null = null // minutes of work, for the statistics; only with a database
  const timeStore = localDb ? new SqliteTimeStore(localDb) : null
  const diagramStore = localDb ? new SqliteDiagramStore(localDb) : null
  const dbConnections = localDb ? new SqliteDbConnections(localDb) : null
  const dbHistory = localDb ? new SqliteDbHistory(localDb) : null
  const diagramLib = localDb ? new SqliteDiagramLibrary(localDb) : null
  const pty = new PtyManager(nodePtyFactory, {
    onData: (id, data) => { time?.sawOutput(id); send('pty:data', { id, data }) },
    onExit: (id, code) => { sessions.onPtyExit(id, code); send('pty:exit', { id }) }
  })

  let dbWarned = false
  const sessions: SessionManager = new SessionManager({
    repo, pty, bus, socketPath: socketPath(),
    adapters: { claude: new ClaudeCodeAdapter(repoRoot), codex: new CodexAdapter(), kiro: new KiroAdapter(), copilot: new CopilotAdapter(), shell: new ShellAdapter() },
    settings: () => settings,
    // expressive tags for every voice but the system one (`say` / espeak-ng), which would read them out
    speechInstructions: (projectId) => [withContext(!settings.injectSpeechInstructions ? null : parseVoiceId(settings.defaultVoiceId).provider === 'local' && settings.ttsEngine !== 'chatterbox' ? PLAIN_SPEECH_INSTRUCTIONS : SPEECH_INSTRUCTIONS), projectId ? projects?.context(projectId) : null].filter(Boolean).join('\n\n'),
    onViewChanged: (v: SessionView) => send('session:view', { ...v, speaking: v.id === speakingSessionId }),
    onFoldersChanged: (f) => send('folders:changed', f),
    onSessionRemoved: (id) => { mcp?.forget(id); send('session:removed', { id }) },
    mcp: (id, agent) => mcp?.launchFor(id, agent) ?? NO_MCP,
    onPersistenceError: (m) => { if (!dbWarned) { dbWarned = true; notice('warn', m) } }
  })
  await sessions.load()
  if (localDb) {
    projects = new ProjectService({ kbRoot: join(app.getPath('userData'), 'knowledge'), store: new SqliteProjectStore(localDb), trash: (p) => shell.trashItem(p), changed: (id) => send('projects:changed', { id }) })
    const names = projects
    tasks = new TaskService({ db: localDb, projectName: (id) => names.view(id)?.name ?? null, changed: () => send('tasks:changed') })
    // follow-up reminders, while the app is open and only when switched on
    const remind = (): void => {
      if (!Notification.isSupported()) return
      const due = tasks?.takeReminders() ?? []
      if (!due.length) return
      const n = new Notification(due.length === 1
        ? { title: `Follow up: ${taskKey(due[0]!)}`, body: `${due[0]!.title}${due[0]!.waitingFor ? ` · waiting for ${due[0]!.waitingFor}` : ''}` }
        : { title: `${due.length} follow-ups for today`, body: due.slice(0, 3).map((t) => t.title).join('\n') })
      n.on('click', () => { const w = BrowserWindow.getAllWindows()[0]; if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus() }; send('tasks:open', { id: due.length === 1 ? due[0]!.id : null }) })
      n.show()
    }
    setInterval(remind, 5 * 60_000).unref()
    setTimeout(remind, 15_000).unref()
  }
  if (timeStore) {
    const recorder = new TimeRecorder(timeStore, (id) => {
      const r = sessions.getRecord(id)
      return r ? { title: r.title, agentType: r.agentType, folderId: r.folderId ?? null, folderPath: folderPath(r.folderId ?? null, sessions.folderList()), projectId: r.projectId ?? null } : null
    })
    time = recorder
    setInterval(() => recorder.sample(sessions.views()), 20_000).unref()
  }

  // Cloud keys are typed in Settings and kept encrypted by the operating system (never in the database, never passed to agents). Only the app process reads them.
  const secrets = new SecretStore(join(app.getPath('userData'), 'secrets.json'), {
    available: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: (t) => safeStorage.encryptStringAsync(t), decrypt: (b) => safeStorage.decryptStringAsync(b)
  })
  await secrets.load()
  // optional cloud account: nothing here touches the network until someone signs in
  const cloud = localDb ? new CloudService({
      projects, tasks,
    store: new SqliteCloudStore(localDb), secrets, send, platform: process.platform, appVersion: app.getVersion(),
    openExternal: (u) => shell.openExternal(u), defaultUrl: process.env.UTERM_CLOUD_URL, devEmail: process.env.UTERM_CLOUD_DEV_EMAIL
  }) : null
  if (localDb && cloud) { const db = localDb; db.onChange((c) => cloud.sync.onLocalChange(c)); cloudShutdown = () => cloud.dispose() }
  const migratedMark = join(app.getPath('userData'), 'keys-from-env.done')
  if (!existsSync(migratedMark)) { // once: keys that used to be in a .env file move into the encrypted store
    try {
      const legacy = readLegacyKeys(root); let moved = 0
      for (const n of SECRET_NAMES) { const v = legacy[n]; if (v && !secrets.has(n)) { if (await secrets.set(n, v)) moved++ } }
      if (moved) notice('info', `Moved ${moved} API key${moved > 1 ? 's' : ''} from your .env file into the app. You can delete them from the .env file now.`)
      writeFileSync(migratedMark, 'done\n')
    } catch { /* will try again next launch */ }
  }
  const getKey = (p: CloudProvider): string | null => secrets.get(p)
  const coach = new EnglishCoach({ settings: () => settings, getKey: () => getKey('openai'), usage: () => usageStore })
  // Speech on this computer needs nothing installed: Whisper inside the app (model bundled in resources/models when present, else downloaded once) and the system voice
  const bundledModels = join(process.resourcesPath ?? '', 'models')
  // ONNX Runtime ships no binary for Intel Macs, so the built-in speech recognition is only offered where it can run
  const nativeStt = process.platform === 'darwin' && process.arch === 'x64' ? undefined : new NativeStt(app.isPackaged && existsSync(bundledModels) ? bundledModels : join(app.getPath('userData'), 'models'))
  const systemTts = new SystemTts()
  const router = new SpeechRouter({ settings: () => settings, getKey, local: { tts, nativeStt, systemTts }, usage: () => usageStore, onError: (m) => notice('warn', m) })
  const voice = new VoiceCoordinator({
    ttsEnabled: (voiceId) => router.ttsUsable(voiceId),
    voiceKey: (voiceId) => router.voiceKey(voiceId),
    getSession: (id) => sessions.getRecord(id),
    isMuted: (id) => sessions.isMuted(id),
    settings: () => settings,
    focus: () => ({ selectedSessionId: sessions.selected, windowFocused: !!win && win.isFocused() && !win.isMinimized() }),
    synthesize: (t, v, s) => router.synthesize(t, v, s),
    deliver: (c) => {
      const copy = c.audio.buffer.slice(c.audio.byteOffset, c.audio.byteOffset + c.audio.byteLength)
      send('audio:chunk', { requestId: c.requestId, eventId: c.eventId, sessionId: c.sessionId, index: c.index, total: c.total, speed: c.speed, data: copy })
    },
    finish: (requestId) => new Promise<void>((resolve) => {
      if (endedEarly.delete(requestId)) { resolve(); return }
      const done = () => { pendingAudio.delete(requestId); clearTimeout(timer); resolve() }
      const timer = setTimeout(done, 15 * 60_000) // the renderer never answered: don't wedge the queue forever
      pendingAudio.set(requestId, done)
    }),
    stopPlayback: () => { send('audio:stop'); for (const done of [...pendingAudio.values()]) done() },
    onSpoken: (sid, eid, vid, prio, text) => { send('activity:spoken', { sessionId: sid, eventId: eid }); void eventStore?.recordSpoken(sid, eid, vid, prio, text).catch(() => undefined) },
    onState: (s) => {
      const prev = speakingSessionId
      speakingSessionId = s.speakingSessionId
      send('audio:state', s)
      for (const id of new Set([prev, s.speakingSessionId])) if (id) { const v = sessions.view(id, speakingSessionId); if (v) send('session:view', v) }
    },
    onError: (m) => notice('warn', m)
  })

  bus.subscribe((e: AnyAgentEvent) => {
    // Anything sent to an agent (typed in the terminal or from the composer) gets its natural version shown under it in Activity, no approval step.
    if (e.type === 'USER_PROMPT_SUBMITTED') void coachPrompt(e.sessionId, e.id, e.payload.prompt)
    if (e.type !== 'ASSISTANT_MESSAGE_DELTA') send('activity:event', e)
    if (e.type === 'USER_PROMPT_SUBMITTED') time?.user(e.sessionId)
    if (e.type === 'USER_PROMPT_SUBMITTED' || e.type === 'AGENT_PROGRESS' || e.type === 'TURN_COMPLETED') time?.agent(e.sessionId)
    voice.onEvent(e)
    void eventStore?.record(e).catch(() => undefined)
  })

  async function coachPrompt(sessionId: string, eventId: string, prompt: string): Promise<void> {
    const rec = sessions.getRecord(sessionId)
    if (!rec || !coachOnFor(settings.englishCoach, rec.englishCoach) || !coach.available() || !shouldCoach(prompt)) return
    try {
      const natural = await coach.improve(prompt)
      if (!natural) return
      send('coach:natural', { sessionId, eventId, natural })
      void coachHistory.record({ sessionId, eventId, original: prompt.trim(), natural }).catch(() => undefined)
    } catch { /* the coach is a nicety: never surface its failures next to the user's work */ }
  }

  const hookServer = new HookServer(socketPath(), (env) => sessions.handleHook(env as never))
  await hookServer.start()

  const requireSession = (id: string) => { if (!sessions.getRecord(id)) throw new Error('Unknown session'); return id }

  ipcMain.handle('sessions:list', () => sessions.views(speakingSessionId))
  ipcMain.handle('sessions:create', async (_e, p) => {
    const a = parse(schemas.create, p)
    return sessions.create({ agentType: a.agentType as AgentType, title: a.title, workingDirectory: a.workingDirectory, configDir: a.configDir ?? null })
  })
  ipcMain.handle('sessions:listImportable', () => listImportable())
  ipcMain.handle('sessions:import', async (_e, p) => {
    const a = parse(schemas.importSession, p)
    return sessions.importNative({ agentType: a.agentType as AgentType, nativeSessionId: a.nativeSessionId, workingDirectory: a.workingDirectory, title: a.title, configDir: a.configDir ?? null })
  })
  ipcMain.handle('sessions:claudeProfiles', () => claudeProfiles())
  ipcMain.handle('sessions:start', async (_e, p) => { const a = parse(schemas.start, p); await sessions.start(requireSession(a.id), a.cols, a.rows) })
  ipcMain.handle('sessions:stop', async (_e, p) => { const a = parse(schemas.id, p); voice.queue.cancelSession(a.id); await sessions.stop(requireSession(a.id)) })
  ipcMain.handle('sessions:rename', (_e, p) => { const a = parse(schemas.rename, p); return sessions.rename(requireSession(a.id), a.title) })
  ipcMain.handle('sessions:delete', async (_e, p) => { const a = parse(schemas.id, p); voice.queue.cancelSession(a.id); await sessions.delete(requireSession(a.id)); voice.focusChanged() })
  ipcMain.handle('folders:list', () => sessions.folderList())
  ipcMain.handle('folders:create', (_e, p) => { const a = parse(schemas.folderCreate, p); return sessions.createFolder(a.name, a.parentId ?? null, a.scope ?? 'sessions') })
  ipcMain.handle('folders:move', (_e, p) => { const a = parse(schemas.folderMove, p); return sessions.moveFolder(a.id, a.parentId) })
  ipcMain.handle('folders:rename', (_e, p) => { const a = parse(schemas.folderRename, p); return sessions.renameFolder(a.id, a.name) })
  ipcMain.handle('folders:delete', (_e, p) => sessions.deleteFolder(parse(schemas.id, p).id))
  ipcMain.handle('sessions:moveToFolder', (_e, p) => { const a = parse(schemas.moveToFolder, p); return sessions.moveToFolder(requireSession(a.id), a.folderId) })
  ipcMain.handle('sessions:mute', (_e, p) => {
    const a = parse(schemas.mute, p); sessions.setMuted(requireSession(a.id), a.muted)
    if (a.muted) voice.queue.cancelSession(a.id)
  })
  ipcMain.handle('sessions:update', async (_e, p) => {
    const a = parse(schemas.sessionSettings, p)
    await sessions.updateSettings(requireSession(a.id), a.patch as never)
    voice.focusChanged()
  })
  ipcMain.handle('sessions:select', (_e, p) => {
    const a = p === null ? null : parse(schemas.id, p).id
    sessions.select(a); voice.focusChanged() // effective mode re-evaluated immediately
  })
  ipcMain.handle('sessions:activity', async (_e, p) => { const a = parse(schemas.id, p); return (await eventStore?.recent(a.id, 150)) ?? [] })
  ipcMain.handle('sessions:openInVscode', (_e, p) => {
    const a = parse(schemas.id, p); const rec = sessions.getRecord(requireSession(a.id))!
    // Fixed argv, no shell: the directory is one argument.
    const child = spawn('code', [rec.workingDirectory], { detached: true, stdio: 'ignore' })
    child.on('error', () => notice('error', 'Could not run the "code" command. Is VS Code on your PATH?'))
    child.unref()
  })
  ipcMain.handle('dialog:pickDirectory', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })

  ipcMain.handle('pty:write', (_e, p) => { const a = parse(schemas.ptyWrite, p); return pty.write(a.id, a.data) })
  const diagrams = () => { if (!diagramStore) throw new Error('Diagrams need the local database, which is not available.'); return diagramStore }
  // Databases: saved connections (the password only in the encrypted key store) and the servers they point to.
  const dbManager = new DbManager()
  const dbs = () => { if (!dbConnections) throw new Error('Databases need the local database, which is not available.'); return dbConnections }
  const hasPass = (id: string) => secrets.has(`db:${id}`)
  const targetOf = (c: Omit<DbConnection, 'id' | 'createdAt' | 'hasPassword'>, password: string | null): DbTarget => ({ driver: c.driver, host: c.host, port: c.port, database: c.database, user: c.user, ssl: c.ssl, readOnly: c.readOnly, password: password ?? '' })
  const savedTarget = (id: string): DbTarget => { const c = dbs().get(id, hasPass); if (!c) throw new Error('That connection no longer exists.'); return targetOf(c, secrets.get(`db:${id}`)) }
  ipcMain.handle('databases:list', () => dbConnections?.list(hasPass) ?? [])
  ipcMain.handle('databases:create', async (_e, p) => {
    const a = parse(schemas.dbConnection, p); const { password, ...rest } = a
    const id = dbs().create(rest)
    if (password) await secrets.set(`db:${id}`, password)
    return dbs().get(id, hasPass)
  })
  ipcMain.handle('databases:update', async (_e, p) => {
    const a = parse(schemas.dbUpdate, p); const { id, password, ...rest } = a
    dbs().update(id, rest)
    if (password !== undefined) await secrets.set(`db:${id}`, password)
    await dbManager.forget(id)
    return dbs().get(id, hasPass)
  })
  ipcMain.handle('databases:remove', async (_e, p) => { const { id } = parse(schemas.id, p); dbs().remove(id); dbHistory?.clear(id); secrets.remove(`db:${id}`); await dbManager.forget(id) })
  ipcMain.handle('databases:test', (_e, p) => {
    const a = parse(schemas.dbTest, p)
    return dbManager.test(targetOf(a, a.password !== undefined ? a.password : a.id ? secrets.get(`db:${a.id}`) : null))
  })
  ipcMain.handle('databases:schemas', (_e, p) => { const { id } = parse(schemas.id, p); return dbManager.schemas(id, savedTarget(id)) })
  ipcMain.handle('databases:columns', (_e, p) => { const a = parse(schemas.dbColumns, p); return dbManager.columns(a.id, savedTarget(a.id), a.schema, a.table) })
  ipcMain.handle('databases:createSchema', async (_e, p) => {
    const a = parse(schemas.dbCreateSchema, p)
    const c = dbs().get(a.id, hasPass)
    const word = c?.driver === 'mysql' ? 'DATABASE' : 'SCHEMA'
    try {
      await dbManager.createSchema(a.id, savedTarget(a.id), a.name)
      dbHistory?.add(a.id, `CREATE ${word} ${a.name}`, { ms: null, rows: null, error: null })
    } catch (e) { dbHistory?.add(a.id, `CREATE ${word} ${a.name}`, { ms: null, rows: null, error: (e as Error).message }); throw e }
  })
  ipcMain.handle('databases:dropTables', async (_e, p) => {
    const a = parse(schemas.dbDropTables, p)
    const c = dbs().get(a.id, hasPass)
    const text = `DROP TABLE ${a.tables.map((n) => `${a.schema}.${n}`).join(', ')}${a.force ? (c?.driver === 'mysql' ? ' -- foreign key checks off' : ' CASCADE') : ''}`
    try { await dbManager.dropTables(a.id, savedTarget(a.id), a.schema, a.tables, !!a.force); dbHistory?.add(a.id, text, { ms: null, rows: null, error: null }) } catch (e) { dbHistory?.add(a.id, text, { ms: null, rows: null, error: (e as Error).message }); throw e }
  })
  ipcMain.handle('databases:describe', (_e, p) => { const a = parse(schemas.dbDescribe, p); return dbManager.describe(a.id, savedTarget(a.id), a.schema, a.table) })
  ipcMain.handle('databases:ddl', async (_e, p) => {
    const a = parse(schemas.dbDdl, p)
    const text = a.statements.join('\n')
    try { await dbManager.applyDdl(a.id, savedTarget(a.id), a.statements); dbHistory?.add(a.id, text, { ms: null, rows: null, error: null }) } catch (e) { dbHistory?.add(a.id, text, { ms: null, rows: null, error: (e as Error).message }); throw e }
  })
  ipcMain.handle('databases:toModel', async (_e, p) => {
    const a = parse(schemas.dbToModel, p)
    const all = await dbManager.reverse(a.id, savedTarget(a.id), a.schema)
    const picked = pickTables(all.tables, all.fks, a.tables, !!a.related)
    const r = { ...all, tables: picked.tables }
    if (!r.tables.length) throw new Error(`There are no tables in ${a.schema} to turn into a model.`)
    if (r.tables.length > MAX_MODEL_TABLES) throw new Error(`${a.schema} has ${r.tables.length} tables; a model takes up to ${MAX_MODEL_TABLES}. Export a smaller schema.`)
    const doc = schemaToModel(r.tables, r.fks)
    const conn = dbs().get(a.id, hasPass)
    const meta = diagrams().create({ kind: 'er', name: a.name ?? `${conn?.name ?? 'Database'} · ${a.schema}`.slice(0, 120), folderId: null })
    diagrams().save(meta.id, doc); send('diagrams:changed')
    return { id: meta.id, name: meta.name, tables: doc.tables.length, relations: doc.relations.length, outside: r.outside, added: picked.added.length }
  })
  ipcMain.handle('databases:allColumns', (_e, p) => { const { id } = parse(schemas.id, p); return dbManager.allColumns(id, savedTarget(id)) })
  ipcMain.handle('databases:query', async (_e, p) => {
    const a = parse(schemas.dbQuery, p)
    try {
      const r = await dbManager.run(a.id, savedTarget(a.id), a.sql, a.runId, a.schema)
      dbHistory?.add(a.id, a.sql, { ms: r.ms, rows: r.affected ?? r.rows.length, error: null })
      return r
    } catch (e) { dbHistory?.add(a.id, a.sql, { ms: null, rows: null, error: (e as Error).message }); throw e }
  })
  ipcMain.handle('databases:updateRows', async (_e, p) => {
    const a = parse(schemas.dbRows, p)
    const r = await dbManager.updateRows(a.id, savedTarget(a.id), a.schema, a.table, a.changes)
    dbHistory?.add(a.id, `-- edited in the results grid: ${a.changes.length} ${a.changes.length === 1 ? 'row' : 'rows'} of ${a.schema}.${a.table}`, { ms: null, rows: r.rows, error: null })
    return r
  })
  chatgpt = new ChatGptBridge({
    dir: join(app.getPath('userData'), 'chatgpt'), secrets,
    clientPath: join(app.isPackaged ? join(process.resourcesPath, 'tunnel-client') : join(app.getAppPath(), 'build', 'tunnel-client', `${process.platform === 'darwin' ? 'mac' : process.platform}-${process.arch}`), 'tunnel-client-runtime'),
    tools: {
      settings: () => mcp!.state().internal, sessions: () => [], history: async () => [], dbConnections: () => [], dbSchemas: async () => [],
      diagrams: () => diagramStore, diagramsChanged: () => send('diagrams:changed'), projects: () => projects, tasks: () => tasks
    }
  })
  ipcMain.handle('chatgpt:state', () => chatgpt!.state())
  ipcMain.handle('chatgpt:save', (_e, p) => { const a = parse(schemas.chatgptSave, p); return chatgpt!.save(a.config, a.key) })
  void chatgpt.start().catch((e) => notice('warn', `ChatGPT access could not start: ${(e as Error).message}`))
  // MCP: uTerm's own server and the ones you add. The agents get them at launch; a running terminal needs a restart to see a change.
  mcp = new McpManager({
    store: localDb ? new SqliteMcpStore(localDb) : null, secrets, dataDir: join(app.getPath('userData'), 'data'), kiroDir: join(homedir(), '.kiro', 'settings'), nodePath: process.execPath,
    tools: {
      settings: () => mcp!.state().internal,
      sessions: () => sessions.views(speakingSessionId),
      history: async (id, limit) => (await eventStore?.recent(id, limit)) ?? [],
      diagrams: () => diagramStore,
      dbConnections: () => dbs().list(hasPass),
      dbSchemas: (id) => dbManager.schemas(id, savedTarget(id)),
      diagramsChanged: () => send('diagrams:changed'),
      projects: () => projects,
      tasks: () => tasks
    }
  })
  try { await mcp.init() } catch (e) { notice('warn', `uTerm's MCP server could not start: ${(e as Error).message}`) }
  ipcMain.handle('mcp:state', () => mcp!.state())
  ipcMain.handle('mcp:saveInternal', async (_e, p) => { await mcp!.saveInternal(parse(schemas.mcpInternal, p)); return mcp!.state() })
  ipcMain.handle('mcp:save', async (_e, p) => { await mcp!.save(parse(schemas.mcpServer, p)); return mcp!.state() })
  ipcMain.handle('mcp:setEnabled', (_e, p) => { const a = parse(schemas.mcpToggle, p); mcp!.setEnabled(a.id, a.enabled); return mcp!.state() })
  ipcMain.handle('mcp:remove', (_e, p) => { mcp!.remove(parse(schemas.id, p).id); return mcp!.state() })
  ipcMain.handle('databases:history', (_e, p) => dbHistory?.list(parse(schemas.id, p).id) ?? [])
  ipcMain.handle('databases:historyClear', (_e, p) => dbHistory?.clear(parse(schemas.id, p).id))
  ipcMain.handle('databases:cancel', (_e, p) => dbManager.cancel(parse(schemas.dbCancel, p).runId))
  ipcMain.handle('diagrams:list', () => diagramStore?.list() ?? [])
  ipcMain.handle('diagrams:get', async (_e, p) => { const id = parse(schemas.id, p).id; await cloud?.sync.beforeOpen(id); return diagrams().get(id) })
  ipcMain.handle('diagrams:create', (_e, p) => { const a = parse(schemas.diagramCreate, p); return diagrams().create(a) })
  ipcMain.handle('diagrams:save', (_e, p) => { const a = parse(schemas.diagramSave, p); diagrams().save(a.id, a.doc) })
  ipcMain.handle('diagrams:rename', (_e, p) => { const a = parse(schemas.diagramRename, p); diagrams().rename(a.id, a.name) })
  ipcMain.handle('diagrams:setFolder', (_e, p) => { const a = parse(schemas.diagramFolder, p); diagrams().setFolder(a.id, a.folderId) })
  ipcMain.handle('diagrams:duplicate', (_e, p) => { const a = parse(schemas.diagramDuplicate, p); return diagrams().duplicate(a.id, a.name) })
  registerProjectIpc({
    ipcMain, projects, diagrams: diagramStore ?? null,
    createSession: (a) => sessions.create(a),
    detachSessions: (id) => { sessions.detachProject(id); tasks?.detachProject(id); meetings?.service.detachProject(id) }
  })
  registerTaskIpc({ ipcMain, tasks })
  const models = join(process.resourcesPath, 'models')
  meetings = setupMeetings({ ipcMain, db: localDb ?? null, projects: () => projects, tasks: () => tasks, send, bundledModels: app.isPackaged && existsSync(models) ? models : null,
    folder: () => { const a = cloud?.account(); return a?.folder ? { path: a.folder, every: a.folderEvery ?? 0 } : null } })
  serveKnowledgeImages(protocol, () => projects)
  const cl = () => { if (!cloud) throw new Error('The cloud needs the local database, which is not available.'); return cloud }
  ipcMain.handle('sync:status', () => cloud?.status() ?? null)
  ipcMain.handle('sync:setUrl', (_e, p) => cl().setUrl(parse(schemas.setUrl, p).apiUrl))
  ipcMain.handle('sync:login', () => cl().login())
  ipcMain.handle('sync:cancelLogin', () => cloud?.cancelLogin())
  ipcMain.handle('sync:logout', () => cl().logout())
  ipcMain.handle('sync:devices', () => cl().devices())
  ipcMain.handle('sync:useFolder', (_e, p) => cl().useFolder(parse(schemas.folder, p).path))
  ipcMain.handle('sync:stopFolder', () => cl().stopFolder())
  ipcMain.handle('sync:now', async () => { await Promise.all([cl().syncNow(), meetings?.sync.pass()]) })
  ipcMain.handle('sync:setFolderEvery', (_e, p) => cl().setFolderEvery(parse(schemas.folderEvery, p).seconds))
  ipcMain.handle('sync:removeDevice', (_e, p) => cl().removeDevice(parse(schemas.deviceId, p).id))
  ipcMain.handle('sync:enable', (_e, p) => { const a = parse(schemas.sync, p); const c = cl(); return c.withFolder(() => c.sync.enable(a.ids)) })
  ipcMain.handle('sync:disable', (_e, p) => { const a = parse(schemas.unsync, p); const c = cl(); return c.withFolder(() => c.sync.disable(a.ids, !!a.deleteRemote)) })
  ipcMain.handle('sync:disableAll', () => { const c = cl(); return c.sync.disable(Object.entries(c.status().links).filter(([, l]) => l.kind === 'diagram').map(([id]) => id), false) })
  ipcMain.handle('sync:activate', (_e, p) => cloud?.sync.activate(parse(schemas.activate, p).id))
  ipcMain.handle('sync:conflicts', () => cloud?.conflicts() ?? [])
  ipcMain.handle('sync:resolve', (_e, p) => { const a = parse(schemas.resolve, p); const c = cl(); return c.withFolder(() => c.sync.resolve(a.id, a.keep)) })
  ipcMain.handle('sync:reportLocalEdit', (_e, p) => { const a = parse(schemas.localEdit, p); return cl().sync.reportLocalEdit(a.id, a.doc) })
  if (cloud) { cloud.init(); win?.webContents.once('did-finish-load', () => send('sync:status', cloud.status())) }
  ipcMain.handle('diagrams:library', () => diagramLib?.list() ?? [])
  ipcMain.handle('diagrams:librarySave', (_e, p) => { if (!diagramLib) throw new Error('The library needs the local database, which is not available.'); diagramLib.save(parse(schemas.diagramLibSave, p) as LibraryEntry) })
  ipcMain.handle('diagrams:libraryRemove', (_e, p) => diagramLib?.remove(parse(schemas.id, p).id))
  ipcMain.handle('diagrams:remove', (_e, p) => diagrams().remove(parse(schemas.id, p).id))
  ipcMain.handle('time:range', (_e, p) => { const a = parse(schemas.timeRange, p); return timeStore?.range(a.from, a.to) ?? [] })
  ipcMain.handle('time:presence', (_e, p) => { time?.user(parse(schemas.id, p).id) })
  ipcMain.handle('pty:resize', (_e, p) => { const a = parse(schemas.ptyResize, p); pty.resize(a.id, a.cols, a.rows) })
  ipcMain.handle('pty:attach', (_e, p) => pty.scrollback(parse(schemas.id, p).id))

  ipcMain.handle('voice:recording', (_e, p) => {
    voice.queue.setPaused(parse(schemas.recording, p).recording) // avoid microphone feedback
  })
  ipcMain.handle('voice:transcribe', async (_e, wav: ArrayBuffer) => {
    if (!(wav instanceof ArrayBuffer) || wav.byteLength < 44 || wav.byteLength > 50_000_000) throw new Error('Invalid audio')
    return router.transcribe(new Uint8Array(wav)) // audio lives in memory only; nothing is written to disk (a cloud provider receives it for the call)
  })
  ipcMain.handle('voice:send', (_e, p) => {
    const a = parse(schemas.send, p)
    time?.user(a.id)
    return sessions.sendText(requireSession(a.id), a.text, { auto: a.auto, force: a.force })
  })
  ipcMain.handle('voice:stop', () => { voice.queue.cancelAll() })
  ipcMain.handle('voice:listen', (_e, p) => { const a = parse(schemas.listen, p); return voice.listen(requireSession(a.id), a.text, a.ref) })
  ipcMain.handle('voice:preview', (_e, p) => { voice.preview(parse(schemas.voicePreview, p).voiceId, 'Hello, this is how I sound when I give you an update.') })
  ipcMain.handle('audio:ended', (_e, p) => {
    const id = parse(schemas.audioEnded, p).requestId
    const done = pendingAudio.get(id)
    if (done) done(); else { endedEarly.add(id); if (endedEarly.size > 100) endedEarly.delete(endedEarly.values().next().value as string) }
  })

  ipcMain.handle('voices:list', async () => {
    // The built-in voice always exists; clones only exist on a Chatterbox server
    const base = [{ id: 'default', name: settings.ttsEngine === 'chatterbox' ? 'Chatterbox default' : 'System voice' }]
    if (settings.ttsEngine !== 'chatterbox') return base
    try { return await tts.listVoices() } catch { return base }
  })
  const needChatterbox = () => { if (settings.ttsEngine !== 'chatterbox') throw new Error('Voice cloning needs the Chatterbox engine (Settings → Voice).') }
  ipcMain.handle('voices:create', async (_e, p: { name: string; wav: ArrayBuffer }) => {
    needChatterbox()
    const { name } = parse(schemas.voiceCreate, { name: p.name })
    return tts.createVoice(name, new Uint8Array(p.wav))
  })
  ipcMain.handle('voices:delete', async (_e, p) => {
    needChatterbox()
    await tts.deleteVoice(parse(schemas.voiceDelete, p).voiceId)
  })

  ipcMain.handle('settings:get', () => settings)
  ipcMain.handle('settings:save', async (_e, p) => {
    const patch = parse(schemas.settingsPatch, p)
    const clean: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(patch)) {
      if (!(k in DEFAULT_SETTINGS) || typeof v !== typeof (DEFAULT_SETTINGS as never)[k]) continue
      if (k === 'externalTerminal' && !['auto', 'ptyxis', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'kitty', 'alacritty', 'wezterm', 'x-terminal-emulator'].includes(v as string)) continue
      if (k === 'sttProvider' && !SPEECH_PROVIDERS.includes(v as never)) continue
      if (k === 'ttsEngine' && !TTS_ENGINES.includes(v as never)) continue
      if (k === 'ttsUrl' && !/^https?:\/\/[^\s]+$/.test(v as string)) continue
      if (typeof v === 'string' && v.length > 300) continue
      clean[k] = v
    }
    settings = { ...settings, ...clean } as AppSettings
    await settingsStore?.save(clean as Partial<AppSettings>).catch(() => notice('warn', 'Could not save settings.'))
    send('settings:changed', settings)
    voice.focusChanged()
    return settings
  })

  ipcMain.handle('status:get', async (): Promise<ServiceStatus & { keys: { openai: boolean; gemini: boolean }; keysPersist: boolean; agents: Record<string, { installed: boolean; version?: string }>; capabilities: unknown }> => {
    const [sp, claude, codex, kiro, copilot] = await Promise.all([router.status(), new ClaudeCodeAdapter(repoRoot).detect(), new CodexAdapter().detect(), new KiroAdapter().detect(), new CopilotAdapter().detect()])
    return { ...sp, db: !!localDb, keys: { openai: router.hasKey('openai'), gemini: router.hasKey('gemini') }, keysPersist: secrets.persistent(), agents: { claude, codex, kiro, copilot },
      capabilities: { claude: new ClaudeCodeAdapter(repoRoot).capabilities, codex: new CodexAdapter().capabilities, kiro: new KiroAdapter().capabilities, copilot: new CopilotAdapter().capabilities } }
  })
  ipcMain.handle('secrets:set', async (_e, p) => {
    const a = parse(schemas.secretSet, p)
    const persisted = await secrets.set(a.provider as SecretName, a.key)
    if (!persisted) notice('warn', 'This computer has no secure key storage, so the key is kept only until you quit the app.')
    return { persisted }
  })
  ipcMain.handle('secrets:remove', (_e, p) => { secrets.remove(parse(schemas.cloudProvider, p).provider as SecretName) })
  ipcMain.handle('engine:testChatterbox', async (_e, p) => {
    const url = parse(schemas.chatterboxTest, p).url
    const st = await new TtsClient(() => url).status()
    return st
  })
  ipcMain.handle('cloud:models', (_e, p) => { const a = parse(schemas.cloudProvider, p); return listModels(router.cloudConfig(), a.provider) })
  ipcMain.handle('cloud:test', (_e, p) => {
    const a = parse(schemas.cloudTest, p)
    return selfTest(router, a.provider, { ttsModel: a.ttsModel, sttModel: a.sttModel, style: a.style }, a.voice ?? (a.provider === 'openai' ? 'coral' : 'Kore'), (wav) => {
      const data = wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength)
      send('audio:chunk', { requestId: `test-${Date.now()}`, eventId: 'test', sessionId: 'test', index: 0, total: 1, speed: 1, data })
    }, { sentence: a.text })
  })
  ipcMain.handle('coach:improve', (_e, p) => coach.improve(parse(schemas.coachImprove, p).text))
  // "Open in system terminal": stop uTerm's copy first (two processes must never share one conversation), then open the user's terminal app
  ipcMain.handle('sessions:popOut', async (_e, p) => {
    const a = parse(schemas.id, p); requireSession(a.id)
    if (sessions.isRunning(a.id)) await sessions.stop(a.id)
    const rec = sessions.getRecord(a.id)!
    const cwd = rec.agentType === 'shell' && rec.lastCwd && existsSync(rec.lastCwd) ? rec.lastCwd : rec.workingDirectory
    if (!existsSync(cwd)) throw new Error(`The folder no longer exists: ${cwd}`)
    return popOut({ preferred: settings.externalTerminal, cwd, shell: userShell(), input: { agent: rec.agentType, nativeSessionId: rec.nativeSessionId, configDir: rec.configDir } })
  })
  // plain terminals: remember where the shell is (every few seconds), and the commands the user chose to keep
  setInterval(() => { void sessions.refreshAllCwds() }, 4000).unref()
  setInterval(() => { void sessions.refreshBusy() }, 1500).unref() // plain terminals: green title while a command runs
  ipcMain.handle('commands:list', (_e, p) => commandStore.list(requireSession(parse(schemas.sessionIdOnly, p).sessionId)))
  ipcMain.handle('commands:add', (_e, p) => { const a = parse(schemas.commandAdd, p); return commandStore.add(requireSession(a.sessionId), a.command.trim(), a.label?.trim() || null) })
  ipcMain.handle('commands:remove', (_e, p) => commandStore.remove(parse(schemas.id, p).id))
  ipcMain.handle('commands:reorder', (_e, p) => { const a = parse(schemas.commandOrder, p); return commandStore.reorder(requireSession(a.sessionId), a.ids) })
  ipcMain.handle('commands:run', async (_e, p) => {
    const a = parse(schemas.commandRun, p)
    const c = await commandStore.get(a.id)
    if (c) time?.user(c.sessionId)
    return c ? sessions.runCommand(c.sessionId, c.command, a.run) : false
  })
  if (settings.sttProvider === 'local') nativeStt?.warm() // load the built-in model in the background
  const sampler = new SystemSampler()
  ipcMain.handle('docker:list', () => listContainers())
  ipcMain.handle('docker:details', (_e, p) => containerDetails(parse(schemas.dockerIds, p).ids))
  ipcMain.handle('docker:remove', (_e, p) => { const a = parse(schemas.dockerRemove, p); return removeContainers(a.ids, { image: a.image, volumes: a.volumes }) })
  ipcMain.handle('docker:openFolder', async (_e, p) => { // only ever a directory docker itself reports
    const failed = await shell.openPath(await projectFolder(parse(schemas.dockerId, p).id))
    if (failed) throw new Error(failed)
  })
  ipcMain.handle('docker:stats', () => containerStats())
  ipcMain.handle('docker:logs', (_e, p) => { const a = parse(schemas.dockerLogs, p); return dockerLogs.open(a.stream, a.name, a.since) })
  ipcMain.handle('docker:logsExternal', (_e, p) => openTerminalApp({ preferred: settings.externalTerminal, cwd: homedir(), shell: userShell(), inner: logsCommand(parse(schemas.dockerName, p).name) }))
  ipcMain.handle('docker:logsStop', (_e, p) => dockerLogs.close(parse(schemas.dockerLogsStop, p).stream))
  ipcMain.handle('docker:action', (_e, p) => { const a = parse(schemas.dockerAction, p); return containerAction(a.id, a.action) })
  ipcMain.handle('system:sample', (_e, p) => { const a = parse(schemas.systemSample, p ?? {}); return sampler.sample(a.sessionId ? pty.pidOf(a.sessionId) : null) })
  ipcMain.handle('usage:summary', () => usageStore.summary())
  // Links clicked in a terminal: only web addresses are handed to the system browser (never file:, javascript: or custom schemes).
  ipcMain.handle('app:openUrl', async (_e, p) => {
    const u = new URL(parse(schemas.openUrl, p).url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only web links can be opened')
    await shell.openExternal(u.toString())
  })
  ipcMain.handle('clipboard:read', () => clipboard.readText())
  ipcMain.handle('clipboard:write', (_e, p) => { clipboard.writeText(parse(schemas.text, p).text) })

  // Tabs to bring back on the next launch: remembered while the app runs (so a crash keeps them) and once more right before quitting.
  const tabsFile = join(app.getPath('userData'), 'open-tabs.json')
  const restoreIds = readOpenTabs(tabsFile) // what the previous run left open
  const runningIds = () => sessions.runningIds()
  let lastSaved = ''
  const saveTabs = () => { if (quitting) return; const ids = runningIds(); const j = JSON.stringify(ids); if (j !== lastSaved) { lastSaved = j; writeOpenTabs(tabsFile, ids) } }
  setInterval(saveTabs, 3000).unref()
  ipcMain.handle('app:restoreTabs', () => restoreIds.filter((id) => { try { return !!sessions.getRecord(id) } catch { return false } }))

  app.on('before-quit', (e) => {
    if (quitting) return
    if (sessions.runningCount() > 0 || meetings?.service.recording()) {
      e.preventDefault()
      send('app:confirm-quit')
      return
    }
    quitting = true
    void dbManager.closeAll()
  })
  ipcMain.handle('app:quit-confirmed', async () => {
    writeOpenTabs(tabsFile, runningIds()) // what was open right now
    quitting = true
    meetings?.shutdown()
    await sessions.stopAll()
    await dbManager.closeAll()
    projects?.close()
    await mcp?.close()
    await chatgpt?.close()
    localDb?.close()
    await hookServer.stop()
    app.quit()
  })

  return { onFocusChange: () => voice.focusChanged(), hasRunning: () => sessions.runningCount() > 0 || !!meetings?.service.recording() }
}

// Window icon. Must be small (<= 192 px): Chromium on X11 silently drops larger ones, leaving the generic gear icon.
function appIcon(): Electron.NativeImage | undefined {
  const p = app.isPackaged ? join(process.resourcesPath, 'icon-window.png') : join(app.getAppPath(), 'build/icon-window.png')
  if (!existsSync(p)) return undefined
  const img = nativeImage.createFromPath(p)
  return img.isEmpty() ? undefined : img
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 560, backgroundColor: '#1e1e1e', title: 'uTerm', icon: appIcon(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      autoplayPolicy: 'no-user-gesture-required' // notification sounds must play without a click
    }
  })
  win.webContents.on('did-finish-load', () => { for (const n of pendingNotices.splice(0)) send('notice', n) })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('did-start-loading', () => dockerLogs.closeAll()) // a reloaded page has forgotten its log panels
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

// Linux docks tie a window to its launcher by this name. A development run has its own, or the dock would mistake one app for the other.
if (process.platform === 'linux' && !app.isPackaged) app.setDesktopName('uterm-dev.desktop')

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null)
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media' || permission === 'display-capture'))
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media')
  const { onFocusChange, hasRunning } = await bootstrap() // IPC handlers must exist before the renderer loads
  createWindow()
  // Closing the window with live agents asks first; minimizing never touches them.
  win?.on('close', (e) => {
    if (!quitting && hasRunning()) { e.preventDefault(); send('app:confirm-quit') }
  })
  win?.on('focus', onFocusChange)
  win?.on('blur', onFocusChange)
  win?.on('minimize', onFocusChange)
  win?.on('restore', onFocusChange)
}).catch((err) => { console.error('fatal:', err); app.exit(1) })

app.on('will-quit', () => { meetings?.shutdown(); dockerLogs.closeAll(); cloudShutdown?.() })
app.on('window-all-closed', () => { if (!quitting) app.quit() })
