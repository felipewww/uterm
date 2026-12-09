<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ON_MAC, type SessionView } from '@shared/types'
import type { AnyAgentEvent } from '@shared/events'
import LogsView from './components/LogsView.vue'
import DiagramsView from './components/DiagramsView.vue'
import logoUrl from './assets/logo.png'
import DiagramSidebar from './components/DiagramSidebar.vue'
import SidePanel from './components/SidePanel.vue'
import NewSessionDialog from './components/NewSessionDialog.vue'
import ResizeHandle from './components/ResizeHandle.vue'
import AccountButton from './components/AccountButton.vue'
import ServiceStatus from './components/ServiceStatus.vue'
import SessionSidebar from './components/SessionSidebar.vue'
import SessionTabs from './components/SessionTabs.vue'
import ConnectionDialog from './components/ConnectionDialog.vue'
import DatabaseSidebar from './components/DatabaseSidebar.vue'
import DatabaseTabs from './components/DatabaseTabs.vue'
import DatabasesView from './components/DatabasesView.vue'
import ResultsDock from './components/ResultsDock.vue'
import SessionToolbar from './components/SessionToolbar.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import TerminalPane from './components/TerminalPane.vue'
import WelcomePanel from './components/WelcomePanel.vue'
import { installAudioPlayer } from './composables/useAudioPlayer'
import { cancelRecording, discardDraft, drafts, isRecording, recorder, startRecording, stopRecording, submitDraft } from './composables/useRecorder'
import { playChime } from './chime'
import { setOutputDevice } from './audioOutput'
import { chimeFor } from './notify'
import { isEditableTarget, isSendCombo, matchesShortcut, recordingKeyAction } from './shortcut'
import { initSync, sync } from './sync'
import ConflictDialog from './components/ConflictDialog.vue'
import { onSession, inDatabases, inDiagrams, inSessions, sideTabNow, selected, usd, openPage, ingestEvent, layout, markSpoken, notify, refreshDiagrams, resetActivity, refreshStatus, refreshUsage, removeSession, resetSidebar, setNatural, resizeActivity, resizeSidebar, store, upsertSession } from './store'
import { dbs, openQuery } from './databases'
import { activeTab, initProjects, inProjects, openProject, openSessionInProject, projects } from './projects'
import { initTasks, inTasks, newTask, showView, tasks } from './tasks'
import TaskDetails from './components/TaskDetails.vue'
import TaskDialog from './components/TaskDialog.vue'
import MeetingDialog from './components/MeetingDialog.vue'
import MeetingRecordBar from './components/MeetingRecordBar.vue'
import MeetingSidebar from './components/MeetingSidebar.vue'
import MeetingWorkspace from './components/MeetingWorkspace.vue'
import { inMeetings, initMeetings, meetings, newMeeting, showMeetings } from './meetings'
import TaskSidebar from './components/TaskSidebar.vue'
import TaskWorkspace from './components/TaskWorkspace.vue'
import ProjectDialog from './components/ProjectDialog.vue'
import ProjectSidebar from './components/ProjectSidebar.vue'
import ProjectTabs from './components/ProjectTabs.vue'
import ProjectWorkspace from './components/ProjectWorkspace.vue'
import { disposeTerminal, focusTerminal, writeTo } from './terminals'

