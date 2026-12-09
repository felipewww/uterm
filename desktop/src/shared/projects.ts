import { z } from 'zod'

/** A project: an engineering workspace with a folder of Markdown knowledge. The part below travels between computers. */
export interface Project { id: string; name: string; description: string; /** initials, or `icon:<name>`, for its mark; empty = first letter of the name */ badge: string; /** `#rrggbb`; empty = the colour of the module */ color: string; createdAt: number; updatedAt: number }
/** What belongs to this computer only: where things are on its disk, and its choices. */
export interface ProjectLocal { dir: string | null; /** agents of the project may read the history of its other sessions */ shareHistory: boolean; sync: boolean; syncAttachments: boolean }
export interface ProjectView extends Project, ProjectLocal { /** the folder the knowledge base really is in, when it can be known */ kbPath: string | null; /** that folder exists right now */ kbReady: boolean; diagramIds: string[]; connectionIds: string[] }

export type ProjectTabKind = 'session' | 'doc' | 'diagram' | 'query' | 'graph' | 'stats' | 'tasks' | 'meeting'
export interface ProjectTab { kind: ProjectTabKind; ref: string }
export interface ProjectTabs { tabs: ProjectTab[]; active: number }

export interface KbDoc { id: string; path: string; kind: 'doc' | 'attachment'; title: string; size: number; mtime: number }
export interface KbListing { docs: KbDoc[]; folders: string[] }
export interface KbContent { id: string; path: string; text: string; hash: string }
export interface KbHit { id: string; path: string; title: string; snippet: string }
export interface KbRef { id: string; path: string; title: string; line: number; excerpt: string }
export interface KbLinks { backlinks: KbRef[]; outgoing: Array<{ target: string; kind: 'doc' | 'diagram'; id: string | null; status: 'ok' | 'broken' | 'ambiguous'; line: number; excerpt: string }> }
export interface GraphNode { id: string; label: string; type: 'doc' | 'flow' | 'er' | 'missing'; folder: string; degree: number }
export interface Graph { nodes: GraphNode[]; edges: Array<{ from: string; to: string }> }

/** Every project's entry point: where the graph starts and what its agents read first. uTerm keeps it there; its text is the person's. */
export const CONTEXT_DOC = 'CONTEXT.md'
/** Above this the context document is not put in the agent's instructions; the agent is told to read it. */
export const CONTEXT_INLINE_BYTES = 12 * 1024
export const ATTACHMENT_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'pdf']
export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024
export const MAX_DOC_BYTES = 900_000

export const isMarkdown = (p: string): boolean => /\.(md|markdown)$/i.test(p)
export const isAttachment = (p: string): boolean => ATTACHMENT_EXT.includes(p.split('.').pop()?.toLowerCase() ?? '')
export const baseName = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
export const dirName = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
export const stem = (p: string): string => baseName(p).replace(/\.(md|markdown)$/i, '')

/**
 * A path inside a knowledge base, as it may be stored or received: relative, forward slashes, no "..", no hidden parts, no characters
 * another system refuses. Returns null for anything else, so nothing from another computer can point outside the folder.
 */
