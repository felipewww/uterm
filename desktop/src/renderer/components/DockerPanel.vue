<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { removalCommands, type DockerAction, type DockerContainer, type DockerDetails, type DockerList, type DockerRemoval, type DockerStats } from '@shared/docker'
import { assign, bytes, hostPorts, imageSize, matching, parseGroups, shortFolder, removeGroup, runLine, sections, staleness } from '../dockerGroups'
import { notify, openLogs } from '../store'

const KEY = 'echo-term.docker-groups.v1'
const read = () => { try { return localStorage.getItem(KEY) } catch { return null } }
const g = reactive(parseGroups(read()))
watch(g, (v) => { try { localStorage.setItem(KEY, JSON.stringify(v)) } catch { /* storage unavailable */ } }, { deep: true })

const data = ref<DockerList | null>(null)
const busy = reactive<Record<string, boolean>>({})
// search: hidden behind its button, like the sessions filter; while searching, folded groups open and empty ones hide
const searching = ref(false)
const query = ref('')
const searchInput = ref<HTMLInputElement | null>(null)
function toggleSearch() {
  searching.value = !searching.value
  if (searching.value) void nextTick(() => searchInput.value?.focus())
  else query.value = ''
}
const found = computed(() => matching(data.value?.containers ?? [], query.value))
const list = computed(() => sections(found.value, g).filter((sec) => !query.value.trim() || sec.items.length))

let timer: number | undefined
let reading = false
async function poll() {
  if (reading || document.visibilityState === 'hidden') return
  reading = true
  try { data.value = await window.echo.docker.list() as DockerList } catch (e) { data.value = { containers: [], error: (e as Error).message } } finally { reading = false }
}

// usage is slower to measure than the list, so it has its own pace
const stats = ref<DockerStats>({ usage: {}, images: {} })
let statsTimer: number | undefined
let measuring = false
async function measure() {
  if (measuring || document.visibilityState === 'hidden') return
  measuring = true
  try { stats.value = await window.echo.docker.stats() as DockerStats } catch { /* the list says what is wrong */ } finally { measuring = false }
}
onMounted(() => { void poll(); void measure(); timer = window.setInterval(poll, 3000); statsTimer = window.setInterval(measure, 5000) })
onBeforeUnmount(() => { clearInterval(timer); clearInterval(statsTimer) })

const totals = computed(() => {
  const all = data.value?.containers ?? []
  const used = all.filter((c) => c.state === 'running').map((c) => stats.value.usage[c.name]).filter((u) => !!u)
  return { running: all.filter((c) => c.state === 'running').length, all: all.length, measured: used.length > 0, cpu: used.reduce((n, u) => n + u.cpu, 0), mem: used.reduce((n, u) => n + u.memBytes, 0) }
})
const usageOf = (c: DockerContainer) => (c.state === 'running' ? stats.value.usage[c.name] : undefined)

const isUp = (c: DockerContainer) => ['running', 'restarting', 'paused'].includes(c.state)
const doing = reactive<Record<string, string>>({})
const DOING: Record<DockerAction, string> = { start: 'Starting…', stop: 'Stopping…' }
const clean = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
async function toggle(c: DockerContainer) {
  const action: DockerAction = isUp(c) ? 'stop' : 'start'
  busy[c.id] = true; doing[c.id] = DOING[action]
  try { await window.echo.docker.action({ id: c.id, action }) } catch (e) { notify('error', `Could not ${action} ${c.name}: ${clean(e)}`, 8000) }
  await poll()
  delete busy[c.id]
}

// acting on containers is always on the checked ones (any of them can be grouped; only stopped ones can be deleted)
const picked = reactive<Record<string, boolean>>({})
const selected = computed(() => (data.value?.containers ?? []).filter((c) => picked[c.id] && !busy[c.id]))
const deletable = computed(() => selected.value.filter((c) => !isUp(c)))
const clearPicked = () => { for (const k of Object.keys(picked)) delete picked[k] }

async function openFolder(c: DockerContainer) {
  try { await window.echo.docker.openFolder({ id: c.id }) } catch (e) { notify('error', `Could not open the folder: ${clean(e)}`, 8000) }
}

function showLogs() { openLogs(selected.value.map((c) => c.name)); clearPicked() }

async function logsOutside(c: DockerContainer) {
  try { notify('info', `Opened in ${await window.echo.docker.logsExternal({ name: c.name })}.`, 4000) } catch (e) { notify('error', `Could not open a terminal: ${clean(e)}`, 8000) }
}