const showNew = ref(false)
const newKind = ref<'agent' | 'terminal' | 'diagram' | 'model' | undefined>(undefined)
const newInFolder = ref<string | null>(null) // the sidebar folder whose "+" was clicked
const newScope = ref<'sessions' | 'diagrams'>('sessions')
function openNew(folderId?: string, kind?: 'agent' | 'terminal' | 'diagram' | 'model') { newInFolder.value = folderId ?? null; newKind.value = kind; newScope.value = inDiagrams.value ? 'diagrams' : 'sessions'; showNew.value = true }
// the database module: a connection is added or edited in its own dialog
const connDialog = ref<{ edit: import('@shared/databases').DbConnection | null } | null>(null)
const newConnection = () => { connDialog.value = { edit: null } }
const editConnection = (c: import('@shared/databases').DbConnection) => { connDialog.value = { edit: c } }
const showSettings = ref(false)
const settingsPane = ref<string | undefined>(undefined) // which pane the Settings dialog opens on
const settingsScope = ref<'agents' | undefined>(undefined) // the system's settings, or the Agents module's
const openSettings = (pane?: string, scope?: 'agents'): void => { settingsPane.value = pane; settingsScope.value = scope; showSettings.value = true }
const showSessionSettings = ref(false)
const offs: Array<() => void> = []
let statusTimer: number | undefined
let usageTimer: number | undefined

const cancelDelete = ref<HTMLButtonElement | null>(null)
watch(() => store.settings.speakerId, (id) => setOutputDevice(id ?? ''), { immediate: true })
watch(() => store.confirmDelete, async (s) => { if (s) { await nextTick(); cancelDelete.value?.focus() } }) // the safe choice has the focus
async function confirmDeleteSession() {
  const s = store.confirmDelete
  store.confirmDelete = null
  if (!s) return
  try { await window.echo.sessions.remove({ id: s.id }) } catch (err) { notify('error', `Could not delete the session: ${(err as Error).message}`) }
}

let lastChime = 0
function chimeOnEvent(e: AnyAgentEvent) {
  const kind = chimeFor({
    eventType: e.type, blocker: e.type === 'AGENT_ERROR' ? !!e.payload.blocker : undefined, sessionId: e.sessionId, selectedId: store.selectedId,
    windowFocused: document.hasFocus(), sessionMuted: !!store.sessions.find((s) => s.id === e.sessionId)?.muted, recording: isRecording(), settings: store.settings
  })
  if (!kind || Date.now() - lastChime < 900) return // several events at once make one sound
  lastChime = Date.now()
  playChime(kind, store.settings.notifyVolume)
}

watch(() => store.selectedId, (id) => {
  if (!id) return
  // a session of a project is shown inside its project, wherever it was picked from
  if (store.sessions.find((s) => s.id === id)?.projectId) { if (store.page !== 'projects') openSessionInProject(id) } else store.page = null
})

// Two modules share the window: sessions (terminals and agents) and diagrams (flows and data models), each with its own sidebar and tabs.
// Tasks and Meetings take the whole width: the right panel closes on the way in (it can still be opened there) and comes back on the way out.
let panelWasOpen = false
watch(() => inTasks.value || inMeetings.value, (on) => {
  if (on) { panelWasOpen = store.showActivity; store.showActivity = false } else if (panelWasOpen) store.showActivity = true
})
let lastSession: string | null = null
watch(() => store.selectedId, (id) => { if (id && !store.sessions.find((s) => s.id === id)?.projectId) lastSession = id })
// Like the tool windows of an IDE: the button of the module on screen hides or shows its sidebar; the other one switches to its module (sidebar shown).
function goDiagrams() { if (inDiagrams.value) { store.showSessions = !store.showSessions; return } store.showSessions = true; openPage('diagrams') }
function goDatabases() { if (inDatabases.value) { store.showSessions = !store.showSessions; return } store.showSessions = true; openPage('databases') }
function goProjects() {
  if (inProjects.value) { store.showSessions = !store.showSessions; return }
  store.showSessions = true
  if (projects.current) void openProject(projects.current); else openPage('projects')
}
function goMeetings() {
  if (inMeetings.value) { store.showSessions = !store.showSessions; return }
  store.showSessions = true
  showMeetings()
}
function goTasks() {
  if (inTasks.value) { store.showSessions = !store.showSessions; return }
  store.showSessions = true
  showView(tasks.view)
}
async function goSessions() {
  if (inSessions.value) { store.showSessions = !store.showSessions; return }
  store.showSessions = true
  await select(lastSession && store.sessions.some((s) => s.id === lastSession) ? lastSession : null)
}

