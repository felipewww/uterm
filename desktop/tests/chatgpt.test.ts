import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalDb, SqliteDiagramStore } from '../src/main/db/sqliteStore'
import { ProjectService } from '../src/main/projects/service'
import { SqliteProjectStore } from '../src/main/projects/store'
import { TaskService } from '../src/main/tasks/service'
import { InternalMcpServer } from '../src/main/mcp/internalServer'
import type { McpToolDeps } from '../src/main/mcp/tools'
import { buildExternalTools } from '../src/main/chatgpt/tools'

const tmp: string[] = []
const closing: Array<() => void> = []
afterEach(() => { for (const c of closing.splice(0)) c(); for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true }) })
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'cg-')); tmp.push(d); return d }

function app() {
  const db = new LocalDb(':memory:')
  const projects = new ProjectService({ kbRoot: dir(), store: new SqliteProjectStore(db), trash: async () => undefined, changed: () => undefined })
  const tasks = new TaskService({ db, projectName: (id) => projects.view(id)?.name ?? null, changed: () => undefined })
  const diagrams = new SqliteDiagramStore(db)
  closing.push(() => projects.close())
  const deps = { projects: () => projects, tasks: () => tasks, diagrams: () => diagrams, diagramsChanged: () => undefined } as unknown as McpToolDeps
  const open = projects.create({ name: 'Open' }); const closed = projects.create({ name: 'Closed' })
  const allowed = [open.id]
  const backupDir = dir()
  const tools = buildExternalTools({ tools: deps, allowed: () => allowed, allow: (id) => allowed.push(id), backupDir })
  const run = (name: string, args: unknown = {}) => { const t = tools.find((x) => x.name === name)!; return t.run(t.schema.parse(args), { sessionId: null }) as Promise<any> }
  return { projects, tasks, diagrams, tools, run, deps, open, closed, backupDir }
}

describe('what ChatGPT can reach', () => {
  it('offers no sessions, histories, databases or folders', () => {
    const names = app().tools.map((t) => t.name)
    expect(names).toContain('write_document')
    for (const n of ['list_sessions', 'get_session_history', 'list_database_connections', 'get_database_schema', 'get_project', 'get_project_context', 'uterm_about']) expect(names).not.toContain(n)
    expect(names.some((n) => n.startsWith('delete') || n.includes('meeting'))).toBe(false)
  })

  it('sees only the ticked projects, and cannot tell the others exist', async () => {
    const w = app()
    expect((await w.run('list_projects')).map((p: any) => p.name)).toEqual(['Open'])
    for (const ref of ['Closed', w.closed.id, 'Nope']) await expect(w.run('list_documents', { project: ref })).rejects.toThrow('No project')
  })

  it('writes documents, keeping the previous text, and stays inside the knowledge base', async () => {
    const w = app()
    await w.run('write_document', { project: 'open', path: 'ideas', text: '# one' })
    await w.run('write_document', { project: 'open', path: 'ideas.md', text: '# two' })
    expect(await w.run('read_document', { project: 'Open', path: 'ideas.md' })).toBe('# two')
    const kept = readdirSync(join(w.backupDir, w.open.id))
    expect(kept).toHaveLength(1)
    expect(readFileSync(join(w.backupDir, w.open.id, kept[0]!), 'utf8')).toBe('# one')
    await expect(w.run('write_document', { project: 'Open', path: '../../escape.md', text: 'x' })).rejects.toThrow()
  })

  it('creates projects, diagrams and tasks inside the project', async () => {
    const w = app()
    const made = await w.run('create_project', { name: 'Fresh' })
    await w.run('create_task', { project: 'Fresh', title: 'first' })
    await w.run('create_flow_diagram', { project: 'Fresh', name: 'flow', steps: [{ id: 'a', label: 'A' }] })
    expect(w.tasks.list()[0]!.projectId).toBe(made.id)
    expect((await w.run('list_diagrams', { project: 'Fresh' })).length).toBe(1)
    expect((await w.run('list_diagrams', { project: 'Open' })).length).toBe(0)
    const id = w.diagrams.list()[0]!.id
    await expect(w.run('get_diagram', { project: 'Open', id })).rejects.toThrow()
  })

  it('answers over HTTP only with the token, and says which tools write', async () => {
    const w = app()
    const server = new InternalMcpServer(w.deps, { tools: w.tools, instructions: 'hi' })
    const url = await server.start()
    closing.push(() => void server.stop())
    const call = (token: string) => fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })
    expect((await call('0'.repeat(48))).status).toBe(401)
    const { result } = await (await call(server.appToken)).json() as any
    expect(result.tools.find((t: any) => t.name === 'write_document').annotations.readOnlyHint).toBe(false)
    expect(result.tools.find((t: any) => t.name === 'read_document').annotations.readOnlyHint).toBe(true)
  })
})
