<script setup lang="ts">
import FloatMenu from './FloatMenu.vue'
import MenuItem from './MenuItem.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { DRIVER_LABEL, type DbConnection, type DbSchema } from '@shared/databases'
import CreateSchemaDialog from './CreateSchemaDialog.vue'
import CreateTableDialog from './CreateTableDialog.vue'
import DeleteTablesDialog from './DeleteTablesDialog.vue'
import ExportModelDialog from './ExportModelDialog.vue'
import { columnsOf, dbs, exportToModel, loadColumns, loadSchemas, openQuery, openTable, openTableEditor, refreshConnections, reloadConnection, removeConnection } from '../databases'
import { inDatabases } from '../store'
import DriverIcon from './DriverIcon.vue'

/**
 * The list of the database module: each connection is a container (like a group of sessions) that opens into its schemas and tables.
 * Click a table to see its first rows, the + on a connection for a blank SQL tab, right-click for the rest.
 */
const emit = defineEmits<{ create: []; edit: [c: DbConnection]; home: [] }>()
const open = reactive<Record<string, boolean>>({})
const schemaOpen = reactive<Record<string, boolean>>({}) // only an explicit false closes
const tableOpen = reactive<Record<string, boolean>>({})
const query = ref('')
const searching = ref(false)
const searchEl = ref<HTMLInputElement | null>(null)
const filtering = computed(() => !!query.value.trim())
async function openSearch() { searching.value = true; await nextTick(); searchEl.value?.focus() }
function closeSearch() { query.value = ''; searching.value = false }
const toggleSearch = () => (searching.value ? closeSearch() : void openSearch())

function toggle(c: DbConnection): void {
  open[c.id] = !open[c.id]
  if (open[c.id]) void loadSchemas(c.id)
}
const treeOf = (id: string) => dbs.trees[id]
const q = computed(() => query.value.trim().toLowerCase())
/** The schemas of a connection with only the tables that match the filter. */
const visible = (id: string): DbSchema[] => (treeOf(id)?.schemas ?? [])
  .map((s) => ({ ...s, tables: filtering.value ? s.tables.filter((t) => t.name.toLowerCase().includes(q.value)) : s.tables }))
  .filter((s) => !filtering.value || s.tables.length)
const tableCount = (id: string) => (treeOf(id)?.schemas ?? []).reduce((n, s) => n + s.tables.length, 0)
const isSchemaOpen = (c: DbConnection, s: DbSchema, many: boolean) => filtering.value || (schemaOpen[`${c.id}.${s.name}`] ?? (!many || s.name === 'public' || s.name === c.database))
const toggleSchema = (c: DbConnection, s: DbSchema, many: boolean) => { schemaOpen[`${c.id}.${s.name}`] = !isSchemaOpen(c, s, many) }
const tkey = (c: DbConnection, s: DbSchema, t: string) => `${c.id}.${s.name}.${t}`
function toggleTable(c: DbConnection, s: DbSchema, t: string): void {
  const k = tkey(c, s, t)
  tableOpen[k] = !tableOpen[k]
  if (tableOpen[k]) void loadColumns(c.id, s.name, t)
}
const isCurrent = (id: string) => inDatabases.value && dbs.tabs.some((t) => t.id === dbs.current && t.connId === id)

