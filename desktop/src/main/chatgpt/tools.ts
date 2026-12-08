import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { isMarkdown } from '@shared/projects'
import { buildTools, EXTERNAL_PREFIX, type McpToolDeps, type ToolDef } from '../mcp/tools'

/**
 * What ChatGPT may do: the tools the agents of a project use, one project at a time, and only for the projects the user ticked.
 * No sessions, histories, databases, meetings or folders of source code. Nothing is deleted.
 */
const SHARED = ['list_documents', 'search_documents', 'read_document', 'write_document', 'list_diagrams', 'get_diagram', 'create_flow_diagram', 'create_data_model',
  'list_tasks', 'get_task', 'create_task', 'update_task', 'add_task_note', 'update_checklist']
const WRITES = new Set(['write_document', 'create_flow_diagram', 'create_data_model', 'create_task', 'update_task', 'add_task_note', 'update_checklist'])

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const hints = (write: boolean) => ({ readOnlyHint: !write, destructiveHint: false, openWorldHint: false })

export interface ExternalDeps {
  tools: McpToolDeps
  allowed: () => string[]
  allow: (projectId: string) => void
  /** Where the previous text of a rewritten document is kept. */
  backupDir: string
}

export function buildExternalTools(d: ExternalDeps): ToolDef[] {
  const service = () => { const p = d.tools.projects?.(); if (!p) throw new Error('Projects are not available.'); return p }
  const mine = () => { const ids = new Set(d.allowed()); return service().list().filter((p) => ids.has(p.id)) }
  /** By id or name, among the ticked ones only: the answer for any other is the same as for one that does not exist. */
  const resolve = (ref: string): string => {
    const hits = mine().filter((p) => p.id === ref || p.name.toLowerCase() === ref.trim().toLowerCase())
    if (hits.length !== 1) throw new Error(hits.length ? `Two projects are called ${ref}: use the id from list_projects.` : `No project ${ref} here. See list_projects.`)
    return hits[0]!.id
  }

  /** Keeps what a document said before it is written over. */
  const backup = (projectId: string, path: string): void => {
    const p = service(); const kb = p.kb(projectId); kb.scan()
    const full = isMarkdown(path) ? path : `${path}.md`
    const doc = p.store.docAt(projectId, full)
    if (!doc || doc.kind !== 'doc') return
    const dir = join(d.backupDir, projectId)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}__${doc.path.replace(/[/\\]/g, '__')}`), kb.read(doc.id).text, { mode: 0o600, flag: 'wx' })
  }

  const projects: ToolDef[] = [
    {
      name: 'list_projects', description: 'The uTerm projects you may work in. Every other tool takes one of them.',
      schema: z.object({}), inputSchema: obj({}), annotations: hints(false),
      run: async () => mine().map((p) => ({ id: p.id, name: p.name, description: p.description }))
    },
    {
      name: 'create_project', description: 'Creates a new uTerm project (its documents live inside uTerm).',
      schema: z.object({ name: z.string().trim().min(1).max(80), description: z.string().max(2000).optional() }),
      inputSchema: obj({ name: { type: 'string' }, description: { type: 'string' } }, ['name']), annotations: hints(true),
      run: async (a: { name: string; description?: string }) => {
        if (mine().some((p) => p.name.toLowerCase() === a.name.toLowerCase())) throw new Error(`There is already a project called ${a.name}.`)
        const v = service().create({ name: a.name, description: a.description })
        d.allow(v.id); service().touched(v.id)
        return { id: v.id, name: v.name }
      }
    }
  ]

  const shared = buildTools(d.tools).filter((t) => SHARED.includes(t.name)).map((t): ToolDef => {
    const inner = t.inputSchema as { properties: Record<string, unknown>; required: string[] }
    return {
      name: t.name,
      description: t.description.replace(/this session's project \(or in no project\)/, 'the project'),
      schema: z.object({ project: z.string().min(1).max(120) }).passthrough(),
      inputSchema: obj({ project: { type: 'string', description: 'A project name or id from list_projects' }, ...inner.properties }, ['project', ...inner.required]),
      annotations: hints(WRITES.has(t.name)),
      run: async ({ project, ...rest }: { project: string } & Record<string, unknown>) => {
        const id = resolve(project)
        const args = t.schema.parse(rest) as Record<string, unknown>
        if (t.name === 'write_document') backup(id, String(args.path))
        const out = await t.run(args, { sessionId: `${EXTERNAL_PREFIX}${id}` })
        // a task may point at a meeting: that is not ChatGPT's business, not even its title
        if (t.name === 'get_task') { const task = out as { related?: Array<{ kind: string }> }; return { ...task, related: task.related?.filter((r) => r.kind !== 'meeting' && r.kind !== 'session') } }
        return out
      }
    }
  })

  return [...projects, ...shared]
}
