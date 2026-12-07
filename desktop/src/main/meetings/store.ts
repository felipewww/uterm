import { fold, type Meeting, type MeetingEvent, type MeetingFolder, type Segment, type Suggestion } from '@shared/meetings'
import type { LocalDb } from '../db/sqliteStore'

type Row = Record<string, unknown>
const meeting = (r: Row): Meeting => ({
  id: r.id as string, title: r.title as string, folderId: (r.folder_id as string) ?? null, projectId: (r.project_id as string) ?? null, state: r.state as Meeting['state'],
  mode: r.mode as Meeting['mode'], createdAt: Number(r.created_at), durationMs: Number(r.duration_ms), language: r.language as Meeting['language'],
  agentsAllowed: !!r.agents_allowed, transcript: r.transcript as Meeting['transcript'], transcriptError: r.transcript_error as string, dir: r.dir as string
})
const event = (r: Row): MeetingEvent => ({
  id: r.id as string, meetingId: r.meeting_id as string, type: r.type as MeetingEvent['type'], atMs: Number(r.at_ms), endMs: r.end_ms === null ? null : Number(r.end_ms),
  title: r.title as string, text: r.text as string, file: (r.file as string) ?? null
})
const segment = (r: Row): Segment => ({ id: r.id as string, meetingId: r.meeting_id as string, track: r.track as Segment['track'], startMs: Number(r.start_ms), endMs: Number(r.end_ms), text: r.text as string, edited: !!r.edited })
const suggestion = (r: Row): Suggestion => ({ id: r.id as string, meetingId: r.meeting_id as string, title: r.title as string, description: r.description as string, atMs: r.at_ms === null ? null : Number(r.at_ms), state: r.state as Suggestion['state'], taskId: (r.task_id as string) ?? null })

export class MeetingStore {
  constructor(private d: LocalDb) {}

  list(): Meeting[] { return this.d.all('SELECT * FROM meetings ORDER BY created_at DESC').map(meeting) }
  get(id: string): Meeting | null { const r = this.d.one('SELECT * FROM meetings WHERE id = ?', id); return r ? meeting(r) : null }
  save(m: Meeting): void {
    this.d.run(`INSERT INTO meetings (id,title,folder_id,project_id,state,mode,created_at,duration_ms,language,agents_allowed,transcript,transcript_error,dir) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, folder_id=excluded.folder_id, project_id=excluded.project_id, state=excluded.state, duration_ms=excluded.duration_ms, language=excluded.language,
      agents_allowed=excluded.agents_allowed, transcript=excluded.transcript, transcript_error=excluded.transcript_error`,
    m.id, m.title, m.folderId, m.projectId, m.state, m.mode, m.createdAt, m.durationMs, m.language, m.agentsAllowed ? 1 : 0, m.transcript, m.transcriptError, m.dir)
  }
  remove(id: string): void {
    for (const t of ['meeting_events', 'meeting_segments', 'meeting_suggestions', 'meeting_tasks', 'meeting_sessions']) this.d.run(`DELETE FROM ${t} WHERE meeting_id = ?`, id)
    this.d.run('DELETE FROM meetings WHERE id = ?', id)
  }
  detachProject(projectId: string): void { this.d.run('UPDATE meetings SET project_id = NULL WHERE project_id = ?', projectId) }

  folders(): MeetingFolder[] { return this.d.all('SELECT id, name FROM meeting_folders ORDER BY name COLLATE NOCASE').map((r) => ({ id: r.id as string, name: r.name as string })) }
  saveFolder(f: MeetingFolder): void { this.d.run('INSERT INTO meeting_folders (id, name) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET name = excluded.name', f.id, f.name) }
  removeFolder(id: string): void { this.d.run('UPDATE meetings SET folder_id = NULL WHERE folder_id = ?', id); this.d.run('DELETE FROM meeting_folders WHERE id = ?', id) }

  events(meetingId: string): MeetingEvent[] { return this.d.all('SELECT * FROM meeting_events WHERE meeting_id = ? ORDER BY at_ms', meetingId).map(event) }
  event(id: string): MeetingEvent | null { const r = this.d.one('SELECT * FROM meeting_events WHERE id = ?', id); return r ? event(r) : null }
  saveEvent(e: MeetingEvent): void {
    this.d.run(`INSERT INTO meeting_events (id,meeting_id,type,at_ms,end_ms,title,text,file,norm) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET at_ms=excluded.at_ms, end_ms=excluded.end_ms, title=excluded.title, text=excluded.text, file=excluded.file, norm=excluded.norm`,
    e.id, e.meetingId, e.type, e.atMs, e.endMs, e.title, e.text, e.file, fold(`${e.title} ${e.text}`))
  }
  removeEvent(id: string): void { this.d.run('DELETE FROM meeting_events WHERE id = ?', id) }