export function cleanRelPath(raw: string): string | null {
  const p = raw.normalize('NFC').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '')
  if (!p || p.length > 400 || p.startsWith('/') || /^[a-zA-Z]:/.test(p)) return null
  const parts = p.split('/')
  if (parts.some((s) => !s || s === '.' || s === '..' || s.startsWith('.') || s.length > 200 || /[\u0000-\u001f<>:"|?*]/.test(s) || /[. ]$/.test(s))) return null
  return parts.join('/')
}

// ---------------------------------------------------------------- links
/** `md`: written the standard way, `[title](file.md)`; its target is then the path from the root of the knowledge base, with a leading `/`. */
export interface ParsedLink { md?: boolean; kind: 'wiki' | 'diagram'; target: string; heading: string | null; alias: string | null; line: number; start: number; end: number; excerpt: string }

const WIKI = /\[\[([^\]|#\n]+)(#[^\]|\n]*)?(\|[^\]\n]*)?\]\]/g
const RESOURCE = /\[([^\]\n]*)\]\(uterm:\/\/diagram\/([0-9a-fA-F-]{36})\)/g

const MDLINK = /(?<![!\\[])\[([^\][\n]*)\]\(\s*(<[^<>\n]+>|[^()<>\s]+)(\s+"[^"\n]*")?\s*\)/g

/** Where a relative link of the document `from` points; null for web and other addresses, other files, and anything leaving the root. */
function mdTarget(href: string, from: string): { path: string; hash: string } | null {
  const raw = href.replace(/^<|>$/g, '')
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null
  const cut = raw.indexOf('#')
  let file = cut < 0 ? raw : raw.slice(0, cut)
  try { file = decodeURIComponent(file) } catch { /* a literal % */ }
  if (!isMarkdown(file)) return null
  const out = file.startsWith('/') ? [] : from.split('/').slice(0, -1)
  for (const part of file.split('/')) {
    if (!part || part === '.') continue
    if (part !== '..') out.push(part)
    else if (!out.length) return null
    else out.pop()
  }
  return { path: out.join('/'), hash: cut < 0 ? '' : raw.slice(cut) }
}
/** How `to` is written from inside the document `from`. */
function relativeHref(from: string, to: string): string {
  const a = from.split('/').slice(0, -1); const b = to.split('/')
  let same = 0
  while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++
  return [...a.slice(same).map(() => '..'), ...b.slice(same)].join('/').replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29')
}

/** Links to documents and diagrams in a Markdown text (`from` is its path). Code blocks and inline code are not links. */
export function parseLinks(text: string, from = ''): ParsedLink[] {
  const out: ParsedLink[] = []
  let fence: string | null = null
  let offset = 0
  text.split('\n').forEach((raw, i) => {
    const at = offset; offset += raw.length + 1
    const f = /^\s*(```|~~~)/.exec(raw)
    if (f) { if (!fence) fence = f[1]!; else if (f[1] === fence) fence = null; return }
    if (fence) return
    const line = raw.replace(/`[^`]*`/g, (m) => ' '.repeat(m.length))
    const excerpt = raw.trim().slice(0, 200)
    for (const m of line.matchAll(WIKI)) out.push({ kind: 'wiki', target: m[1]!.trim(), heading: m[2] ? m[2].slice(1).trim() : null, alias: m[3] ? m[3].slice(1).trim() : null, line: i + 1, start: at + m.index, end: at + m.index + m[0].length, excerpt })
    for (const m of line.matchAll(MDLINK)) {
      const to = mdTarget(m[2]!, from)
      if (to) out.push({ md: true, kind: 'wiki', target: `/${to.path}`, heading: to.hash.slice(1) || null, alias: m[1]!, line: i + 1, start: at + m.index, end: at + m.index + m[0].length, excerpt })
    }
    for (const m of line.matchAll(RESOURCE)) out.push({ kind: 'diagram', target: m[2]!.toLowerCase(), heading: null, alias: m[1]!.trim() || null, line: i + 1, start: at + m.index, end: at + m.index + m[0].length, excerpt })
  })
  return out.sort((a, b) => a.start - b.start)
}

/** Which document a wikilink names: by file name, or by the end of its path (`folder/name`). */
export function resolveWiki<T extends { path: string }>(target: string, docs: T[]): { status: 'ok' | 'broken' | 'ambiguous'; doc: T | null } {
  const want = target.replace(/\\/g, '/').replace(/^\//, '').replace(/\.(md|markdown)$/i, '').toLowerCase()
  const noExt = (p: string): string => p.replace(/\.(md|markdown)$/i, '').toLowerCase()
  const md = docs.filter((d) => isMarkdown(d.path))
  const exact = md.filter((d) => noExt(d.path) === want)
  // a target from a standard link is a full path: no guessing by name
  const hits = exact.length || target.startsWith('/') ? exact : md.filter((d) => noExt(d.path).endsWith(`/${want}`))
  return hits.length === 1 ? { status: 'ok', doc: hits[0]! } : hits.length ? { status: 'ambiguous', doc: null } : { status: 'broken', doc: null }
}

/** The shortest way to write a link to `doc` that cannot be mistaken for another one. */
export function linkNameFor(path: string, docs: Array<{ path: string }>): string {
  const parts = path.replace(/\.(md|markdown)$/i, '').split('/')
  for (let n = 1; n <= parts.length; n++) {
    const name = parts.slice(-n).join('/')
    const r = resolveWiki(name, docs)
    if (r.status === 'ok' && r.doc!.path === path) return name
  }
  return parts.join('/')
}

/** Rewrites the links that pointed at documents that moved. `before` and `after` are the document lists around the move; `was` and `now` the path of this document. */
export function rewriteLinks(text: string, before: Array<{ id: string; path: string }>, after: Array<{ id: string; path: string }>, wasPath = '', nowPath = wasPath): { text: string; changed: number } {
  let out = ''; let from = 0; let changed = 0
  for (const l of parseLinks(text, wasPath)) {
    if (l.kind !== 'wiki') continue
    const was = resolveWiki(l.target, before)
    if (was.status !== 'ok') continue
    const now = after.find((d) => d.id === was.doc!.id)
    if (!now) continue
    if (l.md) {
      const raw = text.slice(l.start, l.end)
      const m = new RegExp(MDLINK.source).exec(raw)!
      const meant = mdTarget(m[2]!, nowPath)
      if (meant && resolveWiki(`/${meant.path}`, after).doc?.id === now.id) continue
      out += text.slice(from, l.start) + `[${m[1]}](${relativeHref(nowPath, now.path)}${l.heading ? `#${l.heading}` : ''}${m[3] ?? ''})`
      from = l.end; changed++
      continue
    }
    const still = resolveWiki(l.target, after)
    if (still.status === 'ok' && still.doc!.id === now.id) continue
    out += text.slice(from, l.start) + `[[${linkNameFor(now.path, after)}${l.heading ? `#${l.heading}` : ''}${l.alias !== null ? `|${l.alias}` : ''}]]`
    from = l.end; changed++
  }
  return { text: out + text.slice(from), changed }
}

// ---------------------------------------------------------------- graph
/** The graph of a knowledge base: documents, the diagrams they mention or the project holds, and unresolved links. */
export function buildGraph(docs: Array<{ id: string; path: string; links: Array<{ kind: 'wiki' | 'diagram'; target: string }> }>, diagrams: Array<{ id: string; name: string; kind: 'flow' | 'er' }>): Graph {
  const nodes = new Map<string, GraphNode>()
  const edges = new Map<string, { from: string; to: string }>()
  for (const d of docs) nodes.set(d.id, { id: d.id, label: stem(d.path), type: 'doc', folder: dirName(d.path), degree: 0 })
  for (const d of diagrams) nodes.set(d.id, { id: d.id, label: d.name, type: d.kind, folder: '', degree: 0 })
  for (const d of docs) for (const l of d.links) {
    let to: string
    if (l.kind === 'diagram') to = nodes.has(l.target) ? l.target : `missing:${l.target}`
    else { const r = resolveWiki(l.target, docs); to = r.doc ? r.doc.id : `missing:${l.target.toLowerCase()}` }
    if (to === d.id) continue
    if (!nodes.has(to)) nodes.set(to, { id: to, label: l.kind === 'wiki' ? l.target.replace(/^\//, '') : 'missing diagram', type: 'missing', folder: '', degree: 0 })
    edges.set(`${d.id}>${to}`, { from: d.id, to })
  }
  for (const e of edges.values()) { nodes.get(e.from)!.degree++; nodes.get(e.to)!.degree++ }
  return { nodes: [...nodes.values()], edges: [...edges.values()] }
}
/** The part of the graph within `depth` links of `id`, in either direction. */
export function localGraph(g: Graph, id: string, depth: number): Graph {
  const seen = new Set([id]); let front = [id]
  for (let i = 0; i < depth; i++) {
    const next: string[] = []
    for (const e of g.edges) for (const [a, b] of [[e.from, e.to], [e.to, e.from]] as const) if (front.includes(a) && !seen.has(b)) { seen.add(b); next.push(b) }
    front = next
  }
  return { nodes: g.nodes.filter((n) => seen.has(n.id)), edges: g.edges.filter((e) => seen.has(e.from) && seen.has(e.to)) }
}

// ---------------------------------------------------------------- inputs from the interface
const Id = z.string().uuid()
const Rel = z.string().min(1).max(400)
export const projectSchemas = {
  projectCreate: z.object({ name: z.string().trim().min(1).max(120), description: z.string().max(2000).optional(), dir: z.string().max(1024).nullable().optional() }),
  projectUpdate: z.object({ id: Id, name: z.string().trim().min(1).max(120).optional(), badge: z.string().trim().max(24).optional(), color: z.string().regex(/^(#[0-9a-fA-F]{6})?$/).optional(), description: z.string().max(2000).optional(), dir: z.string().max(1024).nullable().optional(), shareHistory: z.boolean().optional(), sync: z.boolean().optional(), syncAttachments: z.boolean().optional() }),
  projectId: z.object({ id: Id }),
  projectLink: z.object({ id: Id, kind: z.enum(['diagram', 'connection']), ref: Id, on: z.boolean() }),
  projectTabs: z.object({ id: Id, tabs: z.array(z.object({ kind: z.enum(['session', 'doc', 'diagram', 'query', 'graph', 'stats', 'tasks', 'meeting']), ref: z.string().max(200) })).max(60), active: z.number().int().min(-1).max(60) }),
  projectSession: z.object({ id: Id, agentType: z.enum(['claude', 'codex', 'kiro', 'copilot', 'shell']), title: z.string().max(160), configDir: z.string().max(1024).nullable().optional() }),
  kbPath: z.object({ id: Id, path: Rel }),
  kbRead: z.object({ id: Id, doc: Id }),
  kbWrite: z.object({ id: Id, doc: Id, text: z.string().max(MAX_DOC_BYTES), baseHash: z.string().max(64) }),
  kbMove: z.object({ id: Id, from: Rel, to: Rel }),
  kbAttach: z.object({ id: Id, name: z.string().min(1).max(200), data: z.instanceof(ArrayBuffer) }),
  kbSearch: z.object({ id: Id, query: z.string().max(200) })
}
