import type { McpLaunch } from './mcp/launch'
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import type { AgentType, AppSettings, FolderRecord, FolderScope, RuntimeState, SessionRecord, SessionView } from '@shared/types'
import type { AnyAgentEvent, EventDraft } from '@shared/events'
import type { AgentAdapter, AgentObserver } from './agents/adapter'
import type { SessionRepository } from './db/sessionStore'
import type { EventBus } from './events/eventBus'
import type { PtyManager } from './pty/ptyManager'
import { searchPath } from './agents/exec'
import { isBusy } from './busy'
import { cwdOfPid } from './cwd'
import { ReorderBuffer } from './hooks/reorderBuffer'
import { nextState, needsAttention } from './sessionState'

type HookEnv = { agent: AgentType; sessionKey: string; seq?: number; payload: Record<string, unknown> }

interface Runtime {
  state: RuntimeState
  observer: AgentObserver
  startedAt: number
  attention: boolean
  muted: boolean
  lastEventAt: number
  busy?: boolean
}

export interface SessionManagerDeps {
  repo: SessionRepository
  pty: PtyManager
  bus: EventBus
  adapters: Record<AgentType, AgentAdapter>
  socketPath: string
  settings(): AppSettings
  speechInstructions(projectId?: string | null): string | null
  /** The MCP servers a session starts with. */
  mcp?(sessionId: string, agent: AgentType): McpLaunch
  onViewChanged(view: SessionView): void
  onFoldersChanged?(folders: FolderRecord[]): void
  onSessionRemoved?(id: string): void
  /** where a process is (defaults to /proc or lsof); injectable for tests */
  cwdOf?(pid: number): Promise<string | null>
  /** is a command running in this shell's foreground; injectable for tests */
  busyOf?(pid: number): Promise<boolean>
  onPersistenceError(message: string): void
}

export class SessionManager {
  private records = new Map<string, SessionRecord>()
  private folders = new Map<string, FolderRecord>()
  private runtime = new Map<string, Runtime>()
  private selectedId: string | null = null
  private hookBuffers = new Map<string, ReorderBuffer<HookEnv>>()

  constructor(private d: SessionManagerDeps) {}

  async load(): Promise<void> {
    this.records = new Map((await this.d.repo.list()).map((r) => [r.id, r]))
    this.folders = new Map((await this.d.repo.listFolders()).map((f) => [f.id, f]))
  }

  getRecord(id: string): SessionRecord | undefined { return this.records.get(id) }
  isRunning(id: string): boolean { return this.runtime.has(id) && this.runtime.get(id)!.state !== 'CLOSED' }
  isMuted(id: string): boolean { return this.runtime.get(id)?.muted ?? false }
  runtimeState(id: string): RuntimeState { return this.runtime.get(id)?.state ?? 'CLOSED' }
  get selected(): string | null { return this.selectedId }

  view(id: string, speakingId: string | null = null): SessionView | undefined {
    const r = this.records.get(id)
    if (!r) return undefined
    const rt = this.runtime.get(id)
    return {
      ...r,
      runtimeState: rt?.state ?? 'CLOSED',
      running: !!rt && rt.state !== 'CLOSED',
      needsAttention: rt?.attention ?? false,
      muted: rt?.muted ?? false,
      speaking: speakingId === id,
      busy: !!rt && rt.state !== 'CLOSED' && !!rt.busy
    }
  }

  views(speakingId: string | null = null): SessionView[] {
    return [...this.records.keys()].map((id) => this.view(id, speakingId)!).sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  }

  private publishView(id: string): void {
    const v = this.view(id)
    if (v) this.d.onViewChanged(v)
  }

  private async safely<T>(what: string, fn: () => Promise<T>): Promise<T | undefined> {
    try { return await fn() } catch (err) {
      this.d.onPersistenceError(`Could not ${what}: ${(err as Error).message}. Terminals keep running.`)
      return undefined
    }
  }

