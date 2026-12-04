/** Diagrams: a flow per project, any step of which can open a diagram of its own (a "zoom"). */

export type DiagramKind = 'flow'
export const NODE_KINDS = ['start', 'step', 'decision', 'end', 'note'] as const
export type NodeKind = (typeof NODE_KINDS)[number]

export interface FlowNode { id: string; kind: NodeKind; x: number; y: number; label: string }
export interface FlowEdge { id: string; source: string; target: string; label: string; sourceHandle?: string | null; targetHandle?: string | null }
export interface DiagramDoc { nodes: FlowNode[]; edges: FlowEdge[] }

export interface DiagramMeta {
  id: string
  folderId: string | null
  name: string
  kind: DiagramKind
  /** The diagram this one zooms into, and the step of that diagram it belongs to. Both null for a top-level diagram. */
  parentId: string | null
  parentNodeId: string | null
  createdAt: number
  updatedAt: number
}

export const EMPTY_DOC: DiagramDoc = { nodes: [], edges: [] }

/** The chain from the top-level diagram down to `id`, for the breadcrumb. Stops if the chain is broken or loops. */
export function trail(id: string, all: DiagramMeta[]): DiagramMeta[] {
  const byId = new Map(all.map((d) => [d.id, d]))
  const out: DiagramMeta[] = []
  const seen = new Set<string>()
  for (let cur = byId.get(id); cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    seen.add(cur.id); out.unshift(cur)
  }
  return out
}

/** `id` and every diagram below it. */
export function subtree(id: string, all: DiagramMeta[]): DiagramMeta[] {
  const out: DiagramMeta[] = []
  const seen = new Set<string>()
  const walk = (cur: string) => {
    if (seen.has(cur)) return
    seen.add(cur)
    const d = all.find((x) => x.id === cur)
    if (d) out.push(d)
    for (const c of all) if (c.parentId === cur) walk(c.id)
  }
  walk(id)
  return out
}
