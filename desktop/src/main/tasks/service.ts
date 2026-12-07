import { randomUUID } from 'node:crypto'
import {
  byRank, capEvents, dayOf, DEFAULT_TASK_PREFS, derivePrefix, followUpIsDue, LOOSE_PREFIX, PRIORITY_LABEL, rankBetween, STATUS_LABEL, taskKey, 
  type SyncedTask, type Task, type TaskDetail, type TaskEvent, type TaskPatch, type TaskPrefs, type TaskStatus
} from '@shared/tasks'
import type { LocalDb } from '../db/sqliteStore'

type Row = Record<string, unknown>
const json = <T>(v: unknown, fallback: T): T => { try { return JSON.parse(v as string) as T } catch { return fallback } }
const taskOf = (r: Row): Task => ({
  id: r.id as string, prefix: r.prefix as string, number: Number(r.number), projectId: (r.project_id as string | null) ?? null, title: r.title as string, description: r.description as string,
  status: r.status as TaskStatus, priority: r.priority as Task['priority'], tags: json(r.tags, []), checklist: json(r.checklist, []), refs: json(r.refs, []),
  due: (r.due as string | null) ?? null, followUp: (r.follow_up as string | null) ?? null, waitingFor: r.waiting_for as string, rank: r.rank as string,
  createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), completedAt: r.completed_at === null ? null : Number(r.completed_at)
})

export interface TaskLink { target: 'cloud' | 'folder'; id: string; version: number; base: SyncedTask | null; conflict: { version: number; task: SyncedTask } | null; detached: boolean; updatedAt: number }

export interface TaskServiceDeps {
  db: LocalDb
  projectName: (id: string) => string | null
  /** The window should read the tasks again. */
  changed: () => void
}

/** The tasks of this computer: the one place that writes them, and so the one that keeps their history. */
export class TaskService {
  private readonly listeners = new Set<() => void>()
  constructor(private d: TaskServiceDeps) {}
  private get db(): LocalDb { return this.d.db }
  /** Told after a change made here (the sync listens). */
  onLocalChange(fn: () => void): void { this.listeners.add(fn) }
  private local(): void { this.d.changed(); for (const fn of this.listeners) fn() }
  private tx<T>(fn: () => T): T {
    this.db.run('SAVEPOINT tasks')
    try { const r = fn(); this.db.run('RELEASE tasks'); return r } catch (e) { this.db.run('ROLLBACK TO tasks'); this.db.run('RELEASE tasks'); throw e }
  }

  list(): Task[] { return this.db.all('SELECT * FROM tasks').map(taskOf).sort(byRank) }
  find(id: string): Task | null { const r = this.db.one('SELECT * FROM tasks WHERE id = ?', id); return r ? taskOf(r) : null }
  require(id: string): Task { const t = this.find(id); if (!t) throw new Error('No such task.'); return t }
  /** By UUID or by the readable identifier (ATL-007). */
  byKey(ref: string): Task | null {
    const m = /^([A-Za-z0-9]{1,8})-0*(\d+)$/.exec(ref.trim())
    if (!m) return this.find(ref)
    const r = this.db.one('SELECT * FROM tasks WHERE prefix = ? AND number = ?', m[1]!.toUpperCase(), Number(m[2]))
    return r ? taskOf(r) : null
  }
  events(id: string): TaskEvent[] {
    return this.db.all('SELECT * FROM task_events WHERE task_id = ? ORDER BY at, rowid', id).map((r) => ({ id: r.id as string, at: Number(r.at), kind: r.kind as TaskEvent['kind'], text: r.text as string, by: r.by_who === 'agent' ? 'agent' : 'you' }))
  }
  detail(id: string): TaskDetail { return { ...this.require(id), events: this.events(id) } }

