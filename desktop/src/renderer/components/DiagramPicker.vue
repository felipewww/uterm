<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import { subtree, type DiagramMeta } from '@shared/diagrams'
import { folderPath } from '@shared/minutes'
import { closeDiagram, openDiagram, refreshDiagrams, store } from '../store'

/** Every diagram, by project: open one as a tab, make a new one, rename, duplicate or delete. */
const all = computed(() => store.diagrams)
const error = ref('')
const loaded = ref(false)
const creating = ref(false)
const form = reactive({ name: '', folderId: '' })
const renaming = ref<string | null>(null)
const renameText = ref('')
const confirmId = ref<string | null>(null)
const nameBox = ref<HTMLInputElement | null>(null)
const close = () => { store.diagramPicker = false }

const say = (e: unknown) => { error.value = (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }
async function load(): Promise<void> { await refreshDiagrams(); loaded.value = true }
onMounted(() => { void load(); if (store.diagramPicker === 'new') void startCreate() })

const roots = (folderId: string | null) => all.value.filter((d) => !d.parentId && d.folderId === folderId)
const children = (id: string) => all.value.filter((d) => d.parentId === id)
const groups = computed(() => {
  const named = store.folders.map((f) => ({ id: f.id as string | null, label: folderPath(f.id, store.folders).map((p) => p.name).join(' / '), items: roots(f.id) }))
  const rest = { id: null as string | null, label: 'No project', items: roots(null) }
  const shown = named.filter((g) => g.items.length).sort((a, b) => a.label.localeCompare(b.label))
  return rest.items.length ? [...shown, rest] : shown
})
function rows(parent: DiagramMeta | null, folderId: string | null, depth: number): { d: DiagramMeta; depth: number }[] {
  const list = parent ? children(parent.id) : roots(folderId)
  return list.flatMap((d) => [{ d, depth }, ...rows(d, folderId, depth + 1)])
}

async function startCreate(): Promise<void> {
  creating.value = true
  form.name = ''
  form.folderId = (store.sessions.find((x) => x.id === store.selectedId)?.folderId) ?? store.folders[0]?.id ?? ''
  await nextTick(); nameBox.value?.focus()
}
async function create(): Promise<void> {
  const name = form.name.trim()
  if (!name) return
  try {
    const m = await window.echo.diagrams.create({ name, folderId: form.folderId || null }) as DiagramMeta
    await load(); openDiagram(m.id)
  } catch (e) { say(e) }
}
async function duplicate(d: DiagramMeta): Promise<void> {
  try { const m = await window.echo.diagrams.duplicate({ id: d.id, name: `${d.name} copy`.slice(0, 120) }) as DiagramMeta | null; await load(); if (m) openDiagram(m.id) } catch (e) { say(e) }
}
async function remove(d: DiagramMeta): Promise<void> {
  try {
    const gone = subtree(d.id, all.value).map((x) => x.id)
    await window.echo.diagrams.remove({ id: d.id })
    for (const id of gone) closeDiagram(id)
    confirmId.value = null; await load()
  } catch (e) { say(e) }
}
function startRename(d: DiagramMeta): void { renaming.value = d.id; renameText.value = d.name; void nextTick(() => (document.querySelector('.dv-rename') as HTMLInputElement | null)?.select()) }
async function commitRename(d: DiagramMeta): Promise<void> {
  const name = renameText.value.trim(); renaming.value = null
  if (!name || name === d.name) return
  try { await window.echo.diagrams.rename({ id: d.id, name }); await load() } catch (e) { say(e) }
}
const countBelow = (d: DiagramMeta) => subtree(d.id, all.value).length - 1
</script>

<template>
  <div class="modal-backdrop" @click.self="store.diagramPicker = false" @keydown.esc="store.diagramPicker = false">
    <aside class="modal dv-picker" role="dialog" aria-label="Diagrams">
      <div class="dv-list-head">
        <h2>Diagrams</h2>
        <span class="dv-head-acts"><button class="dv-new" @click="startCreate">New</button><button class="dv-quiet" aria-label="Close" @click="close">Close</button></span>
      </div>
      <form v-if="creating" class="dv-form" @submit.prevent="create" @keydown.esc="creating = false">
        <input ref="nameBox" v-model="form.name" type="text" maxlength="120" placeholder="Name, e.g. Eligibility flow" aria-label="Diagram name">
        <select v-model="form.folderId" aria-label="Project">
          <option v-for="f in store.folders" :key="f.id" :value="f.id">{{ folderPath(f.id, store.folders).map((p) => p.name).join(' / ') }}</option>
          <option value="">No project</option>
        </select>
        <div class="dv-form-row"><button type="button" class="dv-quiet" @click="creating = false">Cancel</button><button type="submit" class="dv-go" :disabled="!form.name.trim()">Create</button></div>
      </form>
      <p v-if="error" class="dv-error" role="alert">{{ error }}</p>
      <div class="dv-scroll">
        <p v-if="loaded && !all.length && !creating" class="dv-none">No diagrams yet. Create one for a project, then open a step to draw what happens inside it.</p>
        <section v-for="g in groups" :key="g.id ?? 'none'" class="dv-group">
          <h3>{{ g.label }}</h3>
          <div v-for="{ d, depth } in rows(null, g.id, 0)" :key="d.id" class="dv-row" :class="{ on: store.diagramTabs.includes(d.id), sub: depth > 0 }" :style="{ '--depth': depth }">
            <template v-if="renaming === d.id">
              <input v-model="renameText" class="dv-rename" type="text" maxlength="120" aria-label="New name" @keydown.enter="commitRename(d)" @keydown.esc="renaming = null" @blur="commitRename(d)">
            </template>
            <template v-else>
              <button class="dv-name" :title="d.name" @click="openDiagram(d.id)" @dblclick="startRename(d)">
                <svg v-if="depth" class="dv-zoom-icon" aria-hidden="true" viewBox="0 0 16 16"><path d="M3 3v6h8M8 6l3 3-3 3" /></svg>
                <span>{{ d.name }}</span><small v-if="countBelow(d)">{{ countBelow(d) }}</small>
              </button>
              <span v-if="confirmId === d.id" class="dv-confirm">
                <button class="dv-danger" @click="remove(d)">Delete{{ countBelow(d) ? ` +${countBelow(d)}` : '' }}</button>
                <button class="dv-quiet" @click="confirmId = null">Keep</button>
              </span>
              <span v-else class="dv-acts">
                <button title="Rename" aria-label="Rename" @click="startRename(d)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m10.5 3.5 2 2L6 12l-2.75.75L4 10z" /></svg></button>
                <button title="Duplicate with everything inside" aria-label="Duplicate" @click="duplicate(d)"><svg aria-hidden="true" viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="7" height="7" rx="1.5" /><path d="M10.5 3.5h-6a1 1 0 0 0-1 1v6" /></svg></button>
                <button title="Delete" aria-label="Delete" @click="confirmId = d.id"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 5h9M6.5 5V3.5h3V5M5 5l.5 8h5L11 5" /></svg></button>
              </span>
            </template>
          </div>
        </section>
      </div>
    </aside>
  </div>
</template>
