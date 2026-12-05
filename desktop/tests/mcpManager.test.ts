import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalDb, SqliteMcpStore } from '../src/main/db/sqliteStore'
import { McpManager } from '../src/main/mcp/manager'
import { schemas } from '../src/shared/ipc'
import { SecretStore } from '../src/main/secrets'
import type { McpServerInput } from '../src/shared/mcp'

const tools = { settings: () => ({ enabled: true, allowWrite: false, disabledTools: [] }), sessions: () => [], history: async () => [], diagrams: () => null, dbConnections: () => [], dbSchemas: async () => [], diagramsChanged: () => undefined }
const input = (o: Partial<McpServerInput> = {}): McpServerInput => ({ name: 'files', enabled: true, transport: 'http', url: 'https://x.test/mcp', agents: ['claude', 'codex'], ...o })
const SID = '11111111-1111-4111-8111-111111111111'
const open: McpManager[] = []
afterEach(async () => { for (const m of open.splice(0)) await m.close() })

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-'))
  const secrets = new SecretStore(join(dir, 'secrets.json'), { available: () => false } as never)
  const kiroDir = join(dir, 'kiro')
  const m = new McpManager({ store: new SqliteMcpStore(new LocalDb(':memory:')), secrets, tools, dataDir: dir, kiroDir, nodePath: '/usr/bin/node' })
  open.push(m); await m.init()
  return { m, dir, kiroDir, secrets }
}

describe('MCP manager', () => {
  it('starts uTerm\'s server on loopback and gives every agent its own token', async () => {
    const { m } = await make()
    const a = m.launchFor(SID, 'claude').internal!, b = m.launchFor('22222222-2222-4222-8222-222222222222', 'codex').internal!
    expect(a.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/); expect(a.token).not.toBe(b.token)
    expect(m.launchFor(SID, 'shell').internal).toBeNull()
  })
  it('gives a server only to the agents it was made for, and enabled ones only', async () => {
    const { m } = await make()
    const id = await m.save(input({ agents: ['codex'] }))
    expect(m.launchFor(SID, 'claude').servers).toEqual([]); expect(m.launchFor(SID, 'codex').servers.map((s) => s.name)).toEqual(['files'])
    m.setEnabled(id, false); expect(m.launchFor(SID, 'codex').servers).toEqual([])
    expect(m.launchFor(SID, 'kiro').servers).toEqual([]) // Kiro keeps its own list
  })
  it('keeps secrets out of what the window sees, and keeps them when you edit without retyping', async () => {
    const { m } = await make()
    const id = await m.save(input({ secrets: { Authorization: 'Bearer sk-secret' } }))
    expect(JSON.stringify(m.state())).not.toContain('sk-secret'); expect(m.state().servers[0]!.secretCount).toBe(1)
    await m.save(input({ id, url: 'https://x.test/other' }))
    expect(m.launchFor(SID, 'claude').servers[0]?.secrets ?? m.launchFor(SID, 'codex').servers[0]!.secrets).toEqual({ Authorization: 'Bearer sk-secret' })
    await m.save(input({ id, secrets: {} })); expect(m.state().servers[0]!.secretCount).toBe(0)
    m.remove(id); expect(m.state().servers).toEqual([])
  })
  it('refuses the name uterm, a bad name and a duplicate', async () => {
    const { m } = await make()
    await expect(m.save(input({ name: 'UTerm' }))).rejects.toThrow(); await expect(m.save(input({ name: 'a b' }))).rejects.toThrow()
    await m.save(input()); await expect(m.save(input({ name: 'FILES' }))).rejects.toThrow(/already/)
  })
  it('turning uTerm\'s server off stops it and takes it out of Kiro\'s list', async () => {
    const { m, kiroDir } = await make()
    const file = join(kiroDir, 'mcp.json')
    expect(JSON.parse(readFileSync(file, 'utf8')).mcpServers.uterm).toMatchObject({ command: '/usr/bin/node', env: { ELECTRON_RUN_AS_NODE: '1' } })
    await m.saveInternal({ enabled: false, allowWrite: false, disabledTools: [] })
    expect(JSON.parse(readFileSync(file, 'utf8')).mcpServers.uterm).toBeUndefined(); expect(m.launchFor(SID, 'claude').internal).toBeNull(); expect(m.state().url).toBeNull()
  })
  it('only touches its own entry in Kiro\'s file, and leaves a file that is not JSON alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-')); const kiroDir = join(dir, 'kiro'); const file = join(kiroDir, 'mcp.json')
    const mk = () => new McpManager({ store: new SqliteMcpStore(new LocalDb(':memory:')), secrets: new SecretStore(join(dir, 's.json'), { available: () => false } as never), tools, dataDir: dir, kiroDir, nodePath: 'node' })
    mkdirSync(kiroDir, { recursive: true })
    writeFileSync(file, JSON.stringify({ mcpServers: { mine: { command: 'x' } }, other: 1 }))
    const a = mk(); open.push(a); await a.init()
    const cfg = JSON.parse(readFileSync(file, 'utf8')); expect(cfg.mcpServers.mine).toEqual({ command: 'x' }); expect(cfg.other).toBe(1); expect(cfg.mcpServers.uterm).toBeTruthy()
    writeFileSync(file, '{ not json'); const b = mk(); open.push(b); await b.init()
    expect(readFileSync(file, 'utf8')).toBe('{ not json'); expect(b.state().kiro).toBe('unavailable')
  })
  it('writes the bridge and its two files readable only by you', async () => {
    const { dir } = await make()
    for (const f of ['uterm-bridge.cjs', 'url', 'app-token']) { expect(existsSync(join(dir, 'mcp', f))).toBe(true); expect(statSync(join(dir, 'mcp', f)).mode & 0o077).toBe(0) }
  })
})

