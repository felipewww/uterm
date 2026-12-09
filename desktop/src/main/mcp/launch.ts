import { INTERNAL_NAME } from '@shared/mcp'

/** What one session is launched with: uTerm's own server (with a token that belongs to this session) and the servers of yours that apply to its agent. */
export interface McpLaunch {
  internal: { url: string; token: string } | null
  /** Servers of yours: only an address and its headers. uTerm starts no program for them. */
  servers: Array<{ name: string; url: string; secrets: Record<string, string> }>
  /** More environment for the process: the header values of the servers Kiro reads from its own list (`${VAR}` there, the value here). */
  env?: Record<string, string>
}
export const NO_MCP: McpLaunch = { internal: null, servers: [] }

/** The variable the agent's process (and the bridge for Kiro) finds the session's token in. */
export const TOKEN_ENV = 'ECHO_TERM_MCP_TOKEN'
export const URL_ENV = 'ECHO_TERM_MCP_URL'

/** Environment for the agent's process. */
export function mcpEnv(l: McpLaunch): Record<string, string> {
  return { ...(l.internal ? { [URL_ENV]: l.internal.url, [TOKEN_ENV]: l.internal.token } : {}), ...(l.env ?? {}) }
}

/** Claude Code: one `--mcp-config` with everything. It adds to the servers Claude already knows; nothing is approved on your behalf. */
export function claudeMcpArgs(l: McpLaunch): string[] {
  const mcpServers: Record<string, unknown> = {}
  if (l.internal) mcpServers[INTERNAL_NAME] = { type: 'http', url: l.internal.url, headers: { Authorization: `Bearer ${l.internal.token}` } }
  for (const s of l.servers) mcpServers[s.name] = { type: 'http', url: s.url, ...(Object.keys(s.secrets).length ? { headers: s.secrets } : {}) }
  return Object.keys(mcpServers).length ? ['--mcp-config', JSON.stringify({ mcpServers })] : []
}

/** Copilot: `--additional-mcp-config`, added to the servers it already knows; null when there is none. */
export function copilotMcpConfig(l: McpLaunch): string | null {
  const mcpServers: Record<string, unknown> = {}
  if (l.internal) mcpServers[INTERNAL_NAME] = { type: 'http', url: l.internal.url, headers: { Authorization: `Bearer ${l.internal.token}` }, tools: ['*'] }
  for (const s of l.servers) mcpServers[s.name] = { type: 'http', url: s.url, headers: s.secrets, tools: ['*'] }
  return Object.keys(mcpServers).length ? JSON.stringify({ mcpServers }) : null
}

const str = (v: string): string => JSON.stringify(v) // a JSON string is a valid TOML basic string
const table = (o: Record<string, string>): string => `{ ${Object.entries(o).map(([k, v]) => `${str(k)} = ${str(v)}`).join(', ')} }`

/** Codex: `-c mcp_servers.<name>.<key>=<TOML>` overrides, per process; `~/.codex/config.toml` is not touched. */
export function codexMcpArgs(l: McpLaunch): string[] {
  const out: string[] = []
  const set = (name: string, key: string, value: string) => out.push('-c', `mcp_servers.${name}.${key}=${value}`)
  if (l.internal) { set(INTERNAL_NAME, 'url', str(l.internal.url)); set(INTERNAL_NAME, 'bearer_token_env_var', str(TOKEN_ENV)) }
  for (const s of l.servers) {
    set(s.name, 'url', str(s.url))
    if (Object.keys(s.secrets).length) set(s.name, 'http_headers', table(s.secrets))
  }
  return out
}

/** The environment variable that carries one header of one server to Kiro (Kiro's list holds only `${NAME}`, never the value). */
export const kiroHeaderVar = (server: string, header: string): string => `UTERM_MCP_${server}_${header}`.toUpperCase().replace(/[^A-Z0-9]/g, '_')
