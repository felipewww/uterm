/** Diagrams: a flow per project, any step of which can open a diagram of its own (a "zoom"). */

export type DiagramKind = 'flow' | 'er'
/** The id of an element in the catalog (`step`, `ec2`, `database`…). The catalog itself is in the renderer. */
export type NodeKind = string
/** The id of one of the colours an element can wear (`blue`, `red`…). Absent means the element's own default. */
export type NodeColor = string

/** Looks an element can be given beyond its colour; each absent field keeps the colour's own look. Colours are `#rrggbb`. */
export interface NodeStyle { fill?: string | null; stroke?: string | null; width?: number | null; line?: 'none' | 'solid' | 'dashed' | 'dotted' | null; ink?: string | null; text?: string | null; /** 0-100; absent = opaque */ fillOpacity?: number | null; strokeOpacity?: number | null; /** the text of the element */ size?: number | null; bold?: boolean | null; italic?: boolean | null }
/** A column of a table element (the ER side of the diagrams). */
export interface Column { id: string; name: string; type: string; key?: 'pk' | 'fk' | null }
export interface FlowNode { fx?: NodeFx | null; id: string; kind: NodeKind; x: number; y: number; label: string; color?: string | null; columns?: Column[]; style?: NodeStyle; width?: number | null; height?: number | null }
/** How many of each end an arrow stands for, as drawn at that end: `1`, `N`, `0..1`, `0..N`; empty for a plain arrow. */
export const CARDINALITIES = ['1', 'N', '0..1', '0..N'] as const
/** What an element does while the diagram plays: `seconds` long, then `every` seconds of rest (0 = no rest, it keeps going). */
export const FX_TYPES = ['spin', 'bounce', 'pulse', 'shake', 'blink'] as const
export type FxType = (typeof FX_TYPES)[number]
export interface NodeFx { type: FxType; seconds: number; every: number }
/** A dot that travels along an arrow while the diagram plays: one way, back, or both. `seconds` is one trip, `every` the rest after a run. */
export const FLOW_DIRS = ['forward', 'back', 'both'] as const
export type FlowDir = (typeof FLOW_DIRS)[number]
export interface EdgeFlow { dir: FlowDir; seconds: number; every: number; dots: number; color?: string | null }
/** What an arrow has at one end. The usual arrow has `tail: 'none'` and `head: 'arrow'`; only other choices are saved. */
export const EDGE_ENDS = ['none', 'arrow', 'square', 'circle'] as const
export type EdgeEnd = (typeof EDGE_ENDS)[number]
/** The stroke of an arrow: a full line (the default), dashes, or dots. Only the other two are saved. */
export const EDGE_STROKES = ['solid', 'dashed', 'dotted'] as const
export type EdgeStroke = (typeof EDGE_STROKES)[number]
/** How an arrow is drawn (absent = the app's default choice): square corners, rounded corners, one smooth curve, or a straight line. */
export const EDGE_SHAPES = ['step', 'round', 'curve', 'straight'] as const
export type EdgeShape = (typeof EDGE_SHAPES)[number]
export interface FlowEdge { id: string; source: string; target: string; label: string; shape?: EdgeShape | null; tail?: EdgeEnd; head?: EdgeEnd; stroke?: EdgeStroke; flow?: EdgeFlow | null; /** `#rrggbb`; absent = the diagram's line color */ color?: string | null; sourceHandle?: string | null; targetHandle?: string | null; from?: string | null; to?: string | null }
/** `lineColor` is the color of every arrow that has none of its own; absent = the theme's. */
export interface DiagramDoc { nodes: FlowNode[]; edges: FlowEdge[]; lineColor?: string | null }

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

// ---- data models (ER): tables, columns and the relationships between them. Plain structure, no looks, so it can be exported later.
export interface ErColumn {
  id: string
  name: string
  /** The type as written (`uuid`, `varchar(120)`, `numeric(10,2)`…); not checked against any database. */
  type: string
  pk?: boolean
  fk?: boolean
  /** NOT NULL */
  nn?: boolean
  unique?: boolean
  autoIncrement?: boolean
  /** For numbers: no negative values. */
  unsigned?: boolean
  default?: string
  note?: string
}
export interface ErTable { id: string; name: string; x: number; y: number; /** Width in pixels when the table was widened; absent means the default. */ w?: number; /** A lookup table (statuses, types...): drawn with its own header colour, and its rows in `seed` are inserted automatically. */ domain?: boolean; /** The rows of a domain table: one object per row, keyed by column id, values as text. */ seed?: Array<Record<string, string>>; columns: ErColumn[]; note?: string }
/** How many rows of that table one row of the other can be tied to: exactly one, or many. */
export type ErEnd = 'one' | 'many'
/** What the database does to the rows holding a foreign key when the row they point at is deleted or its key changes. Left out means "no action". */
export const REF_ACTIONS = ['no action', 'restrict', 'cascade', 'set null', 'set default'] as const
export type RefAction = (typeof REF_ACTIONS)[number]
export interface ErRelation {
  id: string
  from: { table: string; column?: string | null }
  to: { table: string; column?: string | null }
  /** The end at `from` and the end at `to`: one/many is 1:N, many/one is N:1, many/many is N:M. */
  fromEnd: ErEnd
  toEnd: ErEnd
  /** ON DELETE and ON UPDATE of the foreign key (N:M has none). */
  onDelete?: RefAction
  onUpdate?: RefAction
}
export interface ErDoc { tables: ErTable[]; relations: ErRelation[] }
export const EMPTY_ER: ErDoc = { tables: [], relations: [] }
export type ErKind = '1:1' | '1:N' | 'N:1' | 'N:M'
export const relationKind = (r: Pick<ErRelation, 'fromEnd' | 'toEnd'>): ErKind =>
  r.fromEnd === 'one' ? (r.toEnd === 'one' ? '1:1' : '1:N') : (r.toEnd === 'one' ? 'N:1' : 'N:M')
export const endsOf = (k: ErKind): { fromEnd: ErEnd; toEnd: ErEnd } =>
  k === '1:1' ? { fromEnd: 'one', toEnd: 'one' } : k === '1:N' ? { fromEnd: 'one', toEnd: 'many' } : k === 'N:1' ? { fromEnd: 'many', toEnd: 'one' } : { fromEnd: 'many', toEnd: 'many' }
/** A "many to one" line is the same relationship as a "one to many" one seen from the other table, so it is turned around: the "one" side is always `from`. */
export function normalizeRelation(r: ErRelation): ErRelation {
  if (!(r.fromEnd === 'many' && r.toEnd === 'one')) return r
  const { from, to, ...rest } = r
  return { ...rest, from: to, to: from, fromEnd: 'one', toEnd: 'many' }
}
export const emptyDoc = (kind: DiagramKind): DiagramDoc | ErDoc => (kind === 'er' ? { tables: [], relations: [] } : { nodes: [], edges: [] })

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
