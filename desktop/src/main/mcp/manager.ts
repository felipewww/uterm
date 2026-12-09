import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_MCP_INTERNAL, INTERNAL_NAME, MCP_NAME, type McpAgent, type McpInternal, type McpServer, type McpServerInput, type McpState } from '@shared/mcp'
import type { AgentType } from '@shared/types'
import type { SqliteMcpStore } from '../db/sqliteStore'
import type { SecretStore } from '../secrets'
import { BRIDGE_SCRIPT } from './bridge'
import { InternalMcpServer } from './internalServer'
import type { McpToolDeps } from './tools'
import { kiroHeaderVar, NO_MCP, type McpLaunch } from './launch'

const secretName = (id: string) => `mcp:${id}` as const

/** Joins the saved servers, uTerm's own server and the secrets, and says what each session is launched with. */
export class McpManager {
  private server: InternalMcpServer
  private kiro: McpState['kiro'] = 'unavailable'
  private kiroSkipped: string[] = []

  constructor(private o: { store: SqliteMcpStore | null; secrets: SecretStore; tools: McpToolDeps; dataDir: string; kiroDir: string; nodePath: string }) {
    this.server = new InternalMcpServer(o.tools)
  }

  private internal(): McpInternal { return this.o.store?.internal() ?? { ...DEFAULT_MCP_INTERNAL } }
  private secretsOf(id: string): Record<string, string> {
    try { const v = JSON.parse(this.o.secrets.get(secretName(id)) ?? '{}'); return v && typeof v === 'object' ? v as Record<string, string> : {} } catch { return {} }
  }

  /** Starts uTerm's server when it is on, and keeps Kiro's list in step. */
  async init(): Promise<void> {
    for (const id of this.o.store?.removeCommands() ?? []) this.o.secrets.remove(secretName(id)) // servers that were a command: gone
    await this.apply()
  }
  async close(): Promise<void> { await this.server.stop() }

  private async apply(): Promise<void> {
    const on = this.internal().enabled
    if (on) { await this.server.start(); this.writeFiles() } else await this.server.stop()
    this.syncKiro(on)
  }