describe('the Kiro bridge', () => {
  const run = async (env: Record<string, string>, dir: string, lines: unknown[]): Promise<any[]> => {
    const { spawn } = await import('node:child_process')
    return new Promise((resolve) => {
      const p = spawn(process.execPath, [join(dir, 'mcp', 'uterm-bridge.cjs')], { env: { PATH: process.env.PATH ?? '', ...env }, stdio: ['pipe', 'pipe', 'ignore'] })
      let out = ''; p.stdout.on('data', (d) => { out += d })
      p.on('close', () => resolve(out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))))
      for (const l of lines) p.stdin.write(JSON.stringify(l) + '\n')
      p.stdin.end()
    })
  }
  const msgs = [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]
  it('carries a session\'s calls to uTerm with the token from the environment', async () => {
    const { m, dir } = await make(); const l = m.launchFor(SID, 'kiro').internal!
    const r = await run({ ECHO_TERM_MCP_URL: l.url, ECHO_TERM_MCP_TOKEN: l.token }, dir, msgs)
    expect(r).toHaveLength(2); expect(r[0].result.serverInfo.name).toBe('uterm'); expect(r[1].result.tools.map((t: { name: string }) => t.name)).toContain('uterm_about')
  })
  it('falls back to the files when Kiro passes no environment', async () => {
    const { dir } = await make()
    const r = await run({}, dir, msgs)
    expect(r[1].result.tools.length).toBeGreaterThan(0)
  })
  it('is still a valid, empty server when uTerm is not running', async () => {
    const { dir } = await make()
    const r = await run({ ECHO_TERM_MCP_URL: 'http://127.0.0.1:9/mcp', ECHO_TERM_MCP_TOKEN: 'a'.repeat(48) }, dir, msgs)
    expect(r[0].result.capabilities).toBeTruthy(); expect(r[1].result.tools).toEqual([])
  })
})

