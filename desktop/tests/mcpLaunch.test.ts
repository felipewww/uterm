import { describe, expect, it } from 'vitest'
import { claudeMcpArgs, codexMcpArgs, mcpEnv, NO_MCP, type McpLaunch } from '../src/main/mcp/launch'

const l: McpLaunch = {
  internal: { url: 'http://127.0.0.1:5000/mcp', token: 'tok' },
  servers: [
    { name: 'web', url: 'https://x.test/mcp', secrets: { Authorization: 'Bearer "z"' } },
    { name: 'open', url: 'https://y.test/mcp', secrets: {} }
  ]
}

describe('MCP launch arguments', () => {
  it('gives nothing when there is nothing', () => {
    expect(claudeMcpArgs(NO_MCP)).toEqual([]); expect(codexMcpArgs(NO_MCP)).toEqual([]); expect(mcpEnv(NO_MCP)).toEqual({})
  })
  it('Claude: one --mcp-config with uTerm first, then yours', () => {
    const a = claudeMcpArgs(l); expect(a[0]).toBe('--mcp-config')
    const cfg = JSON.parse(a[1]!).mcpServers
    expect(cfg.uterm).toEqual({ type: 'http', url: 'http://127.0.0.1:5000/mcp', headers: { Authorization: 'Bearer tok' } })
    expect(cfg.web).toEqual({ type: 'http', url: 'https://x.test/mcp', headers: { Authorization: 'Bearer "z"' } })
    expect(cfg.open).toEqual({ type: 'http', url: 'https://y.test/mcp' })
    expect(JSON.stringify(cfg)).not.toContain('command') // uTerm starts no program for a server
  })
  it('Codex: per-process overrides as TOML, the token read from the environment', () => {
    const a = codexMcpArgs(l)
    expect(a.filter((x) => x === '-c')).toHaveLength(a.length / 2)
    expect(a).toContain('mcp_servers.uterm.url="http://127.0.0.1:5000/mcp"')
    expect(a).toContain('mcp_servers.uterm.bearer_token_env_var="ECHO_TERM_MCP_TOKEN"')
    expect(a).toContain('mcp_servers.web.url="https://x.test/mcp"')
    expect(a).toContain('mcp_servers.web.http_headers={ "Authorization" = "Bearer \\"z\\"" }')
    expect(a.join(' ')).not.toContain('.command=')
    expect(a.join(' ')).not.toContain('Bearer tok') // the internal token never appears in the arguments
  })
  it('the environment carries the address and the token', () => {
    expect(mcpEnv(l)).toEqual({ ECHO_TERM_MCP_URL: 'http://127.0.0.1:5000/mcp', ECHO_TERM_MCP_TOKEN: 'tok' })
  })
})
