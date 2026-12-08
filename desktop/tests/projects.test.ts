import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalDb, SqliteDiagramStore } from '../src/main/db/sqliteStore'
import { ProjectService } from '../src/main/projects/service'
import { SqliteProjectStore } from '../src/main/projects/store'
import { ChangedOnDisk } from '../src/main/projects/kb'
import { InternalMcpServer } from '../src/main/mcp/internalServer'
import type { McpToolDeps } from '../src/main/mcp/tools'
import { parseLinks } from '../src/shared/projects'
import { renderDoc } from '../src/renderer/mdrender'

const tmp: string[] = []
const services: ProjectService[] = []
afterEach(() => { for (const s of services.splice(0)) s.close(); for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true }) })
const folder = () => { const d = mkdtempSync(join(tmpdir(), 'pj-')); tmp.push(d); return d }
function setup() {
  const db = new LocalDb(':memory:')
  const projects = new ProjectService({ kbRoot: folder(), store: new SqliteProjectStore(db), trash: async (p) => rmSync(p, { recursive: true, force: true }), changed: () => undefined })
  services.push(projects)
  return { db, projects, diagrams: new SqliteDiagramStore(db) }
}
const make = (projects: ProjectService, name: string) => { const dir = folder(); const v = projects.create({ name, dir }); return { dir, v, kb: v.kbPath! } }

describe('knowledge base', () => {
  it('starts with a context document and indexes files written by others', () => {
    const { projects } = setup(); const { kb: root, v } = make(projects, 'Shop')
    const kb = projects.kb(v.id)
    expect(kb.list().docs.map((d) => d.path)).toEqual(['CONTEXT.md'])
    writeFileSync(join(root, 'auth.md'), '# Auth\nSee [[CONTEXT]] and [[missing one]].\n')
    kb.scan()
    const auth = kb.list().docs.find((d) => d.path === 'auth.md')!
    expect(kb.links(auth.id).outgoing.map((o) => o.status)).toEqual(['ok', 'broken'])
    expect(kb.search('Auth').map((h) => h.path)).toContain('auth.md')
  })
  it('keeps the id on rename and rewrites the links, but not inside code', () => {
    const { projects } = setup(); const { kb: root, v } = make(projects, 'Shop')
    const kb = projects.kb(v.id)
    const target = kb.create('old.md', 'x')
    kb.create('ref.md', 'to [[old|the old one]] and `[[old]]`')
    expect(kb.move('old.md', 'sub/new.md').rewritten).toBe(1)
    expect(readFileSync(join(root, 'ref.md'), 'utf8')).toBe('to [[new|the old one]] and `[[old]]`')
    expect(kb.list().docs.find((d) => d.path === 'sub/new.md')!.id).toBe(target.id)
    renameSync(join(root, 'sub/new.md'), join(root, 'moved.md'))
    kb.scan()
    expect(kb.list().docs.find((d) => d.path === 'moved.md')!.id).toBe(target.id)
  })
  it('links standard Markdown links too, and keeps them right when files move', () => {
    const { projects } = setup(); const { kb: root, v } = make(projects, 'Shop')
    const kb = projects.kb(v.id)
    const target = kb.create('api/auth flow.md', 'x')
    const ref = kb.create('notes/ref.md', 'see [Auth](../api/auth%20flow.md#login), ![img](a.md), [web](https://e.test/a.md), `[no](x.md)` and [gone](auth%20flow.md)')
    expect(kb.links(ref.id).outgoing.map((o) => [o.target, o.status])).toEqual([['api/auth flow.md', 'ok'], ['notes/auth flow.md', 'broken']])
    expect(kb.links(target.id).backlinks.map((b) => b.path)).toEqual(['notes/ref.md'])
    expect(kb.graph([], []).edges).toContainEqual({ from: ref.id, to: target.id })
    expect(kb.move('api/auth flow.md', 'docs/login.md').rewritten).toBe(1)
    expect(readFileSync(join(root, 'notes/ref.md'), 'utf8')).toContain('[Auth](../docs/login.md#login)')
    kb.move('notes/ref.md', 'ref.md')
    expect(readFileSync(join(root, 'ref.md'), 'utf8')).toContain('[Auth](docs/login.md#login)')
    expect(kb.links(target.id).backlinks.map((b) => b.path)).toEqual(['ref.md'])
  })
  it('keeps the entry document: no rename, no delete, back if removed outside', async () => {
    const { projects } = setup(); const { kb: root, v } = make(projects, 'Shop')
    expect(() => projects.kb(v.id).move('CONTEXT.md', 'other.md')).toThrow()
    await expect(projects.kb(v.id).remove('CONTEXT.md')).rejects.toThrow()
    rmSync(join(root, 'CONTEXT.md')); projects.open(v.id)
    expect(existsSync(join(root, 'CONTEXT.md'))).toBe(true)
  })
  it('does not overwrite a file that changed on disk', () => {
    const { projects } = setup(); const { kb: root, v } = make(projects, 'Shop')
    const kb = projects.kb(v.id); const d = kb.create('a.md', 'one'); const read = kb.read(d.id)
    writeFileSync(join(root, 'a.md'), 'by an agent')
    expect(() => kb.write(d.id, 'mine', read.hash)).toThrow(ChangedOnDisk)
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('by an agent')
  })
  it('refuses paths that leave the folder, symlinks included', () => {
    const { projects } = setup(); const { kb: root, v } = make(projects, 'Shop')
    const outside = folder(); writeFileSync(join(outside, 's.md'), 'secret'); symlinkSync(outside, join(root, 'link'))
    const kb = projects.kb(v.id)
    expect(() => kb.create('../x.md', 'x')).toThrow()
    expect(() => kb.create('link/x.md', 'x')).toThrow()
    kb.scan()
    expect(kb.list().docs.some((d) => d.path.startsWith('link'))).toBe(false)
  })
  it('a missing folder is not a mass deletion', () => {
    const { projects } = setup(); const { kb: root, v } = make(projects, 'Shop')
    rmSync(root, { recursive: true })
    projects.kb(v.id).scan()
    expect(projects.store.docs(v.id)).toHaveLength(1)
  })
  it('writes nothing into the project folder, and removing the project trashes only its documents', () => {
    const { projects } = setup(); const { dir, kb: root, v } = make(projects, 'Shop')
    expect(readdirSync(dir)).toEqual([])
    projects.remove(v.id)
    expect(existsSync(root)).toBe(false)
    expect(existsSync(dir)).toBe(true)
  })
})

