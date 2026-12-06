<script setup lang="ts">
import FloatMenu from './FloatMenu.vue'
import MenuItem from './MenuItem.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref } from 'vue'
import type { DiagramMeta } from '@shared/diagrams'
import { deleteDiagram, diagramFolders, inDiagrams, notify, openDiagram, refreshDiagrams, store } from '../store'
import SidebarNodes from './SidebarNodes.vue'
import { disableSync, enableSync, signedIn, sync, syncInfo, where } from '../sync'
import type { SidebarNode } from './sidebarTypes'

/**
 * The list of the diagrams module: diagrams and data models, in groups (folders) of their own. Same look and gestures as the sessions list:
 * drag into a group, double-click to rename, right-click for the menu. Zooms stay inside their diagram.
 */
const emit = defineEmits<{ create: [folderId?: string]; home: [] }>()
const query = ref('')
const searching = ref(false)
const searchEl = ref<HTMLInputElement | null>(null)
async function openSearch() { searching.value = true; await nextTick(); searchEl.value?.focus() }
function closeSearch() { query.value = ''; searching.value = false }
function toggleSearch() { if (searching.value) closeSearch(); else void openSearch() }
const collapsed = reactive<Record<string, boolean>>({}) // only an explicit `false` means open
const filtering = computed(() => !!query.value.trim())

const folderIds = computed(() => new Set(diagramFolders.value.map((f) => f.id)))
const parentOf = (f: { parentId: string | null }) => (f.parentId && folderIds.value.has(f.parentId) ? f.parentId : null)
const childFolders = (pid: string | null) => diagramFolders.value.filter((f) => parentOf(f) === pid)
const diagramNodes = (fid: string | null): SidebarNode[] => store.diagrams
  .filter((d) => !d.parentId && (fid ? d.folderId === fid : !d.folderId || !folderIds.value.has(d.folderId)))
  .filter((d) => !filtering.value || d.name.toLowerCase().includes(query.value.trim().toLowerCase()))
  .map((d): SidebarNode => ({ kind: 'diagram', key: 'd:' + d.id, d, zooms: store.diagrams.filter((z) => z.parentId === d.id).length }))
const countIn = (fid: string): number => diagramNodes(fid).length + childFolders(fid).reduce((n, c) => n + countIn(c.id), 0)
function isInside(candidate: string | null, id: string): boolean {
  for (let c = candidate, guard = 0; c && guard < 1000; guard++) {
    if (c === id) return true
    c = diagramFolders.value.find((f) => f.id === c)?.parentId ?? null
  }
  return false
}

const newFolder = ref<{ parentId: string | null; text: string } | null>(null)
const tree = computed<SidebarNode[]>(() => {
  const build = (pid: string | null): SidebarNode[] => {
    const out: SidebarNode[] = []
    if (newFolder.value && newFolder.value.parentId === pid) out.push({ kind: 'new', key: 'new', parentId: pid })
    for (const f of childFolders(pid)) {
      const count = countIn(f.id)
      if (filtering.value && !count) continue
      const key = 'f:' + f.id
      const isCollapsed = !filtering.value && collapsed[key] !== false
      const children: SidebarNode[] = isCollapsed ? [] : [...build(f.id), ...diagramNodes(f.id)]
      if (!isCollapsed && !filtering.value && children.length === 0) children.push({ kind: 'empty', key: 'e:' + f.id, folderId: f.id })
      out.push({ kind: 'folder', key, id: f.id, name: f.name, count, collapsed: isCollapsed, children })
    }
    return out
  }
  return build(null)
})
const looseNodes = computed(() => diagramNodes(null))
const total = computed(() => store.diagrams.filter((d) => !d.parentId).length)

