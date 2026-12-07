import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { addDays, capEvents, derivePrefix, focusSectionOf, MAX_EVENTS, mergeTask, rankBetween, syncedTaskSchema, taskKey, type Task, type TaskEvent } from '../src/shared/tasks'
import { INTERNAL_TOOLS } from '../src/shared/mcp'
import { LocalDb } from '../src/main/db/sqliteStore'
import { ProjectService } from '../src/main/projects/service'
import { SqliteProjectStore } from '../src/main/projects/store'
import { TaskService } from '../src/main/tasks/service'
import { buildTools, visibleTools, type McpToolDeps } from '../src/main/mcp/tools'
import { TaskSync, taskContent } from '../src/main/cloud/taskSync'
import { ProjectSync } from '../src/main/cloud/projectSync'
import { FolderRemote, prepareFolder } from '../src/main/cloud/folderRemote'

const tmp: string[] = []
const closing: Array<() => void> = []
afterEach(() => { for (const c of closing.splice(0)) c(); for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true }) })
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'tk-')); tmp.push(d); return d }

function app() {
  const db = new LocalDb(':memory:')
  const projects = new ProjectService({ kbRoot: dir(), store: new SqliteProjectStore(db), trash: async (p) => rmSync(p, { recursive: true, force: true }), changed: () => undefined })
  const tasks = new TaskService({ db, projectName: (id) => projects.view(id)?.name ?? null, changed: () => undefined })
  closing.push(() => projects.close())
  return { db, projects, tasks }
}
const texts = (s: TaskService, id: string) => s.events(id).map((e) => e.text)

describe('order of cards', () => {
  it('always finds a place between two, and stays short when appending', () => {
    let last: string | null = null
    for (let i = 0; i < 3000; i++) { const next: string = rankBetween(last, null); expect(last === null || next > last).toBe(true); last = next }
    expect(last!.length).toBeLessThanOrEqual(8)
    let low = rankBetween(null, null); const high = rankBetween(low, null)
    for (let i = 0; i < 100; i++) { const mid = rankBetween(low, high); expect(mid > low && mid < high).toBe(true); low = mid }
    let first = rankBetween(null, null)
    for (let i = 0; i < 200; i++) { const before: string = rankBetween(null, first); expect(before < first).toBe(true); first = before }
  })
})

describe('what needs attention', () => {
  const base = { status: 'todo', priority: 'medium', due: null, followUp: null } as unknown as Task
  const at = (p: Partial<Task>) => focusSectionOf({ ...base, ...p }, '2026-03-10')
  it('puts each task in the most urgent section only', () => {
    expect(at({ due: '2026-03-09', status: 'doing', priority: 'critical' })).toBe('overdue')
    expect(at({ followUp: '2026-03-10', due: '2026-03-30' })).toBe('followup')
    expect(at({ due: '2026-03-10' })).toBe('today')
    expect(at({ status: 'doing' })).toBe('doing')
    expect(at({ priority: 'high' })).toBe('priority')
    expect(at({ due: '2026-03-17' })).toBe('next')
    expect(at({ status: 'waiting' })).toBe('waiting')
    expect(at({ due: '2026-04-30' })).toBeNull()
    expect(at({ status: 'done', due: '2026-01-01' })).toBeNull()
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01')
  })
})

