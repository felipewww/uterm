<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EditorState } from '@codemirror/state'
import { drawSelection, EditorView, highlightActiveLine, keymap } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { autocompletion, closeBrackets, completionKeymap, type CompletionContext } from '@codemirror/autocomplete'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { tags as t } from '@lezer/highlight'
import { findPanel } from '../mdfind'

/** The text of a Markdown file. `@` suggests the documents and diagrams to link to (`[[` only documents); Ctrl/Cmd+F searches the document. */
const props = defineProps<{ modelValue: string; names: string[]; diagrams: Array<{ id: string; name: string }> }>()
const emit = defineEmits<{ 'update:modelValue': [text: string]; paste: [files: File[]] }>()
const host = ref<HTMLElement | null>(null)
let view: EditorView | null = null
let applying = false

const highlight = HighlightStyle.define([
  { tag: t.heading, color: 'var(--text-primary)', fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' }, { tag: t.atom, color: 'var(--accent-text)', fontWeight: '700' }, { tag: t.emphasis, fontStyle: 'italic' }, { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: 'var(--accent-text)' }, { tag: t.monospace, color: 'var(--accent-alt)' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: 'var(--text-tertiary)' }, { tag: t.quote, color: 'var(--text-secondary)' }
])
const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--text-primary)', backgroundColor: 'transparent', fontSize: '13px' },
  '.cm-content': { caretColor: 'var(--accent)', padding: '14px 8px 40vh' },
  '.cm-scroller': { fontFamily: 'var(--font-mono, ui-monospace, monospace)', lineHeight: '1.65' },
  '&.cm-focused': { outline: 'none' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--text-primary) 4%, transparent)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--accent) 32%, transparent) !important' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },
  '.cm-tooltip': { backgroundColor: 'var(--surface-raised) !important', color: 'var(--text-primary)', border: '1px solid var(--border-subtle) !important', borderRadius: '8px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'color-mix(in srgb, var(--accent) 26%, transparent) !important', color: 'var(--text-primary) !important' },
  '.cm-panels': { backgroundColor: 'transparent', color: 'var(--text-primary)' },
  '.cm-panels-top': { borderBottom: '1px solid var(--divider)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--warning) 35%, transparent)' }
})

function references(ctx: CompletionContext) {
  const wiki = ctx.matchBefore(/\[\[[^\]\n|#]*/)
  if (wiki) {
    const closed = ctx.state.sliceDoc(ctx.pos, ctx.pos + 2) === ']]'
    return { from: wiki.from + 2, options: props.names.map((n) => ({ label: n, apply: closed ? n : `${n}]]` })) }
  }
  // `@` (or `@.`) searches everything the project can link to: its documents and its diagrams
  const at = ctx.matchBefore(/@\.?[\p{L}\p{N} _/-]*/u)
  if (at && (at.from === 0 || /[\s([]/.test(ctx.state.sliceDoc(at.from - 1, at.from)))) {
    const q = at.text.replace(/^@\.?/, '').toLowerCase()
    const options = [
      ...props.names.map((n) => ({ label: n, detail: 'document', apply: `[[${n}]]` })),
      ...props.diagrams.map((d) => ({ label: d.name, detail: 'diagram', apply: `[${d.name.replace(/[[\]]/g, '')}](uterm://diagram/${d.id})` }))
    ].filter((o) => o.label.toLowerCase().includes(q))
    if (options.length) return { from: at.from, options, filter: false }
  }
  return null
}

onMounted(() => {
  view = new EditorView({
    parent: host.value!,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        history(), drawSelection(), highlightActiveLine(), closeBrackets(), search({ top: true, createPanel: findPanel }), EditorView.lineWrapping,
        markdown({ base: markdownLanguage }), syntaxHighlighting(highlight), autocompletion({ override: [references] }), theme,
        keymap.of([...completionKeymap, ...searchKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
        EditorView.updateListener.of((u) => { if (u.docChanged && !applying) emit('update:modelValue', u.state.doc.toString()) }),
        EditorView.domEventHandlers({ paste: (e) => { const files = [...(e.clipboardData?.files ?? [])]; if (!files.length) return false; e.preventDefault(); emit('paste', files); return true } })
      ]
    })
  })
})
watch(() => props.modelValue, (text) => {
  if (!view || view.state.doc.toString() === text) return
  applying = true
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: Math.min(view.state.selection.main.anchor, text.length) } })
  applying = false
})
onBeforeUnmount(() => view?.destroy())
defineExpose({
  insert(text: string) { if (!view) return; view.dispatch(view.state.replaceSelection(text)); view.focus() },
  find() { if (view) { view.focus(); openSearchPanel(view) } }
})
</script>

<template><div ref="host" class="md-editor"></div></template>