// right-click menu
const menu = ref<{ x: number; y: number; c: DbConnection; sure: boolean; schema?: string; table?: string } | null>(null)
function openMenu(e: MouseEvent, c: DbConnection, schema?: string, table?: string) { menu.value = { x: e.clientX, y: e.clientY, c, sure: false, ...(schema ? { schema } : {}), ...(table ? { table } : {}) } }
const closeMenu = () => { menu.value = null }
const copyText = (t: string) => { void window.navigator.clipboard.writeText(t) }
// selecting tables to delete: Ctrl/Cmd-click toggles, Shift-click takes a range; the selection lives in one schema
const sel = ref<{ connId: string; schema: string; names: string[]; anchor: string | null } | null>(null)
const isSel = (c: DbConnection, s: DbSchema, name: string): boolean => !!sel.value && sel.value.connId === c.id && sel.value.schema === s.name && sel.value.names.includes(name)
// the last table clicked (plain or Ctrl) is where a Shift-click starts its range, even when that first click only opened the editor
const anchor = ref<{ connId: string; schema: string; name: string } | null>(null)
function clickTable(e: MouseEvent, c: DbConnection, s: DbSchema, t: { name: string; kind: string }): void {
  if (t.kind === 'view') { sel.value = null; anchor.value = null; openTable(c.id, s.name, t.name); return }
  const here = sel.value && sel.value.connId === c.id && sel.value.schema === s.name ? sel.value : null
  const from = anchor.value && anchor.value.connId === c.id && anchor.value.schema === s.name ? anchor.value.name : null
  if (e.shiftKey && from) {
    const list = s.tables.filter((x) => x.kind === 'table').map((x) => x.name)
    const i = list.indexOf(from); const j = list.indexOf(t.name)
    if (i >= 0 && j >= 0) { const [lo, hi] = i < j ? [i, j] : [j, i]; sel.value = { connId: c.id, schema: s.name, names: list.slice(lo, hi + 1), anchor: from }; return }
  }
  anchor.value = { connId: c.id, schema: s.name, name: t.name }
  if (e.ctrlKey || e.metaKey) {
    const names = new Set(here?.names ?? [])
    if (names.has(t.name)) names.delete(t.name); else names.add(t.name)
    sel.value = names.size ? { connId: c.id, schema: s.name, names: [...names], anchor: t.name } : null
  } else { sel.value = null; openTableEditor(c.id, s.name, t.name) }
}
const isCurrentTable = (c: DbConnection, s: DbSchema, name: string): boolean => { const t = dbs.tabs.find((x) => x.id === dbs.current); return !!t?.table && t.connId === c.id && t.table.schema === s.name && t.table.name === name }
const deleting = ref<{ c: DbConnection; schema: string; tables: string[] } | null>(null)
const askDelete = (c: DbConnection, schema: string, tables: string[]) => { deleting.value = { c, schema, tables } }
const selConn = computed(() => (sel.value ? dbs.connections.find((x) => x.id === sel.value!.connId) ?? null : null))
const clearSel = () => { sel.value = null }
const onEsc = (e: KeyboardEvent): void => { if (e.key === 'Escape' && sel.value && !deleting.value) clearSel() }
onMounted(() => window.addEventListener('keydown', onEsc))
onBeforeUnmount(() => window.removeEventListener('keydown', onEsc))
const tableIsView = (c: DbConnection, schema?: string, table?: string): boolean => !!treeOf(c.id)?.schemas?.find((x) => x.name === schema)?.tables.find((x) => x.name === table && x.kind === 'view')
const menuSel = computed(() => { const m = menu.value; const v = sel.value; return m && v && m.table && m.c.id === v.connId && m.schema === v.schema && v.names.includes(m.table) && v.names.length > 1 ? v : null })
const creating = ref<DbConnection | null>(null)
const designing = ref<{ c: DbConnection; schema: string } | null>(null)
const exporting = ref<{ c: DbConnection; schema: DbSchema } | null>(null)
const startExport = (c: DbConnection, schema: string) => { const s = treeOf(c.id)?.schemas?.find((x) => x.name === schema); if (s) exporting.value = { c, schema: s } }
/** The one schema of a connection that has only one (its menu exports it directly); with several, you pick one from its own menu. */
const onlySchema = (c: DbConnection): string | null => { const s = treeOf(c.id)?.schemas; return s && s.length === 1 ? s[0]!.name : null }
async function act(fn: () => unknown) { const done = fn(); closeMenu(); await done }
const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenu() }
const refreshAll = () => { for (const c of dbs.connections) if (open[c.id]) void reloadConnection(c.id) }

onMounted(() => { void refreshConnections(); window.addEventListener('click', closeMenu); window.addEventListener('blur', closeMenu); window.addEventListener('keydown', onKey) })
onBeforeUnmount(() => { window.removeEventListener('click', closeMenu); window.removeEventListener('blur', closeMenu); window.removeEventListener('keydown', onKey) })
</script>