describe('tasks', () => {
  it('needs only a title, numbers per project and keeps the history', () => {
    const { projects, tasks } = app()
    expect(derivePrefix('R&D - Atlas')).toBe('RDA')
    const p = projects.create({ name: 'Atlas' })
    const a = tasks.create({ title: 'Loose' }); const b = tasks.create({ title: 'One', projectId: p.id }); const c = tasks.create({ title: 'Two', projectId: p.id })
    expect([a, b, c].map(taskKey)).toEqual(['T-001', 'ATL-001', 'ATL-002'])
    expect(a).toMatchObject({ status: 'todo', priority: 'medium', completedAt: null })
    tasks.update(b.id, { status: 'done', priority: 'high', due: '2026-03-01' })
    expect(tasks.require(b.id).completedAt).not.toBeNull()
    tasks.update(b.id, { status: 'doing' })
    tasks.note(b.id, 'Asked Ana', '2026-03-04')
    expect(texts(tasks, b.id)).toEqual(['Task created', 'Completed', 'Priority: Medium → High', 'Due date: 2026-03-01', 'Reopened as In Progress', 'Asked Ana', 'Follow-up on 2026-03-04'])
    expect(tasks.require(b.id)).toMatchObject({ completedAt: null, followUp: '2026-03-04' })
    // a number is not used twice, even after the task is deleted
    tasks.remove([c.id])
    expect(taskKey(tasks.create({ title: 'Three', projectId: p.id }))).toBe('ATL-003')
    // moving to another project keeps the identifier; removing a project keeps its tasks
    tasks.update(b.id, { projectId: null })
    expect(taskKey(tasks.require(b.id))).toBe('ATL-001')
    tasks.detachProject(p.id)
    expect(tasks.list().every((t) => t.projectId === null)).toBe(true)
  })
  it('moves cards within and between columns, even over equal ranks', () => {
    const { tasks, db } = app()
    const [a, b, c] = ['a', 'b', 'c'].map((title) => tasks.create({ title }))
    const column = (s: Task['status']) => tasks.list().filter((t) => t.status === s).map((t) => t.title)
    tasks.move(c!.id, 'todo', a!.id)
    expect(column('todo')).toEqual(['c', 'a', 'b'])
    tasks.move(b!.id, 'doing', null)
    expect(column('doing')).toEqual(['b'])
    db.run("UPDATE tasks SET rank = 'i' WHERE status = 'todo'")
    const second = tasks.list().filter((t) => t.status === 'todo')[1]!
    tasks.move(b!.id, 'todo', second.id)
    expect(column('todo')[1]).toBe('b')
  })
  it('keeps the history bounded, dropping automatic entries before notes', () => {
    const e = (i: number, kind: TaskEvent['kind']): TaskEvent => ({ id: String(i), at: i, kind, text: '', by: 'you' })
    const out = capEvents([e(0, 'note'), ...Array.from({ length: MAX_EVENTS + 5 }, (_, i) => e(i + 1, 'change'))])
    expect(out).toHaveLength(MAX_EVENTS)
    expect(out[0]!.kind).toBe('note')
  })
  it('reminds once per follow-up date, only when switched on', () => {
    const { tasks } = app()
    const t = tasks.create({ title: 'Chase', followUp: '2026-03-10' })
    const noon = new Date('2026-03-10T12:00:00')
    expect(tasks.takeReminders(noon)).toEqual([])
    tasks.setPrefs({ reminders: true })
    expect(tasks.takeReminders(new Date('2026-03-10T07:00:00'))).toEqual([])
    expect(tasks.takeReminders(noon).map((x) => x.id)).toEqual([t.id])
    expect(tasks.takeReminders(noon)).toEqual([])
    tasks.update(t.id, { followUp: '2026-03-11' })
    expect(tasks.takeReminders(new Date('2026-03-11T10:00:00'))).toHaveLength(1)
  })
})

describe('tasks over MCP', () => {
  function tools() {
    const w = app()
    const one = w.projects.create({ name: 'One' }); const two = w.projects.create({ name: 'Two' })
    const session = (id: string, projectId: string | null) => w.db.run('INSERT INTO sessions (id, agent_type, title, working_directory, created_at, last_activity_at, project_id) VALUES (?,?,?,?,?,?,?)', id, 'claude', id, '/tmp', 0, 0, projectId)
    session('in-one', one.id); session('free', null)
    const mine = w.tasks.create({ title: 'mine', projectId: one.id }); const other = w.tasks.create({ title: 'other', projectId: two.id }); const loose = w.tasks.create({ title: 'loose' })
    const all = buildTools({ projects: () => w.projects, tasks: () => w.tasks } as unknown as McpToolDeps)
    const run = (name: string, args: unknown, sessionId: string) => { const t = all.find((x) => x.name === name)!; return t.run(t.schema.parse(args), { sessionId }) as Promise<any> }
    return { ...w, all, run, mine, other, loose }
  }
  it('shows a session only the tasks of its own scope', async () => {
    const w = tools()
    expect((await w.run('list_tasks', {}, 'in-one')).tasks.map((t: any) => t.title)).toEqual(['mine'])
    expect((await w.run('list_tasks', {}, 'free')).tasks.map((t: any) => t.title)).toEqual(['loose'])
    for (const [name, args] of [['get_task', {}], ['update_task', { status: 'done' }], ['add_task_note', { text: 'n' }], ['update_checklist', { add: ['a'] }]] as const) {
      await expect(w.run(name, { task: taskKey(w.other), ...args }, 'in-one')).rejects.toThrow('No task')
    }
  })
  it('creates in the session project, records the agent and hides writing unless allowed', async () => {
    const w = tools()
    const made = await w.run('create_task', { title: 'new', checklist: ['x'] }, 'in-one')
    const t = w.tasks.byKey(made.task)!
    expect(t.projectId).toBe(w.mine.projectId)
    expect(w.tasks.events(t.id)[0]!.by).toBe('agent')
    const items = await w.run('update_checklist', { task: made.task, set: [{ id: t.checklist[0]!.id, done: true }], add: ['y'] }, 'in-one')
    expect(items.map((c: any) => [c.text, c.done])).toEqual([['x', true], ['y', false]])
    const readOnly = visibleTools(w.all, { enabled: true, allowWrite: false, disabledTools: [] }).map((x) => x.name)
    expect(readOnly).toContain('list_tasks')
    expect(readOnly.filter((n) => /create_task|update_task|add_task_note|update_checklist/.test(n))).toEqual([])
    expect(w.all.every((x) => INTERNAL_TOOLS.some((i) => i.name === x.name))).toBe(true)
  })
})

