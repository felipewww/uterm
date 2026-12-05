<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Compartment, EditorState, Prec, RangeSetBuilder } from '@codemirror/state'
import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionStatus, startCompletion, type Completion, type CompletionContext, type CompletionSource, type CompletionResult } from '@codemirror/autocomplete'
import { Decoration, EditorView, ViewPlugin, drawSelection, highlightActiveLine, keymap, lineNumbers, placeholder, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { copyLineDown, defaultKeymap, insertNewline, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, bracketMatching, syntaxHighlighting } from '@codemirror/language'
import { MySQL, PostgreSQL, keywordCompletionSource, schemaCompletionSource, sql } from '@codemirror/lang-sql'
import { tags as t } from '@lezer/highlight'
import { statementAt, statementRanges, tablesInScope, type DbDriver } from '@shared/databases'

/**
 * The SQL text of a tab. CodeMirror does the editing; colors come from CSS variables, so it follows the theme.
 * Ctrl/Cmd+Enter asks to run the selection, or else the statement the cursor is in (it ends at a `;`, like in DataGrip); that statement is
 * marked with a bar when the text has more than one. Ctrl/Cmd+D duplicates the line.
 */
const props = defineProps<{ modelValue: string; driver: DbDriver; names?: Record<string, Record<string, string[]>>; defaultSchema?: string }>()
const emit = defineEmits<{ 'update:modelValue': [text: string]; run: [selection: string | null] }>()
const host = ref<HTMLElement | null>(null)
let view: EditorView | null = null

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: 'var(--sql-keyword)', fontWeight: '600' },
  { tag: [t.string, t.special(t.string)], color: 'var(--sql-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--sql-number)' },
  { tag: [t.lineComment, t.blockComment], color: 'var(--sql-comment)', fontStyle: 'italic' },
  { tag: [t.typeName, t.standard(t.name)], color: 'var(--sql-type)' },
  { tag: [t.operator, t.punctuation], color: 'var(--text-secondary)' }
])
const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--text-primary)', backgroundColor: 'transparent', fontSize: '13px' },
  '.cm-content': { fontFamily: 'var(--font-mono, ui-monospace, monospace)', caretColor: 'var(--accent)', padding: '10px 0' },
  '.cm-scroller': { fontFamily: 'var(--font-mono, ui-monospace, monospace)', lineHeight: '1.55' },
  '&.cm-focused': { outline: 'none' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--text-tertiary)', border: 'none' },
  '.cm-line.cm-stmt': { boxShadow: 'inset 2px 0 0 var(--accent)', backgroundColor: 'color-mix(in srgb, var(--accent) 5%, transparent)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--accent) 7%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-secondary)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--accent) 32%, transparent) !important' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },
  '.cm-matchingBracket': { backgroundColor: 'color-mix(in srgb, var(--accent) 24%, transparent)', outline: 'none' },
  '.cm-placeholder': { color: 'var(--text-tertiary)' },
  // the suggestion list: the theme's own surface, not CodeMirror's white one
  '.cm-tooltip': { backgroundColor: 'var(--surface-raised) !important', color: 'var(--text-primary)', border: '1px solid var(--border-subtle) !important', borderRadius: 'var(--radius-md, 8px)', boxShadow: '0 10px 28px rgba(0, 0, 0, .35)', overflow: 'hidden' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: '12.5px', maxHeight: '260px', padding: '4px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '3px 8px', borderRadius: '5px', color: 'var(--text-secondary)', lineHeight: '1.5' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'color-mix(in srgb, var(--accent) 26%, transparent) !important', color: 'var(--text-primary) !important' },
  '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: '700', color: 'var(--accent)' },
  '.cm-completionDetail': { color: 'var(--text-tertiary)', fontStyle: 'normal', marginLeft: '1em' },
  '.cm-completionInfo': { backgroundColor: 'var(--surface-raised)', color: 'var(--text-secondary)' }
})
/** Keywords of the server's SQL, plus the schemas, tables and columns it has: `users.` suggests its columns, `public.` its tables. */
const language = new Compartment()
/**
 * The columns of the tables the statement reads, wherever you are in it (`WHERE |`, `SELECT |`, `ON |`), and `alias.` when the statement gives
 * a table an alias. (The sql() source only knows `table.`.) The tables come from the FROM/JOIN of the statement the cursor is in.
 */
