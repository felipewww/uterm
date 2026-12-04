<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EditorState, Prec } from '@codemirror/state'
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers, placeholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { MySQL, PostgreSQL, sql } from '@codemirror/lang-sql'
import { tags as t } from '@lezer/highlight'
import type { DbDriver } from '@shared/databases'

/**
 * The SQL text of a tab. CodeMirror does the editing; colors come from CSS variables, so it follows the theme.
 * Ctrl/Cmd+Enter asks to run (the selection, when there is one).
 */
const props = defineProps<{ modelValue: string; driver: DbDriver }>()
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
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--accent) 7%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-secondary)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--accent) 32%, transparent) !important' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },
  '.cm-matchingBracket': { backgroundColor: 'color-mix(in srgb, var(--accent) 24%, transparent)', outline: 'none' },
  '.cm-placeholder': { color: 'var(--text-tertiary)' }
})
const dialect = (d: DbDriver) => sql({ dialect: d === 'mysql' ? MySQL : PostgreSQL, upperCaseKeywords: false })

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
        lineNumbers(), history(), drawSelection(), highlightActiveLine(), indentOnInput(), bracketMatching(), EditorView.lineWrapping,
        dialect(props.driver), syntaxHighlighting(highlight), theme, placeholder('Write SQL here. Ctrl+Enter runs it (or only the selected text).'),
        Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => { emit('run', selected()); return true } }])),
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        EditorView.updateListener.of((u) => { if (u.docChanged) emit('update:modelValue', u.state.doc.toString()) })
      ]
    })
  })
})
watch(() => props.modelValue, (v) => { if (view && v !== view.state.doc.toString()) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: v } }) })
onBeforeUnmount(() => view?.destroy())
defineExpose({ focus: () => view?.focus() })
</script>

<template>
  <div ref="host" class="sql-editor" />
</template>