describe('task sync between two computers', () => {
  async function world() {
    const share = dir()
    await prepareFolder(share)
    const computer = () => {
      const w = app()
      const notices: string[] = []
      const api = new FolderRemote(share, () => 'dev')
      const common = { target: 'folder' as const, projects: w.projects, api, online: () => true, say: (t: string) => notices.push(t), changed: () => undefined }
      const projectSync = new ProjectSync({ ...common, syncDiagrams: () => undefined })
      const sync = new TaskSync({ ...common, tasks: w.tasks })
      closing.unshift(() => { projectSync.dispose(); sync.dispose() })
      const pass = async () => { await projectSync.pass(); await sync.pass() }
      return { ...w, sync, pass, notices }
    }
    return { a: computer(), b: computer() }
  }
  it('carries a task with its history and merges different fields', async () => {
    const { a, b } = await world()
    const p = a.projects.create({ name: 'Atlas' }); a.projects.update({ id: p.id, sync: true })
    const t = a.tasks.create({ title: 'Review', projectId: p.id, checklist: [{ id: 'one', text: 'a', done: false }] })
    await a.pass(); await b.pass()
    expect(b.tasks.require(t.id)).toMatchObject({ title: 'Review', projectId: p.id })
    expect(syncedTaskSchema.safeParse(taskContent(a.tasks.synced(a.tasks.require(t.id)))).success).toBe(true)
    a.tasks.update(t.id, { priority: 'critical', checklist: [{ id: 'one', text: 'a', done: true }] })
    b.tasks.update(t.id, { status: 'doing', checklist: [{ id: 'one', text: 'a', done: false }, { id: 'two', text: 'b', done: false }] })
    b.tasks.note(t.id, 'from b', undefined)
    await a.pass(); await b.pass(); await a.pass()
    for (const side of [a, b]) {
      expect(side.tasks.require(t.id)).toMatchObject({ priority: 'critical', status: 'doing' })
      expect(side.tasks.require(t.id).checklist.map((c) => [c.id, c.done])).toEqual([['one', true], ['two', false]])
      expect(texts(side.tasks, t.id)).toContain('from b')
      expect(side.sync.conflicts()).toEqual([])
    }
    const versions = () => a.tasks.links('folder').map((l) => l.version)
    const before = versions(); await a.pass(); await b.pass(); await a.pass()
    expect(versions()).toEqual(before)
  })
  it('asks only when the same text changed on both, and keeps what was replaced', async () => {
    const { a, b } = await world()
    const t = a.tasks.create({ title: 'Plan', description: 'v1' })
    await a.pass(); await b.pass()
    a.tasks.update(t.id, { description: 'from a' }); b.tasks.update(t.id, { description: 'from b' })
    await a.pass(); await b.pass()
    expect(b.tasks.require(t.id).description).toBe('from b')
    expect(b.sync.conflicts()).toHaveLength(1)
    await b.sync.resolve(t.id, 'cloud')
    expect(b.tasks.require(t.id).description).toBe('from a')
    expect(texts(b.tasks, t.id).some((x) => x.includes('from b'))).toBe(true)
    expect(b.sync.conflicts()).toEqual([])
  })
  it('keeps local projects local, carries removals and takes back what moves out of sync', async () => {
    const { a, b } = await world()
    const local = a.projects.create({ name: 'Secret' })
    const hidden = a.tasks.create({ title: 'hidden', projectId: local.id })
    const gone = a.tasks.create({ title: 'gone' }); const moved = a.tasks.create({ title: 'moved' })
    await a.pass(); await b.pass()
    expect(b.tasks.list().map((t) => t.title).sort()).toEqual(['gone', 'moved'])
    a.tasks.remove([gone.id]); a.tasks.update(moved.id, { projectId: local.id })
    await a.pass(); await b.pass()
    expect(b.tasks.list()).toEqual([])
    expect(a.tasks.list().map((t) => t.id).sort()).toEqual([hidden.id, moved.id].sort())
  })
  it('renumbers the later of two tasks made offline with the same identifier', async () => {
    const { a, b } = await world()
    const first = a.tasks.create({ title: 'first' })
    await new Promise((r) => setTimeout(r, 5))
    const second = b.tasks.create({ title: 'second' })
    await a.pass(); await b.pass(); await b.pass(); await a.pass()
    for (const side of [a, b]) expect([taskKey(side.tasks.require(first.id)), taskKey(side.tasks.require(second.id))]).toEqual(['T-001', 'T-002'])
  })
})

describe('notes in sync', () => {
  it('keeps a note removed or rewritten, and the rest of the history', () => {
    const note = (id: string, text: string): TaskEvent => ({ id, at: 1, kind: 'note', text, by: 'you' })
    const made: TaskEvent = { id: 'c', at: 0, kind: 'created', text: 'Task created', by: 'you' }
    const task = (events: TaskEvent[]) => ({ tags: [], checklist: [], refs: [], events, createdAt: 1, updatedAt: 1 }) as unknown as Parameters<typeof mergeTask>[1]
    const base = task([made, note('a', 'one'), note('b', 'two')])
    const out = mergeTask(base, task([made, note('b', 'two, rewritten')]), task([made, note('a', 'one'), note('b', 'two'), note('d', 'new')]))
    expect(out.task.events.map((e) => e.text)).toEqual(['Task created', 'two, rewritten', 'new'])
  })
})