  /** The prefix of a project: the one its tasks already use (they may come from another computer), else one made from its name. */
  prefixFor(projectId: string | null): string {
    if (!projectId) return LOOSE_PREFIX
    const used = this.db.one('SELECT prefix FROM tasks WHERE project_id = ? AND prefix <> ? GROUP BY prefix ORDER BY COUNT(*) DESC, prefix LIMIT 1', projectId, LOOSE_PREFIX)
    if (used) return used.prefix as string
    const base = derivePrefix(this.d.projectName(projectId) ?? '')
    const taken = new Set(this.db.all('SELECT DISTINCT prefix FROM tasks WHERE project_id IS NOT ? ', projectId).map((r) => r.prefix as string))
    let prefix = base
    for (let n = 2; taken.has(prefix); n++) prefix = `${base.slice(0, 6)}${n}`
    return prefix
  }
  private nextNumber(prefix: string): number {
    const used = Number(this.db.one('SELECT MAX(number) AS n FROM tasks WHERE prefix = ?', prefix)?.n ?? 0)
    const last = Number(this.db.one('SELECT last FROM task_counters WHERE prefix = ?', prefix)?.last ?? 0)
    const n = Math.max(used, last) + 1
    this.db.run('INSERT OR REPLACE INTO task_counters (prefix, last) VALUES (?,?)', prefix, n)
    return n
  }
  private column(status: TaskStatus, except?: string): Task[] { return this.db.all('SELECT * FROM tasks WHERE status = ?', status).map(taskOf).filter((t) => t.id !== except).sort(byRank) }

