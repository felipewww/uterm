<script setup lang="ts">
import { nextTick, computed, onBeforeUnmount, ref, watch } from 'vue'
import { dirName, linkNameFor, resolveWiki, stem, type KbContent, type KbDoc, type KbLinks } from '@shared/projects'
import { linkOf, renderDoc } from '../mdrender'
import { clean, guard, openTab, projects, refreshKb } from '../projects'
import { notify, store } from '../store'
import MarkdownEditor from './MarkdownEditor.vue'
import { openTask, tasks } from '../tasks'
import { openMeeting } from '../meetings'

/**
 * One Markdown document: editor, preview or both, saved as you type. The file on disk is the document: when something else changes it
 * (an agent, another editor, the sync) the new text shows, unless there are unsaved edits here, and then you choose.
 */
const props = defineProps<{ projectId: string; docRef: string }>()
const text = ref('')
const hash = ref('')
const path = ref('')
const dirty = ref(false)
const conflict = ref(false)
const gone = ref('')
const links = ref<KbLinks | null>(null)
const showLinks = ref(false)
const mode = ref<'split' | 'preview'>(localStorage.getItem('uterm.md.mode') === 'preview' ? 'preview' : 'split')
watch(mode, (m) => localStorage.setItem('uterm.md.mode', m))
const editor = ref<InstanceType<typeof MarkdownEditor> | null>(null)

const docs = computed<KbDoc[]>(() => projects.kb[props.projectId]?.docs ?? [])
// only what belongs to the project can be linked: its diagrams and models, with the sub-diagrams inside them
const diagrams = computed(() => {
  const mine = projects.list.find((p) => p.id === props.projectId)?.diagramIds ?? []
  const inside = (id: string | null | undefined): boolean => !!id && (mine.includes(id) || inside(store.diagrams.find((d) => d.id === id)?.parentId))
  return store.diagrams.filter((d) => inside(d.id))
})
const names = computed(() => docs.value.filter((d) => d.kind === 'doc').map((d) => linkNameFor(d.path, docs.value)))
const html = computed(() => renderDoc(text.value, { projectId: props.projectId, docs: docs.value, dir: dirName(path.value) }))

let timer: number | undefined
let saving: Promise<void> = Promise.resolve()
const read = async (): Promise<KbContent> => await window.echo.kb.read({ id: props.projectId, doc: props.docRef }) as KbContent
async function load(force = false): Promise<void> {
  try {
    const c = await read()
    gone.value = ''; path.value = c.path
    if (c.hash === hash.value && !force) return
    if (dirty.value && !force) { if (c.text !== text.value) conflict.value = true; return }
    text.value = c.text; hash.value = c.hash; dirty.value = false; conflict.value = false
  } catch (e) { gone.value = clean(e) }
  try { links.value = await window.echo.kb.links({ id: props.projectId, doc: props.docRef }) as KbLinks } catch { links.value = null }
}
function edited(v: string): void {
  text.value = v; dirty.value = true
  clearTimeout(timer); timer = window.setTimeout(() => void save(), 700)
}
function save(overwrite = false): Promise<void> {
  clearTimeout(timer)
  saving = saving.then(async () => {
    if ((!dirty.value && !overwrite) || (conflict.value && !overwrite)) return
    const sent = text.value
    try {
      const base = overwrite ? (await read()).hash : hash.value
      const r = await window.echo.kb.write({ id: props.projectId, doc: props.docRef, text: sent, baseHash: base }) as { hash?: string; conflict?: boolean }
      if (r.conflict) { conflict.value = true; return }
      hash.value = r.hash!; conflict.value = false
      if (text.value === sent) dirty.value = false
    } catch (e) { notify('error', `Not saved: ${clean(e)}`, 8000) }
  })
  return saving
}
watch(() => props.docRef, () => { hash.value = ''; dirty.value = false; conflict.value = false; void load(true) }, { immediate: true })
watch(() => projects.rev[props.projectId], () => void load())
onBeforeUnmount(() => { void save() })

