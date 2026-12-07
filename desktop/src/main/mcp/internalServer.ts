import { ImageResult, meetingContext } from './meetingTools'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { buildTools, projectOfSession, visibleTools, type McpToolDeps, type ToolDef } from './tools'

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05']
const MAX_BODY = 1_000_000

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }
const err = (id: Rpc['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
const ok = (id: Rpc['id'], result: unknown) => ({ jsonrpc: '2.0', id: id ?? null, result })

/**
 * uTerm's own MCP server: Streamable HTTP, JSON replies only (no streaming), on 127.0.0.1. Every call carries a token. Each session gets one of its
 * own, so a call is tied to the session that made it; the "app" token (kept in a file only you can read) is for tools that have no session.
 */
export class InternalMcpServer {
  private server: Server | null = null
  private tokens = new Map<string, string | null>() // token -> session id (null: the app token)
  private bySession = new Map<string, string>()
  private tools: ToolDef[]
  readonly appToken = randomBytes(24).toString('hex')
  url: string | null = null

  constructor(private d: McpToolDeps) { this.tools = buildTools(d); this.tokens.set(this.appToken, null) }

  /** The token that belongs to a session (the same one while the app runs). */
  tokenFor(sessionId: string): string {
    let t = this.bySession.get(sessionId)
    if (!t) { t = randomBytes(24).toString('hex'); this.bySession.set(sessionId, t); this.tokens.set(t, sessionId) }
    return t
  }
  forget(sessionId: string): void { const t = this.bySession.get(sessionId); if (t) { this.tokens.delete(t); this.bySession.delete(sessionId) } }

  async start(): Promise<string> {
    if (this.server) return this.url!
    const srv = createServer((req, res) => { void this.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500).end() }) })
    await new Promise<void>((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', () => resolve()) })
    this.server = srv
    this.url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`
    return this.url
  }
  async stop(): Promise<void> {
    const s = this.server; this.server = null; this.url = null
    if (s) await new Promise<void>((r) => { s.close(() => r()); s.closeAllConnections?.() })
  }

  private authorize(req: IncomingMessage): { ok: true; sessionId: string | null } | { ok: false } {
    // a page in a browser must not be able to reach it (DNS rebinding): only the loopback names
    const host = String(req.headers.host ?? '')
    if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host)) return { ok: false }
    const m = /^Bearer ([0-9a-f]{48})$/.exec(String(req.headers.authorization ?? ''))
    if (!m) return { ok: false }
    const given = Buffer.from(m[1]!)
    for (const [t, sid] of this.tokens) { const b = Buffer.from(t); if (b.length === given.length && timingSafeEqual(b, given)) return { ok: true, sessionId: sid } }
    return { ok: false }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (code: number, body?: unknown) => { res.writeHead(code, body === undefined ? {} : { 'content-type': 'application/json' }); res.end(body === undefined ? undefined : JSON.stringify(body)) }
    if (req.url !== '/mcp') return send(404)
    const auth = this.authorize(req)
    if (!auth.ok) return send(401, err(null, -32001, 'Unauthorized'))
    if (req.method === 'DELETE') return send(200) // ending a session: nothing is kept per connection
    if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); res.end(); return }
    let raw = ''
    for await (const chunk of req) { raw += chunk; if (raw.length > MAX_BODY) return send(413) }
    let msg: Rpc | Rpc[]
    try { msg = JSON.parse(raw) } catch { return send(400, err(null, -32700, 'Parse error')) }
    const list = Array.isArray(msg) ? msg : [msg]
    const replies: unknown[] = []
    for (const m of list) { const r = await this.dispatch(m, auth.sessionId); if (r) replies.push(r) }
    if (!replies.length) return send(202) // only notifications
    send(200, Array.isArray(msg) ? replies : replies[0])
  }

  private toolsFor(sessionId: string | null): ToolDef[] {
    const inProject = !!projectOfSession(this.d, sessionId)
    return visibleTools(this.tools, this.d.settings()).filter((t) => !t.project || inProject)
  }

  /** One JSON-RPC message. Exposed for tests. */
  async dispatch(m: Rpc, sessionId: string | null): Promise<unknown | null> {
    const id = m.id
    if (typeof m.method !== 'string') return err(id, -32600, 'Invalid request')
    if (id === undefined) return null // a notification
    switch (m.method) {
      case 'initialize': {
        const wanted = String((m.params as { protocolVersion?: string } | undefined)?.protocolVersion ?? '')
        return ok(id, { protocolVersion: SUPPORTED.includes(wanted) ? wanted : SUPPORTED[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'uterm', version: '1.0.0' },
          instructions: ['uTerm\'s own tools: read your sessions, diagrams and database schemas, and (when the user allows it) create diagrams. Call uterm_about to see where you are.',
            projectOfSession(this.d, sessionId) ? this.d.projects!()!.context(projectOfSession(this.d, sessionId)!) : null, meetingContext(this.d, sessionId)].filter(Boolean).join('\n\n') })
      }
      case 'ping': return ok(id, {})
      case 'tools/list': return ok(id, { tools: this.toolsFor(sessionId).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) })
      case 'tools/call': {
        const p = (m.params ?? {}) as { name?: string; arguments?: unknown }
        const tool = this.toolsFor(sessionId).find((t) => t.name === p.name)
        if (!tool) return err(id, -32602, `Unknown tool: ${String(p.name)}`)
        const parsed = tool.schema.safeParse(p.arguments ?? {})
        if (!parsed.success) return ok(id, { isError: true, content: [{ type: 'text', text: `Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}` }] })
        try {
          const out = await tool.run(parsed.data, { sessionId })
          if (out instanceof ImageResult) return ok(id, { content: [{ type: 'image', data: out.data, mimeType: out.mime }, { type: 'text', text: out.note }] })
          return ok(id, { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] })
        } catch (e) { return ok(id, { isError: true, content: [{ type: 'text', text: (e as Error).message }] }) }
      }
      default: return err(id, -32601, `Method not found: ${m.method}`)
    }
  }
}
