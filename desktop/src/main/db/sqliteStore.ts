import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { DEFAULT_SETTINGS, type AgentType, type AppSettings, type FolderRecord, type FolderScope, type SessionRecord, type VoiceMode } from '@shared/types'
import type { AnyAgentEvent } from '@shared/events'
import type { UsageRow, UsageSummary } from '@shared/types'
import type { CoachEntry, CoachHistory } from './coachStore'
import type { CommandRepository, SavedCommand } from './commandStore'
import { PERSISTED, type EventRepo, type RecentEvent, type SettingsRepo } from './miscStores'
import type { NewSession, SessionRepository } from './sessionStore'
import type { UsageRecord, UsageRepository } from './usageStore'
import { estimateMinutes } from '../activity/backfill'
import { folderPath, type MinuteFlags, type MinuteRow, type SessionInfo } from '@shared/minutes'
import { emptyDoc, subtree, type DiagramDoc, type DiagramKind, type DiagramMeta, type ErDoc, type LibraryEntry } from '@shared/diagrams'
import { HISTORY_PER_CONNECTION, type DbConnection, type DbHistoryItem } from '@shared/databases'
import { DEFAULT_MCP_INTERNAL, MCP_AGENTS, type McpAgent, type McpInternal, type McpServer } from '@shared/mcp'
import type { TimeRepo } from '../activity/recorder'
import type { LocalChange } from '@shared/cloud'

/**
 * uTerm's one database, in development and in the installed app alike. One SQLite file, from Node's built-in `node:sqlite`:
 * no native module to build, real queries, atomic writes.
 */
const SCHEMA_VERSION = 23
const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, agent_type TEXT NOT NULL, native_session_id TEXT, title TEXT NOT NULL, working_directory TEXT NOT NULL,
  transcript_path TEXT, voice_profile_id TEXT, playback_speed REAL, foreground_voice_mode TEXT, background_voice_mode TEXT,
  created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, folder_id TEXT, config_dir TEXT, english_coach INTEGER, last_cwd TEXT, project_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_sessions_native ON sessions(agent_type, native_session_id) WHERE native_session_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS session_folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, parent_id TEXT, created_at INTEGER NOT NULL, scope TEXT NOT NULL DEFAULT 'sessions');