// deleting: always through a dialog that lists, to the letter, the commands that will run
const removal = ref<{ ids: string[]; list: DockerDetails[] } | null>(null)
const what = reactive<DockerRemoval>({ image: false, volumes: false })
const commands = computed(() => (removal.value ? removalCommands(removal.value.list, what).map((args) => `docker ${args.join(' ')}`) : []))
const volumeCount = computed(() => new Set(removal.value?.list.flatMap((d) => d.volumes)).size)
const imageNames = computed(() => [...new Set(removal.value?.list.map((d) => d.image).filter(Boolean))])
const cancelBtn = ref<HTMLButtonElement | null>(null)
// the dialog stays open while docker works, and keeps whatever it complained about
const removing = ref(false)
const failure = ref('')
const kept = computed(() => {
  const list = removal.value?.list ?? []
  const volumes = what.volumes ? list.flatMap((d) => d.keptVolumes ?? []).map((v) => `volume ${v}`) : []
  const images = what.image ? list.map((d) => d.keptImage ?? '').filter(Boolean).map((i) => `image ${i}`) : []
  return [...new Set([...volumes, ...images])]
})
function closeRemoval() { if (!removing.value) { removal.value = null; failure.value = '' } }
async function askRemove(containers: DockerContainer[]) {
  if (!containers.length) return
  const ids = containers.map((c) => c.id)
  try {
    const details = await window.echo.docker.details({ ids }) as DockerDetails[]
    what.image = false; what.volumes = false // nothing extra unless ticked, every time
    failure.value = ''
    removal.value = { ids, list: details }
    await nextTick()
    cancelBtn.value?.focus()
  } catch (e) { notify('error', `Could not read the containers: ${clean(e)}`, 8000) }
}
async function confirmRemove() {
  const r = removal.value
  if (!r || removing.value) return
  removing.value = true; failure.value = ''
  for (const id of r.ids) { busy[id] = true; doing[id] = 'Deleting…' }
  // plain copies: what lives in a ref is a Proxy, which cannot be sent to the main process
  try { await window.echo.docker.remove({ ids: [...r.ids], image: what.image, volumes: what.volumes }) } catch (e) { failure.value = clean(e) }
  await poll()
  for (const id of r.ids) delete busy[id]
  for (const d of r.list) if (!data.value?.containers.some((x) => x.name === d.name)) assign(g, d.name, null)
  clearPicked()
  removing.value = false
  if (!failure.value) removal.value = null
  else void nextTick(() => document.querySelector('.dk-modal .modal-actions')?.scrollIntoView({ block: 'end' })) // the error must be in sight
}

// groups
const editing = ref<string | null>(null)
const editText = ref('')
function rename(id: string, name: string) { editing.value = id; editText.value = name; void nextTick(() => (document.querySelector('.dk-group-input') as HTMLInputElement | null)?.select()) }
function commit() {
  const group = g.groups.find((x) => x.id === editing.value)
  editing.value = null
  if (group && editText.value.trim()) group.name = editText.value.trim().slice(0, 40)
}
function newGroup() {
  const group = { id: crypto.randomUUID(), name: `Group ${g.groups.length + 1}` }
  g.groups.push(group)
  rename(group.id, group.name)
}

// groups are given to whatever is checked, from the bar at the bottom
const menu = ref<{ left: number; bottom: number } | null>(null)
function openMenu(e: MouseEvent) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  menu.value = { left: Math.min(r.left, window.innerWidth - 230), bottom: window.innerHeight - r.top + 6 }
}
const closeMenu = () => { menu.value = null }
const anyGrouped = computed(() => selected.value.some((c) => g.groups.some((x) => x.id === g.members[c.name])))
const allIn = (groupId: string) => selected.value.every((c) => g.members[c.name] === groupId)
function moveTo(groupId: string | null) {
  for (const c of selected.value) assign(g, c.name, groupId)
  closeMenu(); clearPicked()
}
function moveToNewGroup() {
  closeMenu()
  newGroup()
  moveTo(g.groups[g.groups.length - 1]!.id)
}
const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenu() }
onMounted(() => { window.addEventListener('click', closeMenu); window.addEventListener('blur', closeMenu); window.addEventListener('keydown', onKey) })
onBeforeUnmount(() => { window.removeEventListener('click', closeMenu); window.removeEventListener('blur', closeMenu); window.removeEventListener('keydown', onKey) })
</script>

