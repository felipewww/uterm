import { z } from 'zod'
import { endsOf, type DiagramDoc, type DiagramMeta, type ErColumn, type ErDoc, type ErRelation, type ErTable, type FlowEdge, type FlowNode } from '@shared/diagrams'
import type { DbConnection, DbSchema } from '@shared/databases'
import { INTERNAL_NAME, INTERNAL_TOOLS, type McpInternal } from '@shared/mcp'
import type { SessionView } from '@shared/types'

/** What the tools of uTerm's own MCP server can reach. Passwords and keys are not among it. */
export interface McpToolDeps {
  settings: () => McpInternal
  sessions: () => SessionView[]
  history: (sessionId: string, limit: number) => Promise<Array<{ type: string; at: number; payload: unknown }>>
  diagrams: () => {
    list(): DiagramMeta[]
    get(id: string): { meta: DiagramMeta; doc: DiagramDoc | ErDoc } | null
    create(i: { kind?: 'flow' | 'er'; name: string; folderId: string | null }): DiagramMeta
    save(id: string, doc: DiagramDoc | ErDoc): void
  } | null
  dbConnections: () => DbConnection[]
  dbSchemas: (id: string) => Promise<DbSchema[]>
  /** The window should reload its list of diagrams. */
  diagramsChanged: () => void
}

export interface ToolDef {
  name: string
  description: string
  schema: z.ZodType
  inputSchema: Record<string, unknown>
  run: (args: any, ctx: { sessionId: string | null }) => Promise<unknown>
}

const MAX_TEXT = 4000
const cut = (t: string, n = MAX_TEXT): string => (t.length > n ? `${t.slice(0, n)}… (cut)` : t)
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })

/** Lays steps out left to right by how far each is from a start, so the first picture is readable. */
export function layoutLayers(ids: string[], links: Array<{ from: string; to: string }>): Map<string, { x: number; y: number }> {
  const layer = new Map<string, number>()
  const incoming = new Map(ids.map((i) => [i, 0]))
  for (const l of links) if (incoming.has(l.to)) incoming.set(l.to, incoming.get(l.to)! + 1)
  let frontier = ids.filter((i) => incoming.get(i) === 0)
  if (!frontier.length && ids.length) frontier = [ids[0]!]
  frontier.forEach((i) => layer.set(i, 0))
  for (let depth = 1; frontier.length && depth <= ids.length; depth++) {
    const next: string[] = []
    for (const f of frontier) for (const l of links) if (l.from === f && !layer.has(l.to) && incoming.has(l.to)) { layer.set(l.to, depth); next.push(l.to) }
    frontier = next
  }
  for (const i of ids) if (!layer.has(i)) layer.set(i, 0)
  const rows = new Map<number, number>()
  const out = new Map<string, { x: number; y: number }>()
  for (const i of ids) { const L = layer.get(i)!; const r = rows.get(L) ?? 0; rows.set(L, r + 1); out.set(i, { x: 60 + L * 260, y: 60 + r * 130 }) }
  return out
}

export function buildFlow(input: { steps: Array<{ id: string; label: string; kind?: string; color?: string }>; links: Array<{ from: string; to: string; label?: string }> }): DiagramDoc {
  const ids = input.steps.map((s) => s.id)
  if (new Set(ids).size !== ids.length) throw new Error('Two steps have the same id.')
  for (const l of input.links) if (!ids.includes(l.from) || !ids.includes(l.to)) throw new Error(`The link ${l.from} -> ${l.to} names a step that does not exist.`)
  const pos = layoutLayers(ids, input.links)
  const nodes: FlowNode[] = input.steps.map((s) => ({ id: s.id, kind: s.kind ?? 'step', label: s.label, x: pos.get(s.id)!.x, y: pos.get(s.id)!.y, ...(s.color ? { color: s.color } : {}) }))
  const edges: FlowEdge[] = input.links.map((l, i) => ({ id: `e${i + 1}`, source: l.from, target: l.to, label: l.label ?? '' }))
  return { nodes, edges }
}

export function buildModel(input: { tables: Array<{ name: string; columns: Array<{ name: string; type: string; pk?: boolean; nn?: boolean; unique?: boolean; fk?: boolean }> }>; relations?: Array<{ from: string; to: string; kind?: '1:1' | '1:N' | 'N:1' | 'N:M' }> }): ErDoc {
  const names = input.tables.map((t) => t.name.toLowerCase())
  if (new Set(names).size !== names.length) throw new Error('Two tables have the same name.')
  const tables: ErTable[] = input.tables.map((t, i): ErTable => ({
    id: `t${i + 1}`, name: t.name, x: 60 + (i % 3) * 340, y: 60 + Math.floor(i / 3) * 300,
    columns: t.columns.map((c, j): ErColumn => ({ id: `t${i + 1}c${j + 1}`, name: c.name, type: c.type, ...(c.pk ? { pk: true, nn: true } : {}), ...(c.nn && !c.pk ? { nn: true } : {}), ...(c.unique ? { unique: true } : {}), ...(c.fk ? { fk: true } : {}) }))
  }))
  /** "orders.user_id" or just "orders" */
  const ref = (s: string): { table: string; column: string | null } => {
    const [tn, cn] = s.split('.')
    const t = tables.find((x) => x.name.toLowerCase() === (tn ?? '').toLowerCase())
    if (!t) throw new Error(`The relation names a table that does not exist: ${s}.`)
    if (!cn) return { table: t.id, column: null }
    const c = t.columns.find((x) => x.name.toLowerCase() === cn.toLowerCase())
    if (!c) throw new Error(`The table ${t.name} has no column ${cn}.`)
    return { table: t.id, column: c.id }
  }
  const relations: ErRelation[] = (input.relations ?? []).map((r, i) => ({ id: `r${i + 1}`, from: ref(r.from), to: ref(r.to), ...endsOf(r.kind ?? '1:N') }))
  return { tables, relations }
}

