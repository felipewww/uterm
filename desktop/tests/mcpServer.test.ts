import { request as httpRequest } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { InternalMcpServer } from '../src/main/mcp/internalServer'
import { buildFlow, buildModel, layoutLayers, type McpToolDeps } from '../src/main/mcp/tools'
import { DEFAULT_MCP_INTERNAL, INTERNAL_TOOLS, type McpInternal } from '../src/shared/mcp'
import type { DiagramDoc, DiagramMeta, ErDoc } from '../src/shared/diagrams'

const SID = '11111111-1111-4111-8111-111111111111'
let settings: McpInternal = { ...DEFAULT_MCP_INTERNAL }
const saved = new Map<string, { meta: DiagramMeta; doc: DiagramDoc | ErDoc }>()
let changed = 0
const deps: McpToolDeps = {
  settings: () => settings,
  sessions: () => [{ id: SID, title: 'Work', agentType: 'claude', workingDirectory: '/w', running: true, lastActivityAt: 1 } as never],
  history: async () => [{ type: 'USER_PROMPT_SUBMITTED', at: 1000, payload: { prompt: 'hello' } }],
  diagrams: () => ({
    list: () => [...saved.values()].map((x) => x.meta),
    get: (id) => saved.get(id) ?? null,
    create: (i) => { const meta = { id: crypto.randomUUID(), name: i.name, kind: i.kind ?? 'flow', folderId: null, parentId: null, parentNodeId: null, createdAt: 1, updatedAt: 1 } as DiagramMeta; saved.set(meta.id, { meta, doc: { nodes: [], edges: [] } }); return meta },
    save: (id, doc) => { saved.get(id)!.doc = doc }
  }),
  dbConnections: () => [{ id: '22222222-2222-4222-8222-222222222222', name: 'Local', driver: 'postgres', host: 'h', port: 1, database: 'd', user: 'u', ssl: false, readOnly: false, hasPassword: true, createdAt: 1 }],
  dbSchemas: async () => [],
  diagramsChanged: () => { changed++ }
}