  private write(t: Task): void {
    this.db.run(`INSERT OR REPLACE INTO tasks (id, prefix, number, project_id, title, description, status, priority, tags, checklist, refs, due, follow_up, waiting_for, rank, created_at, updated_at, completed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, t.id, t.prefix, t.number, t.projectId, t.title, t.description, t.status, t.priority, JSON.stringify(t.tags), JSON.stringify(t.checklist), JSON.stringify(t.refs),
      t.due, t.followUp, t.waitingFor, t.rank, t.createdAt, t.updatedAt, t.completedAt)
  }
  private addEvent(taskId: string, e: TaskEvent): void { this.db.run('INSERT OR REPLACE INTO task_events (id, task_id, at, kind, text, by_who) VALUES (?,?,?,?,?,?)', e.id, taskId, e.at, e.kind, e.text, e.by) }
  private record(taskId: string, kind: TaskEvent['kind'], text: string, by: TaskEvent['by']): void {
    this.addEvent(taskId, { id: randomUUID(), at: Date.now(), kind, text, by })
    const all = this.events(taskId)
    const keep = new Set(capEvents(all).map((e) => e.id))
    for (const e of all) if (!keep.has(e.id)) this.db.run('DELETE FROM task_events WHERE id = ?', e.id)
  }

  create(input: TaskPatch & { title: string }, by: TaskEvent['by'] = 'you'): Task {
    const id = this.tx(() => {
      const now = Date.now()
      const projectId = input.projectId ?? null
      if (projectId && this.d.projectName(projectId) === null) throw new Error('No such project.')
      const status = input.status ?? 'todo'
      const prefix = this.prefixFor(projectId)
      const t: Task = {
        id: randomUUID(), prefix, number: this.nextNumber(prefix), projectId, title: input.title, description: input.description ?? '', status, priority: input.priority ?? 'medium',
        tags: input.tags ?? [], checklist: input.checklist ?? [], refs: input.refs ?? [], due: input.due ?? null, followUp: input.followUp ?? null, waitingFor: input.waitingFor ?? '',
        rank: rankBetween(this.column(status).at(-1)?.rank ?? null, null), createdAt: now, updatedAt: now, completedAt: status === 'done' ? now : null
      }
      this.write(t)
      this.record(t.id, 'created', 'Task created', by)
      return t.id
    })
    this.local()
    return this.require(id)
  }

  /** What changed that is worth remembering, in words. */
  private history(was: Task, now: Task): string[] {
    const out: string[] = []
    if (was.status !== now.status) out.push(now.status === 'done' ? 'Completed' : was.status === 'done' ? `Reopened as ${STATUS_LABEL[now.status]}` : `Status: ${STATUS_LABEL[was.status]} → ${STATUS_LABEL[now.status]}`)
    if (was.priority !== now.priority) out.push(`Priority: ${PRIORITY_LABEL[was.priority]} → ${PRIORITY_LABEL[now.priority]}`)
    if (was.due !== now.due) out.push(now.due ? `Due date: ${now.due}` : 'Due date removed')
    if (was.followUp !== now.followUp) out.push(now.followUp ? `Follow-up on ${now.followUp}` : 'Follow-up cleared')
    if (was.waitingFor !== now.waitingFor) out.push(now.waitingFor ? `Waiting for ${now.waitingFor}` : 'No longer waiting for anyone')
    if (was.projectId !== now.projectId) out.push(now.projectId ? `Moved to ${this.d.projectName(now.projectId) ?? 'a project'}` : 'Removed from its project')
    return out
  }
  private apply(id: string, patch: TaskPatch & { rank?: string }, by: TaskEvent['by']): void {
    const was = this.require(id)
    if (patch.projectId && this.d.projectName(patch.projectId) === null) throw new Error('No such project.')
    const now: Task = { ...was, ...patch, updatedAt: Date.now() }
    if (was.status !== now.status) {
      now.completedAt = now.status === 'done' ? Date.now() : null
      if (patch.rank === undefined) now.rank = rankBetween(this.column(now.status, id).at(-1)?.rank ?? null, null)
    }
    this.write(now)
    for (const text of this.history(was, now)) this.record(id, 'change', text, by)
  }
  update(id: string, patch: TaskPatch, by: TaskEvent['by'] = 'you'): Task {
    this.tx(() => this.apply(id, patch, by)); this.local()
    return this.require(id)
  }
  bulk(ids: string[], patch: TaskPatch): void { this.tx(() => { for (const id of ids) if (this.find(id)) this.apply(id, patch, 'you') }); this.local() }
  /** Puts a card in a column, before another one or at the end. Status and order are written together. */
  move(id: string, status: TaskStatus, before: string | null): void {
    this.tx(() => {
      const column = this.column(status, id)
      let at = before ? column.findIndex((t) => t.id === before) : -1
      if (at < 0) at = column.length
      const low = column[at - 1]?.rank ?? null; const high = column[at]?.rank ?? null
      if (low !== null && high !== null && low >= high) {
        // two computers put cards in the same spot: the column is numbered again
        const order = [...column.slice(0, at).map((t) => t.id), id, ...column.slice(at).map((t) => t.id)]
        let rank: string | null = null
        for (const x of order) { rank = rankBetween(rank, null); if (x === id) this.apply(x, { status, rank }, 'you'); else this.db.run('UPDATE tasks SET rank = ?, updated_at = ? WHERE id = ?', rank, Date.now(), x) }
      } else this.apply(id, { status, rank: rankBetween(low, high) }, 'you')
    })
    this.local()
  }
  note(id: string, text: string, followUp: string | null | undefined, by: TaskEvent['by'] = 'you'): void {
    this.tx(() => {
      this.require(id)
      this.record(id, 'note', text, by)
      if (followUp !== undefined) this.apply(id, { followUp }, by)
      else this.db.run('UPDATE tasks SET updated_at = ? WHERE id = ?', Date.now(), id)
    })
    this.local()
  }
  /** Rewrites a note, or removes it when there is no text. The moment it was saved stays. */
  editNote(id: string, noteId: string, text: string | null): void {
    this.tx(() => {
      this.require(id)
      if (text === null) this.db.run("DELETE FROM task_events WHERE id = ? AND task_id = ? AND kind = 'note'", noteId, id)
      else this.db.run("UPDATE task_events SET text = ? WHERE id = ? AND task_id = ? AND kind = 'note'", text, noteId, id)
      this.db.run('UPDATE tasks SET updated_at = ? WHERE id = ?', Date.now(), id)
    })
    this.local()
  }
  private drop(id: string): void {
    for (const t of ['task_events', 'task_reminded']) this.db.run(`DELETE FROM ${t} WHERE task_id = ?`, id)
    this.db.run('DELETE FROM tasks WHERE id = ?', id)
  }
  remove(ids: string[]): void { this.tx(() => { for (const id of ids) this.drop(id) }); this.local() }
  /** A project was removed: its tasks stay, in no project. */
  detachProject(projectId: string): void {
    const ids = this.db.all('SELECT id FROM tasks WHERE project_id = ?', projectId).map((r) => r.id as string)
    if (!ids.length) return
    // not an edit to be sent: removing a project from this computer keeps the synced copy as it is
    this.db.run('UPDATE tasks SET project_id = NULL WHERE project_id = ?', projectId)
    for (const id of ids) this.db.run('UPDATE task_links SET detached = 1 WHERE id = ?', id)
    this.d.changed()
  }

  prefs(): TaskPrefs { return { ...DEFAULT_TASK_PREFS, ...json<Partial<TaskPrefs>>(this.db.one("SELECT v FROM task_state WHERE k = 'prefs'")?.v, {}) } }
  setPrefs(p: Partial<TaskPrefs>): TaskPrefs {
    this.db.run("INSERT OR REPLACE INTO task_state (k, v) VALUES ('prefs', ?)", JSON.stringify({ ...this.prefs(), ...p })); this.local()
    return this.prefs()
  }
  /** Follow-ups to announce now: due, not yet announced for that date, after the chosen hour. Marks them announced. */
  takeReminders(now = new Date()): Task[] {
    const prefs = this.prefs()
    if (!prefs.reminders || now.getHours() < prefs.reminderHour) return []
    const today = dayOf(now)
    return this.list().filter((t) => {
      if (!followUpIsDue(t, today) || this.db.one('SELECT 1 FROM task_reminded WHERE task_id = ? AND day = ?', t.id, t.followUp!)) return false
      this.db.run('INSERT OR REPLACE INTO task_reminded (task_id, day) VALUES (?,?)', t.id, t.followUp!)
      return true
    })
  }

  // ---------------------------------------------------------------- for the sync
  synced(t: Task): SyncedTask { const { id: _id, ...rest } = t; return { id: t.id, ...rest, events: this.events(t.id) } }
  /** Writes what came from another computer, history included, without recording it again. */
  put(t: SyncedTask): void {
    this.tx(() => {
      const { events, ...task } = t
      this.write(task)
      this.db.run('DELETE FROM task_events WHERE task_id = ?', t.id)
      for (const e of events) this.addEvent(t.id, e)
    })
  }
  forget(id: string): void { this.drop(id) }
  /** Two computers offline can give the same number: the task made later takes the next free one. */
  renumberDuplicates(): string[] {
    const changed: string[] = []
    const rows = this.db.all('SELECT t.* FROM tasks t WHERE EXISTS (SELECT 1 FROM tasks o WHERE o.prefix = t.prefix AND o.number = t.number AND o.id <> t.id) ORDER BY t.prefix, t.number, t.created_at, t.id').map(taskOf)
    const kept = new Set<string>()
    for (const t of rows) {
      const key = taskKey(t)
      if (!kept.has(key)) { kept.add(key); continue }
      const number = this.nextNumber(t.prefix)
      this.db.run('UPDATE tasks SET number = ?, updated_at = ? WHERE id = ?', number, Date.now(), t.id)
      this.record(t.id, 'change', `Renumbered from ${key}: another computer used the same number`, 'you')
      changed.push(t.id)
    }
    return changed
  }
  links(target: TaskLink['target']): TaskLink[] {
    return this.db.all('SELECT * FROM task_links WHERE target = ?', target).map((r) => ({
      target, id: r.id as string, version: Number(r.version), base: json<SyncedTask | null>(r.base, null), conflict: json<TaskLink['conflict']>(r.conflict, null), detached: !!r.detached, updatedAt: Number(r.updated_at)
    }))
  }
  putLink(l: Omit<TaskLink, 'updatedAt' | 'detached' | 'conflict'> & { detached?: boolean; conflict?: TaskLink['conflict'] }): void {
    this.db.run('INSERT OR REPLACE INTO task_links (target, id, version, base, conflict, detached, updated_at) VALUES (?,?,?,?,?,?,?)',
      l.target, l.id, l.version, l.base ? JSON.stringify(l.base) : null, l.conflict ? JSON.stringify(l.conflict) : null, l.detached ? 1 : 0, Date.now())
  }
  dropLink(target: TaskLink['target'], id?: string): void {
    if (id) this.db.run('DELETE FROM task_links WHERE target = ? AND id = ?', target, id)
    else this.db.run('DELETE FROM task_links WHERE target = ?', target)
  }
  /** Something arrived from the other side: the window reads again, nothing is sent back by this. */
  applied(): void { this.d.changed() }
}