export function buildTools(d: McpToolDeps): ToolDef[] {
  const all: ToolDef[] = [
    {
      name: 'uterm_about',
      description: 'What uTerm is and which uTerm session you are running in. Call it first when you are unsure where you are.',
      schema: z.object({}), inputSchema: obj({}),
      run: async (_a, ctx) => {
        const s = ctx.sessionId ? d.sessions().find((x) => x.id === ctx.sessionId) : undefined
        return { app: 'uTerm', description: 'A professional desktop workspace for coding agents (Claude Code, Codex, Kiro) with named resumable sessions, an activity feed, diagrams, data models, a PostgreSQL/MySQL client and a Docker panel.',
          session: s ? { id: s.id, title: s.title, agent: s.agentType, workingDirectory: s.workingDirectory } : null, mcpServer: INTERNAL_NAME }
      }
    },
    {
      name: 'list_sessions',
      description: 'The sessions the user has in uTerm (most recently active first).',
      schema: z.object({ limit: z.number().int().min(1).max(100).optional() }), inputSchema: obj({ limit: { type: 'integer', minimum: 1, maximum: 100 } }),
      run: async (a: { limit?: number }) => d.sessions().sort((x, y) => y.lastActivityAt - x.lastActivityAt).slice(0, a.limit ?? 30)
        .map((s) => ({ id: s.id, title: s.title, agent: s.agentType, workingDirectory: s.workingDirectory, running: s.running, lastActivityAt: new Date(s.lastActivityAt).toISOString() }))
    },
    {
      name: 'get_session_history',
      description: 'The recent prompts, replies, questions and errors of a session, oldest first. Without sessionId it is your own session.',
      schema: z.object({ sessionId: z.string().uuid().optional(), limit: z.number().int().min(1).max(100).optional() }),
      inputSchema: obj({ sessionId: { type: 'string', description: 'A session id from list_sessions. Default: this session.' }, limit: { type: 'integer', minimum: 1, maximum: 100 } }),
      run: async (a: { sessionId?: string; limit?: number }, ctx) => {
        const id = a.sessionId ?? ctx.sessionId
        if (!id) throw new Error('Say which session: pass sessionId (see list_sessions).')
        if (!d.sessions().some((s) => s.id === id)) throw new Error('No such session.')
        const events = await d.history(id, a.limit ?? 30)
        return events.map((e) => {
          const p = (e.payload ?? {}) as Record<string, unknown>
          const text = typeof p.prompt === 'string' ? p.prompt : typeof p.text === 'string' ? p.text : typeof p.question === 'string' ? p.question : typeof p.message === 'string' ? p.message : typeof p.summary === 'string' ? p.summary : ''
          return { type: e.type, at: new Date(e.at).toISOString(), text: cut(text) }
        })
      }
    },
    {
      name: 'list_diagrams', description: 'The diagrams and data models, with the zoom (sub-diagram) each belongs to.',
      schema: z.object({}), inputSchema: obj({}),
      run: async () => (d.diagrams()?.list() ?? []).map((m) => ({ id: m.id, name: m.name, kind: m.kind === 'er' ? 'data-model' : 'flow', parentId: m.parentId, parentStepId: m.parentNodeId, updatedAt: new Date(m.updatedAt).toISOString() }))
    },
    {
      name: 'get_diagram', description: 'One diagram: its steps and arrows (flow), or its tables, columns and relations (data model).',
      schema: z.object({ id: z.string().uuid() }), inputSchema: obj({ id: { type: 'string', description: 'A diagram id from list_diagrams.' } }, ['id']),
      run: async (a: { id: string }) => {
        const g = d.diagrams()?.get(a.id)
        if (!g) throw new Error('No such diagram.')
        return { id: g.meta.id, name: g.meta.name, kind: g.meta.kind === 'er' ? 'data-model' : 'flow', ...(g.meta.kind === 'er'
          ? { tables: (g.doc as ErDoc).tables.map((t) => ({ id: t.id, name: t.name, columns: t.columns.map((c) => ({ name: c.name, type: c.type, pk: !!c.pk, notNull: !!c.nn, unique: !!c.unique })) })), relations: (g.doc as ErDoc).relations }
          : { steps: (g.doc as DiagramDoc).nodes.map((n) => ({ id: n.id, kind: n.kind, label: n.label })), links: (g.doc as DiagramDoc).edges.map((e) => ({ from: e.source, to: e.target, label: e.label })) }) }
      }
    },
    {
      name: 'list_database_connections', description: 'The database connections saved in uTerm. Passwords are never shown.',
      schema: z.object({}), inputSchema: obj({}),
      run: async () => d.dbConnections().map((c) => ({ id: c.id, name: c.name, driver: c.driver, host: c.host, port: c.port, database: c.database, user: c.user, readOnly: c.readOnly }))
    },
    {
      name: 'get_database_schema', description: 'The schemas, tables and columns of a saved connection (uTerm connects with the saved password; you never see it).',
      schema: z.object({ connectionId: z.string().uuid() }), inputSchema: obj({ connectionId: { type: 'string', description: 'A connection id from list_database_connections.' } }, ['connectionId']),
      run: async (a: { connectionId: string }) => {
        if (!d.dbConnections().some((c) => c.id === a.connectionId)) throw new Error('No such connection.')
        return d.dbSchemas(a.connectionId)
      }
    },
    {
      name: 'create_flow_diagram',
      description: 'Creates a new flow diagram in uTerm and lays it out. Steps have a short id you choose; links join step ids. kind is one of: terminal (start/end), step, decision, note.',
      schema: z.object({
        name: z.string().min(1).max(120),
        steps: z.array(z.object({ id: z.string().min(1).max(40), label: z.string().min(1).max(160), kind: z.enum(['terminal', 'step', 'decision', 'note']).optional(), color: z.string().max(20).optional() })).min(1).max(60),
        links: z.array(z.object({ from: z.string(), to: z.string(), label: z.string().max(120).optional() })).max(120).default([])
      }),
      inputSchema: obj({
        name: { type: 'string' },
        steps: { type: 'array', items: obj({ id: { type: 'string' }, label: { type: 'string' }, kind: { type: 'string', enum: ['terminal', 'step', 'decision', 'note'] }, color: { type: 'string' } }, ['id', 'label']) },
        links: { type: 'array', items: obj({ from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' } }, ['from', 'to']) }
      }, ['name', 'steps']),
      run: async (a) => {
        const store = d.diagrams(); if (!store) throw new Error('The local database is not available.')
        const doc = buildFlow(a)
        const meta = store.create({ kind: 'flow', name: a.name, folderId: null }); store.save(meta.id, doc); d.diagramsChanged()
        return { id: meta.id, name: meta.name, steps: doc.nodes.length, links: doc.edges.length }
      }
    },
    {
      name: 'create_data_model',
      description: 'Creates a new data model (ER diagram) in uTerm. Relations name "table" or "table.column"; kind is 1:N (default), 1:1, N:1 or N:M.',
      schema: z.object({
        name: z.string().min(1).max(120),
        tables: z.array(z.object({ name: z.string().min(1).max(80), columns: z.array(z.object({ name: z.string().min(1).max(80), type: z.string().min(1).max(60), pk: z.boolean().optional(), nn: z.boolean().optional(), unique: z.boolean().optional(), fk: z.boolean().optional() })).min(1).max(80) })).min(1).max(40),
        relations: z.array(z.object({ from: z.string(), to: z.string(), kind: z.enum(['1:1', '1:N', 'N:1', 'N:M']).optional() })).max(80).default([])
      }),
      inputSchema: obj({
        name: { type: 'string' },
        tables: { type: 'array', items: obj({ name: { type: 'string' }, columns: { type: 'array', items: obj({ name: { type: 'string' }, type: { type: 'string' }, pk: { type: 'boolean' }, nn: { type: 'boolean' }, unique: { type: 'boolean' }, fk: { type: 'boolean' } }, ['name', 'type']) } }, ['name', 'columns']) },
        relations: { type: 'array', items: obj({ from: { type: 'string' }, to: { type: 'string' }, kind: { type: 'string', enum: ['1:1', '1:N', 'N:1', 'N:M'] } }, ['from', 'to']) }
      }, ['name', 'tables']),
      run: async (a) => {
        const store = d.diagrams(); if (!store) throw new Error('The local database is not available.')
        const doc = buildModel(a)
        const meta = store.create({ kind: 'er', name: a.name, folderId: null }); store.save(meta.id, doc); d.diagramsChanged()
        return { id: meta.id, name: meta.name, tables: doc.tables.length, relations: doc.relations.length }
      }
    }
  ]
  return all
}

/** The tools the agents may see now: the switches of the settings decide. */
export function visibleTools(all: ToolDef[], s: McpInternal): ToolDef[] {
  const info = new Map(INTERNAL_TOOLS.map((t) => [t.name, t]))
  return all.filter((t) => info.has(t.name) && !s.disabledTools.includes(t.name) && (s.allowWrite || !info.get(t.name)!.write))
}