// groups: create / rename / delete / move
const editingFolder = ref<string | null>(null)
const folderText = ref('')
const folderMenu = ref<{ x: number; y: number; id: string; name: string } | null>(null)
async function focusFolderInput() { await nextTick(); const el = document.querySelector<HTMLInputElement>('.sb-folder-input'); el?.focus(); el?.select() }
async function startNewFolder(parentId: string | null = null) { if (parentId) collapsed['f:' + parentId] = false; newFolder.value = { parentId, text: '' }; await focusFolderInput() }
async function commitNewFolder() {
  const n = newFolder.value
  newFolder.value = null
  if (n?.text.trim()) await window.echo.folders.create({ name: n.text.trim(), parentId: n.parentId, scope: 'diagrams' })
}
async function startRenameFolder(id: string, name: string) { editingFolder.value = id; folderText.value = name; await focusFolderInput() }
async function commitRenameFolder() {
  const id = editingFolder.value
  editingFolder.value = null
  if (id && folderText.value.trim()) await window.echo.folders.rename({ id, name: folderText.value.trim() })
}
async function deleteFolder(id: string) { await window.echo.folders.remove({ id }); await refreshDiagrams() }
async function moveFolder(id: string, parentId: string | null) {
  if (isInside(parentId, id)) return
  if (parentId) collapsed['f:' + parentId] = false
  await window.echo.folders.move({ id, parentId })
}
function folderOptions(exclude: string | null = null): Array<{ id: string; name: string; depth: number }> {
  const out: Array<{ id: string; name: string; depth: number }> = []
  const walk = (pid: string | null, depth: number) => { for (const f of childFolders(pid)) { if (f.id === exclude) continue; out.push({ id: f.id, name: f.name, depth }); walk(f.id, depth + 1) } }
  walk(null, 0)
  return out
}
const anyOpen = computed(() => diagramFolders.value.some((f) => collapsed['f:' + f.id] === false))
function toggleAllFolders() { const close = anyOpen.value; for (const f of diagramFolders.value) collapsed['f:' + f.id] = close }