async function select(id: string | null) {
  if (id && openSessionInProject(id)) return
  store.page = null
  store.selectedId = id
  await window.echo.sessions.select(id ? { id } : null)
}

let swallowEnterUntil = 0
function onKey(e: KeyboardEvent) {
  // Cmd+Enter (Ctrl+Enter off a Mac) sends the message you are reviewing, from wherever the focus is. Nothing is sent unless a reviewed draft is waiting.
  if (isSendCombo(e, ON_MAC) && !e.repeat && !e.isComposing && store.selectedId && !document.querySelector('.modal-backdrop')) {
    const d = drafts[store.selectedId]
    if (d && d.status === 'review' && d.text.trim()) { e.preventDefault(); e.stopPropagation(); void submitDraft(store.selectedId, false, !!d.note); return }
  }
  // While recording: Enter = done, Escape = discard. The terminal must not also receive them (Enter would submit the CLI's prompt, Escape would interrupt the agent), nor a second Enter tapped right after.
  if (e.key === 'Enter' && Date.now() < swallowEnterUntil && !isEditableTarget(e.target)) { e.preventDefault(); e.stopPropagation(); return }
  const action = recordingKeyAction({
    recording: isRecording(), key: e.key, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey, repeat: e.repeat, composing: e.isComposing,
    editable: isEditableTarget(e.target), modalOpen: !!document.querySelector('.modal-backdrop')
  })
  if (action) {
    e.preventDefault(); e.stopPropagation()
    if (action === 'stop') { swallowEnterUntil = Date.now() + 450; stopRecording() }
    else { const id = recorder.activeSessionId; cancelRecording(); if (id) focusTerminal(id) } // discarded: back to the terminal you were in
    return
  }
  if (!matchesShortcut(e, store.settings.recordShortcut)) return
  e.preventDefault()
  e.stopPropagation()
  if (isRecording()) stopRecording()
  else if (store.selectedId) void startRecording(store.selectedId)
}

/** Bring back the tabs of the last run: plain terminals start again in the folder they were in, agents wait for you to resume. */
async function restoreTabs() {
  const ids: string[] = await window.echo.app.restoreTabs()
  for (const id of ids) {
    const s = store.sessions.find((x) => x.id === id)
    if (!s || s.running) continue
    if (s.agentType === 'shell') { try { await window.echo.sessions.start({ id, cols: 100, rows: 30 }) } catch { /* the folder may be gone: leave it as a closed tab */ store.restoredTabs.push(id) } }
    else store.restoredTabs.push(id)
  }
}

onMounted(async () => {
  void refreshDiagrams()
  // Subscribe first: a failed initial load must never leave the UI deaf to events.
  const ev = window.echo.events
  offs.push(initSync(), initProjects(), initTasks(), initMeetings())
  offs.push(
    ev.onPtyData(({ id, data }) => writeTo(id, data)),
    ev.onPtyExit(({ id }) => {
      const s = store.sessions.find((x) => x.id === id)
      if (s) notify('info', `"${s.title}" closed.`, 3000)
    }),
    ev.onSessionView((v) => upsertSession(v as SessionView)),
    ev.onSessionRemoved(({ id }) => { disposeTerminal(id); discardDraft(id); removeSession(id) }),
    ev.onCoachNatural((p) => setNatural(p.sessionId, p.eventId, p.natural)),
    ev.onFolders((f) => { store.folders = f as typeof store.folders }),
    ev.onActivity((e) => { ingestEvent(e as AnyAgentEvent); chimeOnEvent(e as AnyAgentEvent) }),
    ev.onAudioState((s) => { store.audio = s }),
    ev.onSpoken((p) => markSpoken(p.sessionId, p.eventId)),
    ev.onNotice((n) => notify(n.level, n.message)),
    ev.onDiagramsChanged(() => { void refreshDiagrams() }), // an agent made or changed a diagram through uTerm's MCP server
    ev.onSettings((s) => { store.settings = s as typeof store.settings }),
    ev.onConfirmQuit(() => { store.confirmQuit = true }),
    installAudioPlayer()
  )
  window.addEventListener('keydown', onKey, true)
  try {
    store.settings = await window.echo.settings.get()
    store.sessions = await window.echo.sessions.list()
    store.folders = await window.echo.folders.list()
    store.voices = await window.echo.voice.list()
        await restoreTabs() // the session tabs of the last run are there when you go to Agents
    showView('focus') // the app always starts on My Focus
  } catch (err) {
    notify('error', `Startup problem: ${(err as Error).message}`)
  }
  void refreshStatus()
  void refreshUsage()
  usageTimer = window.setInterval(refreshUsage, 30_000)
  statusTimer = window.setInterval(refreshStatus, 8000)
})