const COLUMN_AFTER = /(?:\b(?:where|and|or|on|having|by|set|select|when|then|else|not|distinct)\s+|[,(=<>!+\-*/]\s*)$/i
const TABLE_AFTER = /\b(?:from|join|into|update|table)\s+$/i
interface ColumnHit { from: number; options: Completion[]; exclusive: boolean }
/** The columns to offer here, or null. `exclusive`: this is a place for a column (after WHERE, AND, ON, a comma...) and one matches what is typed. */
function columnsHere(ctx: CompletionContext): ColumnHit | null {
  if (!props.names) return null
  const word = ctx.matchBefore(/[\w$]*/)!
  const st = statementAt(ctx.state.doc.toString(), ctx.pos)
  if (!st) return null
  const scope = tablesInScope(st.text, props.names, props.defaultSchema)
  if (!scope.length) return null
  const before = ctx.state.sliceDoc(Math.max(st.from, word.from - 200), word.from)
  const dotted = before.endsWith('.')
  let options: Completion[]
  if (dotted) {
    const qual = /([\w$]+)[`"]?\.$/.exec(before)?.[1]?.toLowerCase() // also `alias`. and "table".
    const hit = qual ? (scope.find((t) => t.alias?.toLowerCase() === qual) ?? scope.find((t) => t.table.toLowerCase() === qual)) : undefined
    if (!hit) return null
    options = hit.columns.map((c) => ({ label: c, type: 'property', detail: hit.table, boost: 10 }))
  } else {
    const place = COLUMN_AFTER.test(before) && !TABLE_AFTER.test(before)
    if (word.from === word.to && !ctx.explicit && !place) return null
    if (TABLE_AFTER.test(before)) return null
    const seen = new Set<string>()
    options = scope.flatMap((t) => t.columns.filter((c) => !seen.has(c) && seen.add(c)).map((c): Completion => ({ label: c, type: 'property', detail: scope.length > 1 ? (t.alias ?? t.table) : t.table, boost: 10 })))
    const typed = word.text.toLowerCase()
    return options.length ? { from: word.from, options, exclusive: place && (!typed || options.some((o) => o.label.toLowerCase().startsWith(typed))) } : null
  }
  return options.length ? { from: word.from, options, exclusive: false } : null
}
/** The tables to offer after FROM / JOIN / INTO / UPDATE. `exclusive` when one matches what is typed, so keywords stay out of the way. */
function tablesHere(ctx: CompletionContext): ColumnHit | null {
  if (!props.names) return null
  const word = ctx.matchBefore(/[\w$]*/)!
  const st = statementAt(ctx.state.doc.toString(), ctx.pos)
  const start = st ? Math.min(st.from, word.from) : Math.max(0, word.from - 200)
  const before = ctx.state.sliceDoc(Math.max(start, word.from - 200), word.from)
  const def = props.defaultSchema
  if (before.endsWith('.')) {
    // `FROM schema.|` or ``FROM `schema`.|``: the tables of that schema (quoted or not)
    const m = /^([\s\S]*?)[`"]?([\w$]+)[`"]?\.$/.exec(before)
    if (!m || !TABLE_AFTER.test(m[1]!)) return null
    const key = Object.keys(props.names).find((k) => k.toLowerCase() === m[2]!.toLowerCase())
    if (!key) return null
    const only: Completion[] = Object.keys(props.names[key]!).map((t) => ({ label: t, type: 'class', detail: key, boost: 10 }))
    const typedHere = word.text.toLowerCase()
    return only.length ? { from: word.from, options: only, exclusive: !typedHere || only.some((o) => o.label.toLowerCase().startsWith(typedHere)) } : null
  }
  if (!TABLE_AFTER.test(before)) return null
  const options: Completion[] = []
  for (const [schema, tables] of Object.entries(props.names)) {
    for (const t of Object.keys(tables)) options.push({ label: schema === def ? t : `${schema}.${t}`, type: 'class', detail: schema === def ? 'table' : undefined, boost: schema === def ? 10 : 5 })
  }
  if (!options.length) return null
  const typed = word.text.toLowerCase()
  return { from: word.from, options, exclusive: !typed || options.some((o) => o.label.toLowerCase().startsWith(typed)) }
}
function tableSource(ctx: CompletionContext): CompletionResult | null {
  const h = tablesHere(ctx)
  return h ? { from: h.from, options: h.options, validFor: /^[\w$]*$/ } : null
}
function columnSource(ctx: CompletionContext): CompletionResult | null {
  const h = columnsHere(ctx)
  return h ? { from: h.from, options: h.options, validFor: /^[\w$]*$/ } : null
}
/** Keywords and table names stay out of the way where a column goes, and keywords where a table goes (and one matches what you typed). */
const unlessColumn = (source: CompletionSource): CompletionSource => (ctx: CompletionContext) => (columnsHere(ctx)?.exclusive || tablesHere(ctx)?.exclusive ? null : source(ctx))
const dialectOf = () => (props.driver === 'mysql' ? MySQL : PostgreSQL)
/** The sources are rebuilt only when the names, the driver or the default schema change. */
let built: { key: unknown[]; kw: CompletionSource; schema: CompletionSource } | null = null
function lazy(pick: 'kw' | 'schema') {
  return (ctx: CompletionContext) => {
    const key = [props.names, props.driver, props.defaultSchema]
    if (!built || built.key.some((k, i) => k !== key[i])) built = { key, kw: keywordCompletionSource(dialectOf(), false), schema: schemaCompletionSource({ dialect: dialectOf(), schema: props.names ?? {}, defaultSchema: props.defaultSchema }) }
    return built[pick](ctx)
  }
}
const sourcesBox = [columnSource, tableSource, unlessColumn(lazy('kw')), unlessColumn(lazy('schema'))]
const dialect = () => sql({ dialect: dialectOf(), upperCaseKeywords: false })
/** After typing a space that follows WHERE / AND / OR / ON ..., open the list: nothing else would, because no letter was typed. */
const opensAfterKeyword = EditorView.updateListener.of((u) => {
  if (!u.docChanged || !u.transactions.some((t) => t.isUserEvent('input.type'))) return
  const pos = u.state.selection.main.head
  if (u.state.sliceDoc(pos - 1, pos) !== ' ') return
  if (/\b(?:where|and|or|on|having|by|set|from|join|into|update)\s$/i.test(u.state.sliceDoc(Math.max(0, pos - 12), pos))) setTimeout(() => startCompletion(u.view), 0) // not while this update is still being applied
})

/** What Run runs: the selected text, or the statement under the cursor. */
function current(): string | null {
  if (!view) return null
  const sel = selected()
  if (sel) return sel
  return statementAt(view.state.doc.toString(), view.state.selection.main.head)?.text ?? null
}
const statementLine = Decoration.line({ class: 'cm-stmt' })
const statementMark = ViewPlugin.fromClass(class {
  decorations: DecorationSet
  constructor(v: EditorView) { this.decorations = this.build(v) }
  update(u: ViewUpdate) { if (u.docChanged || u.selectionSet) this.decorations = this.build(u.view) }
  build(v: EditorView): DecorationSet {
    const b = new RangeSetBuilder<Decoration>()
    const text = v.state.doc.toString()
    if (!v.state.selection.main.empty || statementRanges(text).length < 2) return b.finish()
    const st = statementAt(text, v.state.selection.main.head)
    if (st) for (let n = v.state.doc.lineAt(st.from).number; n <= v.state.doc.lineAt(st.to).number; n++) b.add(v.state.doc.line(n).from, v.state.doc.line(n).from, statementLine)
    return b.finish()
  }
}, { decorations: (p) => p.decorations })

function selected(): string | null {
  if (!view) return null
  const r = view.state.selection.main
  return r.empty ? null : view.state.sliceDoc(r.from, r.to)
}
onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        lineNumbers(), history(), drawSelection(), highlightActiveLine(), bracketMatching(), EditorView.lineWrapping,
        language.of(dialect()), statementMark, opensAfterKeyword, autocompletion({ icons: false, maxRenderedOptions: 40, override: sourcesBox }), closeBrackets(), syntaxHighlighting(highlight), theme, placeholder('Write SQL here. Ctrl+Enter runs it (or only the selected text).'),
        Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => { emit('run', current()); return true } }, { key: 'Mod-d', run: copyLineDown, preventDefault: true }])), // Ctrl+D duplicates the line (or the selected lines) below
        keymap.of([...closeBracketsKeymap, { key: 'Tab', run: (v) => (completionStatus(v.state) === 'active' ? acceptCompletion(v) : false) }, { key: 'Enter', run: insertNewline }, ...defaultKeymap, ...historyKeymap, indentWithTab]),
        EditorView.updateListener.of((u) => { if (u.docChanged) emit('update:modelValue', u.state.doc.toString()) })
      ]
    })
  })
})
watch(() => [props.names, props.driver, props.defaultSchema], () => { view?.dispatch({ effects: language.reconfigure(dialect()) }) })
watch(() => props.modelValue, (v) => { if (view && v !== view.state.doc.toString()) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: v } }) })
onBeforeUnmount(() => view?.destroy())
defineExpose({ focus: () => view?.focus(), view: () => view, current })
</script>

<template>
  <div ref="host" class="sql-editor" />
</template>