CREATE TABLE IF NOT EXISTS agent_events (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL, event_type TEXT NOT NULL, turn_id TEXT, payload TEXT NOT NULL, occurred_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_events_session ON agent_events(session_id, occurred_at);
CREATE TABLE IF NOT EXISTS spoken_messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, event_id TEXT NOT NULL, voice_profile_id TEXT, priority INTEGER, text TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_spoken_event ON spoken_messages(event_id);
CREATE TABLE IF NOT EXISTS english_history (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, event_id TEXT, original TEXT NOT NULL, natural_text TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_english_event ON english_history(event_id);
CREATE TABLE IF NOT EXISTS api_usage (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, model TEXT, kind TEXT NOT NULL, chars INTEGER, audio_seconds REAL, input_tokens INTEGER,
  output_tokens INTEGER, cost_usd REAL, session_id TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_usage_created ON api_usage(created_at);
CREATE TABLE IF NOT EXISTS saved_commands (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, label TEXT, command TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_commands_session ON saved_commands(session_id, position);
CREATE TABLE IF NOT EXISTS settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL);
-- time statistics: kept when a session is deleted, which is why it carries its own copy of the title and folder
CREATE TABLE IF NOT EXISTS activity_minutes (
  minute INTEGER NOT NULL, session_id TEXT NOT NULL, user INTEGER NOT NULL, agent INTEGER NOT NULL, estimated INTEGER NOT NULL,
  title TEXT NOT NULL, agent_type TEXT NOT NULL, folder_id TEXT, folder_path TEXT NOT NULL, PRIMARY KEY (minute, session_id)
);
CREATE TABLE IF NOT EXISTS diagram_library (
  id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS diagrams (
  id TEXT PRIMARY KEY, folder_id TEXT, name TEXT NOT NULL, kind TEXT NOT NULL, parent_id TEXT, parent_node_id TEXT,
  doc TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_diagrams_parent ON diagrams(parent_id);
CREATE TABLE IF NOT EXISTS cloud_link (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, hash TEXT, meta_rev INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'synced', loaded INTEGER NOT NULL DEFAULT 1, meta_dirty INTEGER NOT NULL DEFAULT 0, error TEXT
);
CREATE TABLE IF NOT EXISTS cloud_conflict (
  id TEXT PRIMARY KEY, remote_version INTEGER NOT NULL, remote_doc TEXT NOT NULL, local_doc TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cloud_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS folder_link (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, hash TEXT, meta_rev INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'synced', loaded INTEGER NOT NULL DEFAULT 1, meta_dirty INTEGER NOT NULL DEFAULT 0, error TEXT
);
CREATE TABLE IF NOT EXISTS folder_conflict (
  id TEXT PRIMARY KEY, remote_version INTEGER NOT NULL, remote_doc TEXT NOT NULL, local_doc TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', badge TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS project_local (project_id TEXT PRIMARY KEY, dir TEXT, share_history INTEGER NOT NULL DEFAULT 0, sync INTEGER NOT NULL DEFAULT 0, sync_attachments INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS project_links (project_id TEXT NOT NULL, diagram_id TEXT NOT NULL, PRIMARY KEY (project_id, diagram_id));
CREATE TABLE IF NOT EXISTS project_db_links (project_id TEXT NOT NULL, connection_id TEXT NOT NULL, PRIMARY KEY (project_id, connection_id));
CREATE TABLE IF NOT EXISTS project_folders (project_id TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (project_id, path));
CREATE TABLE IF NOT EXISTS sync_links (target TEXT NOT NULL, id TEXT NOT NULL, project_id TEXT NOT NULL, kind TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, meta_rev INTEGER NOT NULL DEFAULT 0, hash TEXT, path TEXT, base TEXT, conflict TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (target, id));
CREATE TABLE IF NOT EXISTS project_tabs (project_id TEXT PRIMARY KEY, state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kb_docs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL, mtime INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_kb_docs ON kb_docs(project_id, path);
CREATE TABLE IF NOT EXISTS kb_links (doc_id TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, line INTEGER NOT NULL, excerpt TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_kb_links ON kb_links(doc_id);
CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(doc_id UNINDEXED, path, body);
CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, prefix TEXT NOT NULL, number INTEGER NOT NULL, project_id TEXT, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, priority TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]', checklist TEXT NOT NULL DEFAULT '[]', refs TEXT NOT NULL DEFAULT '[]', due TEXT, follow_up TEXT, waiting_for TEXT NOT NULL DEFAULT '', rank TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, completed_at INTEGER);
CREATE INDEX IF NOT EXISTS tasks_key ON tasks (prefix, number);
CREATE TABLE IF NOT EXISTS task_events (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, by_who TEXT NOT NULL DEFAULT 'you');
CREATE INDEX IF NOT EXISTS task_events_task ON task_events (task_id);
CREATE TABLE IF NOT EXISTS task_reminded (task_id TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY (task_id, day));
CREATE TABLE IF NOT EXISTS task_counters (prefix TEXT PRIMARY KEY, last INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS task_links (target TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, base TEXT, conflict TEXT, detached INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (target, id));
CREATE TABLE IF NOT EXISTS task_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
-- meetings stay on this computer: audio and images are files, here is only what describes them
CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, folder_id TEXT, project_id TEXT, state TEXT NOT NULL, mode TEXT NOT NULL, created_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL, language TEXT NOT NULL, transcript TEXT NOT NULL, transcript_error TEXT NOT NULL, dir TEXT NOT NULL, stopped_by TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS meeting_folders (id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meeting_events (id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, type TEXT NOT NULL, at_ms INTEGER NOT NULL, end_ms INTEGER, title TEXT NOT NULL, text TEXT NOT NULL, file TEXT, norm TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_meeting_events ON meeting_events(meeting_id, at_ms);
CREATE TABLE IF NOT EXISTS meeting_segments (id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, track TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, text TEXT NOT NULL, edited INTEGER NOT NULL, norm TEXT NOT NULL, speaker INTEGER);
CREATE INDEX IF NOT EXISTS ix_meeting_segments ON meeting_segments(meeting_id, start_ms);
CREATE TABLE IF NOT EXISTS meeting_tasks (meeting_id TEXT NOT NULL, task_id TEXT NOT NULL, PRIMARY KEY (meeting_id, task_id));
CREATE TABLE IF NOT EXISTS meeting_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS db_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conn_id TEXT NOT NULL, sql TEXT NOT NULL, ran_at INTEGER NOT NULL, ms INTEGER, rows INTEGER, error TEXT
);
CREATE INDEX IF NOT EXISTS ix_db_history_conn ON db_history(conn_id, ran_at DESC);
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, transport TEXT NOT NULL, command TEXT NOT NULL DEFAULT '', args TEXT NOT NULL DEFAULT '[]',
  url TEXT NOT NULL DEFAULT '', agents TEXT NOT NULL DEFAULT '[]', secret_count INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_internal (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, allow_write INTEGER NOT NULL, disabled_tools TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS db_connections (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, driver TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL, database TEXT NOT NULL, user TEXT NOT NULL,
  ssl INTEGER NOT NULL DEFAULT 0, read_only INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
`

type Row = Record<string, unknown>

export class LocalDb {
  readonly db: DatabaseSync
  private readonly listeners = new Set<(c: LocalChange) => void>()
  /** Told when a diagram or a diagram folder is created, saved, renamed, moved or removed (the cloud sync listens). */
  onChange(fn: (c: LocalChange) => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  emit(c: LocalChange): void { for (const fn of this.listeners) { try { fn(c) } catch (e) { console.error('[local db] a change listener failed:', (e as Error).message) } } }
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    const v = Number((this.db.prepare('PRAGMA user_version').get() as Row).user_version)
    if (v < SCHEMA_VERSION) this.upgrade(v)
  }
  /** Every statement is "if not exists", so an older database only gains what it lacks. All or nothing. */
  private upgrade(from: number): void {
    this.db.exec('BEGIN')
    try {
      this.db.exec(SCHEMA)
      if (from < 2) this.estimatePastMinutes()
      if (from > 0 && from < 5) this.splitDiagramFolders()
      if (!this.all('PRAGMA table_info(sessions)').some((r) => r.name === 'project_id')) this.db.exec('ALTER TABLE sessions ADD COLUMN project_id TEXT')
      // a column of a version that was never released: it is required there, so a new project could not be saved
      if (this.all('PRAGMA table_info(projects)').some((r) => r.name === 'context_path')) this.db.exec('ALTER TABLE projects DROP COLUMN context_path')
      for (const c of ['badge', 'color']) if (!this.all('PRAGMA table_info(projects)').some((r) => r.name === c)) this.db.exec(`ALTER TABLE projects ADD COLUMN ${c} TEXT NOT NULL DEFAULT ''`)
      if (!this.all('PRAGMA table_info(activity_minutes)').some((r) => r.name === 'project_id')) {
        this.db.exec('ALTER TABLE activity_minutes ADD COLUMN project_id TEXT')
        this.db.exec('UPDATE activity_minutes SET project_id = (SELECT s.project_id FROM sessions s WHERE s.id = activity_minutes.session_id)')
      }
      // Development leftovers of Tasks, dropped before its first release.
      this.db.exec('DROP TABLE IF EXISTS task_sessions')
      if (this.all('PRAGMA table_info(tasks)').some((r) => r.name === 'type')) this.db.exec('ALTER TABLE tasks DROP COLUMN type')
      if (!this.all('PRAGMA table_info(meeting_segments)').some((r) => r.name === 'speaker')) this.db.exec('ALTER TABLE meeting_segments ADD COLUMN speaker INTEGER')
      if (!this.all('PRAGMA table_info(meetings)').some((r) => r.name === 'stopped_by')) this.db.exec("ALTER TABLE meetings ADD COLUMN stopped_by TEXT NOT NULL DEFAULT ''")
      // meetings no longer talk to agents
      if (this.all('PRAGMA table_info(meetings)').some((r) => r.name === 'agents_allowed')) this.db.exec('ALTER TABLE meetings DROP COLUMN agents_allowed')
      this.db.exec('DROP TABLE IF EXISTS meeting_suggestions; DROP TABLE IF EXISTS meeting_sessions')
      // links written the standard way joined the index: the next look at each knowledge base reads its documents again
      if (from > 0 && from < 22) this.db.exec('UPDATE kb_docs SET mtime = 0')
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }
  /** Diagrams got their own folders: the folders that held diagrams are copied into that list, and the diagrams move to the copies. */
  private splitDiagramFolders(): void {
    const cols = this.all('PRAGMA table_info(session_folders)').map((r) => r.name as string)
    if (!cols.includes('scope')) this.db.exec("ALTER TABLE session_folders ADD COLUMN scope TEXT NOT NULL DEFAULT 'sessions'")
    for (const r of this.all('SELECT DISTINCT f.id, f.name FROM session_folders f JOIN diagrams d ON d.folder_id = f.id')) {
      const id = randomUUID()
      this.db.prepare('INSERT INTO session_folders (id, name, parent_id, created_at, scope) VALUES (?,?,?,?,?)').run(id, r.name as string, null, Date.now(), 'diagrams')
      this.db.prepare('UPDATE diagrams SET folder_id = ? WHERE folder_id = ?').run(id, r.id as string)
    }
  }
  private estimatePastMinutes(): void {
    const events = this.all('SELECT session_id, event_type, occurred_at FROM agent_events').map((r) => ({ sessionId: r.session_id as string, type: r.event_type as string, at: Number(r.occurred_at) }))
    const folders = this.all('SELECT id, name, parent_id FROM session_folders').map((r) => ({ id: r.id as string, name: r.name as string, parentId: (r.parent_id as string) ?? null }))
    const sessions = new Map(this.all('SELECT id, title, agent_type, folder_id FROM sessions').map((r) => [r.id as string, r]))
    const insert = this.db.prepare('INSERT OR IGNORE INTO activity_minutes (minute, session_id, user, agent, estimated, title, agent_type, folder_id, folder_path) VALUES (?,?,?,?,1,?,?,?,?)')
    for (const m of estimateMinutes(events)) {
      const s = sessions.get(m.sessionId)
      if (!s) continue
      const folderId = (s.folder_id as string) ?? null
      insert.run(m.minute, m.sessionId, Number(m.user), Number(m.agent), s.title as string, s.agent_type as string, folderId, JSON.stringify(folderPath(folderId, folders)))
    }
  }
  all(sql: string, ...p: SQLInputValue[]): Row[] { return this.db.prepare(sql).all(...p) as Row[] }
  one(sql: string, ...p: SQLInputValue[]): Row | undefined { return this.db.prepare(sql).get(...p) as Row | undefined }
  run(sql: string, ...p: SQLInputValue[]): void { this.db.prepare(sql).run(...p) }
  close(): void { try { this.db.close() } catch { /* already closed */ } }
}

const sessionOf = (r: Row): SessionRecord => ({
  id: r.id as string, agentType: r.agent_type as AgentType, nativeSessionId: (r.native_session_id as string) ?? null, title: r.title as string,
  workingDirectory: r.working_directory as string, transcriptPath: (r.transcript_path as string) ?? null, voiceProfileId: (r.voice_profile_id as string) ?? null,
  playbackSpeed: r.playback_speed === null ? null : Number(r.playback_speed),
  foregroundVoiceMode: (r.foreground_voice_mode as VoiceMode) ?? null, backgroundVoiceMode: (r.background_voice_mode as VoiceMode) ?? null,
  createdAt: Number(r.created_at), lastActivityAt: Number(r.last_activity_at), folderId: (r.folder_id as string) ?? null, configDir: (r.config_dir as string) ?? null,
  englishCoach: r.english_coach === null || r.english_coach === undefined ? null : !!r.english_coach, lastCwd: (r.last_cwd as string) ?? null, projectId: (r.project_id as string) ?? null
})
const COLUMN: Record<string, string> = {
  title: 'title', voiceProfileId: 'voice_profile_id', playbackSpeed: 'playback_speed', foregroundVoiceMode: 'foreground_voice_mode',
  backgroundVoiceMode: 'background_voice_mode', transcriptPath: 'transcript_path', englishCoach: 'english_coach', lastCwd: 'last_cwd'
}

export class SqliteSessionRepo implements SessionRepository {
  constructor(private d: LocalDb) {}
  async create(s: NewSession): Promise<SessionRecord> {
    const id = randomUUID(); const now = Date.now()
    this.d.run('INSERT INTO sessions (id, agent_type, native_session_id, title, working_directory, transcript_path, voice_profile_id, config_dir, created_at, last_activity_at, project_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, s.agentType, s.nativeSessionId ?? null, s.title, s.workingDirectory, s.transcriptPath ?? null, s.voiceProfileId ?? null, s.configDir ?? null, now, now, s.projectId ?? null)
    return (await this.get(id))!
  }
  async get(id: string) { const r = this.d.one('SELECT * FROM sessions WHERE id = ?', id); return r ? sessionOf(r) : null }
  async list() { return this.d.all('SELECT * FROM sessions ORDER BY last_activity_at DESC').map(sessionOf) }
  async update(id: string, patch: Parameters<SessionRepository['update']>[1]) {
    const sets: string[] = []; const vals: SQLInputValue[] = []
    for (const [k, v] of Object.entries(patch)) {
      const col = COLUMN[k]
      if (!col || v === undefined) continue
      sets.push(`${col} = ?`); vals.push(typeof v === 'boolean' ? (v ? 1 : 0) : (v as SQLInputValue))
    }
    if (sets.length) this.d.run(`UPDATE sessions SET ${sets.join(', ')} WHERE id = ?`, ...vals, id)
  }
  async setNativeSessionId(id: string, nativeId: string): Promise<'ok' | 'duplicate'> {
    try { this.d.run('UPDATE sessions SET native_session_id = ? WHERE id = ?', nativeId, id); return 'ok' } catch (e) { if (/UNIQUE/i.test((e as Error).message)) return 'duplicate'; throw e }
  }
  async touch(id: string, at = Date.now()) { this.d.run('UPDATE sessions SET last_activity_at = ? WHERE id = ?', at, id) }
  async delete(id: string) {
    this.d.run('DELETE FROM agent_events WHERE session_id = ?', id); this.d.run('DELETE FROM spoken_messages WHERE session_id = ?', id)
    this.d.run('DELETE FROM english_history WHERE session_id = ?', id); this.d.run('DELETE FROM saved_commands WHERE session_id = ?', id)
    this.d.run('DELETE FROM sessions WHERE id = ?', id)
  }
  async findByNative(agent: AgentType, nativeId: string) { const r = this.d.one('SELECT * FROM sessions WHERE agent_type = ? AND native_session_id = ?', agent, nativeId); return r ? sessionOf(r) : null }
  async listFolders(): Promise<FolderRecord[]> {
    return this.d.all('SELECT * FROM session_folders ORDER BY created_at, name').map((r) => ({ id: r.id as string, name: r.name as string, parentId: (r.parent_id as string) ?? null, createdAt: Number(r.created_at), scope: (r.scope === 'diagrams' ? 'diagrams' : 'sessions') as FolderScope }))
  }
  async createFolder(name: string, parentId: string | null = null, scope: FolderScope = 'sessions'): Promise<FolderRecord> {
    const f: FolderRecord = { id: randomUUID(), name, parentId, createdAt: Date.now(), scope }
    this.d.run('INSERT INTO session_folders (id, name, parent_id, created_at, scope) VALUES (?,?,?,?,?)', f.id, name, parentId, f.createdAt, scope)
    if (scope === 'diagrams') this.d.emit({ kind: 'folder', op: 'create', id: f.id })
    return f
  }
  async renameFolder(id: string, name: string) { this.d.run('UPDATE session_folders SET name = ? WHERE id = ?', name, id); this.d.emit({ kind: 'folder', op: 'meta', id }) }
  async setFolderParent(id: string, parentId: string | null) { this.d.run('UPDATE session_folders SET parent_id = ? WHERE id = ?', parentId, id); this.d.emit({ kind: 'folder', op: 'meta', id }) }
  async deleteFolder(id: string) {
    const parent = (this.d.one('SELECT parent_id FROM session_folders WHERE id = ?', id)?.parent_id as string | null | undefined) ?? null
    this.d.run('UPDATE session_folders SET parent_id = ? WHERE parent_id = ?', parent, id)
    this.d.run('UPDATE sessions SET folder_id = ? WHERE folder_id = ?', parent, id)
    this.d.run('UPDATE diagrams SET folder_id = ? WHERE folder_id = ?', parent, id)
    this.d.run('DELETE FROM session_folders WHERE id = ?', id)
    this.d.emit({ kind: 'folder', op: 'remove', id })
  }
  async setFolder(sessionId: string, folderId: string | null) { this.d.run('UPDATE sessions SET folder_id = ? WHERE id = ?', folderId, sessionId) }
}

export class SqliteEventStore implements EventRepo {
  constructor(private d: LocalDb) {}
  async record(e: AnyAgentEvent) {
    if (!PERSISTED.has(e.type)) return
    this.d.run('INSERT OR IGNORE INTO agent_events (id, session_id, event_type, turn_id, payload, occurred_at) VALUES (?,?,?,?,?,?)',
      e.id, e.sessionId, e.type, e.turnId ?? null, JSON.stringify(e.payload).slice(0, 20000), e.timestamp)
  }
  async recent(sessionId: string, limit = 100): Promise<RecentEvent[]> {
    const rows = this.d.all(
      `SELECT e.id, e.event_type, e.payload, e.occurred_at,
              EXISTS(SELECT 1 FROM spoken_messages m WHERE m.event_id = e.id) AS spoken,
              (SELECT h.natural_text FROM english_history h WHERE h.event_id = e.id LIMIT 1) AS natural_text
       FROM agent_events e WHERE e.session_id = ? ORDER BY e.occurred_at DESC LIMIT ?`, sessionId, limit)
    return rows.reverse().map((r) => {
      let payload: unknown = null
      try { payload = JSON.parse(r.payload as string) } catch { /* truncated payload: show nothing rather than fail */ }
      return { id: r.id as string, type: r.event_type as string, at: Number(r.occurred_at), payload, spoken: !!r.spoken, natural: (r.natural_text as string) ?? undefined }
    })
  }
  async recordSpoken(sessionId: string, eventId: string, voiceId: string | null, priority: number, text: string) {
    this.d.run('INSERT INTO spoken_messages (id, session_id, event_id, voice_profile_id, priority, text, created_at) VALUES (?,?,?,?,?,?,?)', randomUUID(), sessionId, eventId, voiceId, priority, text, Date.now())
  }
}

export class SqliteCoachHistory implements CoachHistory {
  constructor(private d: LocalDb) {}
  async record(e: CoachEntry) { this.d.run('INSERT INTO english_history (id, session_id, event_id, original, natural_text, created_at) VALUES (?,?,?,?,?,?)', randomUUID(), e.sessionId, e.eventId, e.original, e.natural, Date.now()) }
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const startOfMonth = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1).getTime()
export class SqliteUsageStore implements UsageRepository {
  constructor(private d: LocalDb) {}
  async record(u: UsageRecord) {
    this.d.run('INSERT INTO api_usage (id, provider, model, kind, chars, audio_seconds, input_tokens, output_tokens, cost_usd, session_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      randomUUID(), u.provider, u.model ?? null, u.kind, u.chars ?? null, u.audioSeconds ?? null, u.inputTokens ?? null, u.outputTokens ?? null, u.costUsd, u.sessionId ?? null, u.at ?? Date.now())
  }
  async summary(now = new Date()): Promise<UsageSummary> {
    const q = (since: number): UsageRow[] => this.d.all(
      `SELECT provider, kind, COUNT(*) calls, COALESCE(SUM(cost_usd),0) cost, COALESCE(SUM(audio_seconds),0) secs, COALESCE(SUM(chars),0) chars, SUM(cost_usd IS NULL) unpriced
       FROM api_usage WHERE created_at >= ? GROUP BY provider, kind ORDER BY provider, kind`, since)
      .map((r) => ({ provider: r.provider as string, kind: r.kind as string, calls: Number(r.calls), costUsd: Number(r.cost), audioSeconds: Number(r.secs), chars: Number(r.chars), unpriced: Number(r.unpriced) })) as UsageRow[]
    return { today: q(startOfDay(now)), month: q(startOfMonth(now)), all: q(0) }
  }
}

export class SqliteCommandStore implements CommandRepository {
  constructor(private d: LocalDb) {}
  private of = (r: Row): SavedCommand => ({ id: r.id as string, sessionId: r.session_id as string, label: (r.label as string) ?? null, command: r.command as string, position: Number(r.position) })
  async list(sessionId: string) { return this.d.all('SELECT * FROM saved_commands WHERE session_id = ? ORDER BY position, created_at', sessionId).map(this.of) }
  async get(id: string) { const r = this.d.one('SELECT * FROM saved_commands WHERE id = ?', id); return r ? this.of(r) : null }
  async add(sessionId: string, command: string, label: string | null = null) {
    const id = randomUUID()
    const position = Number(this.d.one('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM saved_commands WHERE session_id = ?', sessionId)?.p ?? 0)
    this.d.run('INSERT INTO saved_commands (id, session_id, label, command, position, created_at) VALUES (?,?,?,?,?,?)', id, sessionId, label, command, position, Date.now())
    return { id, sessionId, label, command, position }
  }
  async reorder(sessionId: string, ids: string[]) {
    ids.forEach((id, position) => this.d.run('UPDATE saved_commands SET position = ? WHERE id = ? AND session_id = ?', position, id, sessionId))
  }
  async remove(id: string) { this.d.run('DELETE FROM saved_commands WHERE id = ?', id) }
}

export class SqliteSettings implements SettingsRepo {
  constructor(private d: LocalDb) {}
  async load(): Promise<AppSettings> {
    const stored: Record<string, unknown> = {}
    for (const r of this.d.all('SELECT setting_key, setting_value FROM settings')) { try { stored[r.setting_key as string] = JSON.parse(r.setting_value as string) } catch { /* ignore a bad row */ } }
    return { ...DEFAULT_SETTINGS, ...stored } as AppSettings
  }
  async save(patch: Partial<AppSettings>) {
    for (const [k, v] of Object.entries(patch)) if (k in DEFAULT_SETTINGS) this.d.run('INSERT INTO settings (setting_key, setting_value) VALUES (?, ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value', k, JSON.stringify(v))
  }
  async remove(keys: string[]) { for (const k of keys) this.d.run('DELETE FROM settings WHERE setting_key = ?', k) }
}

export class SqliteTimeStore implements TimeRepo {
  constructor(private d: LocalDb) {}
  /** What is already true of that minute stays true; a recorded minute is no longer an estimate. */
  mark(sessionId: string, minute: number, flags: MinuteFlags, info: SessionInfo): void {
    this.d.run(
      `INSERT INTO activity_minutes (minute, session_id, user, agent, estimated, title, agent_type, folder_id, folder_path, project_id) VALUES (?,?,?,?,0,?,?,?,?,?)
       ON CONFLICT(minute, session_id) DO UPDATE SET user = MAX(user, excluded.user), agent = MAX(agent, excluded.agent), estimated = 0,
         title = excluded.title, folder_id = excluded.folder_id, folder_path = excluded.folder_path, project_id = excluded.project_id`,
      minute, sessionId, Number(!!flags.user), Number(!!flags.agent), info.title, info.agentType, info.folderId, JSON.stringify(info.folderPath), info.projectId ?? null)
  }
  /** Rows of [from, to) in minutes since the epoch, oldest first. */
  range(from: number, to: number): MinuteRow[] {
    return this.d.all('SELECT * FROM activity_minutes WHERE minute >= ? AND minute < ? ORDER BY minute, session_id', from, to).map((r) => ({
      minute: Number(r.minute), sessionId: r.session_id as string, user: !!r.user, agent: !!r.agent, estimated: !!r.estimated,
      title: r.title as string, agentType: r.agent_type as string, folderId: (r.folder_id as string) ?? null, folderPath: JSON.parse(r.folder_path as string), projectId: (r.project_id as string | null) ?? null
    }))
  }
}

const metaOf = (r: Row): DiagramMeta => ({
  id: r.id as string, folderId: (r.folder_id as string) ?? null, name: r.name as string, kind: (r.kind === 'er' ? 'er' : 'flow') as DiagramKind,
  parentId: (r.parent_id as string) ?? null, parentNodeId: (r.parent_node_id as string) ?? null, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at)
})
const META = 'id, folder_id, name, kind, parent_id, parent_node_id, created_at, updated_at'

/** Your own elements (an icon, a name, colours) and the SVG icons you imported, shared by every diagram. */
export class SqliteDiagramLibrary {
  constructor(private d: LocalDb) {}
  list(): LibraryEntry[] {
    return this.d.all('SELECT id, type, name, data FROM diagram_library ORDER BY created_at, rowid').flatMap((r) => {
      try { return [{ id: r.id as string, type: r.type as LibraryEntry['type'], name: r.name as string, data: JSON.parse(r.data as string) }] as LibraryEntry[] } catch { return [] }
    })
  }
  save(e: LibraryEntry): void {
    const has = this.d.one('SELECT id FROM diagram_library WHERE id = ?', e.id)
    if (has) this.d.run('UPDATE diagram_library SET name = ?, data = ? WHERE id = ?', e.name, JSON.stringify(e.data), e.id)
    else this.d.run('INSERT INTO diagram_library (id, type, name, data, created_at) VALUES (?,?,?,?,?)', e.id, e.type, e.name, JSON.stringify(e.data), Date.now())
  }
  remove(id: string): void { this.d.run('DELETE FROM diagram_library WHERE id = ?', id) }
}

/** The saved connections of the database module. No password in here: it is in the encrypted key store, under `db:<id>`. */
export class SqliteDbConnections {
  constructor(private d: LocalDb) {}
  private of(r: Row, hasPassword: (id: string) => boolean): DbConnection {
    return { id: r.id as string, name: r.name as string, driver: r.driver === 'mysql' ? 'mysql' : 'postgres', host: r.host as string, port: Number(r.port), database: r.database as string, user: r.user as string,
      ssl: !!r.ssl, readOnly: !!r.read_only, hasPassword: hasPassword(r.id as string), createdAt: Number(r.created_at) }
  }
  list(hasPassword: (id: string) => boolean): DbConnection[] { return this.d.all('SELECT * FROM db_connections ORDER BY created_at, name').map((r) => this.of(r, hasPassword)) }
  get(id: string, hasPassword: (id: string) => boolean): DbConnection | null { const r = this.d.one('SELECT * FROM db_connections WHERE id = ?', id); return r ? this.of(r, hasPassword) : null }
  create(c: Omit<DbConnection, 'id' | 'createdAt' | 'hasPassword'>): string {
    const id = randomUUID()
    this.d.run('INSERT INTO db_connections (id, name, driver, host, port, database, user, ssl, read_only, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', id, c.name, c.driver, c.host, c.port, c.database, c.user, c.ssl ? 1 : 0, c.readOnly ? 1 : 0, Date.now())
    return id
  }
  update(id: string, c: Omit<DbConnection, 'id' | 'createdAt' | 'hasPassword'>): void {
    this.d.run('UPDATE db_connections SET name = ?, driver = ?, host = ?, port = ?, database = ?, user = ?, ssl = ?, read_only = ? WHERE id = ?', c.name, c.driver, c.host, c.port, c.database, c.user, c.ssl ? 1 : 0, c.readOnly ? 1 : 0, id)
  }
  remove(id: string): void { this.d.run('DELETE FROM db_connections WHERE id = ?', id) }
}

/** What was run on each connection, newest first. Running the same text again just moves its line up; each connection keeps its last HISTORY_PER_CONNECTION. */
export class SqliteDbHistory {
  constructor(private d: LocalDb) {}
  add(connId: string, sql: string, r: { ms: number | null; rows: number | null; error: string | null }): void {
    const text = sql.trim().slice(0, 20_000)
    if (!text) return
    const last = this.d.one('SELECT id, sql FROM db_history WHERE conn_id = ? ORDER BY ran_at DESC, id DESC LIMIT 1', connId)
    if (last && last.sql === text) this.d.run('UPDATE db_history SET ran_at = ?, ms = ?, rows = ?, error = ? WHERE id = ?', Date.now(), r.ms, r.rows, r.error?.slice(0, 400) ?? null, last.id as number)
    else this.d.run('INSERT INTO db_history (conn_id, sql, ran_at, ms, rows, error) VALUES (?,?,?,?,?,?)', connId, text, Date.now(), r.ms, r.rows, r.error?.slice(0, 400) ?? null)
    this.d.run('DELETE FROM db_history WHERE conn_id = ? AND id NOT IN (SELECT id FROM db_history WHERE conn_id = ? ORDER BY ran_at DESC, id DESC LIMIT ?)', connId, connId, HISTORY_PER_CONNECTION)
  }
  list(connId: string, limit = 100): DbHistoryItem[] {
    return this.d.all('SELECT id, sql, ran_at, ms, rows, error FROM db_history WHERE conn_id = ? ORDER BY ran_at DESC, id DESC LIMIT ?', connId, limit)
      .map((r) => ({ id: Number(r.id), sql: r.sql as string, at: Number(r.ran_at), ms: r.ms === null ? null : Number(r.ms), rows: r.rows === null ? null : Number(r.rows), error: (r.error as string) ?? null }))
  }
  clear(connId: string): void { this.d.run('DELETE FROM db_history WHERE conn_id = ?', connId) }
}

export class SqliteDiagramStore {
  constructor(private d: LocalDb) {}
  list(): DiagramMeta[] { return this.d.all(`SELECT ${META} FROM diagrams ORDER BY created_at, name`).map(metaOf) }
  private meta(id: string): DiagramMeta | null { const r = this.d.one(`SELECT ${META} FROM diagrams WHERE id = ?`, id); return r ? metaOf(r) : null }
  get(id: string): { meta: DiagramMeta; doc: DiagramDoc | ErDoc } | null {
    const r = this.d.one('SELECT * FROM diagrams WHERE id = ?', id)
    if (!r) return null
    const kind: DiagramKind = r.kind === 'er' ? 'er' : 'flow'
    let doc: DiagramDoc | ErDoc = emptyDoc(kind)
    try { doc = JSON.parse(r.doc as string) as DiagramDoc | ErDoc } catch { /* a damaged document opens empty rather than blocking the diagram */ }
    return { meta: metaOf(r), doc }
  }
  /** A diagram opened from a step belongs to that step's project. A step has at most one. */
  create(i: { kind?: DiagramKind; name: string; folderId: string | null; parentId?: string | null; parentNodeId?: string | null }): DiagramMeta {
    const parent = i.parentId ? this.meta(i.parentId) : null
    if (i.parentId && !parent) throw new Error('The diagram this step belongs to no longer exists.')
    if (parent && i.parentNodeId) {
      const existing = this.d.one('SELECT id FROM diagrams WHERE parent_id = ? AND parent_node_id = ?', parent.id, i.parentNodeId)
      if (existing) return this.meta(existing.id as string)!
    }
    const id = randomUUID(); const now = Date.now()
    this.d.run('INSERT INTO diagrams (id, folder_id, name, kind, parent_id, parent_node_id, doc, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, parent ? parent.folderId : i.folderId, i.name, i.kind ?? 'flow', parent?.id ?? null, parent ? (i.parentNodeId ?? null) : null, JSON.stringify(emptyDoc(i.kind ?? 'flow')), now, now)
    this.d.emit({ kind: 'diagram', op: 'create', id })
    return this.meta(id)!
  }
  save(id: string, doc: DiagramDoc | ErDoc): void { this.d.run('UPDATE diagrams SET doc = ?, updated_at = ? WHERE id = ?', JSON.stringify(doc), Date.now(), id); this.d.emit({ kind: 'diagram', op: 'save', id }) }
  rename(id: string, name: string): void { this.d.run('UPDATE diagrams SET name = ? WHERE id = ?', name, id); this.d.emit({ kind: 'diagram', op: 'meta', id }) }
  /** Moves a top-level diagram, and the zooms below it, to another project. */
  setFolder(id: string, folderId: string | null): void {
    for (const d of subtree(id, this.list())) { this.d.run('UPDATE diagrams SET folder_id = ? WHERE id = ?', folderId, d.id); this.d.emit({ kind: 'diagram', op: 'meta', id: d.id }) }
  }
  /** The diagram and every zoom below it. */
  remove(id: string): number {
    const all = subtree(id, this.list())
    for (const d of all) { this.d.run('DELETE FROM diagrams WHERE id = ?', d.id); this.d.emit({ kind: 'diagram', op: 'remove', id: d.id }) }
    return all.length
  }
  /** A copy of the diagram with its zooms. Step ids are kept, so each copied zoom still points at its own step. */
  duplicate(id: string, name: string): DiagramMeta | null {
    const all = this.list(); const src = all.find((d) => d.id === id)
    if (!src) return null
    const ids = new Map<string, string>()
    const now = Date.now()
    for (const d of subtree(id, all)) {
      const row = this.d.one('SELECT doc FROM diagrams WHERE id = ?', d.id)
      const copy = randomUUID(); ids.set(d.id, copy)
      this.d.run('INSERT INTO diagrams (id, folder_id, name, kind, parent_id, parent_node_id, doc, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
        copy, d.folderId, d.id === id ? name : d.name, d.kind, d.id === id ? src.parentId : (d.parentId ? ids.get(d.parentId) ?? null : null), d.parentNodeId, (row?.doc as string) ?? JSON.stringify(emptyDoc(d.kind)), now, now)
    }
    for (const copy of ids.values()) this.d.emit({ kind: 'diagram', op: 'create', id: copy })
    return this.meta(ids.get(id)!)
  }
}

/** The MCP servers you added, and the switches of uTerm's own. Secrets (environment variables, headers) are not here: they are in the key store. */
export class SqliteMcpStore {
  constructor(private d: LocalDb) {}
  private of(r: Row): McpServer {
    const arr = <T>(t: unknown, fallback: T): T => { try { const v = JSON.parse(String(t)); return Array.isArray(v) ? v as T : fallback } catch { return fallback } }
    return { id: r.id as string, name: r.name as string, enabled: !!r.enabled, transport: 'http', url: r.url as string,
      agents: arr<McpAgent[]>(r.agents, []).filter((a) => (MCP_AGENTS as readonly string[]).includes(a)), secretCount: Number(r.secret_count) }
  }
  /** Only servers with an address: the first version could also run a command, and uTerm runs none now. */
  list(): McpServer[] { return this.d.all("SELECT * FROM mcp_servers WHERE transport = 'http' ORDER BY created_at, name").map((r) => this.of(r)) }
  /** Removes the servers that were a command to run, and gives back their ids (their secrets are to be removed too). */
  removeCommands(): string[] {
    const ids = this.d.all("SELECT id FROM mcp_servers WHERE transport <> 'http'").map((r) => r.id as string)
    for (const id of ids) this.d.run('DELETE FROM mcp_servers WHERE id = ?', id)
    return ids
  }
  get(id: string): McpServer | null { const r = this.d.one('SELECT * FROM mcp_servers WHERE id = ?', id); return r ? this.of(r) : null }
  create(c: Omit<McpServer, 'id'>): string {
    const id = randomUUID()
    this.d.run('INSERT INTO mcp_servers (id, name, enabled, transport, command, args, url, agents, secret_count, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', id, c.name, c.enabled ? 1 : 0, 'http', '', '[]', c.url, JSON.stringify(c.agents), c.secretCount, Date.now())
    return id
  }
  update(id: string, c: Omit<McpServer, 'id'>): void {
    this.d.run('UPDATE mcp_servers SET name = ?, enabled = ?, transport = ?, command = ?, args = ?, url = ?, agents = ?, secret_count = ? WHERE id = ?', c.name, c.enabled ? 1 : 0, 'http', '', '[]', c.url, JSON.stringify(c.agents), c.secretCount, id)
  }
  setEnabled(id: string, enabled: boolean): void { this.d.run('UPDATE mcp_servers SET enabled = ? WHERE id = ?', enabled ? 1 : 0, id) }
  remove(id: string): void { this.d.run('DELETE FROM mcp_servers WHERE id = ?', id) }
  internal(): McpInternal {
    const r = this.d.one('SELECT * FROM mcp_internal WHERE id = 1')
    if (!r) return { ...DEFAULT_MCP_INTERNAL }
    let disabled: string[] = []
    try { const v = JSON.parse(String(r.disabled_tools)); if (Array.isArray(v)) disabled = v.filter((x) => typeof x === 'string') } catch { /* ignore */ }
    return { enabled: !!r.enabled, allowWrite: !!r.allow_write, disabledTools: disabled }
  }
  saveInternal(v: McpInternal): void {
    this.d.run('INSERT INTO mcp_internal (id, enabled, allow_write, disabled_tools) VALUES (1,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, allow_write = excluded.allow_write, disabled_tools = excluded.disabled_tools', v.enabled ? 1 : 0, v.allowWrite ? 1 : 0, JSON.stringify(v.disabledTools))
  }
}

export type LinkState = 'synced' | 'conflict' | 'deleting' | 'error'
export interface CloudLink { id: string; kind: 'folder' | 'diagram'; version: number; hash: string | null; metaRev: number; state: LinkState; loaded: boolean; metaDirty: boolean; error: string | null }
export interface CloudConflictRow { id: string; remoteVersion: number; remoteDoc: string; localDoc: string; createdAt: number }
const linkOf = (r: Row): CloudLink => ({ id: r.id as string, kind: r.kind === 'folder' ? 'folder' : 'diagram', version: Number(r.version), hash: (r.hash as string) ?? null, metaRev: Number(r.meta_rev), state: r.state as LinkState, loaded: !!r.loaded, metaDirty: !!r.meta_dirty, error: (r.error as string) ?? null })
export interface FolderRow { id: string; name: string; parentId: string | null; createdAt: number }

/**
 * What the cloud sync keeps in the local database: which resources are linked to the cloud and at which version, the unresolved
 * conflicts, and a few settings. Writes that apply what the cloud says (`applyRemote…`) go straight to the tables and never notify
 * the change listeners, so a download is not mistaken for an edit and uploaded back.
 * A computer can sync with the cloud and with a shared folder at once: each has its own links, conflicts and ignore list (`target`).
 */
export class SqliteCloudStore {
  constructor(private d: LocalDb, private target: 'cloud' | 'folder' = 'cloud') {}
  /** The same database seen by the other destination. */
  as(target: 'cloud' | 'folder'): SqliteCloudStore { return new SqliteCloudStore(this.d, target) }
  private key(k: string): string { return this.target === 'folder' && k === 'ignored' ? 'folder:ignored' : k }
  // ---- links
  links(): CloudLink[] { return this.d.all(`SELECT * FROM ${this.target}_link`).map(linkOf) }
  link(id: string): CloudLink | null { const r = this.d.one(`SELECT * FROM ${this.target}_link WHERE id = ?`, id); return r ? linkOf(r) : null }
  putLink(l: Partial<CloudLink> & Pick<CloudLink, 'id' | 'kind'>): void {
    const cur = this.link(l.id)
    const m = { version: 0, hash: null as string | null, metaRev: 0, state: 'synced' as LinkState, loaded: true, metaDirty: false, error: null as string | null, ...cur, ...l }
    this.d.run(`INSERT INTO ${this.target}_link (id, kind, version, hash, meta_rev, state, loaded, meta_dirty, error) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, version=excluded.version, hash=excluded.hash, meta_rev=excluded.meta_rev, state=excluded.state, loaded=excluded.loaded, meta_dirty=excluded.meta_dirty, error=excluded.error`,
      m.id, m.kind, m.version, m.hash, m.metaRev, m.state, m.loaded ? 1 : 0, m.metaDirty ? 1 : 0, m.error)
  }
  removeLink(id: string): void { this.d.run(`DELETE FROM ${this.target}_link WHERE id = ?`, id); this.d.run(`DELETE FROM ${this.target}_conflict WHERE id = ?`, id) }
  clearLinks(): void { this.d.run(`DELETE FROM ${this.target}_link`); this.d.run(`DELETE FROM ${this.target}_conflict`) }
  // ---- conflicts
  conflicts(): CloudConflictRow[] { return this.d.all(`SELECT * FROM ${this.target}_conflict ORDER BY created_at`).map((r) => ({ id: r.id as string, remoteVersion: Number(r.remote_version), remoteDoc: r.remote_doc as string, localDoc: r.local_doc as string, createdAt: Number(r.created_at) })) }
  conflict(id: string): CloudConflictRow | null { return this.conflicts().find((c) => c.id === id) ?? null }
  putConflict(c: CloudConflictRow): void {
    this.d.run(`INSERT INTO ${this.target}_conflict (id, remote_version, remote_doc, local_doc, created_at) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET remote_version=excluded.remote_version, remote_doc=excluded.remote_doc, local_doc=excluded.local_doc, created_at=excluded.created_at`, c.id, c.remoteVersion, c.remoteDoc, c.localDoc, c.createdAt)
  }
  removeConflict(id: string): void { this.d.run(`DELETE FROM ${this.target}_conflict WHERE id = ?`, id) }
  // ---- settings of the sync itself
  getState(k: string): string | null { return (this.d.one('SELECT v FROM cloud_state WHERE k = ?', this.key(k))?.v as string | undefined) ?? null }
  setState(k: string, v: string | null): void { if (v === null) this.d.run('DELETE FROM cloud_state WHERE k = ?', this.key(k)); else this.d.run('INSERT INTO cloud_state (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', this.key(k), v) }
  // ---- reading what is local
  diagram(id: string): { meta: DiagramMeta; json: string } | null { const r = this.d.one('SELECT * FROM diagrams WHERE id = ?', id); return r ? { meta: metaOf(r), json: r.doc as string } : null }
  diagrams(): DiagramMeta[] { return this.d.all(`SELECT ${META} FROM diagrams ORDER BY created_at, name`).map(metaOf) }
  folder(id: string): FolderRow | null {
    const r = this.d.one("SELECT * FROM session_folders WHERE id = ? AND scope = 'diagrams'", id)
    return r ? { id: r.id as string, name: r.name as string, parentId: (r.parent_id as string) ?? null, createdAt: Number(r.created_at) } : null
  }
  // ---- applying what the cloud says (no change notifications)
  applyRemoteDiagram(id: string, a: { meta: { name: string; kind: DiagramKind; folderId: string | null; parentId: string | null; parentNodeId: string | null }; json: string; createdAt: number }): void {
    const now = Date.now()
    this.d.run('INSERT INTO diagrams (id, folder_id, name, kind, parent_id, parent_node_id, doc, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET doc = excluded.doc, updated_at = excluded.updated_at',
      id, a.meta.folderId, a.meta.name, a.meta.kind, a.meta.parentId, a.meta.parentNodeId, a.json, a.createdAt, now)
  }
  applyRemoteDoc(id: string, json: string): void { this.d.run('UPDATE diagrams SET doc = ?, updated_at = ? WHERE id = ?', json, Date.now(), id) }
  applyRemoteDiagramMeta(id: string, m: { name: string; folderId: string | null; parentId: string | null }): void { this.d.run('UPDATE diagrams SET name = ?, folder_id = ?, parent_id = ? WHERE id = ?', m.name, m.folderId, m.parentId, id) }
  deleteDiagramRow(id: string): void { this.d.run('DELETE FROM diagrams WHERE id = ?', id) }
  /** A local-only copy (a new id, no link), used to keep your version when you choose the cloud's. */
  insertLocalCopy(newId: string, src: { meta: DiagramMeta; json: string }, name: string): void {
    const now = Date.now()
    this.d.run('INSERT INTO diagrams (id, folder_id, name, kind, parent_id, parent_node_id, doc, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)', newId, src.meta.folderId, name, src.meta.kind, null, null, src.json, now, now)
  }
  applyRemoteFolder(id: string, f: { name: string; parentId: string | null; createdAt: number }): void {
    this.d.run("INSERT INTO session_folders (id, name, parent_id, created_at, scope) VALUES (?,?,?,?, 'diagrams') ON CONFLICT(id) DO UPDATE SET name = excluded.name, parent_id = excluded.parent_id", id, f.name, f.parentId, f.createdAt)
  }
  /** The same as deleting a folder on this computer: what was inside goes up one level. */
  deleteFolderRow(id: string): void {
    const parent = (this.d.one('SELECT parent_id FROM session_folders WHERE id = ?', id)?.parent_id as string | null | undefined) ?? null
    this.d.run('UPDATE session_folders SET parent_id = ? WHERE parent_id = ?', parent, id)
    this.d.run('UPDATE diagrams SET folder_id = ? WHERE folder_id = ?', parent, id)
    this.d.run('DELETE FROM session_folders WHERE id = ?', id)
  }
}