onBeforeUnmount(() => {
  offs.forEach((o) => o())
  clearInterval(statusTimer)
  clearInterval(usageTimer)
  window.removeEventListener('keydown', onKey, true)
})

async function created(id: string) {
  showNew.value = false
  const folderId = newInFolder.value
  if (folderId) {
    try { await window.echo.sessions.moveToFolder({ id, folderId }) } catch (err) { notify('error', `Could not put it in the folder: ${(err as Error).message}`) }
  }
  await select(id)
}
async function quit() {
  store.confirmQuit = false
  await window.echo.app.confirmQuit()
}

// Panels toggle from the bars at the edges (like the tool windows of an IDE): a click on the icon of what is showing hides it,
// a click on another one shows that.
type Tool = 'activity' | 'commands' | 'computer' | 'docker'
const TOOLS: { id: Tool; label: string; icon: string }[] = [
  { id: 'activity', label: 'Activity', icon: 'M2.5 8h2.2l1.6-4.5 3.4 9 1.6-4.5h2.2' },
  { id: 'commands', label: 'Commands', icon: 'm3.5 5.5 2.500 2.500-2.500 2.500M8 11h4.500' },
  { id: 'computer', label: 'Computer', icon: 'M3.750 3h8.500c.700 0 1.250.550 1.250 1.250v5c0 .700-.550 1.250-1.250 1.250h-8.500C3.050 10.500 2.500 9.950 2.500 9.250v-5C2.500 3.550 3.050 3 3.750 3zM6 13h4M8 10.500V13' },
  { id: 'docker', label: 'Docker containers', icon: 'M2 8.500h12c-.400 3-2.800 4.500-6 4.500s-5.600-1.500-6-4.500zM4 8.500v-2h2.500v2m0 0v-2H9v2m0 0v-2h2.500v2M6.500 6.500v-2H9v2' }
]
const isShell = computed(() => selected()?.agentType === 'shell')
/** Outside the sessions module only the panels that do not belong to a session are offered. */
const shownTools = computed(() => (onSession.value ? TOOLS : TOOLS.filter((t) => t.id === 'computer' || t.id === 'docker')))
function toggleTool(id: Tool): void {
  if (store.showActivity && sideTabNow.value === id) store.showActivity = false
  else { store.sideTab = id; store.showActivity = true }
}
async function toggleGlobalMute(): Promise<void> { await window.echo.settings.save({ globalMute: !store.settings.globalMute }) }
</script>