  /** The two files the Kiro bridge falls back to, and the bridge itself. Only the owner can read them. */
  private writeFiles(): void {
    const dir = join(this.o.dataDir, 'mcp')
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(join(dir, 'uterm-bridge.cjs'), BRIDGE_SCRIPT, { mode: 0o600 })
      writeFileSync(join(dir, 'url'), this.server.url ?? '', { mode: 0o600 })
      writeFileSync(join(dir, 'app-token'), this.server.appToken, { mode: 0o600 })
      for (const f of ['uterm-bridge.cjs', 'url', 'app-token']) chmodSync(join(dir, f), 0o600)
    } catch { /* without these files only the Kiro fallback is lost */ }
  }

  /** Kiro reads its own list of servers, so uTerm's goes there (only the `uterm` entry is ever touched). */
  private syncKiro(on: boolean): void {
    const file = join(this.o.kiroDir, 'mcp.json')
    const ownedFile = join(this.o.dataDir, 'mcp', 'kiro-owned.json') // the names uTerm put in Kiro's list: only those are ever changed or removed
    let owned: string[] = []
    try { const v = JSON.parse(readFileSync(ownedFile, 'utf8')); if (Array.isArray(v)) owned = v.filter((x) => typeof x === 'string') } catch { /* none yet */ }
    const mine = (this.o.store?.list() ?? []).filter((x) => x.enabled && x.agents.includes('kiro'))
    this.kiroSkipped = []
    if (!existsSync(this.o.kiroDir) && !on) { this.kiro = 'unavailable'; return }
    try {
      let cfg: { mcpServers?: Record<string, unknown> } & Record<string, unknown> = {}
      if (existsSync(file)) cfg = JSON.parse(readFileSync(file, 'utf8')) as typeof cfg
      const servers = { ...(cfg.mcpServers ?? {}) }
      if (on) servers[INTERNAL_NAME] = { command: this.o.nodePath, args: [join(this.o.dataDir, 'mcp', 'uterm-bridge.cjs')], env: { ELECTRON_RUN_AS_NODE: '1' } }
      else delete servers[INTERNAL_NAME]
      // servers of yours for Kiro: an address, and headers that are only `${VAR}` (the values travel in the environment of the Kiro process)
      for (const name of owned) if (name !== INTERNAL_NAME) delete servers[name]
      const nowOwned: string[] = []
      for (const sv of mine) {
        if (sv.name in servers) { this.kiroSkipped.push(sv.name); continue } // an entry that is not uTerm's: left alone
        const headers = Object.fromEntries(Object.keys(this.secretsOf(sv.id)).map((h) => [h, `\${${kiroHeaderVar(sv.name, h)}}`]))
        servers[sv.name] = { url: sv.url, ...(Object.keys(headers).length ? { headers } : {}) }
        nowOwned.push(sv.name)
      }
      const changed = JSON.stringify(servers) !== JSON.stringify(cfg.mcpServers ?? {})
      if (changed || on) {
        mkdirSync(this.o.kiroDir, { recursive: true })
        const tmp = `${file}.uterm-tmp`
        writeFileSync(tmp, JSON.stringify({ ...cfg, mcpServers: servers }, null, 2) + '\n'); renameSync(tmp, file)
      }
      try { mkdirSync(join(this.o.dataDir, 'mcp'), { recursive: true, mode: 0o700 }); writeFileSync(ownedFile, JSON.stringify(nowOwned), { mode: 0o600 }) } catch { /* the next sync will redo it */ }
      this.kiro = on ? 'registered' : 'absent'
    } catch { this.kiro = 'unavailable' } // a file that is not JSON is left alone, not overwritten
  }

  state(): McpState {
    return { internal: this.internal(), servers: this.o.store?.list() ?? [], url: this.server.url, kiro: this.kiro, kiroSkipped: this.kiroSkipped }
  }

  async saveInternal(v: McpInternal): Promise<void> {
    if (!this.o.store) throw new Error('The local database is not available.')
    this.o.store.saveInternal(v); await this.apply()
  }

  async save(i: McpServerInput): Promise<string> {
    const st = this.o.store; if (!st) throw new Error('The local database is not available.')
    if (!MCP_NAME.test(i.name) || i.name.toLowerCase() === INTERNAL_NAME) throw new Error('Pick another name.')
    if (st.list().some((s) => s.id !== i.id && s.name.toLowerCase() === i.name.toLowerCase())) throw new Error(`There is already a server called ${i.name}.`)
    const secrets = i.secrets ?? (i.id ? this.secretsOf(i.id) : {})
    const row: Omit<McpServer, 'id'> = { name: i.name, enabled: i.enabled, transport: 'http', url: i.url.trim(), agents: i.agents, secretCount: Object.keys(secrets).length }
    let id = i.id
    if (id) { if (!st.get(id)) throw new Error('That server no longer exists.'); st.update(id, row) } else id = st.create(row)
    if (i.secrets) { if (Object.keys(i.secrets).length) await this.o.secrets.set(secretName(id), JSON.stringify(i.secrets)); else this.o.secrets.remove(secretName(id)) }
    this.syncKiro(this.internal().enabled)
    return id
  }
  setEnabled(id: string, enabled: boolean): void { this.o.store?.setEnabled(id, enabled); this.syncKiro(this.internal().enabled) }
  remove(id: string): void { this.o.store?.remove(id); this.o.secrets.remove(secretName(id)); this.syncKiro(this.internal().enabled) }

  /** What a session is launched with. Plain terminals get nothing. */
  launchFor(sessionId: string, agent: AgentType): McpLaunch {
    if (agent !== 'claude' && agent !== 'codex' && agent !== 'kiro' && agent !== 'copilot') return NO_MCP
    const a = agent as McpAgent
    const url = this.server.url
    const internal = this.internal().enabled && url ? { url, token: this.server.tokenFor(sessionId) } : null
    // Kiro reads its servers from its own list (see syncKiro); what it needs from the process is the token and the header values
    if (a === 'kiro') {
      const env: Record<string, string> = {}
      for (const s of (this.o.store?.list() ?? []).filter((x) => x.enabled && x.agents.includes('kiro') && !this.kiroSkipped.includes(x.name))) for (const [h, v] of Object.entries(this.secretsOf(s.id))) env[kiroHeaderVar(s.name, h)] = v
      return { internal, servers: [], env }
    }
    const servers = (this.o.store?.list() ?? []).filter((s) => s.enabled && s.agents.includes(a)).map((s) => ({ name: s.name, url: s.url, secrets: this.secretsOf(s.id) }))
    return { internal, servers }
  }
  forget(sessionId: string): void { this.server.forget(sessionId) }
}