async function follow(target: string): Promise<void> {
  const r = resolveWiki(target, docs.value)
  if (r.doc) { openTab('doc', r.doc.id); return }
  if (r.status === 'ambiguous') { notify('warn', `More than one document is called “${target}”. Write the folder too: [[folder/${target}]].`, 7000); return }
  const here = dirName(path.value)
  const made = await guard(() => window.echo.kb.create({ id: props.projectId, path: target.includes('/') || !here ? target : `${here}/${target}` }) as Promise<{ id: string }>)
  if (made) { await refreshKb(props.projectId); openTab('doc', made.id) }
}
function click(e: MouseEvent): void {
  const a = (e.target as HTMLElement).closest('a')
  if (!a) return
  e.preventDefault()
  const l = linkOf(a, dirName(path.value))
  if (l?.type === 'wiki') void follow(l.target)
  else if (l?.type === 'web') window.open(l.url)
  else if (l?.type === 'task') { if (tasks.list.some((t) => t.id === l.id)) openTask(l.id); else notify('warn', 'That task is not on this computer.', 6000) }
  else if (l?.type === 'meeting') openMeeting(l.id, l.atMs)
  else if (l?.type === 'diagram') { if (store.diagrams.some((d) => d.id === l.id)) openTab('diagram', l.id); else notify('warn', 'That diagram is not on this computer.', 6000) }
  else if (l?.type === 'doc') { const d = docs.value.find((x) => x.path === l.path); if (d) openTab('doc', d.id); else notify('warn', `No document at ${l.path}.`, 5000) }
}
async function find(): Promise<void> { mode.value = 'split'; await nextTick(); editor.value?.find() }
async function attach(files: File[]): Promise<void> {
  for (const f of files) {
    const data = await f.arrayBuffer()
    const r = await guard(() => window.echo.kb.attach({ id: props.projectId, name: f.name || 'image.png', data }) as Promise<{ path: string }>)
    if (!r) continue
    const up = dirName(path.value).split('/').filter(Boolean).map(() => '../').join('')
    editor.value?.insert(`${f.type.startsWith('image/') ? '!' : ''}[${stem(r.path)}](${encodeURI(up + r.path)})`)
  }
}
</script>

<template>
  <div class="md" @keydown.ctrl.s.prevent="save()" @keydown.meta.s.prevent="save()">
    <header class="md-bar">
      <span class="md-path" :title="path">{{ path }}</span>
      <span class="md-state" role="status">{{ conflict ? 'Changed on disk' : dirty ? 'Saving…' : 'Saved' }}</span>
      <span class="md-spacer"></span>
      <button type="button" class="md-btn" title="Search in this document (Ctrl/Cmd+F)" @click="find">Find</button>
      <div class="md-modes" :class="mode" role="radiogroup" aria-label="View">
        <button type="button" role="radio" :aria-checked="mode === 'split'" :class="{ on: mode === 'split' }" @click="mode = 'split'"><svg aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="2" /><path d="M8 3v10" /></svg>Split</button>
        <button type="button" role="radio" :aria-checked="mode === 'preview'" :class="{ on: mode === 'preview' }" @click="mode = 'preview'"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8z" /><circle cx="8" cy="8" r="1.8" /></svg>Preview</button>
      </div>
      <button type="button" class="md-btn" :class="{ on: showLinks }" :aria-pressed="showLinks" @click="showLinks = !showLinks">Links {{ links ? links.backlinks.length : '' }}</button>
    </header>
    <div v-if="conflict" class="md-banner" role="alert">
      This file was changed outside this tab while you were editing it.
      <button type="button" class="btn" @click="load(true)">Load the file's version</button>
      <button type="button" class="btn" @click="save(true)">Keep mine</button>
    </div>
    <div v-if="gone" class="md-banner" role="alert">{{ gone }}</div>
    <div class="md-body">
      <MarkdownEditor v-show="mode !== 'preview'" ref="editor" class="md-pane" :model-value="text" :names="names" :diagrams="diagrams" @update:model-value="edited" @paste="attach" />
      <!-- eslint-disable-next-line vue/no-v-html -- markdown-it with raw HTML off -->
      <article class="md-pane md-preview" @click="click" v-html="html"></article>
      <aside v-if="showLinks && links" class="md-links">
        <h4>Linked from</h4>
        <button v-for="(b, i) in links.backlinks" :key="`b${i}`" type="button" @click="openTab('doc', b.id)"><strong>{{ b.title }}</strong><small>{{ b.excerpt }}</small></button>
        <p v-if="!links.backlinks.length">Nothing links here yet.</p>
        <h4>Links to</h4>
        <button v-for="(o, i) in links.outgoing" :key="`o${i}`" type="button" :class="o.status" @click="o.kind === 'diagram' ? openTab('diagram', o.id!) : follow(o.target)">
          <strong>{{ o.kind === 'diagram' ? store.diagrams.find((d) => d.id === o.id)?.name ?? 'Missing diagram' : o.target }}</strong>
          <small>{{ o.status === 'ok' ? o.excerpt : o.status === 'broken' ? 'No such document. Click to create it' : 'Ambiguous name' }}</small>
        </button>
        <p v-if="!links.outgoing.length">No links in this document.</p>
      </aside>
    </div>
  </div>
</template>
