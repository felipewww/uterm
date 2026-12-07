import MarkdownIt from 'markdown-it'
import { isMarkdown, resolveWiki, type KbDoc } from '@shared/projects'

/**
 * The preview of a knowledge base document. Raw HTML is off, so the file's text can only become the tags Markdown makes; wikilinks and
 * checklists are added here, and local images are served by the app from inside the knowledge base (never from the network).
 */
const md = new MarkdownIt({ html: false, linkify: true, breaks: false })
const esc = md.utils.escapeHtml

md.inline.ruler.before('link', 'wikilink', (state, silent) => {
  if (state.src.charCodeAt(state.pos) !== 0x5b || state.src.charCodeAt(state.pos + 1) !== 0x5b) return false
  const m = /^\[\[([^\]|#\n]+)(#[^\]|\n]*)?(\|[^\]\n]*)?\]\]/.exec(state.src.slice(state.pos))
  if (!m) return false
  if (!silent) { const t = state.push('wikilink', '', 0); t.meta = { target: m[1]!.trim(), text: m[3] ? m[3].slice(1) : m[1]!.trim() + (m[2] ?? '') } }
  state.pos += m[0].length
  return true
})
md.renderer.rules.wikilink = (tokens, i, _o, env) => {
  const { target, text } = tokens[i]!.meta as { target: string; text: string }
  const r = resolveWiki(target, (env as unknown as Env).docs)
  const hint = r.status === 'ok' ? r.doc!.path : r.status === 'ambiguous' ? 'More than one document has this name' : 'No such document yet. Click to create it'
  return `<a class="wl ${r.status}" href="#" data-wiki="${esc(target)}" title="${esc(hint)}">${esc(text)}</a>`
}
md.core.ruler.after('inline', 'tasks', (state) => {
  const t = state.tokens
  for (let i = 2; i < t.length; i++) {
    if (t[i]!.type !== 'inline' || t[i - 1]!.type !== 'paragraph_open' || t[i - 2]!.type !== 'list_item_open') continue
    const first = t[i]!.children?.[0]
    const m = first?.type === 'text' ? /^\[([ xX]?)\](\s+|$)/.exec(first.content) : null
    if (!first || !m) continue
    first.content = first.content.slice(m[0].length)
    const box = new state.Token('checkbox', '', 0); box.meta = { on: m[1] === 'x' || m[1] === 'X' }
    t[i]!.children!.unshift(box)
    t[i - 2]!.attrJoin('class', 'task')
  }
})
md.renderer.rules.checkbox = (tokens, i) => `<input type="checkbox" disabled${(tokens[i]!.meta as { on: boolean }).on ? ' checked' : ''}> `

md.renderer.rules.softbreak = (_tokens, _i, _options, env) => ((env as unknown as Env).breaks ? '<br>\n' : '\n')

interface Env { [key: string]: unknown; projectId: string; docs: KbDoc[]; dir: string; breaks?: boolean }
/** `a/b` + `../c.png` → `a/c.png`; null when it climbs out of the knowledge base. */
export function joinRel(dir: string, link: string): string | null {
  const out = link.startsWith('/') ? [] : dir.split('/').filter(Boolean)
  for (const part of link.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { if (!out.length) return null; out.pop() } else out.push(part)
  }
  return out.join('/')
}
const decode = (s: string): string => { try { return decodeURIComponent(s) } catch { return s } }
const image = md.renderer.rules.image!
md.renderer.rules.image = (tokens, i, o, env, self) => {
  const t = tokens[i]!; const src = String(t.attrGet('src') ?? '')
  const e = env as unknown as Env
  const rel = /^[a-z][a-z0-9+.-]*:/i.test(src) ? null : joinRel(e.dir, decode(src))
  t.attrSet('src', rel && e.projectId ? `uterm-kb://${e.projectId}/${rel.split('/').map(encodeURIComponent).join('/')}` : '')
  return image(tokens, i, o, env, self)
}

/** Checklists as people type them (`-[]`, `[ ]`, `- [x]`) written the standard way, for the preview only: the file is not changed. Code blocks are left alone. */
export function looseTasks(text: string): string {
  let fence = ''
  return text.split('\n').map((line) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (mark) { if (!fence) fence = mark; else if (mark.startsWith(fence)) fence = ''; return line }
    return fence ? line : line.replace(/^(\s*)(?:[-*+]\s*)?\[([ xX]?)\](?=\s|$)/, (_m, pad: string, on: string) => `${pad}- [${on || ' '}]`)
  }).join('\n')
}
export function renderDoc(text: string, env: Env): string { return md.render(looseTasks(text.replace(/^---\n[\s\S]*?\n---\n/, '')), env as never) }

export type LinkClick = { type: 'wiki'; target: string } | { type: 'diagram'; id: string } | { type: 'task'; id: string } | { type: 'meeting'; id: string; atMs?: number } | { type: 'doc'; path: string } | { type: 'web'; url: string } | null
/** What a click on a link of the preview means. */
export function linkOf(a: { dataset: Record<string, string | undefined>; getAttribute(n: string): string | null }, dir: string): LinkClick {
  const wiki = a.dataset.wiki
  if (wiki) return { type: 'wiki', target: wiki }
  const href = a.getAttribute('href') ?? ''
  const dia = /^uterm:\/\/diagram\/([0-9a-fA-F-]{36})$/.exec(href)
  if (dia) return { type: 'diagram', id: dia[1]!.toLowerCase() }
  const task = /^uterm:\/\/task\/([0-9a-fA-F-]{36})$/.exec(href)
  if (task) return { type: 'task', id: task[1]!.toLowerCase() }
  const meeting = /^uterm:\/\/meeting\/([0-9a-fA-F-]{36})(?:\?t=(\d{1,9}))?$/.exec(href)
  if (meeting) return { type: 'meeting', id: meeting[1]!.toLowerCase(), ...(meeting[2] ? { atMs: Number(meeting[2]) } : {}) }
  if (/^https?:\/\//i.test(href)) return { type: 'web', url: href }
  const rel = joinRel(dir, decode(href.split('#')[0]!))
  return rel && isMarkdown(rel) ? { type: 'doc', path: rel } : null
}