<template>
  <div class="docker">
    <header class="dk-head">
      <h3>Containers</h3>
      <span class="dk-tools">
        <button class="dk-group-btn" :class="{ on: searching }" title="Search containers" aria-label="Search containers" :aria-pressed="searching" @click="toggleSearch"><svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4" /><path d="m10 10 3.5 3.5" /></svg></button>
        <button class="btn ghost" title="New group" @click="newGroup">+ Group</button>
      </span>
    </header>
    <input v-if="searching" ref="searchInput" v-model="query" class="dk-search" placeholder="Name, image or folder" aria-label="Search containers" @keydown.esc="toggleSearch" />
    <div v-if="data && !data.error && totals.all" class="dk-totals">
      <span><b>{{ totals.running }}</b>/{{ totals.all }} running</span>
      <template v-if="totals.measured"><span>CPU <b>{{ totals.cpu.toFixed(1) }}%</b></span><span>MEM <b>{{ bytes(totals.mem) }}</b></span></template>
    </div>
    <p v-if="!data" class="muted">Asking Docker…</p>
    <p v-else-if="data.error" class="dk-empty">{{ data.error }}</p>
    <p v-else-if="!data.containers.length && !g.groups.length" class="dk-empty">No containers on this machine.</p>
    <p v-else-if="query.trim() && !found.length" class="dk-empty">No container matches “{{ query.trim() }}”.</p>
    <template v-else>
      <section v-for="sec in list" :key="sec.group?.id ?? 'none'" class="dk-section">
        <div v-if="sec.group" class="dk-group">
          <input v-if="editing === sec.group.id" v-model="editText" class="dk-group-input" aria-label="Group name" @keydown.enter="commit" @keydown.esc="editing = null" @blur="commit" />
          <button v-else class="dk-group-name" :aria-expanded="!sec.group.collapsed" title="Click to fold · double-click to rename" @click="sec.group.collapsed = !sec.group.collapsed" @dblclick="rename(sec.group.id, sec.group.name)">
            <svg aria-hidden="true" viewBox="0 0 16 16" :class="{ folded: sec.group.collapsed }"><path d="m4.5 6.25 3.5 3.5 3.5-3.5" /></svg>
            {{ sec.group.name }}<small>{{ sec.items.filter(isUp).length }}/{{ sec.items.length }}</small>
          </button>
          <button class="dk-group-btn" title="Rename group" aria-label="Rename group" @click="rename(sec.group.id, sec.group.name)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m10.5 3 2.5 2.5L6 12.5l-3 .5.5-3z" /></svg></button>
          <button class="dk-group-btn" title="Delete group (keeps the containers)" aria-label="Delete group" @click="removeGroup(g, sec.group.id)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></svg></button>
        </div>
        <div v-else-if="g.groups.length" class="dk-group"><span class="dk-group-name">Ungrouped</span></div>
        <template v-if="!sec.group?.collapsed || query.trim()">
          <p v-if="sec.group && !sec.items.length" class="dk-hint">Empty. Check containers, then “Move to group”.</p>
          <ul class="dk-list">
            <li v-for="c in sec.items" :key="c.id" class="dk-item" :class="{ up: isUp(c), picked: picked[c.id] }">
              <div class="dk-top">
                <button class="dk-check" :class="{ on: picked[c.id] }" role="checkbox" :aria-checked="!!picked[c.id]" :disabled="!!busy[c.id]" :aria-label="`Select ${c.name}`" @click="picked[c.id] = !picked[c.id]">
                  <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 8.25 2.75 2.75L12 5.5" /></svg>
                </button>
                <span class="dk-name" :title="c.name">{{ c.name }}</span>
                <button v-if="isUp(c)" class="cmd-act" title="Logs" :aria-label="`Logs of ${c.name}`" @click="openLogs([c.name])"><svg aria-hidden="true" viewBox="0 0 16 16" class="dk-logs-icon"><path d="M3 4h10M3 6.75h7M3 9.5h10M3 12.25h5" /></svg></button>
                <button v-if="isUp(c)" class="cmd-act" title="Open the logs in your system terminal" :aria-label="`Logs of ${c.name} in the system terminal`" @click="logsOutside(c)"><svg aria-hidden="true" viewBox="0 0 16 16" class="dk-logs-icon"><rect x="2" y="3" width="12" height="10" rx="1.75" /><path d="m4.75 6.5 1.9 1.6-1.9 1.6M8.25 9.9h3" /></svg></button>
                <button class="cmd-act" :class="isUp(c) ? 'danger' : 'run'" :disabled="!!busy[c.id]" :title="isUp(c) ? 'Stop' : 'Start'" :aria-label="`${isUp(c) ? 'Stop' : 'Start'} ${c.name}`" @click="toggle(c)">
                  <svg v-if="isUp(c)" aria-hidden="true" viewBox="0 0 16 16"><rect x="4.5" y="4.5" width="7" height="7" rx="1" /></svg>
                  <svg v-else aria-hidden="true" viewBox="0 0 16 16"><path d="M5.5 3.5v9l7-4.5z" /></svg>
                </button>
              </div>
              <div class="dk-body">
                <span class="dk-image" :title="c.image"><span>{{ c.image }}</span><b v-if="imageSize(c.image, stats.images)">{{ imageSize(c.image, stats.images) }}</b></span>
                <button v-if="c.folder" class="dk-folder" :title="`Open ${c.folder}`" @click="openFolder(c)"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2 4.25h4l1.5 1.75H14v6.5H2z" /></svg><span>{{ shortFolder(c.folder) }}</span></button>
                <div v-if="hostPorts(c.ports) || usageOf(c)" class="dk-chips">
                  <span v-for="port in hostPorts(c.ports).split(' ').filter(Boolean)" :key="port">{{ port }}</span>
                  <template v-if="usageOf(c)"><span>CPU {{ usageOf(c)!.cpu.toFixed(1) }}%</span><span>{{ bytes(usageOf(c)!.memBytes) }}</span></template>
                </div>
                <span class="dk-age" :class="busy[c.id] ? null : staleness(c)" :title="c.status">{{ busy[c.id] ? doing[c.id] : runLine(c) }}</span>
              </div>
            </li>
          </ul>
        </template>
      </section>
    </template>
    <!-- stays in sight at the bottom while the list scrolls -->
    <div v-if="selected.length" class="dk-bar">
      <button class="dk-act" aria-haspopup="menu" @click.stop="openMenu">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2 4.25h4l1.5 1.75H14v6.5H2z" /></svg>Group {{ selected.length }}
      </button>
      <button class="dk-act" @click="showLogs">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 4h10M3 6.75h7M3 9.5h10M3 12.25h5" /></svg>Logs {{ selected.length }}
      </button>
      <button class="dk-act danger" :disabled="!deletable.length" :title="deletable.length ? (deletable.length < selected.length ? 'Running containers are left alone' : '') : 'Stop a container before deleting it'" @click="askRemove(deletable)">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 5h9M6.5 5V3.5h3V5M5 5l.5 7.5h5L11 5" /></svg>Delete {{ deletable.length || '' }}
      </button>
    </div>
    <Teleport to="body">
      <div v-if="menu" class="menu" role="menu" :style="{ left: menu.left + 'px', bottom: menu.bottom + 'px' }" @click.stop @contextmenu.prevent>
        <div class="menu-label">Move to</div>
        <button v-for="group in g.groups" :key="group.id" class="menu-item" role="menuitem" @click="moveTo(group.id)">{{ group.name }}<span v-if="allIn(group.id)" class="menu-check">✓</span></button>
        <button class="menu-item" role="menuitem" @click="moveToNewGroup">New group…</button>
        <template v-if="anyGrouped"><div class="menu-sep"></div><button class="menu-item" role="menuitem" @click="moveTo(null)">Remove from group</button></template>
      </div>
      <div v-if="removal" class="modal-backdrop" v-backdrop-close="closeRemoval" @keydown.esc="closeRemoval">
        <div class="modal dk-modal" role="alertdialog" aria-labelledby="dk-del-title">
          <h2 id="dk-del-title">Delete {{ removal.list.length === 1 ? 'container' : `${removal.list.length} containers` }}?</h2>
          <p><strong class="dk-names">{{ removal.list.map((d) => d.name).join(', ') }}</strong></p>
          <p>This cannot be undone.</p>
          <label class="dk-opt" :class="{ off: !volumeCount }">
            <input v-model="what.volumes" type="checkbox" :disabled="!volumeCount || removing || !!failure" />
            <span>Also delete the volumes ({{ volumeCount }})<small>{{ volumeCount ? 'The data in them is lost for good, e.g. a database.' : 'No volumes to delete.' }}</small></span>
          </label>
          <label class="dk-opt" :class="{ off: !imageNames.length }">
            <input v-model="what.image" type="checkbox" :disabled="!imageNames.length || removing || !!failure" />
            <span>Also delete the images ({{ imageNames.length }})<small>{{ imageNames.length ? imageNames.join(', ') : 'No image to delete.' }}</small></span>
          </label>
          <p class="dk-cmds-label">Commands that will run</p>
          <pre class="dk-cmds">{{ commands.join('\n') }}</pre>
          <p v-if="kept.length" class="muted dk-kept">Kept, because a container that stays uses them: {{ kept.join(', ') }}</p>
          <p class="muted">Folders of this machine mounted into the container are not touched.</p>
          <pre v-if="failure" class="dk-failure" role="alert">{{ failure }}</pre>
          <div class="modal-actions">
            <button ref="cancelBtn" class="btn" :disabled="removing" @click="closeRemoval">{{ failure ? 'Close' : 'Cancel' }}</button>
            <button v-if="!failure" class="btn danger" :disabled="removing" @click="confirmRemove">{{ removing ? 'Deleting…' : 'Delete' }}</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