<template>
  <aside class="sidebar databases">
    <div class="sidebar-head">
      <span class="brand">Databases</span>
      <span class="head-count">{{ dbs.connections.length }}</span>
      <span class="head-tools">
        <button class="tool-btn" :class="{ on: searching }" :aria-expanded="searching" title="Filter tables" aria-label="Filter tables" @mousedown.prevent @click="toggleSearch">
          <svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="6.75" cy="6.75" r="4.25" /><path d="m10 10 3.25 3.25" /></svg>
        </button>
        <button class="tool-btn" title="Reload the tables of the open connections" aria-label="Reload the tables" @click="refreshAll">
          <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3" /></svg>
        </button>
        <button class="tool-btn" title="New connection" aria-label="New connection" @click="emit('create')">
          <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.25v9.5M3.25 8h9.5" /></svg>
        </button>
      </span>
    </div>

    <label v-if="searching" class="search-field">
      <svg class="search-icon" aria-hidden="true" viewBox="0 0 16 16"><circle cx="6.75" cy="6.75" r="4.25" /><path d="m10 10 3.25 3.25" /></svg>
      <input ref="searchEl" v-model="query" class="search" placeholder="Filter tables" aria-label="Filter tables" @keydown.esc.stop="query ? (query = '') : closeSearch()" @blur="!query && closeSearch()" />
      <button v-if="query" type="button" class="search-clear" title="Clear filter" aria-label="Clear filter" @click="query = ''"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>
    </label>

    <button class="sb-home" :class="{ on: !dbs.current }" :aria-current="!dbs.current ? 'page' : undefined" @click="emit('home')">
      <span class="sb-home-ico"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 7.75 8 3l5.5 4.75M4 6.75V13h8V6.75M6.75 13V9.75h2.5V13" /></svg></span>
      <span class="sb-home-name">Home</span>
    </button>

    <div class="session-groups" role="tree" aria-label="Connections">
      <div class="sb-list">
        <div v-for="c in dbs.connections" :key="c.id" class="sb-folder" :class="{ current: isCurrent(c.id) }">
          <div class="sb-folder-head" role="treeitem" tabindex="-1" :aria-expanded="!!open[c.id]" :title="`${DRIVER_LABEL[c.driver]} · ${c.user}@${c.host}:${c.port}`" @click="toggle(c)" @dblclick.stop="openQuery(c.id)" @contextmenu.prevent="openMenu($event, c)">
            <svg class="sb-chev" :class="{ collapsed: !open[c.id] }" aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 6.25 3.5 3.5 3.5-3.5" /></svg>
            <DriverIcon :driver="c.driver" />
            <span class="sb-folder-name">{{ c.name }}</span>
            <em v-if="c.readOnly" class="db-ro" title="Read-only">RO</em>
            <button class="sb-folder-add" title="New SQL tab on this connection" aria-label="New SQL tab" @click.stop="openQuery(c.id)" @dblclick.stop>
              <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.25v9.5M3.25 8h9.5" /></svg>
            </button>
            <span v-if="treeOf(c.id)?.schemas" class="sb-count">{{ tableCount(c.id) }}</span>
          </div>
          <div v-if="open[c.id]" class="sb-folder-body db-body">
            <p v-if="treeOf(c.id)?.loading && !treeOf(c.id)?.schemas" class="db-note"><i class="spin"></i>Connecting…</p>
            <div v-else-if="treeOf(c.id)?.error" class="db-fail" role="alert">
              <span>{{ treeOf(c.id)!.error }}</span>
              <span class="db-fail-acts"><button class="btn small" @click="reloadConnection(c.id)">Try again</button><button class="btn small" @click="emit('edit', c)">Edit</button></span>
            </div>
            <template v-else-if="treeOf(c.id)?.schemas">
              <p v-if="!visible(c.id).length" class="db-note">{{ filtering ? 'No table matches.' : 'No tables here.' }}</p>
              <template v-for="s in visible(c.id)" :key="s.name">
                <div v-if="(treeOf(c.id)?.schemas?.length ?? 0) > 1" class="db-schema-row">
                <button class="db-schema" :aria-expanded="isSchemaOpen(c, s, true)" :title="`${s.name}: click to fold, + for a SQL tab of only this schema`" @click="toggleSchema(c, s, true)" @contextmenu.prevent.stop="openMenu($event, c, s.name)">
                  <svg class="sb-chev" :class="{ collapsed: !isSchemaOpen(c, s, true) }" aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 6.25 3.5 3.5 3.5-3.5" /></svg>
                  <span>{{ s.name }}</span><small>{{ s.tables.length }}</small>
                </button>
                  <button class="db-schema-add" :title="`New SQL tab in ${s.name}: only its tables, no prefix`" :aria-label="`New SQL tab in ${s.name}`" @click.stop="openQuery(c.id, { schema: s.name })">+SQL</button>
                </div>
                <template v-if="isSchemaOpen(c, s, (treeOf(c.id)?.schemas?.length ?? 0) > 1)">
                  <template v-for="t in s.tables" :key="t.name">
                    <div class="db-table" :class="{ view: t.kind === 'view', sel: isSel(c, s, t.name), current: isCurrentTable(c, s, t.name) }" role="treeitem" :aria-expanded="!!tableOpen[tkey(c, s, t.name)]" :title="t.kind === 'view' ? `Click: its rows. Right-click: more` : `Click to edit ${t.name}. Ctrl/⌘-click or Shift-click to select several (to delete). Right-click: more`" @click="clickTable($event, c, s, t)" @contextmenu.prevent.stop="openMenu($event, c, s.name, t.name)">
                      <button class="db-cols" :title="tableOpen[tkey(c, s, t.name)] ? 'Hide the columns' : 'Show the columns'" :aria-label="`Columns of ${t.name}`" @click.stop="toggleTable(c, s, t.name)">
                        <svg class="sb-chev" :class="{ collapsed: !tableOpen[tkey(c, s, t.name)] }" aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 6.25 3.5 3.5 3.5-3.5" /></svg>
                      </button>
                      <svg v-if="t.kind === 'view'" class="db-ico" aria-hidden="true" viewBox="0 0 16 16"><path d="M1.75 8S4 4 8 4s6.25 4 6.25 4-2.25 4-6.25 4S1.75 8 1.75 8z" /><circle cx="8" cy="8" r="1.75" /></svg>
                      <svg v-else class="db-ico" aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M2 6.5h12M6.5 6.5V13" /></svg>
                      <span class="db-name">{{ t.name }}</span>
                    </div>
                    <div v-if="tableOpen[tkey(c, s, t.name)]" class="db-columns">
                      <span v-if="columnsOf(c.id, s.name, t.name) === 'loading' || !columnsOf(c.id, s.name, t.name)" class="db-col muted">…</span>
                      <span v-for="col in (columnsOf(c.id, s.name, t.name) as Exclude<ReturnType<typeof columnsOf>, 'loading' | undefined>) ?? []" :key="col.name" class="db-col" :title="`${col.name} ${col.type}${col.nullable ? '' : ' not null'}${col.pk ? ' primary key' : ''}`">
                        <b v-if="col.pk" class="pk">PK</b><b v-else class="pk none"></b>
                        <span class="cn">{{ col.name }}</span><span class="ct">{{ col.type }}</span>
                      </span>
                    </div>
                  </template>
                </template>
              </template>
            </template>
          </div>
        </div>
      </div>

      <div v-if="!dbs.connections.length" class="empty-state">
        <strong>No connections yet</strong>
        <span>Add a PostgreSQL or MySQL server to look inside it.</span>
        <button class="btn primary small" @click="emit('create')">New connection</button>
      </div>
    </div>

    <FloatMenu v-if="menu && menu.table" :x="menu.x" :y="menu.y" :title="menu.table" :subtitle="menu.schema">
      <template #icon><DriverIcon :driver="menu.c.driver" /></template>
      <MenuItem hint="the first rows, in a SQL tab" @click="act(() => openTable(menu!.c.id, menu!.schema!, menu!.table!))">
        <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M2 6.5h12M6.5 6.5V13" /></svg></template>
        Show rows
      </MenuItem>
      <MenuItem @click="act(() => openQuery(menu!.c.id, { schema: menu!.schema! }))">
        <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 3.5h11v9h-11zM2.5 6.5h11M5.5 9.5h3" /></svg></template>
        New SQL tab in {{ menu.schema }}
      </MenuItem>
      <MenuItem @click="act(() => copyText(menu!.table!))">
        <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></svg></template>
        Copy name
      </MenuItem>
      <template v-if="!tableIsView(menu.c, menu.schema, menu.table)">
        <div class="menu-sep"></div>
        <MenuItem v-if="menuSel" danger @click="act(() => askDelete(menu!.c, menu!.schema!, menuSel!.names))">
          <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8.5h5l.5-8.5" /></svg></template>
          Delete {{ menuSel.names.length }} selected tables…
        </MenuItem>
        <MenuItem v-else danger @click="act(() => askDelete(menu!.c, menu!.schema!, [menu!.table!]))">
          <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8.5h5l.5-8.5" /></svg></template>
          Delete table…
        </MenuItem>
      </template>
    </FloatMenu>
    <FloatMenu v-else-if="menu" :x="menu.x" :y="menu.y" :title="menu.schema ?? menu.c.name" :subtitle="menu.schema ? menu.c.name : DRIVER_LABEL[menu.c.driver]">
      <template #icon><DriverIcon :driver="menu.c.driver" /></template>
      <MenuItem :hint="menu.schema ? `only ${menu.schema}, no prefix` : undefined" @click="act(() => openQuery(menu!.c.id, menu!.schema ? { schema: menu!.schema } : {}))">
        <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 3.5h11v9h-11zM2.5 6.5h11M5.5 9.5h3" /></svg></template>
        New SQL tab
      </MenuItem>
      <MenuItem v-if="!menu.schema" :hint="menu.c.driver === 'mysql' ? 'an empty database on this server' : 'an empty schema in this database'" @click="act(() => { creating = menu!.c })">
        <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><ellipse cx="7" cy="3.75" rx="4.5" ry="1.75" /><path d="M2.5 3.75v8c0 1 2 1.75 4.5 1.75M2.5 7.75c0 1 2 1.75 4.5 1.75M11.5 3.75v3.5" /><path d="M12.25 9.5v5M9.75 12h5" /></svg></template>
        {{ menu.c.driver === 'mysql' ? 'New database…' : 'New schema…' }}
      </MenuItem>
      <MenuItem v-if="menu.schema || onlySchema(menu.c)" hint="columns, keys, defaults" @click="act(() => { designing = { c: menu!.c, schema: menu!.schema ?? onlySchema(menu!.c)! } })">
        <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M2 6.5h12M6.5 6.5V13M11.5 8.5v4M9.5 10.5h4" /></svg></template>
        New table…
      </MenuItem>
      <MenuItem v-if="menu.schema || onlySchema(menu.c)" hint="pick tables, get a diagram" @click="act(() => startExport(menu!.c, menu!.schema ?? onlySchema(menu!.c)!))">
        <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><rect x="1.75" y="2.5" width="5" height="4" rx="1" /><rect x="9.25" y="9.5" width="5" height="4" rx="1" /><path d="M4.25 6.5v3.25h5M7.5 11.5" /></svg></template>
        Export to a data model…
      </MenuItem>
      <div class="menu-sep"></div>
      <MenuItem @click="act(() => { open[menu!.c.id] = true; return reloadConnection(menu!.c.id) })">
        <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3" /></svg></template>
        Reload tables
      </MenuItem>
      <MenuItem v-if="!menu.schema" @click="act(() => emit('edit', menu!.c))">
        <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m3 13 .6-2.8 6.6-6.6a1.4 1.4 0 0 1 2 0l.2.2a1.4 1.4 0 0 1 0 2L5.8 12.4z" /></svg></template>
        Edit connection
      </MenuItem>
      <template v-if="!menu.schema">
        <div class="menu-sep"></div>
        <MenuItem v-if="!menu.sure" danger @click="menu.sure = true">
          <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8.5h5l.5-8.5" /></svg></template>
          Delete…
        </MenuItem>
        <MenuItem v-else danger @click="act(() => removeConnection(menu!.c.id))">
          <template #icon><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8.5h5l.5-8.5" /></svg></template>
          Click again to delete it
        </MenuItem>
      </template>
    </FloatMenu>
    <div v-if="sel && selConn" class="sb-selbar" role="status">
      <span>{{ sel.names.length }} selected in {{ sel.schema }}</span>
      <button class="btn small" @click="clearSel">Clear</button>
      <button class="btn small danger-solid" @click="askDelete(selConn, sel.schema, sel.names)">Delete…</button>
    </div>
  </aside>
  <CreateSchemaDialog v-if="creating" :connection="creating" @close="creating = null" @created="(n) => { open[creating!.id] = true }" />
  <CreateTableDialog v-if="designing" :connection="designing.c" :schema="designing.schema" @close="designing = null" />
  <DeleteTablesDialog v-if="deleting" :connection="deleting.c" :schema="deleting.schema" :tables="deleting.tables" @close="deleting = null" @done="clearSel" />
  <ExportModelDialog v-if="exporting" :schema="exporting.schema" :connection="exporting.c.name" @close="exporting = null" @confirm="(p) => { const e = exporting!; exporting = null; void exportToModel(e.c.id, e.schema.name, { ...(p.tables ? { tables: p.tables } : {}), related: p.related, name: p.name }) }" />
</template>
