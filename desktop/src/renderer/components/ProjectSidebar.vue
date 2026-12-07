<script setup lang="ts">
import { newTask, tasks } from '../tasks'
import { meetings, newMeeting } from '../meetings'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { AGENT_LABELS, CODING_AGENTS } from '@shared/types'
import { baseName, CONTEXT_DOC, dirName, stem, type KbDoc, type KbHit } from '@shared/projects'
import { activeTab, guard, newProjectSession, openProject, openTab, renameDiagram, renameSession, tilde, project, projects, refreshKb, refreshProjects } from '../projects'
import { dbs, refreshConnections } from '../databases'
import { createDiagramIn } from '../projectDiagrams'
import { notify, refreshDiagrams, store } from '../store'
import FloatMenu from './FloatMenu.vue'
import MenuItem from './MenuItem.vue'
import AgentIcon from './AgentIcon.vue'
import DriverIcon from './DriverIcon.vue'
import ProjectIcon from './ProjectIcon.vue'
import ProjectAvatar from './ProjectAvatar.vue'

/** The projects, and the explorer of the one on screen. */
type Section = 'kb' | 'diagrams' | 'models' | 'databases' | 'agents' | 'terminals'
const open = reactive<Record<Section, boolean>>({ kb: true, diagrams: true, models: false, databases: false, agents: true, terminals: true, ...JSON.parse(localStorage.getItem('uterm.project.sections') ?? '{}') })
watch(open, (v) => localStorage.setItem('uterm.project.sections', JSON.stringify(v)))
const p = project
const pid = computed(() => p.value?.id ?? '')

// ---- knowledge base tree
const closed = reactive(new Set<string>())
const kbRows = computed(() => {
  const listing = projects.kb[pid.value]
  if (!listing) return []
  const folders = new Set(listing.folders)
  for (const d of listing.docs) for (let f = dirName(d.path); f; f = dirName(f)) folders.add(f)
  const out: Array<{ path: string; depth: number; folder: boolean; doc?: KbDoc }> = []
  const walk = (dir: string, depth: number): void => {
    for (const f of [...folders].filter((x) => dirName(x) === dir).sort()) { out.push({ path: f, depth, folder: true }); if (!closed.has(f)) walk(f, depth + 1) }
    // the entry document comes first
    for (const d of listing.docs.filter((x) => dirName(x.path) === dir).sort((a, b) => Number(b.path === CONTEXT_DOC) - Number(a.path === CONTEXT_DOC) || a.path.localeCompare(b.path))) out.push({ path: d.path, depth, folder: false, doc: d })
  }
  walk('', 0)
  const entry = out.findIndex((r) => r.path === CONTEXT_DOC)
  if (entry > 0) out.unshift(...out.splice(entry, 1))
  return out
})
const query = ref('')
const hits = ref<KbHit[]>([])
watch(query, async (q) => {
  const id = pid.value
  const r = q.trim() && id ? await guard(() => window.echo.kb.search({ id, query: q }) as Promise<KbHit[]>) : []
  if (q === query.value) hits.value = r ?? []
})
function openEntry(row: { path: string; folder: boolean; doc?: KbDoc }): void {
  if (row.folder) { if (!closed.delete(row.path)) closed.add(row.path) }
  else if (row.doc!.kind === 'doc') openTab('doc', row.doc!.id)
  else void window.echo.kb.reveal({ id: pid.value, path: row.path })
}

