/** Diagrams: a flow per project, any step of which can open a diagram of its own (a "zoom"). */

export type DiagramKind = 'flow'
/** The id of an element in the catalog (`step`, `ec2`, `database`…). The catalog itself is in the renderer. */
export type NodeKind = string
/** The id of one of the colours an element can wear (`blue`, `red`…). Absent means the element's own default. */
export type NodeColor = string

/** Looks an element can be given beyond its colour; each absent field keeps the colour's own look. Colours are `#rrggbb`. */
export interface NodeStyle { fill?: string | null; stroke?: string | null; width?: number | null; line?: 'none' | 'solid' | 'dashed' | 'dotted' | null; ink?: string | null; text?: string | null }
/** A column of a table element (the ER side of the diagrams). */
export interface Column { id: string; name: string; type: string; key?: 'pk' | 'fk' | null }
export interface FlowNode { id: string; kind: NodeKind; x: number; y: number; label: string; color?: string | null; columns?: Column[]; style?: NodeStyle; width?: number | null; height?: number | null }
/** How many of each end an arrow stands for, as drawn at that end: `1`, `N`, `0..1`, `0..N`; empty for a plain arrow. */
export const CARDINALITIES = ['1', 'N', '0..1', '0..N'] as const
export interface FlowEdge { id: string; source: string; target: string; label: string; sourceHandle?: string | null; targetHandle?: string | null; from?: string | null; to?: string | null }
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

/** Diagrams saved before the palette had `start` and `end`; both are now the one `terminal` element, told apart by colour. */
export function migrateNode(n: FlowNode): FlowNode {
  if (n.kind === 'start') return { ...n, kind: 'terminal', color: n.color ?? 'green' }
  if (n.kind === 'end') return { ...n, kind: 'terminal', color: n.color ?? 'gray' }
  return n
}

/** Copies of the chosen elements, with new ids and moved by (dx, dy), and of the arrows that join two of them. */
export function cloneSelection(doc: DiagramDoc, ids: ReadonlySet<string>, newId: (prefix: 'n' | 'e') => string, dx: number, dy: number): DiagramDoc {
  const map = new Map<string, string>()
  const nodes = doc.nodes.filter((n) => ids.has(n.id)).map((n) => {
    const id = newId('n'); map.set(n.id, id)
    return { ...(JSON.parse(JSON.stringify(n)) as FlowNode), id, x: n.x + dx, y: n.y + dy }
  })
  const edges = doc.edges.filter((e) => map.has(e.source) && map.has(e.target)).map((e) => ({ ...e, id: newId('e'), source: map.get(e.source)!, target: map.get(e.target)! }))
  return { nodes, edges }
}

/** Something in your own library: a ready-made element (an icon, a name, colours) or an SVG icon you imported. */
export type LibraryEntry =
  | { id: string; type: 'element'; name: string; data: { icon: string; color: string; style?: NodeStyle } }
  | { id: string; type: 'icon'; name: string; data: { svg: string } }
