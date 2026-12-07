<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { linkNameFor, type KbDoc } from '@shared/projects'
import { linkOf, renderDoc, type LinkClick } from '../mdrender'
import { projects, refreshKb } from '../projects'
import { store } from '../store'
import MarkdownEditor from './MarkdownEditor.vue'

/** A task's description: the Markdown editor of the documents, switching between writing and reading. */
const props = defineProps<{ modelValue: string; projectId: string | null; startIn: 'edit' | 'preview' }>()
const emit = defineEmits<{ 'update:modelValue': [text: string]; link: [link: NonNullable<LinkClick>] }>()
const mode = ref(props.startIn)
watch(() => props.projectId, (id) => { if (id && !projects.kb[id]) void refreshKb(id) }, { immediate: true })
const docs = computed<KbDoc[]>(() => (props.projectId ? projects.kb[props.projectId]?.docs ?? [] : []))
const names = computed(() => docs.value.filter((d) => d.kind === 'doc').map((d) => linkNameFor(d.path, docs.value)))
const diagrams = computed(() => {
  const p = projects.list.find((x) => x.id === props.projectId)
  if (!p) return store.diagrams
  const inside = (id: string | null | undefined): boolean => !!id && (p.diagramIds.includes(id) || inside(store.diagrams.find((d) => d.id === id)?.parentId))
  return store.diagrams.filter((d) => inside(d.id))
})
const html = computed(() => renderDoc(props.modelValue.replace(/^([ \t]*)-\[([ xX]?)\]/gm, '$1- [$2]'), { projectId: props.projectId ?? '', docs: docs.value, dir: '', breaks: true }))
function click(e: MouseEvent): void {
  const a = (e.target as HTMLElement).closest('a')
  if (!a) return
  e.preventDefault()
  const l = linkOf(a, '')
  if (l?.type === 'web') window.open(l.url)
  else if (l) emit('link', l)
}
</script>

<template>
  <div class="tk-desc">
    <header>
      <h4>Description</h4>
      <div class="md-modes" :class="mode" role="radiogroup" aria-label="Description view">
        <button type="button" role="radio" :aria-checked="mode === 'edit'" :class="{ on: mode === 'edit' }" @click="mode = 'edit'">Edit</button>
        <button type="button" role="radio" :aria-checked="mode === 'preview'" :class="{ on: mode === 'preview' }" @click="mode = 'preview'">Preview</button>
      </div>
    </header>
    <div class="tk-desc-body">
      <MarkdownEditor v-if="mode === 'edit'" :model-value="modelValue" :names="names" :diagrams="diagrams" @update:model-value="(v: string) => emit('update:modelValue', v)" />
      <!-- eslint-disable-next-line vue/no-v-html -- markdown-it with raw HTML off: the text can only become Markdown's own tags -->
      <article v-else-if="modelValue.trim()" class="md-preview" @click="click" v-html="html"></article>
      <p v-else>Nothing written yet.</p>
    </div>
  </div>
</template>