// ---- asking for a name, and confirming a removal (Electron has no prompt())
const ask = ref<null | { title: string; value: string; ok: string; danger?: boolean; text?: string; run: (v: string) => Promise<unknown> }>(null)
const nameInput = ref<HTMLInputElement | null>(null)
// `autofocus` only works for the first element a page ever shows with it
watch(() => ask.value?.title, async (t) => { if (t) { await nextTick(); nameInput.value?.focus() } })
async function answer(): Promise<void> {
  const a = ask.value; if (!a) return
  ask.value = null
  await guard(() => a.run(a.value.trim()))
  await refreshKb(pid.value)
}
const md = (path: string): string => (/\.(md|markdown)$/i.test(path) ? path : `${path}.md`)
const renameOf = (id: string): void => { ask.value = { title: 'Rename diagram', value: store.diagrams.find((d) => d.id === id)?.name ?? '', ok: 'Rename', run: (v) => renameDiagram(id, v) } }
const reveal = (path: string): void => { void window.echo.kb.reveal({ id: pid.value, path }) }
const renameAgent = (id: string): void => { ask.value = { title: store.sessions.find((s) => s.id === id)?.agentType === 'shell' ? 'Rename terminal' : 'Rename agent', value: store.sessions.find((s) => s.id === id)?.title ?? '', ok: 'Rename', run: (v) => renameSession(id, v) } }
const newDoc = (folder: string): void => { ask.value = { title: 'New document', value: folder ? `${folder}/` : '', ok: 'Create', run: async (v) => { if (!v) return; const d = await window.echo.kb.create({ id: pid.value, path: md(v) }) as { id: string }; await refreshKb(pid.value); openTab('doc', d.id) } } }
const newFolder = (folder: string): void => { ask.value = { title: 'New folder', value: folder ? `${folder}/` : '', ok: 'Create', run: async (v) => { if (v) await window.echo.kb.mkdir({ id: pid.value, path: v }) } } }
function rename(path: string, folder: boolean): void {
  ask.value = { title: 'Rename or move', value: path, ok: 'Move', text: 'Links to it in other documents are updated.', run: async (v) => {
    if (!v || v === path) return
    const r = await window.echo.kb.move({ id: pid.value, from: path, to: folder ? v : md(v) }) as { rewritten: number }
    if (r.rewritten) notify('info', `Updated links in ${r.rewritten} document${r.rewritten === 1 ? '' : 's'}.`, 5000)
  } }
}
const remove = (path: string): void => { ask.value = { title: `Delete ${baseName(path)}?`, value: '', ok: 'Move to trash', danger: true, text: 'It goes to the system trash.', run: () => window.echo.kb.remove({ id: pid.value, path }) } }

const menu = ref<null | { x: number; y: number; kind: 'kb' | 'agent' | 'diagram' | 'session'; path: string; folder: boolean; doc?: KbDoc }>(null)
const show = (e: MouseEvent, kind: 'kb' | 'agent' | 'diagram' | 'session', path: string, folder: boolean, doc?: KbDoc): void => { e.preventDefault(); e.stopPropagation(); menu.value = { x: e.clientX, y: e.clientY, kind, path, folder, doc } }
// the menu closes first, so what was clicked is handed to the action
const act = (fn: (m: NonNullable<typeof menu.value>) => void): void => { const m = menu.value; menu.value = null; if (m) fn(m) }
const dismiss = (): void => { menu.value = null }
onMounted(() => { window.addEventListener('click', dismiss); void refreshProjects(); void refreshDiagrams(); void refreshConnections() })
onBeforeUnmount(() => window.removeEventListener('click', dismiss))
watch(pid, () => { query.value = '' })

// ---- associated resources
const mine = computed(() => store.diagrams.filter((d) => p.value?.diagramIds.includes(d.id)))
const flows = computed(() => mine.value.filter((d) => d.kind !== 'er'))
const models = computed(() => mine.value.filter((d) => d.kind === 'er'))
const connections = computed(() => dbs.connections.filter((c) => p.value?.connectionIds.includes(c.id)))
const sessions = computed(() => store.sessions.filter((s) => s.projectId === pid.value).sort((a, b) => b.lastActivityAt - a.lastActivityAt))
const picking = ref<null | 'flow' | 'er' | 'connection'>(null)
const choices = computed(() => picking.value === 'connection'
  ? dbs.connections.filter((c) => !p.value?.connectionIds.includes(c.id)).map((c) => ({ id: c.id, name: c.name }))
  : store.diagrams.filter((d) => !d.parentId && (d.kind === 'er') === (picking.value === 'er') && !p.value?.diagramIds.includes(d.id)))