  segments(meetingId: string): Segment[] { return this.d.all('SELECT * FROM meeting_segments WHERE meeting_id = ? ORDER BY start_ms, track', meetingId).map(segment) }
  segment(id: string): Segment | null { const r = this.d.one('SELECT * FROM meeting_segments WHERE id = ?', id); return r ? segment(r) : null }
  saveSegment(s: Segment): void {
    this.d.run(`INSERT INTO meeting_segments (id,meeting_id,track,start_ms,end_ms,text,edited,norm) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET text=excluded.text, edited=excluded.edited, norm=excluded.norm`,
    s.id, s.meetingId, s.track, s.startMs, s.endMs, s.text, s.edited ? 1 : 0, fold(s.text))
  }
  removeSegment(id: string): void { this.d.run('DELETE FROM meeting_segments WHERE id = ?', id) }
  clearSegments(meetingId: string): void { this.d.run('DELETE FROM meeting_segments WHERE meeting_id = ?', meetingId) }
  searchSegments(meetingId: string, query: string, limit: number): Segment[] {
    return this.d.all("SELECT * FROM meeting_segments WHERE meeting_id = ? AND instr(norm, ?) > 0 ORDER BY start_ms LIMIT ?", meetingId, fold(query), limit).map(segment)
  }
  /** Meetings whose title, transcript or notes contain the words, with the first line that does. */
  search(query: string): Array<{ id: string; atMs: number | null; snippet: string }> {
    const q = fold(query.trim())
    if (!q) return []
    const out = new Map<string, { id: string; atMs: number | null; snippet: string }>()
    for (const m of this.list()) if (fold(m.title).includes(q)) out.set(m.id, { id: m.id, atMs: null, snippet: '' })
    const hits = [
      ...this.d.all('SELECT meeting_id, start_ms AS at, text FROM meeting_segments WHERE instr(norm, ?) > 0 ORDER BY start_ms', q),
      ...this.d.all("SELECT meeting_id, at_ms AS at, trim(title || ' ' || text) AS text FROM meeting_events WHERE instr(norm, ?) > 0 ORDER BY at_ms", q)
    ]
    for (const h of hits) {
      const id = h.meeting_id as string
      if (!out.get(id)?.snippet) out.set(id, { id, atMs: Number(h.at), snippet: String(h.text).slice(0, 160) })
    }
    return [...out.values()]
  }

  suggestions(meetingId: string): Suggestion[] { return this.d.all('SELECT * FROM meeting_suggestions WHERE meeting_id = ? ORDER BY rowid', meetingId).map(suggestion) }
  suggestion(id: string): Suggestion | null { const r = this.d.one('SELECT * FROM meeting_suggestions WHERE id = ?', id); return r ? suggestion(r) : null }
  saveSuggestion(s: Suggestion): void {
    this.d.run('INSERT INTO meeting_suggestions (id,meeting_id,title,description,at_ms,state,task_id) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state, task_id=excluded.task_id',
      s.id, s.meetingId, s.title, s.description, s.atMs, s.state, s.taskId)
  }

  taskIds(meetingId: string): string[] { return this.d.all('SELECT task_id FROM meeting_tasks WHERE meeting_id = ?', meetingId).map((r) => r.task_id as string) }
  meetingsOfTask(taskId: string): string[] { return this.d.all('SELECT meeting_id FROM meeting_tasks WHERE task_id = ?', taskId).map((r) => r.meeting_id as string) }
  linkTask(meetingId: string, taskId: string, on: boolean): void {
    if (on) this.d.run('INSERT OR IGNORE INTO meeting_tasks (meeting_id, task_id) VALUES (?,?)', meetingId, taskId)
    else this.d.run('DELETE FROM meeting_tasks WHERE meeting_id = ? AND task_id = ?', meetingId, taskId)
  }
  sessionIds(meetingId: string): string[] { return this.d.all('SELECT session_id FROM meeting_sessions WHERE meeting_id = ?', meetingId).map((r) => r.session_id as string) }
  meetingOfSession(sessionId: string): string | null { return (this.d.one('SELECT meeting_id FROM meeting_sessions WHERE session_id = ?', sessionId)?.meeting_id as string) ?? null }
  linkSession(meetingId: string, sessionId: string): void { this.d.run('INSERT INTO meeting_sessions (session_id, meeting_id) VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET meeting_id = excluded.meeting_id', sessionId, meetingId) }

  getState(k: string): string | null { return (this.d.one('SELECT v FROM meeting_state WHERE k = ?', k)?.v as string) ?? null }
  setState(k: string, v: string): void { this.d.run('INSERT INTO meeting_state (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v) }
}