  async create(input: { agentType: AgentType; title: string; workingDirectory: string; configDir?: string | null; projectId?: string | null }): Promise<SessionView> {
    const dir = input.agentType === 'shell' && input.workingDirectory === '~' ? homedir() : input.workingDirectory // a bare terminal may start in the home folder
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`Directory does not exist: ${dir}`)
    const configDir = this.checkConfigDir(input.agentType, input.configDir)
    const s = this.d.settings()
    const rec = await this.d.repo.create({
      agentType: input.agentType, title: input.title.trim() || (input.agentType === 'shell' ? `Terminal · ${dirName(dir)}` : dirName(dir)), workingDirectory: dir,
      voiceProfileId: s.defaultVoiceId, configDir, projectId: input.projectId ?? null
    })
    this.records.set(rec.id, rec)
    await this.start(rec.id, 100, 30)
    return this.view(rec.id)!
  }

  /** Registers an existing native conversation (reliable id + cwd only); never duplicates one. */
  /** Only Claude has per-session config folders; the path must be an existing absolute folder. */
  private checkConfigDir(agent: AgentType, dir: string | null | undefined): string | null {
    if (!dir || agent !== 'claude') return null
    if (!dir.startsWith('/') || !existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`Claude config folder does not exist: ${dir}`)
    return dir
  }

  async importNative(input: { agentType: AgentType; nativeSessionId: string; workingDirectory: string; title: string; configDir?: string | null }): Promise<SessionView> {
    for (const r of this.records.values()) {
      if (r.agentType === input.agentType && r.nativeSessionId === input.nativeSessionId) return this.view(r.id)!
    }
    if (!existsSync(input.workingDirectory)) throw new Error(`Directory no longer exists: ${input.workingDirectory}`)
    const configDir = this.checkConfigDir(input.agentType, input.configDir)
    const rec = await this.d.repo.create({
      agentType: input.agentType, title: input.title.trim() || dirName(input.workingDirectory), workingDirectory: input.workingDirectory,
      nativeSessionId: input.nativeSessionId, voiceProfileId: this.d.settings().defaultVoiceId, configDir
    })
    this.records.set(rec.id, rec)
    return this.view(rec.id)!
  }

  /** Starts (new) or resumes (native id known) the agent in a PTY. */
  async start(id: string, cols: number, rows: number): Promise<void> {
    const rec = this.records.get(id)
    if (!rec) throw new Error('unknown session')
    if (this.isRunning(id)) return
    if (!existsSync(rec.workingDirectory)) throw new Error(`Working directory no longer exists: ${rec.workingDirectory}`)
    if (rec.configDir && !existsSync(rec.configDir)) throw new Error(`Claude config folder no longer exists: ${rec.configDir}`)
    const adapter = this.d.adapters[rec.agentType]
    const detected = await adapter.detect()
    if (!detected.installed) throw new Error(`${adapter.label} is not installed or not on PATH`)

    // Never run two processes on the same native conversation.
    if (rec.nativeSessionId) {
      for (const [otherId, other] of this.records) {
        if (otherId !== id && other.agentType === rec.agentType && other.nativeSessionId === rec.nativeSessionId && this.isRunning(otherId)) {
          throw new Error(`That conversation is already open in session "${other.title}"`)
        }
      }
    }

    const launch = await adapter.buildLaunch({
      sessionKey: id, nativeSessionId: rec.nativeSessionId, workingDirectory: rec.workingDirectory,
      socketPath: this.d.socketPath, instructions: this.d.speechInstructions(rec.projectId), mcp: this.d.mcp?.(id, rec.agentType)
    })
    const observer = adapter.createObserver({
      sessionId: id, workingDirectory: rec.workingDirectory, startedAt: Date.now(), resumedNativeId: rec.nativeSessionId,
      emit: (draft) => this.emit(id, draft),
      claimNativeId: (native) => this.claimNative(id, native),
      setTranscriptPath: (p) => { void this.setTranscript(id, p) }
    })
    this.runtime.set(id, { state: 'STARTING', observer, startedAt: Date.now(), attention: false, muted: false, lastEventAt: Date.now() })

    try {
      this.d.pty.spawn(id, {
        file: launch.file, args: launch.args, cwd: rec.agentType === 'shell' && rec.lastCwd && existsSync(rec.lastCwd) ? rec.lastCwd : rec.workingDirectory, cols, rows,
        env: { ...cleanEnv(), TERM: 'xterm-256color', COLORTERM: 'truecolor', ...(rec.configDir && rec.agentType === 'claude' ? { CLAUDE_CONFIG_DIR: rec.configDir } : {}), ...launch.env }
      })
    } catch (err) {
      this.runtime.delete(id)
      throw err
    }
    observer.start()
    if (launch.newNativeSessionId) this.claimNative(id, launch.newNativeSessionId)
    this.publishView(id)
  }

  /** Synchronous in-memory claim (observers need an immediate answer); persistence follows. */
  private claimNative(id: string, native: string): boolean {
    const rec = this.records.get(id)
    if (!rec) return false
    if (rec.nativeSessionId === native) return true
    for (const [otherId, other] of this.records) {
      if (otherId !== id && other.agentType === rec.agentType && other.nativeSessionId === native && this.isRunning(otherId)) return false
    }
    this.records.set(id, { ...rec, nativeSessionId: native })
    this.publishView(id)
    void this.safely('save the native session id', async () => {
      if ((await this.d.repo.setNativeSessionId(id, native)) === 'duplicate') {
        this.d.onPersistenceError('Another saved session already references this conversation; resume may open the older entry.')
      }
    })
    return true
  }

  private async setTranscript(id: string, path: string): Promise<void> {
    const rec = this.records.get(id)
    if (!rec || rec.transcriptPath === path) return
    this.records.set(id, { ...rec, transcriptPath: path })
    await this.safely('save the transcript path', () => this.d.repo.update(id, { transcriptPath: path }))
  }

  /** Entry for every event source (hooks, transcripts). */
  emit(id: string, draft: EventDraft): void {
    const rt = this.runtime.get(id)
    const rec = this.records.get(id)
    if (!rt || !rec) return
    const event = this.d.bus.publish({ sessionId: id, agent: rec.agentType, nativeSessionId: rec.nativeSessionId }, draft)
    rt.lastEventAt = event.timestamp
    this.applyEvent(id, rt, event)
  }

  private applyEvent(id: string, rt: Runtime, e: AnyAgentEvent): void {
    rt.state = nextState(rt.state, e)
    if (needsAttention(e) && this.selectedId !== id) rt.attention = true
    if (e.type === 'USER_PROMPT_SUBMITTED' || e.type === 'TURN_COMPLETED') {
      const rec = this.records.get(id)
      if (rec) this.records.set(id, { ...rec, lastActivityAt: e.timestamp })
      void this.safely('update session activity', () => this.d.repo.touch(id, e.timestamp))
    }
    this.publishView(id)
  }

  /** Hook entry point. Events are re-sorted by their monotonic start time before delivery. */
  handleHook(env: HookEnv): void {
    const rt = this.runtime.get(env.sessionKey)
    const rec = this.records.get(env.sessionKey)
    if (!rt || !rec || rec.agentType !== env.agent) return // unmanaged or stale: ignore
    let buf = this.hookBuffers.get(env.sessionKey)
    if (!buf) {
      const key = env.sessionKey
      buf = new ReorderBuffer<HookEnv>(HOOK_REORDER_MS, (items) => {
        const live = this.runtime.get(key)
        if (live) for (const h of items) live.observer.onHook(h.payload)
      })
      this.hookBuffers.set(key, buf)
    }
    buf.push(env)
  }

  select(id: string | null): void {
    this.selectedId = id
    if (id) {
      const rt = this.runtime.get(id)
      if (rt?.attention) { rt.attention = false; this.publishView(id) }
    }
  }

  onPtyExit(id: string, code: number): void {
    const rt = this.runtime.get(id)
    if (!rt) return
    this.hookBuffers.get(id)?.flush(true)
    this.hookBuffers.delete(id)
    rt.observer.stop()
    rt.state = 'CLOSED'
    rt.attention = false
    this.d.pty.forget(id)
    this.publishView(id)
    void code
  }

  async stop(id: string): Promise<void> {
    await this.refreshCwd(id) // before the shell goes away
    await this.d.pty.kill(id)
    this.onPtyExit(id, 0)
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.runtime.keys()].filter((id) => this.isRunning(id)).map((id) => this.stop(id)))
  }

  runningIds(): string[] { return [...this.runtime.keys()].filter((id) => this.isRunning(id)) }

  runningCount(): number { return [...this.runtime.keys()].filter((id) => this.isRunning(id)).length }

  setMuted(id: string, muted: boolean): void {
    const rt = this.runtime.get(id)
    if (rt) { rt.muted = muted; this.publishView(id) }
  }

  /** A project was removed: its sessions stay, as ordinary ones. */
  detachProject(projectId: string): void {
    for (const r of this.records.values()) if (r.projectId === projectId) { r.projectId = null; const v = this.view(r.id); if (v) this.d.onViewChanged(v) }
  }

  async rename(id: string, title: string): Promise<void> {
    const rec = this.records.get(id)
    const t = title.trim().slice(0, 160)
    if (!rec || !t) return
    this.records.set(id, { ...rec, title: t })
    this.publishView(id)
    await this.safely('rename the session', () => this.d.repo.update(id, { title: t }))
  }

  async updateSettings(id: string, patch: Partial<Pick<SessionRecord, 'voiceProfileId' | 'playbackSpeed' | 'foregroundVoiceMode' | 'backgroundVoiceMode' | 'englishCoach'>>): Promise<void> {
    const rec = this.records.get(id)
    if (!rec) return
    this.records.set(id, { ...rec, ...patch })
    this.publishView(id)
    await this.safely('save session settings', () => this.d.repo.update(id, patch))
  }

  folderList(): FolderRecord[] { return [...this.folders.values()] }
  private publishFolders(): void { this.d.onFoldersChanged?.(this.folderList()) }

  async createFolder(name: string, parentId: string | null = null, scope: FolderScope = 'sessions'): Promise<FolderRecord | undefined> {
    const n = name.trim().slice(0, 80)
    if (!n || (parentId !== null && this.folders.get(parentId)?.scope !== scope)) return undefined // a folder lives in the list of its parent
    const f = (await this.safely('create the folder', () => this.d.repo.createFolder(n, parentId, scope))) ?? { id: randomUUID(), name: n, parentId, createdAt: Date.now(), scope }
    this.folders.set(f.id, f)
    this.publishFolders()
    return f
  }

  async renameFolder(id: string, name: string): Promise<void> {
    const f = this.folders.get(id)
    const n = name.trim().slice(0, 80)
    if (!f || !n) return
    this.folders.set(id, { ...f, name: n })
    this.publishFolders()
    await this.safely('rename the folder', () => this.d.repo.renameFolder(id, n))
  }

  /** True when `candidate` is `id` itself or sits somewhere below it. */
  private isInside(candidate: string | null, id: string): boolean {
    for (let c = candidate, guard = 0; c && guard < 1000; guard++) {
      if (c === id) return true
      c = this.folders.get(c)?.parentId ?? null
    }
    return false
  }

  /** parentId null = top level. A folder can't go inside itself or one of its own subfolders. */
  async moveFolder(id: string, parentId: string | null): Promise<boolean> {
    const f = this.folders.get(id)
    if (!f || (parentId !== null && this.folders.get(parentId)?.scope !== f.scope) || this.isInside(parentId, id)) return false
    if (f.parentId === parentId) return true
    this.folders.set(id, { ...f, parentId })
    this.publishFolders()
    await this.safely('move the folder', () => this.d.repo.setFolderParent(id, parentId))
    return true
  }

  /** Contents move up one level. */
  async deleteFolder(id: string): Promise<void> {
    const f = this.folders.get(id)
    if (!f) return
    const parent = f.parentId
    this.folders.delete(id)
    for (const [k, c] of this.folders) if (c.parentId === id) this.folders.set(k, { ...c, parentId: parent })
    for (const [sid, r] of this.records) if (r.folderId === id) { this.records.set(sid, { ...r, folderId: parent }); this.publishView(sid) }
    this.publishFolders()
    await this.safely('delete the folder', () => this.d.repo.deleteFolder(id))
  }

  /** folderId null = unfiled. */
  async moveToFolder(id: string, folderId: string | null): Promise<void> {
    const rec = this.records.get(id)
    if (!rec || (folderId !== null && !this.folders.has(folderId))) return
    this.records.set(id, { ...rec, folderId })
    this.publishView(id)
    await this.safely('move the session', () => this.d.repo.setFolder(id, folderId))
  }

  /** Permanently removes the session from uTerm (running agent stopped first). The agent's own conversation files are never touched. */
  /** Remembers where a plain terminal's shell is now, so reopening it starts in the same folder. */
  async refreshCwd(id: string): Promise<void> {
    const rec = this.records.get(id)
    if (!rec || rec.agentType !== 'shell') return
    const pid = this.d.pty.pidOf(id)
    const cwd = pid ? await (this.d.cwdOf ?? cwdOfPid)(pid) : null
    if (!cwd || cwd === rec.lastCwd) return
    const now = this.records.get(id)
    if (!now) return
    this.records.set(id, { ...now, lastCwd: cwd })
    this.publishView(id)
    await this.safely('remember the terminal folder', () => this.d.repo.update(id, { lastCwd: cwd }))
  }
  async refreshAllCwds(): Promise<void> { for (const id of this.records.keys()) if (this.isRunning(id)) await this.refreshCwd(id) }

  /** Which plain terminals are running something right now; publishes only the ones that changed. */
  async refreshBusy(): Promise<void> {
    for (const [id, rec] of this.records) {
      const pid = rec.agentType === 'shell' && this.isRunning(id) ? this.d.pty.pidOf(id) : null
      if (pid === null) continue
      const busy = await (this.d.busyOf ?? isBusy)(pid)
      const rt = this.runtime.get(id)
      if (!rt || !!rt.busy === busy) continue
      rt.busy = busy
      this.publishView(id)
    }
  }

  /** Pastes a saved command into a plain terminal; `run` also presses Enter. The user asked for it with a click: nothing else ever does this. */
  runCommand(id: string, command: string, run: boolean): boolean {
    const rec = this.records.get(id)
    if (!rec || rec.agentType !== 'shell' || !this.isRunning(id)) return false
    this.d.pty.write(id, `\x1b[200~${command.replace(/\x1b/g, '')}\x1b[201~`)
    if (run) setTimeout(() => this.d.pty.write(id, '\r'), 120)
    return true
  }

  async delete(id: string): Promise<void> {
    if (!this.records.has(id)) return
    if (this.isRunning(id)) await this.stop(id)
    this.runtime.delete(id)
    this.hookBuffers.delete(id)
    this.records.delete(id)
    if (this.selectedId === id) this.selectedId = null
    this.d.onSessionRemoved?.(id)
    await this.safely('delete the session', () => this.d.repo.delete(id))
  }

  /**
   * Voice-transcript delivery. Text is never sent into a permission menu or an
   * interactive question (the user must answer those natively), and automatic
   * submission only happens from a known-idle input state.
   */
  sendText(id: string, text: string, opts: { auto: boolean; force?: boolean }): { sent: boolean; reason?: 'not-running' | 'prompt-active' | 'not-idle' } {
    const rt = this.runtime.get(id)
    if (!rt || !this.isRunning(id)) return { sent: false, reason: 'not-running' }
    if (this.records.get(id)?.agentType === 'shell') return { sent: false, reason: 'not-running' } // never type transcribed speech into a plain shell: Enter would run it
    const blocked = rt.state === 'WAITING_FOR_PERMISSION' || rt.state === 'WAITING_FOR_INPUT'
    if (blocked && !opts.force) return { sent: false, reason: 'prompt-active' }
    if (opts.auto && rt.state !== 'IDLE') return { sent: false, reason: 'not-idle' }
    // Bracketed paste keeps multi-line text from being treated as several submissions.
    this.d.pty.write(id, `\x1b[200~${text.replace(/\x1b/g, '')}\x1b[201~`)
    setTimeout(() => this.d.pty.write(id, '\r'), 150)
    return { sent: true }
  }

  canAutoSubmit(id: string): boolean { return this.isRunning(id) && this.runtime.get(id)!.state === 'IDLE' }
}