describe('what an agent is told', () => {
  it('names the folder, its repositories, the READMEs and the context document', () => {
    const { projects } = setup(); const { dir, v } = make(projects, 'Shop')
    mkdirSync(join(dir, 'api', '.git'), { recursive: true })
    const text = projects.context(v.id)!
    for (const part of [dir, 'Repositories in it: api', 'README', '<project_context>']) expect(text).toContain(part)
  })
})

describe('links and preview', () => {
  it('reads wikilinks and diagram references', () => {
    const l = parseLinks('[[a/b#h|name]] [d](uterm://diagram/11111111-1111-4111-8111-111111111111)\n```\n[[no]]\n```')
    expect(l.map((x) => x.kind)).toEqual(['wiki', 'diagram'])
  })
  it('never lets raw HTML or a remote image through', () => {
    const html = renderDoc('<script>alert(1)</script> ![x](https://e.test/a.png) ![y](../../etc.png) - [x] done', { projectId: 'p', docs: [], dir: '' })
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('https://e.test')
    expect(html).not.toContain('etc.png"')
  })
})

describe('project scope of the MCP server', () => {
  async function world(share = false) {
    const { projects, diagrams } = setup()
    const a = make(projects, 'A'); const b = make(projects, 'B')
    projects.update({ id: a.v.id, shareHistory: share })
    projects.kb(b.v.id).create('secret.md', 'only B')
    const dA = diagrams.create({ name: 'of A', folderId: null }); const dB = diagrams.create({ name: 'of B', folderId: null })
    projects.link(a.v.id, 'diagram', dA.id, true); projects.link(b.v.id, 'diagram', dB.id, true)
    const sid = { a1: crypto.randomUUID(), a2: crypto.randomUUID(), b: crypto.randomUUID(), free: crypto.randomUUID() }
    const owner: Record<string, string | null> = { [sid.a1]: a.v.id, [sid.a2]: a.v.id, [sid.b]: b.v.id, [sid.free]: null }
    projects.store.sessionProject = (id) => owner[id] ?? null
    const deps: McpToolDeps = {
      settings: () => ({ enabled: true, allowWrite: true, disabledTools: [] }),
      sessions: () => Object.entries(owner).map(([id, projectId]) => ({ id, projectId, title: id, agentType: 'claude', workingDirectory: '/w', running: true, lastActivityAt: 1 }) as never),
      history: async () => [], diagrams: () => diagrams, dbConnections: () => [{ id: crypto.randomUUID(), name: 'prod' } as never], dbSchemas: async () => [], diagramsChanged: () => undefined, projects: () => projects
    }
    const srv = new InternalMcpServer(deps)
    const call = async (session: string, name: string, args: Record<string, unknown> = {}) => {
      const r = (await srv.dispatch({ id: 1, method: 'tools/call', params: { name, arguments: args } }, session)) as { result?: { content: Array<{ text: string }>; isError?: boolean }; error?: unknown }
      return { failed: !!r.error || !!r.result?.isError, text: r.result?.content[0]?.text ?? JSON.stringify(r.error) }
    }
    return { projects, diagrams, srv, call, sid, a, b, dA, dB }
  }
  it('a session of a project reaches nothing of another', async () => {
    const w = await world()
    expect((await w.call(w.sid.a1, 'list_documents')).text).not.toContain('secret')
    expect((await w.call(w.sid.a1, 'read_document', { path: 'secret.md' })).failed).toBe(true)
    expect((await w.call(w.sid.a1, 'read_document', { path: `../${w.b.v.id}/secret.md` })).failed).toBe(true)
    expect((await w.call(w.sid.a1, 'list_diagrams')).text).not.toContain('of B')
    expect((await w.call(w.sid.a1, 'get_diagram', { id: w.dB.id })).failed).toBe(true)
    expect((await w.call(w.sid.a1, 'list_database_connections')).text).not.toContain('prod')
    const sessions = (await w.call(w.sid.a1, 'list_sessions')).text
    for (const other of [w.sid.a2, w.sid.b, w.sid.free]) expect(sessions).not.toContain(other)
    expect((await w.call(w.sid.a1, 'get_session_history', { sessionId: w.sid.b })).failed).toBe(true)
  })
  it('shares histories inside the project only when allowed', async () => {
    const w = await world(true)
    const text = (await w.call(w.sid.a1, 'list_sessions')).text
    expect(text).toContain(w.sid.a2)
    expect(text).not.toContain(w.sid.b)
  })
  it('outside a project there are no project tools nor project sessions', async () => {
    const w = await world()
    expect((await w.call(w.sid.free, 'list_documents')).failed).toBe(true)
    expect((await w.call(w.sid.free, 'list_sessions')).text).not.toContain(w.sid.a1)
  })
  it('writes documents and links what it creates to the project', async () => {
    const w = await world()
    expect((await w.call(w.sid.a1, 'write_document', { path: 'notes/n', text: 'hi' })).failed).toBe(false)
    expect(readFileSync(join(w.a.kb, 'notes', 'n.md'), 'utf8')).toBe('hi')
    await w.call(w.sid.a1, 'create_flow_diagram', { name: 'new one', steps: [{ id: 's', label: 'S' }], links: [] })
    expect(w.projects.store.diagramIds(w.a.v.id)).toHaveLength(2)
  })
})