<template>
  <div class="app" :style="{ '--sidebar-width': layout.sidebarW + 'px', '--activity-width': layout.activityW + 'px' }">
    <nav class="edgebar left" aria-label="Panels">
      <img class="edge-logo" :src="logoUrl" alt="uTerm" title="uTerm" draggable="false" />
      <button class="tool mod k-tasks" :class="{ on: inTasks, joined: inTasks && store.showSessions }" :aria-pressed="inTasks" title="Tasks: click again to hide or show the list" aria-label="Tasks" @click="goTasks">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m2.5 4.25 1.25 1.25L6 3.25M2.5 11l1.25 1.25L6 10M8.5 4.5h5M8.5 11.25h5" /></svg>
      </button>
      <button class="tool mod k-projects" :class="{ on: inProjects, joined: inProjects && store.showSessions }" :aria-pressed="inProjects" title="Projects and knowledge bases: click again to hide or show the list" aria-label="Projects" @click="goProjects">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2 4.5c0-.6.4-1 1-1h3.2l1.5 1.6H13c.6 0 1 .4 1 1v5.4c0 .6-.4 1-1 1H3c-.6 0-1-.4-1-1z" /></svg>
      </button>
      <button class="tool mod" :class="{ on: inSessions, joined: inSessions && store.showSessions }" :aria-pressed="inSessions" title="Agents: click again to hide or show the list" aria-label="Agents" @click="goSessions">
        <svg aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.75" /><path d="m4.75 6.5 1.9 1.6-1.9 1.6M8.25 9.9h3" /></svg>
      </button>
      <button class="tool mod k-diagrams" :class="{ on: inDiagrams, joined: inDiagrams && store.showSessions }" :aria-pressed="inDiagrams" title="Diagrams and data models: click again to hide or show the list" aria-label="Diagrams and data models" @click="goDiagrams">
        <svg aria-hidden="true" viewBox="0 0 16 16"><rect x="2" y="2.5" width="5" height="4" rx="1" /><rect x="9" y="9.5" width="5" height="4" rx="1" /><path d="M4.5 6.5v3h4.5" /></svg>
      </button>
      <button class="tool mod k-databases" :class="{ on: inDatabases, joined: inDatabases && store.showSessions }" :aria-pressed="inDatabases" title="Databases: click again to hide or show the list" aria-label="Databases" @click="goDatabases">
        <svg aria-hidden="true" viewBox="0 0 16 16"><ellipse cx="8" cy="4" rx="5" ry="2" /><path d="M3 4v4c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8v4c0 1.1 2.2 2 5 2s5-.9 5-2V8" /></svg>
      </button>
      <button class="tool mod k-meetings" :class="{ on: inMeetings, joined: inMeetings && store.showSessions }" :aria-pressed="inMeetings" title="Meetings: click again to hide or show the list" aria-label="Meetings" @click="goMeetings">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 7v2M5.25 4.5v7M8 2.75v10.5M10.75 5.5v5M13.5 7v2" /></svg>
      </button>
      <span class="edge-sep" aria-hidden="true"></span>
        <button class="tool" :title="inMeetings ? 'New recording' : inTasks ? 'New task' : inProjects ? 'New project' : inDatabases ? 'New connection' : inDiagrams ? 'New diagram or data model' : 'New session or terminal'" aria-label="New" @click="inMeetings ? newMeeting() : inTasks ? newTask() : inProjects ? (projects.dialog = { mode: 'create' }) : inDatabases ? newConnection() : openNew()">
          <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 3.25v9.5M3.25 8h9.5" /></svg>
        </button>
      <span class="edge-spacer"></span>
      <ServiceStatus @settings="(p) => openSettings(p, 'agents')" />
      <button class="tool cost" :title="`Estimated cloud spend: ${usd(store.spend.today)} today, ${usd(store.spend.month)} this month, ${usd(store.spend.all)} in total. Click for details`" aria-label="Cloud usage" @click="openSettings('usage')">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M4.5 12.5h7a2.75 2.75 0 0 0 .4-5.47A3.75 3.75 0 0 0 4.7 6.2 3.15 3.15 0 0 0 4.5 12.5z" /></svg>
        <small>{{ usd(store.spend.month) }}</small>
      </button>
      <button class="tool" :class="{ warn: store.settings.globalMute }" :aria-pressed="store.settings.globalMute" :title="store.settings.globalMute ? 'All voice output is muted. Click to unmute' : 'Mute all voice output'" aria-label="Mute all voice output" @click="toggleGlobalMute">
        <svg v-if="!store.settings.globalMute" aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 6.25v3.5h2.5L8.5 12.5v-9L5 6.25zM10.75 5.75a3.25 3.25 0 0 1 0 4.5" /></svg>
        <svg v-else aria-hidden="true" viewBox="0 0 16 16"><path d="M2.5 6.25v3.5h2.5L8.5 12.5v-9L5 6.25zM10.75 6l3 4M13.75 6l-3 4" /></svg>
      </button>
      <button class="tool" title="Settings" aria-label="Settings" @click="openSettings()">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M12.89 6.96L14.54 7.08 L14.54 8.92 L12.89 9.04 A5 5 0 0 1 12.19 10.72 L13.27 11.97 L11.97 13.27 L10.72 12.19 A5 5 0 0 1 9.04 12.89 L8.92 14.54 L7.08 14.54 L6.96 12.89 A5 5 0 0 1 5.28 12.19 L4.03 13.27 L2.73 11.97 L3.81 10.72 A5 5 0 0 1 3.11 9.04 L1.46 8.92 L1.46 7.08 L3.11 6.96 A5 5 0 0 1 3.81 5.28 L2.73 4.03 L4.03 2.73 L5.28 3.81 A5 5 0 0 1 6.96 3.11 L7.08 1.46 L8.92 1.46 L9.04 3.11 A5 5 0 0 1 10.72 3.81 L11.97 2.73 L13.27 4.03 L12.19 5.28 A5 5 0 0 1 12.89 6.96 Z M10.1 8a2.1 2.1 0 1 0-4.2 0 2.1 2.1 0 1 0 4.2 0" /></svg>
      </button>
    </nav>
    <div class="stage">
      <div class="stage-top">
      <template v-if="store.showSessions">
        <ProjectSidebar v-if="inProjects" />
        <TaskSidebar v-else-if="inTasks" />
        <MeetingSidebar v-else-if="inMeetings" />
        <DiagramSidebar v-else-if="inDiagrams" @create="openNew" @home="store.diagramId = null" />
        <DatabaseSidebar v-else-if="inDatabases" @create="newConnection" @edit="editConnection" @home="dbs.current = null" />
        <SessionSidebar v-else @select="select" @home="select(null)" @create="openNew" @settings="(p) => openSettings(p, 'agents')" @usage="openSettings('usage')" />
        <ResizeHandle label="Resize sessions panel" @resize="resizeSidebar" @reset="resetSidebar" />
      </template>
      <main class="center">
        <section class="terminal-card">
          <ProjectTabs v-if="inProjects" />
          <DatabaseTabs v-else-if="inDatabases" @create="newConnection" />
          <SessionTabs v-else-if="!inTasks && !inMeetings" @select="select" @create="openNew()" />
          <SessionToolbar v-if="onSession" @settings="showSessionSettings = true" />
          <TerminalPane v-show="store.selectedId" />
          <LogsView v-if="store.logs.length" v-show="store.page === 'logs'" />
          <DiagramsView v-if="inDiagrams" @create="(k) => openNew(undefined, k)" />
          <DatabasesView v-if="inDatabases" @create="newConnection" />
          <ProjectWorkspace v-if="inProjects && !store.selectedId" />
          <TaskWorkspace v-if="inTasks" />
          <MeetingWorkspace v-if="inMeetings" />
          <WelcomePanel v-if="!store.selectedId && !store.page" @create="(k) => openNew(undefined, k)" @select="select" />
        </section>
      </main>
      <template v-if="store.showActivity">
        <ResizeHandle label="Resize activity panel" @resize="resizeActivity" @reset="resetActivity" />
        <SidePanel />
      </template>
      </div>
      <ResultsDock v-if="inDatabases || (inProjects && activeTab?.kind === 'query')" />
    </div>
    <nav class="edgebar right" aria-label="Side panels">
      <AccountButton />
      <span class="edge-sep" aria-hidden="true"></span>
      <button v-for="t in shownTools" :key="t.id" class="tool" :class="{ on: store.showActivity && sideTabNow === t.id }" :aria-pressed="store.showActivity && sideTabNow === t.id" :disabled="t.id === 'activity' ? isShell : t.id === 'commands' ? !isShell : false" :title="t.label" :aria-label="t.label" @click="toggleTool(t.id)">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path :d="t.icon" /></svg>
      </button>
    </nav>

    <ProjectDialog v-if="projects.dialog" />
    <TaskDetails v-if="tasks.viewing" :key="tasks.viewing" :task-id="tasks.viewing" />
    <TaskDialog v-if="tasks.dialog" />
    <MeetingDialog v-if="meetings.dialog" />
    <MeetingRecordBar />
    <div v-if="meetings.picker" class="modal-backdrop" @click.self="meetings.picker.done(null)">
      <div class="modal wide" role="dialog" aria-label="What to capture">
        <h2>What to capture</h2>
        <div class="mt-screens"><button v-for="x in meetings.picker.screens" :key="x.id" type="button" @click="meetings.picker!.done(x.id)"><img :src="x.thumbnail" alt="" />{{ x.name }}</button></div>
        <div class="modal-actions"><button type="button" class="btn ghost" @click="meetings.picker.done(null)">Cancel</button></div>
      </div>
    </div>
    <ConnectionDialog v-if="connDialog" :edit="connDialog.edit" @close="connDialog = null" @saved="(id) => { connDialog = null; openQuery(id) }" />
    <NewSessionDialog v-if="showNew" :kind="newKind" :folder-name="store.folders.find((f) => f.id === newInFolder)?.name" :folder-id="newInFolder" :scope="newScope" @close="showNew = false" @created="created" />
    <SettingsDialog v-if="showSettings" :start-pane="settingsPane" :scope="settingsScope" @close="showSettings = false; void refreshUsage()" />
    <SettingsDialog v-if="showSessionSettings" :session-id="store.selectedId" @close="showSessionSettings = false" />

    <div v-if="store.confirmQuit" class="modal-backdrop">
      <div class="modal">
        <h2>Quit uTerm?</h2>
        <p v-if="meetings.status"><strong>A meeting is being recorded.</strong> It will be stopped and saved.</p>
        <p>Running agent sessions will be stopped. Their conversations stay saved and can be resumed.</p>
        <div class="modal-actions">
          <button class="btn" @click="store.confirmQuit = false">Keep running</button>
          <button class="btn danger" @click="quit">Quit and stop agents</button>
        </div>
      </div>
    </div>

    <div v-if="store.confirmDelete" class="modal-backdrop" v-backdrop-close="() => { store.confirmDelete = null }" @keydown.esc="store.confirmDelete = null">
      <div class="modal" role="alertdialog" aria-labelledby="del-title">
        <h2 id="del-title">Delete this session?</h2>
        <p><strong>{{ store.confirmDelete.title }}</strong> will be removed from uTerm{{ store.confirmDelete.running ? ' and its running agent stopped' : '' }}, together with its saved activity and spoken-message history. This cannot be undone. The time you spent on it stays in your statistics.</p>
        <p class="muted">The agent's own conversation files (for example under ~/.claude or ~/.codex) are left on disk.</p>
        <div class="modal-actions">
          <button ref="cancelDelete" class="btn" @click="store.confirmDelete = null">Cancel</button>
          <button class="btn danger" @click="confirmDeleteSession">Delete session</button>
        </div>
      </div>
    </div>

    <div class="toasts">
      <div v-for="n in store.notices" :key="n.id" class="toast" :class="n.level">{{ n.message }}</div>
    </div>
  </div>
  <ConflictDialog v-if="sync.conflictsOpen && sync.conflicts.length" @close="sync.conflictsOpen = false" />
</template>