export const HOOK_REORDER_MS = 200

const dirName = (p: string): string => p.split('/').filter(Boolean).pop() ?? 'session'

/**
 * uTerm's own .env (database passwords, COMPOSE_FILE for its GPU override…) may reach the app's environment when it is started through a
 * script that sources it. None of that belongs in the user's terminals or agents: it would hand them secrets and make `docker compose`
 * in any project read uTerm's COMPOSE_FILE. A variable is dropped only when its value is exactly the one uTerm's .env defines.
 */
let envScrub: Record<string, string> = {}
export function setEnvScrub(fromEnvFiles: Record<string, string>): void { envScrub = fromEnvFiles }

function cleanEnv(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue
    if (k.startsWith('ELECTRON_') || k === 'NODE_OPTIONS') continue // don't leak Electron internals into the agent
    if (k === 'CLAUDE_CODE_CHILD_SESSION') continue // set when launched from inside another Claude session
    if (envScrub[k] !== undefined && envScrub[k] === v) continue // came from uTerm's own .env
    if (k.startsWith('ECHO_TERM_DB_')) continue // never hand credentials to agents
    if (/^ECHO_TERM_.*(API_KEY|SECRET|TOKEN)$/.test(k)) continue // nor cloud-provider keys (agents and the tools they run must not see them)
    out[k] = v
  }
  out.PATH = searchPath(out.PATH ?? '') // agents (and the tools they start) must find each other even when launched from a GUI
  return out
}