describe('only servers with an address', () => {
  it('refuses a command at the door', () => {
    const base = { enabled: true, agents: ['claude'], url: 'https://x.test/mcp' }
    expect(schemas.mcpServer.safeParse({ ...base, name: 'a', transport: 'http' }).success).toBe(true)
    expect(schemas.mcpServer.safeParse({ ...base, name: 'a', transport: 'stdio', command: 'rm', args: [] }).success).toBe(false)
    expect(schemas.mcpServer.safeParse({ ...base, name: 'a', transport: 'http', url: 'file:///etc/passwd' }).success).toBe(false)
    expect(schemas.mcpServer.safeParse({ ...base, name: 'uterm', transport: 'http' }).success).toBe(false)
  })
  it('drops servers saved by the first version, which could be a command, with their secrets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-')); const db = new LocalDb(':memory:'); const store = new SqliteMcpStore(db)
    const secrets = new SecretStore(join(dir, 's.json'), { available: () => false } as never)
    const oldId = store.create({ name: 'old', enabled: true, transport: 'http', url: 'https://a.test', agents: ['claude'], secretCount: 1 })
    db.run("UPDATE mcp_servers SET transport = 'stdio', command = 'npx' WHERE id = ?", oldId)
    await secrets.set(`mcp:${oldId}`, '{"K":"v"}')
    expect(store.list()).toEqual([]) // never shown, never launched
    const m = new McpManager({ store, secrets, tools, dataDir: dir, kiroDir: join(dir, 'k'), nodePath: 'node' }); open.push(m); await m.init()
    expect(secrets.has(`mcp:${oldId}`)).toBe(false); expect(db.one('SELECT id FROM mcp_servers WHERE id = ?', oldId)).toBeFalsy()
  })
})

describe('your servers for Kiro', () => {
  const mk = (dir: string, kiroDir: string) => { const m = new McpManager({ store: new SqliteMcpStore(new LocalDb(':memory:')), secrets: new SecretStore(join(dir, 's.json'), { available: () => false } as never), tools, dataDir: dir, kiroDir, nodePath: 'node' }); open.push(m); return m }
  it('puts the address in Kiro\'s list, the header values only in the environment of the process', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-')); const kiroDir = join(dir, 'kiro'); const m = mk(dir, kiroDir); await m.init()
    await m.save(input({ name: 'web', agents: ['kiro'], secrets: { Authorization: 'Bearer sk-secret' } }))
    const file = readFileSync(join(kiroDir, 'mcp.json'), 'utf8')
    const cfg = JSON.parse(file)
    expect(cfg.mcpServers.web).toEqual({ url: 'https://x.test/mcp', headers: { Authorization: '${UTERM_MCP_WEB_AUTHORIZATION}' } })
    expect(file).not.toContain('sk-secret') // never written in Kiro's file
    expect(m.launchFor(SID, 'kiro').env).toEqual({ UTERM_MCP_WEB_AUTHORIZATION: 'Bearer sk-secret' })
    expect(m.launchFor(SID, 'claude').servers).toEqual([]) // it was not given to Claude
  })
  it('takes it out again when it is switched off or removed, and touches nothing else', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-')); const kiroDir = join(dir, 'kiro'); mkdirSync(kiroDir, { recursive: true })
    writeFileSync(join(kiroDir, 'mcp.json'), JSON.stringify({ mcpServers: { mine: { command: 'x' } } }))
    const m = mk(dir, kiroDir); await m.init()
    const id = await m.save(input({ name: 'web', agents: ['kiro'] }))
    expect(Object.keys(JSON.parse(readFileSync(join(kiroDir, 'mcp.json'), 'utf8')).mcpServers).sort()).toEqual(['mine', 'uterm', 'web'])
    m.setEnabled(id, false)
    expect(Object.keys(JSON.parse(readFileSync(join(kiroDir, 'mcp.json'), 'utf8')).mcpServers).sort()).toEqual(['mine', 'uterm'])
    m.setEnabled(id, true); m.remove(id)
    expect(JSON.parse(readFileSync(join(kiroDir, 'mcp.json'), 'utf8')).mcpServers.mine).toEqual({ command: 'x' })
    expect(JSON.parse(readFileSync(join(kiroDir, 'mcp.json'), 'utf8')).mcpServers.web).toBeUndefined()
  })
  it('does not overwrite an entry of Kiro\'s that has the same name, and says so', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-')); const kiroDir = join(dir, 'kiro'); mkdirSync(kiroDir, { recursive: true })
    writeFileSync(join(kiroDir, 'mcp.json'), JSON.stringify({ mcpServers: { web: { url: 'https://theirs.test' } } }))
    const m = mk(dir, kiroDir); await m.init(); await m.save(input({ name: 'web', agents: ['kiro'], secrets: { A: 'b' } }))
    expect(JSON.parse(readFileSync(join(kiroDir, 'mcp.json'), 'utf8')).mcpServers.web).toEqual({ url: 'https://theirs.test' })
    expect(m.state().kiroSkipped).toEqual(['web']); expect(m.launchFor(SID, 'kiro').env).toEqual({})
  })
})