async function link(kind: 'diagram' | 'connection', ref: string, on: boolean): Promise<void> {
  await guard(() => window.echo.projects.link({ id: pid.value, kind, ref, on }))
  await refreshProjects()
}
async function pickResource(id: string): Promise<void> { const kind = picking.value === 'connection' ? 'connection' : 'diagram'; picking.value = null; await link(kind, id, true) }
async function create(kind: 'flow' | 'er'): Promise<void> {
  picking.value = null
  const id = await guard(() => createDiagramIn(kind))
  if (id) { await link('diagram', id, true); openTab('diagram', id) }
}
const isActive = (kind: string, ref: string): boolean => activeTab.value?.kind === kind && activeTab.value.ref === ref
// coding agents and plain terminals are listed apart
const agents = computed(() => sessions.value.filter((s) => s.agentType !== 'shell'))
const terminals = computed(() => sessions.value.filter((s) => s.agentType === 'shell'))
const SECTIONS = [{ id: 'kb', label: 'Knowledge base', icon: 'book' }, { id: 'diagrams', label: 'Diagrams', icon: 'flow' }, { id: 'models', label: 'Data models', icon: 'model' }, { id: 'databases', label: 'Databases', icon: 'database' }, { id: 'agents', label: 'Agents', icon: 'bot' }, { id: 'terminals', label: 'Terminals', icon: 'agent' }] as const
const openTasks = computed(() => tasks.list.filter((t) => t.projectId === pid.value && t.status !== 'done').length)
const projectMeetings = computed(() => meetings.list.filter((m) => m.projectId === pid.value))
const meetingsOpen = ref(localStorage.getItem('uterm.project.meetings') === '1')
watch(meetingsOpen, (v) => localStorage.setItem('uterm.project.meetings', v ? '1' : '0'))
const count = computed<Record<Section, number>>(() => ({ kb: projects.kb[pid.value]?.docs.length ?? 0, diagrams: flows.value.length, models: models.value.length, databases: connections.value.length, agents: agents.value.length, terminals: terminals.value.length }))
</script>