// drag & drop: diagrams and groups onto a group, or onto the strip at the bottom (top level)
const dragId = ref<string | null>(null)
const dragKind = ref<'session' | 'folder' | 'diagram' | null>(null)
const dropKey = ref<string | null>(null)
function onDragStart(e: DragEvent, kind: 'session' | 'folder' | 'diagram', id: string) {
  dragId.value = id; dragKind.value = kind
  e.dataTransfer?.setData('text/plain', id)
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function onDragEnd() { dragId.value = null; dragKind.value = null; dropKey.value = null }
function onDragOver(e: DragEvent, key: string, folderId: string | null) {
  if (!dragId.value) return
  if (dragKind.value === 'folder' && isInside(folderId, dragId.value)) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  dropKey.value = key
}
async function onDrop(e: DragEvent, folderId: string | null) {
  e.preventDefault()
  const id = dragId.value; const kind = dragKind.value
  onDragEnd()
  if (!id) return
  if (kind === 'folder') await moveFolder(id, folderId)
  else if (kind === 'diagram') await moveDiagram(id, folderId)
}

// diagrams: right-click menu, rename in place, move by dragging or from the menu
const dmenu = ref<{ x: number; y: number; d: DiagramMeta; sure: boolean } | null>(null)
const editingDiagram = ref<string | null>(null)
const diagramText = ref('')
const oops = (e: unknown) => notify('error', (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
async function moveDiagram(id: string, folderId: string | null) {
  if (folderId) collapsed['f:' + folderId] = false
  try { await window.echo.diagrams.setFolder({ id, folderId }); await refreshDiagrams() } catch (e) { oops(e) }
}
function openDiagramMenu(e: MouseEvent, d: DiagramMeta) {
  folderMenu.value = null
  dmenu.value = { x: Math.min(e.clientX, window.innerWidth - 220), y: Math.min(e.clientY, window.innerHeight - 330), d, sure: false }
}
function startRenameDiagram(d: DiagramMeta) { editingDiagram.value = d.id; diagramText.value = d.name; void nextTick(() => (document.querySelector('.sb-diagram-input') as HTMLInputElement | null)?.select()) }
async function commitRenameDiagram() {
  const id = editingDiagram.value; const name = diagramText.value.trim(); editingDiagram.value = null
  const d = store.diagrams.find((x) => x.id === id)
  if (!id || !d || !name || name === d.name) return
  try { await window.echo.diagrams.rename({ id, name }); await refreshDiagrams() } catch (e) { oops(e) }
}
async function duplicateDiagram(d: DiagramMeta) {
  try { const m = await window.echo.diagrams.duplicate({ id: d.id, name: `${d.name} copy`.slice(0, 120) }) as DiagramMeta | null; await refreshDiagrams(); if (m) openDiagram(m.id) } catch (e) { oops(e) }
}
async function removeDiagram(d: DiagramMeta) { try { await deleteDiagram(d.id) } catch (e) { oops(e) } }
const zoomsOf = (d: DiagramMeta) => store.diagrams.filter((z) => z.parentId === d.id).length

function openFolderMenu(e: MouseEvent, f: { id: string; name: string }) {
  dmenu.value = null
  folderMenu.value = { x: Math.min(e.clientX, window.innerWidth - 220), y: Math.min(e.clientY, window.innerHeight - 300), id: f.id, name: f.name }
}
const closeMenu = () => { folderMenu.value = null; dmenu.value = null }
async function act(fn: () => unknown) { const done = fn(); closeMenu(); await done }
function onWindowKey(e: KeyboardEvent) { if (e.key === 'Escape') closeMenu() }
provide('sbx', reactive({
  collapsed, dragId, dropKey, editingFolder, folderText, newFolder,
  startRenameFolder, commitRenameFolder, commitNewFolder, openFolderMenu, onDragStart, onDragOver, onDragEnd, onDrop,
  openDiagram, openDiagramMenu, startRenameDiagram, commitRenameDiagram, editingDiagram, diagramText,
  diagramOpen: (id: string) => inDiagrams.value && store.diagramId === id,
  addTitle: (name: string) => `New diagram or data model in ${name}`,
  createIn: (folderId: string) => { collapsed['f:' + folderId] = false; emit('create', folderId) }
}))
onMounted(() => { void refreshDiagrams(); window.addEventListener('click', closeMenu); window.addEventListener('blur', closeMenu); window.addEventListener('keydown', onWindowKey) })
onBeforeUnmount(() => { window.removeEventListener('click', closeMenu); window.removeEventListener('blur', closeMenu); window.removeEventListener('keydown', onWindowKey) })
</script>

<template>
  <aside class="sidebar diagrams">
    <div class="sidebar-head">
      <span class="brand">Diagrams</span>
      <span class="head-count">{{ total }}</span>
      <span class="head-tools">
        <button class="tool-btn" :class="{ on: searching }" :aria-expanded="searching" title="Filter diagrams" aria-label="Filter diagrams" @mousedown.prevent @click="toggleSearch">
          <svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="6.75" cy="6.75" r="4.25" /><path d="m10 10 3.25 3.25" /></svg>
        </button>
        <button v-if="diagramFolders.length" class="tool-btn" :title="anyOpen ? 'Collapse all groups' : 'Expand all groups'" :aria-label="anyOpen ? 'Collapse all groups' : 'Expand all groups'" @click="toggleAllFolders">
          <svg v-if="anyOpen" aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 3.5 3.5 3.5 3.5-3.5M4.5 12.5 8 9l3.5 3.5" /></svg>
          <svg v-else aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 7 3.5-3.5L11.5 7M4.5 9 8 12.5 11.5 9" /></svg>
        </button>
        <button class="tool-btn" title="New group" aria-label="New group" @click="startNewFolder(null)">
          <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2 4.25h4l1.5 1.75H14v6.5H2zM8 8v3M6.5 9.5h3" /></svg>
        </button>
      </span>
    </div>

    <label v-if="searching" class="search-field">
      <svg class="search-icon" aria-hidden="true" viewBox="0 0 16 16"><circle cx="6.75" cy="6.75" r="4.25" /><path d="m10 10 3.25 3.25" /></svg>
      <input ref="searchEl" v-model="query" class="search" placeholder="Filter diagrams" aria-label="Filter diagrams" @keydown.esc.stop="query ? (query = '') : closeSearch()" @blur="!query && closeSearch()" />
      <button v-if="query" type="button" class="search-clear" title="Clear filter" aria-label="Clear filter" @click="query = ''">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg>
      </button>
    </label>

    <button class="sb-home" :class="{ on: !store.diagramId }" :aria-current="!store.diagramId ? 'page' : undefined" @click="emit('home')">
      <span class="sb-home-ico"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 7.75 8 3l5.5 4.75M4 6.75V13h8V6.75M6.75 13V9.75h2.5V13" /></svg></span>
      <span class="sb-home-name">Home</span>
    </button>

    <div class="session-groups" role="listbox" aria-label="Diagrams">
      <div class="sb-list">
        <SidebarNodes :nodes="tree" />
        <div v-if="looseNodes.length" class="sb-loose" :class="{ spaced: tree.length }"><SidebarNodes :nodes="looseNodes" /></div>
        <div v-if="dragId" class="root-drop" :class="{ 'drop-target': dropKey === 'root-drop' }" @dragover="onDragOver($event, 'root-drop', null)" @dragleave="dropKey = null" @drop="onDrop($event, null)">Drop here for top level</div>
      </div>

      <div v-if="!tree.length && !looseNodes.length" class="empty-state">
        <template v-if="query">
          <strong>No matches</strong>
          <span>Nothing matches “{{ query }}”.</span>
          <button class="btn small" @click="query = ''">Clear filter</button>
        </template>
        <template v-else>
          <strong>Nothing here yet</strong>
          <span>Draw a flow or model your data.</span>
          <button class="btn primary small" @click="emit('create')">New diagram</button>
        </template>
      </div>
    </div>

    <FloatMenu v-if="dmenu" :x="dmenu.x" :y="dmenu.y">
      <MenuItem @click="act(() => openDiagram(dmenu!.d.id))">Open</MenuItem>
      <MenuItem @click="act(() => startRenameDiagram(dmenu!.d))">Rename</MenuItem>
      <MenuItem hint="with its sub-diagrams" @click="act(() => duplicateDiagram(dmenu!.d))">Duplicate</MenuItem>
      <template v-if="signedIn() && !dmenu.d.parentId">
        <MenuItem v-if="!syncInfo(dmenu.d.id)" hint="with its sub-diagrams" @click="act(() => enableSync([dmenu!.d.id]))">Sync to {{ where() }}</MenuItem>
        <template v-else>
          <MenuItem hint="keeps the copy there" @click="act(() => disableSync([dmenu!.d.id], false))">Stop syncing</MenuItem>
          <MenuItem danger @click="act(() => disableSync([dmenu!.d.id], true))">Remove from {{ where() }}</MenuItem>
          <MenuItem v-if="syncInfo(dmenu.d.id)?.state === 'conflict'" @click="act(() => { sync.conflictsOpen = true })">Resolve the conflict…</MenuItem>
        </template>
      </template>
      <div class="menu-sep"></div>
      <div class="menu-label">Move to group</div>
      <MenuItem v-for="f in folderOptions()" :key="f.id" :style="{ paddingLeft: 10 + f.depth * 12 + 'px' }" @click="act(() => moveDiagram(dmenu!.d.id, f.id))">
        {{ f.name }}<template #end><span v-if="dmenu.d.folderId === f.id" class="menu-check">✓</span></template>
      </MenuItem>
      <MenuItem v-if="dmenu.d.folderId" @click="act(() => moveDiagram(dmenu!.d.id, null))">Remove from group</MenuItem>
      <div class="menu-sep"></div>
      <MenuItem v-if="!dmenu.sure" danger @click="dmenu.sure = true">Delete…</MenuItem>
      <MenuItem v-else danger @click="act(() => removeDiagram(dmenu!.d))">Click again to delete{{ zoomsOf(dmenu.d) ? ` it and ${zoomsOf(dmenu.d)} ${zoomsOf(dmenu.d) === 1 ? 'zoom' : 'zooms'}` : '' }}</MenuItem>
    </FloatMenu>
    <FloatMenu v-if="folderMenu" :x="folderMenu.x" :y="folderMenu.y">
      <MenuItem @click="act(() => startNewFolder(folderMenu!.id))">New subgroup</MenuItem>
      <MenuItem @click="act(() => startRenameFolder(folderMenu!.id, folderMenu!.name))">Rename group</MenuItem>
      <div class="menu-sep"></div>
      <div class="menu-label">Move group to</div>
      <MenuItem @click="act(() => moveFolder(folderMenu!.id, null))">Top level</MenuItem>
      <MenuItem v-for="f in folderOptions(folderMenu.id)" :key="f.id" :style="{ paddingLeft: 10 + f.depth * 12 + 'px' }" @click="act(() => moveFolder(folderMenu!.id, f.id))">{{ f.name }}</MenuItem>
      <div class="menu-sep"></div>
      <MenuItem @click="act(() => deleteFolder(folderMenu!.id))">Delete group (contents move up)</MenuItem>
    </FloatMenu>
  </aside>
</template>