describe('uTerm MCP server (over HTTP)', () => {
  const srv = new InternalMcpServer(deps)
  let url = ''
  beforeAll(async () => { url = await srv.start() })
  afterAll(async () => { await srv.stop() })
  const call = async (body: unknown, token: string | null = srv.tokenFor(SID), headers: Record<string, string> = {}) =>
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body) })
  const rpc = async (method: string, params?: unknown) => (await (await call({ jsonrpc: '2.0', id: 1, method, params })).json()) as { result?: any; error?: any }

  it('listens on loopback only, and refuses a call without a valid token', async () => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    expect((await call({ jsonrpc: '2.0', id: 1, method: 'ping' }, null)).status).toBe(401)
    expect((await call({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'f'.repeat(48))).status).toBe(401)
    expect((await call({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'nope')).status).toBe(401)
  })
  it('refuses a page that reaches it by another name (DNS rebinding)', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const r = httpRequest(url, { method: 'POST', headers: { host: 'evil.test', authorization: `Bearer ${srv.tokenFor(SID)}`, 'content-type': 'application/json' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      r.on('error', reject); r.end('{}')
    })
    expect(status).toBe(401)
  })
  it('answers initialize with the version asked for, and ignores notifications', async () => {
    expect((await rpc('initialize', { protocolVersion: '2025-03-26' })).result.protocolVersion).toBe('2025-03-26')
    expect((await call({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202)
  })
  it('lists the read tools only until writing is allowed', async () => {
    const names = (await rpc('tools/list')).result.tools.map((t: { name: string }) => t.name)
    expect(names).toContain('list_sessions'); expect(names).not.toContain('create_flow_diagram')
    settings = { ...settings, allowWrite: true }
    expect((await rpc('tools/list')).result.tools.map((t: { name: string }) => t.name)).toContain('create_flow_diagram')
    settings = { ...settings, disabledTools: ['list_sessions'] }
    expect((await rpc('tools/list')).result.tools.map((t: { name: string }) => t.name)).not.toContain('list_sessions')
    settings = { ...DEFAULT_MCP_INTERNAL }
  })
  it('knows which session is calling', async () => {
    const r = await rpc('tools/call', { name: 'uterm_about', arguments: {} })
    expect(JSON.parse(r.result.content[0].text).session).toMatchObject({ id: SID, title: 'Work', agent: 'claude' })
    const h = await rpc('tools/call', { name: 'get_session_history', arguments: {} })
    expect(JSON.parse(h.result.content[0].text)[0]).toMatchObject({ type: 'USER_PROMPT_SUBMITTED', text: 'hello' })
  })
  it('never shows a password', async () => {
    const r = await rpc('tools/call', { name: 'list_database_connections', arguments: {} })
    expect(r.result.content[0].text).toContain('Local'); expect(r.result.content[0].text.toLowerCase()).not.toContain('password')
  })
  it('refuses a tool that is off, and bad arguments, with a reason', async () => {
    expect((await rpc('tools/call', { name: 'create_flow_diagram', arguments: { name: 'x', steps: [{ id: 'a', label: 'A' }] } })).error.message).toMatch(/Unknown tool/)
    expect((await rpc('tools/call', { name: 'get_diagram', arguments: { id: 'not-a-uuid' } })).result.isError).toBe(true)
  })
  it('creates a diagram when allowed, and tells the window', async () => {
    settings = { ...settings, allowWrite: true }
    const r = await rpc('tools/call', { name: 'create_flow_diagram', arguments: { name: 'Login', steps: [{ id: 's', label: 'Start', kind: 'terminal' }, { id: 'a', label: 'Check' }], links: [{ from: 's', to: 'a', label: 'go' }] } })
    expect(JSON.parse(r.result.content[0].text)).toMatchObject({ name: 'Login', steps: 2, links: 1 })
    expect(changed).toBe(1)
    const m = await rpc('tools/call', { name: 'create_data_model', arguments: { name: 'Shop', tables: [{ name: 'users', columns: [{ name: 'id', type: 'uuid', pk: true }] }, { name: 'orders', columns: [{ name: 'id', type: 'uuid', pk: true }, { name: 'user_id', type: 'uuid', fk: true }] }], relations: [{ from: 'users.id', to: 'orders.user_id' }] } })
    expect(JSON.parse(m.result.content[0].text)).toMatchObject({ tables: 2, relations: 1 })
    settings = { ...DEFAULT_MCP_INTERNAL }
  })
  it('a session that is forgotten loses its token', async () => {
    const t = srv.tokenFor('33333333-3333-4333-8333-333333333333'); srv.forget('33333333-3333-4333-8333-333333333333')
    expect((await call({ jsonrpc: '2.0', id: 1, method: 'ping' }, t)).status).toBe(401)
  })
})

describe('building diagrams', () => {
  it('lays steps out by layers', () => {
    const p = layoutLayers(['a', 'b', 'c'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }])
    expect(p.get('a')!.x).toBeLessThan(p.get('b')!.x); expect(p.get('b')!.x).toBeLessThan(p.get('c')!.x)
  })
  it('does not loop on a cycle', () => { expect(layoutLayers(['a', 'b'], [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }]).size).toBe(2) })
  it('rejects links to steps that are not there, and duplicate ids', () => {
    expect(() => buildFlow({ steps: [{ id: 'a', label: 'A' }], links: [{ from: 'a', to: 'zz' }] })).toThrow(/does not exist/)
    expect(() => buildFlow({ steps: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }], links: [] })).toThrow(/same id/)
  })
  it('turns table.column into ids, and many-to-one around', () => {
    const doc = buildModel({ tables: [{ name: 'users', columns: [{ name: 'id', type: 'uuid', pk: true }] }, { name: 'orders', columns: [{ name: 'user_id', type: 'uuid' }] }], relations: [{ from: 'users.id', to: 'orders.user_id', kind: '1:N' }] })
    expect(doc.relations[0]).toMatchObject({ from: { table: 't1', column: 't1c1' }, to: { table: 't2', column: 't2c1' }, fromEnd: 'one', toEnd: 'many' })
    expect(() => buildModel({ tables: [{ name: 'a', columns: [{ name: 'x', type: 't' }] }], relations: [{ from: 'a.nope', to: 'a' }] })).toThrow(/no column/)
  })
  it('has a tool for every entry of the catalog', async () => {
    const srv = new InternalMcpServer({ ...deps, settings: () => ({ enabled: true, allowWrite: true, disabledTools: [] }) })
    const r = (await srv.dispatch({ id: 1, method: 'tools/list' }, null)) as { result: { tools: Array<{ name: string }> } }
    // the project tools only show to a session of a project (tests/projects.test.ts)
    expect(r.result.tools.map((t) => t.name).sort()).toEqual(INTERNAL_TOOLS.filter((t) => !t.description.startsWith('Project sessions only')).map((t) => t.name).sort())
  })
})