<template>
  <!-- inside a project with its own colour, the sidebar takes it -->
  <aside class="sidebar pj-side" aria-label="Projects" :style="p?.color ? { '--pick-projects': p.color } : undefined">
    <header v-if="!p" class="pj-head">
      <h2>Projects</h2>
      <span class="pj-count">{{ projects.list.length }}</span>
      <span class="pj-grow"></span>
      <button type="button" class="pj-icon" :class="{ on: projects.overview }" title="Statistics of all projects" aria-label="Statistics of all projects" :aria-pressed="projects.overview" @click="projects.overview = !projects.overview"><ProjectIcon name="chart" /></button>
      <button type="button" class="pj-icon" title="New project" aria-label="New project" @click="projects.dialog = { mode: 'create' }"><ProjectIcon name="plus" /></button>
    </header>
    <header v-else class="pj-head">
      <button type="button" class="pj-icon" title="All projects" aria-label="All projects" @click="openProject(null)"><ProjectIcon name="back" /></button>
      <ProjectAvatar :name="p.name" :badge="p.badge" :color="p.color" small />
      <span class="pj-name" :title="p.name">{{ p.name }}</span>
      <button type="button" class="pj-icon" :class="{ on: isActive('stats', 'all') }" title="Statistics of this project" aria-label="Statistics of this project" @click="openTab('stats', 'all')"><ProjectIcon name="chart" /></button>
      <button type="button" class="pj-icon" title="Project settings" aria-label="Project settings" @click="projects.dialog = { mode: 'edit', id: p.id }"><ProjectIcon name="gear" /></button>
    </header>

    <div v-if="!p" class="pj-scroll">
      <button v-for="x in projects.list" :key="x.id" type="button" class="pj-project" @click="openProject(x.id)">
        <ProjectAvatar :name="x.name" :badge="x.badge" :color="x.color" />
        <span class="pj-text"><strong>{{ x.name }}</strong><small>{{ x.dir ? tilde(x.dir) : 'no folder on this computer' }}</small></span>
      </button>
      <p v-if="!projects.list.length" class="pj-empty">A project joins a folder, a knowledge base and its agents.</p>
    </div>

    <div v-else class="pj-scroll">
      <button type="button" class="pj-folder" :title="p.dir ?? 'Choose the folder in the project settings'" @click="projects.dialog = { mode: 'edit', id: p.id }">
        <ProjectIcon name="folder" /><span>{{ p.dir ? tilde(p.dir) : 'Choose a folder…' }}</span>
      </button>
      <button v-if="p.kbReady" type="button" class="pj-graph" :class="{ on: isActive('graph', 'all') }" title="See how the documents and diagrams connect" @click="openTab('graph', 'all')">
        <ProjectIcon name="graph" /><span><strong>Knowledge graph</strong><small>How everything connects</small></span><ProjectIcon name="chevron" />
      </button>
      <section v-for="s in SECTIONS" :key="s.id" class="pj-block">
        <div class="pj-section" :class="{ open: open[s.id] }">
          <button type="button" class="pj-toggle" :aria-expanded="open[s.id]" @click="open[s.id] = !open[s.id]">
            <ProjectIcon :name="s.icon" /><span>{{ s.label }}</span><em v-if="count[s.id]">{{ count[s.id] }}</em><ProjectIcon name="chevron" />
          </button>
          <button v-if="s.id === 'kb' && p.kbReady" type="button" class="pj-icon" title="New document or folder" aria-label="New document or folder" @click="show($event, 'kb', '', true)"><ProjectIcon name="plus" /></button>
          <button v-if="s.id === 'diagrams'" type="button" class="pj-icon" title="Add a diagram" aria-label="Add a diagram" @click="picking = 'flow'"><ProjectIcon name="plus" /></button>
          <button v-if="s.id === 'models'" type="button" class="pj-icon" title="Add a data model" aria-label="Add a data model" @click="picking = 'er'"><ProjectIcon name="plus" /></button>
          <button v-if="s.id === 'databases'" type="button" class="pj-icon" title="Associate a connection" aria-label="Associate a connection" @click="picking = 'connection'"><ProjectIcon name="plus" /></button>
          <button v-if="s.id === 'agents'" type="button" class="pj-icon" title="New agent" aria-label="New agent" @click="show($event, 'agent', '', true)"><ProjectIcon name="plus" /></button>
          <button v-if="s.id === 'terminals'" type="button" class="pj-icon" title="New terminal" aria-label="New terminal" @click="open.terminals = true; newProjectSession('shell')"><ProjectIcon name="plus" /></button>
        </div>

        <template v-if="open[s.id] && s.id === 'kb'">
          <p v-if="!p.kbReady" class="pj-empty">Not found: {{ p.kbPath }}</p>
          <template v-else>
            <input v-model="query" class="pj-search" type="search" placeholder="Search the documents" aria-label="Search the documents" />
            <template v-if="query">
              <button v-for="h in hits" :key="h.id" type="button" class="pj-item" @click="openTab('doc', h.id)"><ProjectIcon name="doc" /><span class="pj-text"><span>{{ h.path }}</span><small>{{ h.snippet }}</small></span></button>
              <p v-if="!hits.length" class="pj-empty">Nothing found.</p>
            </template>
            <template v-else>
              <button v-for="r in kbRows" :key="r.path" type="button" class="pj-item" :class="{ on: r.doc && isActive('doc', r.doc.id), entry: r.path === CONTEXT_DOC, folder: r.folder, closed: closed.has(r.path) }" :style="{ '--depth': r.depth }"
                :title="r.path === CONTEXT_DOC ? 'Where the project starts: agents read it first' : r.path" @click="openEntry(r)" @contextmenu="show($event, 'kb', r.path, r.folder, r.doc)">
                <ProjectIcon :name="r.folder ? 'chevron' : r.path === CONTEXT_DOC ? 'star' : r.doc!.kind === 'doc' ? 'doc' : 'image'" />
                <span class="pj-label">{{ r.folder || r.doc!.kind !== 'doc' ? baseName(r.path) : stem(r.path) }}</span>
              </button>
            </template>
          </template>
        </template>

        <template v-if="open[s.id] && (s.id === 'diagrams' || s.id === 'models')">
          <div v-for="d in s.id === 'diagrams' ? flows : models" :key="d.id" class="pj-line">
            <button type="button" class="pj-item" :class="{ on: isActive('diagram', d.id) }" title="Double-click or right-click to rename" @click="openTab('diagram', d.id)" @dblclick="renameOf(d.id)" @contextmenu="show($event, 'diagram', d.id, false)">
              <ProjectIcon :name="s.id === 'diagrams' ? 'flow' : 'model'" /><span class="pj-label">{{ d.name }}</span>
            </button>
            <button type="button" class="pj-icon quiet" title="Remove from the project (the diagram stays)" aria-label="Remove from the project" @click="link('diagram', d.id, false)"><ProjectIcon name="close" /></button>
          </div>
          <p v-if="!(s.id === 'diagrams' ? flows : models).length" class="pj-empty">None yet.</p>
        </template>

        <template v-if="open[s.id] && s.id === 'databases'">
          <div v-for="c in connections" :key="c.id" class="pj-line">
            <button type="button" class="pj-item" :class="{ on: isActive('query', c.id) }" @click="openTab('query', c.id)"><DriverIcon :driver="c.driver" /><span class="pj-label">{{ c.name }}</span></button>
            <button type="button" class="pj-icon quiet" title="Remove from the project (the connection stays)" aria-label="Remove from the project" @click="link('connection', c.id, false)"><ProjectIcon name="close" /></button>
          </div>
          <p v-if="!connections.length" class="pj-empty">None associated.</p>
        </template>

        <template v-if="open[s.id] && (s.id === 'agents' || s.id === 'terminals')">
          <button v-for="x in s.id === 'agents' ? agents : terminals" :key="x.id" type="button" class="pj-item" :class="{ on: isActive('session', x.id) }" title="Double-click or right-click to rename" @click="openTab('session', x.id)" @dblclick="renameAgent(x.id)" @contextmenu="show($event, 'session', x.id, false)">
            <AgentIcon :agent="x.agentType" /><span class="pj-label">{{ x.title }}</span><i class="pj-dot" :class="{ live: x.running, ask: x.needsAttention }"></i>
          </button>
          <p v-if="!(s.id === 'agents' ? agents : terminals).length" class="pj-empty">{{ s.id === 'agents' ? 'No agents yet.' : 'No terminals yet.' }}</p>
        </template>
      </section>

      <!-- the project's tasks and meetings have modules of their own: here they are only a way in, kept quiet at the end -->
      <section class="pj-block pj-quiet">
        <div class="pj-section">
          <button type="button" class="pj-toggle" :class="{ on: isActive('tasks', 'all') }" title="The tasks of this project" @click="openTab('tasks', 'all')">
            <ProjectIcon name="star" /><span>Tasks</span><em v-if="openTasks">{{ openTasks }}</em>
          </button>
          <button type="button" class="pj-icon" title="New task in this project" aria-label="New task" @click="newTask({ projectId: p!.id })"><ProjectIcon name="plus" /></button>
        </div>
      </section>
      <section class="pj-block pj-quiet">
        <div class="pj-section" :class="{ open: meetingsOpen }">
          <button type="button" class="pj-toggle" :aria-expanded="meetingsOpen" @click="meetingsOpen = !meetingsOpen">
            <ProjectIcon name="doc" /><span>Meetings</span><em v-if="projectMeetings.length">{{ projectMeetings.length }}</em><ProjectIcon name="chevron" />
          </button>
          <button type="button" class="pj-icon" title="Record a meeting of this project" aria-label="New recording" @click="newMeeting"><ProjectIcon name="plus" /></button>
        </div>
        <template v-if="meetingsOpen">
          <button v-for="m in projectMeetings.slice(0, 8)" :key="m.id" type="button" class="pj-item" :class="{ on: isActive('meeting', m.id) }" :title="m.title" @click="openTab('meeting', m.id)"><ProjectIcon name="doc" /><span class="pj-label">{{ m.title }}</span></button>
          <p v-if="!projectMeetings.length" class="pj-empty">None yet.</p>
        </template>
      </section>
    </div>

    <FloatMenu v-if="menu" :x="menu.x" :y="menu.y">
      <template v-if="menu.kind === 'agent'">
        <MenuItem v-for="a in CODING_AGENTS" :key="a" :disabled="store.agents[a] && !store.agents[a]!.installed" @click="act(() => newProjectSession(a))">{{ AGENT_LABELS[a].label }}</MenuItem>
      </template>
      <template v-else-if="menu.kind === 'session'">
        <MenuItem @click="act((m) => renameAgent(m.path))">Rename</MenuItem>
      </template>
      <template v-else-if="menu.kind === 'diagram'">
        <MenuItem @click="act((m) => renameOf(m.path))">Rename</MenuItem>
        <MenuItem @click="act((m) => link('diagram', m.path, false))">Remove from the project</MenuItem>
      </template>
      <template v-else>
        <MenuItem v-if="menu.folder" @click="act((m) => newDoc(m.path))">New document</MenuItem>
        <MenuItem v-if="menu.folder" @click="act((m) => newFolder(m.path))">New folder</MenuItem>
        <MenuItem v-if="menu.path === CONTEXT_DOC" @click="act((m) => reveal(m.path))">Show in the file manager</MenuItem>
        <MenuItem v-if="menu.doc?.kind === 'doc'" @click="act((m) => openTab('graph', m.doc!.id))">Show in the graph</MenuItem>
        <template v-if="menu.path && menu.path !== CONTEXT_DOC">
          <MenuItem @click="act((m) => rename(m.path, m.folder))">Rename or move</MenuItem>
          <MenuItem @click="act((m) => reveal(m.path))">Show in the file manager</MenuItem>
          <MenuItem danger @click="act((m) => remove(m.path))">Delete</MenuItem>
        </template>
      </template>
    </FloatMenu>

    <Teleport to="body">
      <div v-if="ask" class="modal-backdrop" v-backdrop-close="() => { ask = null }" @keydown.esc="ask = null">
        <form class="modal pj-dialog" @submit.prevent="answer">
          <h2>{{ ask.title }}</h2>
          <input v-if="!ask.danger" ref="nameInput" v-model="ask.value" :aria-label="ask.title" />
          <small v-if="ask.text">{{ ask.text }}</small>
          <div class="modal-actions">
            <button type="button" class="btn" @click="ask = null">Cancel</button>
            <button type="submit" class="btn" :class="ask.danger ? 'danger' : 'primary'">{{ ask.ok }}</button>
          </div>
        </form>
      </div>
      <div v-if="picking" class="modal-backdrop" v-backdrop-close="() => { picking = null }" @keydown.esc="picking = null">
        <div class="modal pj-dialog">
          <h2>{{ picking === 'connection' ? 'Associate a connection' : picking === 'er' ? 'Add a data model' : 'Add a diagram' }}</h2>
          <div class="pj-choices">
            <button v-for="c in choices" :key="c.id" type="button" class="pj-item" @click="pickResource(c.id)"><span>{{ c.name }}</span></button>
            <p v-if="!choices.length" class="pj-empty">Nothing left to add.</p>
          </div>
          <div class="modal-actions">
            <button type="button" class="btn" @click="picking = null">Cancel</button>
            <button v-if="picking !== 'connection'" type="button" class="btn primary" @click="create(picking)">Create new</button>
          </div>
        </div>
      </div>
    </Teleport>
  </aside>
</template>
