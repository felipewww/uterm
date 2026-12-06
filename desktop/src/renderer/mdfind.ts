import { closeSearchPanel, getSearchQuery, SearchQuery, setSearchQuery } from '@codemirror/search'
import type { EditorView, Panel, ViewUpdate } from '@codemirror/view'

/** Find in a document, kept basic: a field, how many were found, previous, next and close. */
export function findPanel(view: EditorView): Panel {
  const dom = document.createElement('div'); dom.className = 'md-find'
  const input = document.createElement('input')
  Object.assign(input, { type: 'text', placeholder: 'Find', value: getSearchQuery(view.state).search })
  input.setAttribute('aria-label', 'Find in this document'); input.setAttribute('main-field', 'true')
  const count = document.createElement('span')
  const button = (label: string, title: string, run: () => void): HTMLButtonElement => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.title = title; b.setAttribute('aria-label', title); b.onclick = run
    return b
  }
  // not the editor's findNext: it selects the whole field after each jump, so the next letter typed would replace what was there
  const jump = (back: boolean, from = view.state.selection.main[back ? 'from' : 'to']): void => {
    const q = getSearchQuery(view.state); if (!q.search || !q.valid) return
    const all: Array<{ from: number; to: number }> = []
    const cursor = q.getCursor(view.state)
    for (let m = cursor.next(); !m.done && all.length < 10000; m = cursor.next()) all.push(m.value)
    const m = back ? [...all].reverse().find((x) => x.to <= from) ?? all.at(-1) : all.find((x) => x.from >= from) ?? all[0]
    if (m) view.dispatch({ selection: { anchor: m.from, head: m.to }, scrollIntoView: true, userEvent: 'select.search' })
  }
  const tally = (): void => {
    const q = getSearchQuery(view.state)
    if (!q.search || !q.valid) { count.textContent = ''; return }
    const { from, to } = view.state.selection.main
    let total = 0; let at = 0
    const cursor = q.getCursor(view.state)
    for (let m = cursor.next(); !m.done && total < 999; m = cursor.next()) { total++; if (m.value.from === from && m.value.to === to) at = total }
    count.textContent = total ? (at ? `${at} of ${total}` : `${total} found`) : 'Nothing'
  }
  input.oninput = () => {
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: input.value, literal: true })) })
    // jump to the first one from where the cursor was, without leaving the field
    jump(false, view.state.selection.main.from)
  }
  input.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); jump(e.shiftKey) }
    else if (e.key === 'Escape') { e.preventDefault(); closeSearchPanel(view); view.focus() }
  }
  dom.append(input, count,
    button('↑', 'Previous (Shift+Enter)', () => { jump(true) }),
    button('↓', 'Next (Enter)', () => { jump(false) }),
    button('✕', 'Close (Esc)', () => { closeSearchPanel(view); view.focus() }))
  tally()
  return { dom, top: true, mount: () => input.select(), update: (u: ViewUpdate) => { if (u.docChanged || u.selectionSet || u.transactions.length) tally() } }
}
