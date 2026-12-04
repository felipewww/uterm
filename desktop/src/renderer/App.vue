<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ON_MAC, type SessionView } from '@shared/types'
import type { AnyAgentEvent } from '@shared/events'
import LogsView from './components/LogsView.vue'
import PersonalTab from './components/PersonalTab.vue'
import DiagramsView from './components/DiagramsView.vue'
import DiagramPicker from './components/DiagramPicker.vue'
import SidePanel from './components/SidePanel.vue'
import NewSessionDialog from './components/NewSessionDialog.vue'
import ResizeHandle from './components/ResizeHandle.vue'
import SessionSidebar from './components/SessionSidebar.vue'
import SessionTabs from './components/SessionTabs.vue'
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
import { ingestEvent, layout, markSpoken, notify, refreshDiagrams, resetActivity, refreshStatus, refreshUsage, removeSession, resetSidebar, setNatural, resizeActivity, resizeSidebar, store, upsertSession } from './store'
import { disposeTerminal, focusTerminal, writeTo } from './terminals'

const showNew = ref(false)
const newKind = ref<'agent' | 'terminal' | 'diagram' | undefined>(undefined)
const newInFolder = ref<string | null>(null) // the sidebar folder whose "+" was clicked
function openNew(folderId?: string, kind?: 'agent' | 'terminal' | 'diagram') { newInFolder.value = folderId ?? null; newKind.value = kind; showNew.value = true }
const showSettings = ref(false)
const settingsPane = ref<string | undefined>(undefined) // which pane the Settings dialog opens on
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

watch(() => store.selectedId, (id) => { if (id) store.page = null })

async function select(id: string | null) {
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
        await restoreTabs() // the app always starts on Home, with the tabs of the last run next to it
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
</script>

<template>
  <div class="app" :class="{ 'no-activity': !store.showActivity }" :style="{ '--sidebar-width': layout.sidebarW + 'px', '--activity-width': layout.activityW + 'px' }">
    <SessionSidebar @select="select" @create="openNew" @settings="(p) => { settingsPane = p; showSettings = true }" @usage="settingsPane = 'usage'; showSettings = true" />
    <ResizeHandle label="Resize sessions panel" @resize="resizeSidebar" @reset="resetSidebar" />
    <main class="center">
      <section class="terminal-card">
        <SessionTabs @select="select" @create="openNew()" />
        <SessionToolbar @settings="showSessionSettings = true" />
        <TerminalPane v-show="store.selectedId" />
        <LogsView v-if="store.logs.length" v-show="store.page === 'logs'" />
        <PersonalTab v-if="store.page === 'personal'" />
        <DiagramsView v-if="store.page === 'diagrams'" />
        <WelcomePanel v-if="!store.selectedId && !store.page" @create="(k) => openNew(undefined, k)" @select="select" />
      </section>
    </main>
    <template v-if="store.showActivity">
      <ResizeHandle label="Resize activity panel" @resize="resizeActivity" @reset="resetActivity" />
      <SidePanel />
    </template>
    <aside v-else class="side-rail">
      <button class="rail-btn" title="Show the side panel" aria-label="Show the side panel" @click="store.showActivity = true">
        <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M9.5 4 5.5 8l4 4M13 3.5v9" /></svg>
        <span>Activity, Computer, Docker</span>
      </button>
    </aside>

    <NewSessionDialog v-if="showNew" :kind="newKind" :folder-name="store.folders.find((f) => f.id === newInFolder)?.name" :folder-id="newInFolder" @close="showNew = false" @created="created" />
    <DiagramPicker v-if="store.diagramPicker" />
    <SettingsDialog v-if="showSettings" :start-pane="settingsPane" @close="showSettings = false; void refreshUsage()" />
    <SettingsDialog v-if="showSessionSettings" :session-id="store.selectedId" @close="showSessionSettings = false" />

    <div v-if="store.confirmQuit" class="modal-backdrop">
      <div class="modal">
        <h2>Quit uTerm?</h2>
        <p>Running agent sessions will be stopped. Their conversations stay saved and can be resumed.</p>
        <div class="modal-actions">
          <button class="btn" @click="store.confirmQuit = false">Keep running</button>
          <button class="btn danger" @click="quit">Quit and stop agents</button>
        </div>
      </div>
    </div>

    <div v-if="store.confirmDelete" class="modal-backdrop" @click.self="store.confirmDelete = null" @keydown.esc="store.confirmDelete = null">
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
</template>
