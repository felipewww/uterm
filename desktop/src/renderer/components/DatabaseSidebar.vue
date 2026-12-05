<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { DRIVER_LABEL, type DbConnection, type DbSchema } from '@shared/databases'
import { columnsOf, dbs, loadColumns, loadSchemas, openQuery, openTable, refreshConnections, reloadConnection, removeConnection } from '../databases'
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
const menu = ref<{ x: number; y: number; c: DbConnection; sure: boolean; schema?: string } | null>(null)
function openMenu(e: MouseEvent, c: DbConnection, schema?: string) { menu.value = { x: Math.min(e.clientX, window.innerWidth - 220), y: Math.min(e.clientY, window.innerHeight - 230), c, sure: false, ...(schema ? { schema } : {}) } }
const closeMenu = () => { menu.value = null }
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
                    <div class="db-table" :class="{ view: t.kind === 'view' }" role="treeitem" :aria-expanded="!!tableOpen[tkey(c, s, t.name)]" :title="`Click to see the first rows of ${t.name}`" @click="openTable(c.id, s.name, t.name)">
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

    <div v-if="menu" class="menu" role="menu" :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @click.stop @contextmenu.prevent>
      <button v-if="menu.schema" class="menu-item" role="menuitem" @click="act(() => openQuery(menu!.c.id, { schema: menu!.schema }))">New SQL tab in {{ menu.schema }}</button>
      <button class="menu-item" role="menuitem" @click="act(() => openQuery(menu!.c.id))">New SQL tab</button>
      <button class="menu-item" role="menuitem" @click="act(() => { open[menu!.c.id] = true; return reloadConnection(menu!.c.id) })">Reload tables</button>
      <button class="menu-item" role="menuitem" @click="act(() => emit('edit', menu!.c))">Edit connection</button>
      <div class="menu-sep"></div>
      <button v-if="!menu.sure" class="menu-item danger" role="menuitem" @click="menu.sure = true">Delete…</button>
      <button v-else class="menu-item danger" role="menuitem" @click="act(() => removeConnection(menu!.c.id))">Click again to delete it</button>
    </div>
  </aside>
</template>
