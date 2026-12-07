import { computed, reactive } from 'vue'
import {
  clock, DEFAULT_MEETING_PREFS, type AudioDevice, type Meeting, type MeetingDetail, type MeetingFolder, type MeetingPrefs, type RecorderStatus,
  type ShortcutAction, type TrackStatus, type TranscribeProgress
} from '@shared/meetings'
import type { SessionView } from '@shared/types'
import { drafts } from './composables/useRecorder'
import { startAudio, stopAudio, stopScreen, takeFrame, toggleClip } from './meetingCapture'
import { guard, newProjectSession, openProject, openTab, projects } from './projects'
import { notify, openPage, store, upsertSession } from './store'

/** The Meetings module. The recording itself runs in the app's main process; the window only watches and asks. */
export const meetings = reactive({
  list: [] as Meeting[],
  folders: [] as MeetingFolder[],
  status: null as RecorderStatus | null,
  levels: [] as TrackStatus[],
  progress: {} as Record<string, TranscribeProgress>,
  prefs: { ...DEFAULT_MEETING_PREFS } as MeetingPrefs,
  failedShortcuts: [] as ShortcutAction[],
  platform: 'linux',
  wayland: true,
  /** open tabs; `current` null is the list */
  tabs: [] as string[],
  current: null as string | null,
  filter: { kind: 'all' as 'all' | 'folder' | 'project' | 'none', id: '' },
  /** a moment a link asked for */
  seek: null as { id: string; atMs: number } | null,
  /** bumps when something changes, so an open meeting reads itself again */
  rev: 0,
  dialog: null as null | { projectId: string | null; folderId: string | null },
  /** the choice of what to capture, where the system has no picker of its own */
  picker: null as null | { screens: Array<{ id: string; name: string; thumbnail: string }>; done: (id: string | null) => void }
})
export const inMeetings = computed(() => store.page === 'meetings')

export async function refreshMeetings(): Promise<void> {
  try {
    const r = await window.echo.meetings.list() as { meetings: Meeting[]; folders: MeetingFolder[] }
    meetings.list = r.meetings
    meetings.folders = r.folders
  } catch { meetings.list = [] }
  const known = new Set(meetings.list.map((m) => m.id))
  meetings.tabs = meetings.tabs.filter((id) => known.has(id))
  if (meetings.current && !known.has(meetings.current)) meetings.current = null
  meetings.rev++
}

export function initMeetings(): () => void {
  const api = window.echo.meetings
  void refreshMeetings()
  void guard(() => api.prefs() as Promise<{ prefs: MeetingPrefs; failedShortcuts: ShortcutAction[]; platform: string; wayland: boolean }>).then((r) => {
    if (r) Object.assign(meetings, { prefs: r.prefs, failedShortcuts: r.failedShortcuts, platform: r.platform, wayland: r.wayland })
  })
  void (api.status() as Promise<RecorderStatus | null>).then((s) => { meetings.status = s })
  window.utermMeetingShortcut = (a: ShortcutAction) => { void shortcut(a) }
  const offs = [
    api.onChanged(() => { void refreshMeetings() }),
    api.onStatus((s) => {
      const was = meetings.status
      meetings.status = s as RecorderStatus | null
      if (!s && was) { stopAudio(); stopScreen() }
      if (meetings.status?.warning && meetings.status.warning !== was?.warning) notify('warn', meetings.status.warning, 8000)
    }),
    api.onLevels((l) => { meetings.levels = l as TrackStatus[] }),
    api.onProgress((p) => { const x = p as TranscribeProgress; meetings.progress[x.meetingId] = x })
  ]
  return () => { offs.forEach((o) => o()); delete window.utermMeetingShortcut }
}
declare global { interface Window { utermMeetingShortcut?: (a: ShortcutAction) => void } }

export async function setPrefs(patch: Partial<MeetingPrefs>): Promise<void> {
  const r = await guard(() => window.echo.meetings.setPrefs(JSON.parse(JSON.stringify(patch))) as Promise<{ prefs: MeetingPrefs; failedShortcuts: ShortcutAction[] }>)
  if (r) { meetings.prefs = r.prefs; meetings.failedShortcuts = r.failedShortcuts }
}
export const devices = async (): Promise<AudioDevice[]> => {
  if (meetings.platform === 'linux') return await window.echo.meetings.devices() as AudioDevice[]
  const all = await navigator.mediaDevices.enumerateDevices()
  return all.filter((d) => d.kind === 'audioinput').map((d) => ({ id: d.deviceId, label: d.label || 'Microphone', kind: 'input' as const, isDefault: d.deviceId === 'default' }))
}

export function showMeetings(): void { openPage('meetings') }
export function openMeeting(id: string, atMs?: number): void {
  if (!meetings.list.some((m) => m.id === id)) { notify('warn', 'That meeting is not on this computer.', 6000); return }
  if (!meetings.tabs.includes(id)) meetings.tabs.push(id)
  meetings.current = id
  if (atMs !== undefined) meetings.seek = { id, atMs }
  openPage('meetings')
}
export function closeMeetingTab(id: string): void {
  const i = meetings.tabs.indexOf(id)
  if (i < 0) return
  meetings.tabs.splice(i, 1)
  if (meetings.current === id) meetings.current = meetings.tabs[Math.max(0, i - 1)] ?? null
}
export async function openMeetingInProject(projectId: string, id: string): Promise<void> { await openProject(projectId); openTab('meeting', id) }

export const newMeeting = (): void => {
  if (meetings.status) { openMeeting(meetings.status.meetingId); return }
  const f = meetings.filter
  const looking = store.page === 'projects' ? projects.current : f.kind === 'project' ? f.id : null
  meetings.dialog = { projectId: looking, folderId: f.kind === 'folder' ? f.id : null }
}

export async function startMeeting(i: { title: string; projectId: string | null; folderId: string | null; mode: MeetingPrefs['mode']; micId: string; outputId: string; language: MeetingPrefs['language'] }): Promise<boolean> {
  await guard(() => window.echo.meetings.testStop() as Promise<void>)
  const m = await guard(() => window.echo.meetings.start(i) as Promise<Meeting>)
  if (!m) return false
  if (meetings.platform !== 'linux') {
    const error = await startAudio(i.mode, i.micId)
    if (error) { notify('error', error, 10_000); await window.echo.meetings.stop(); return false }
  }
  await refreshMeetings()
  openMeeting(m.id)
  return true
}
export const pauseResume = (): void => { void guard(() => (meetings.status?.state === 'paused' ? window.echo.meetings.resume() : window.echo.meetings.pause()) as Promise<void>) }
export async function stopMeeting(): Promise<void> {
  const id = meetings.status?.meetingId
  await guard(() => window.echo.meetings.stop() as Promise<unknown>)
  stopAudio(); stopScreen()
  await refreshMeetings()
  if (id) openMeeting(id)
}
export async function bookmark(): Promise<void> {
  const s = meetings.status
  if (!s) return
  await guard(() => window.echo.meetings.addEvent({ meetingId: s.meetingId, type: 'bookmark' }) as Promise<unknown>)
  notify('info', `Bookmark at ${clock(s.elapsedMs)}`, 2000)
}
export async function screenshot(): Promise<void> {
  const s = meetings.status
  if (!s) return
  const atMs = s.elapsedMs
  try {
    const data = await takeFrame()
    if (!data) return
    await window.echo.meetings.addShot({ meetingId: s.meetingId, atMs, data })
    notify('info', `Screenshot at ${clock(atMs)}`, 2000)
  } catch (e) { notify('error', `Could not capture the screen: ${(e as Error).message}`, 8000) }
}
export async function clip(): Promise<void> {
  const s = meetings.status
  if (!s) return
  try { await toggleClip(s.meetingId) } catch (e) { notify('error', `Could not record the clip: ${(e as Error).message}`, 8000) }
}

/** A global shortcut. Nothing is ever captured outside a recording the user started. */
async function shortcut(action: ShortcutAction): Promise<void> {
  if (action === 'record') {
    if (meetings.status) return void stopMeeting()
    if (!meetings.prefs.consentSeen) { showMeetings(); newMeeting(); return }
    const p = meetings.prefs
    await startMeeting({ title: '', projectId: null, folderId: null, mode: p.mode, micId: p.micId, outputId: p.outputId, language: p.language })
    return
  }
  if (!meetings.status) return
  if (action === 'bookmark') await bookmark()
  else if (action === 'screenshot') await screenshot()
  else await clip()
}

const REVIEW = `Review this meeting. Read it through the uterm meeting tools, look at the screenshots that matter, and compare with the project's documents when there is a project.
Then save an analysis with save_meeting_analysis, named "Review", with: summary; main topics; decisions actually taken; open questions; action items and follow-ups; risks; technical concepts worth studying; what needs investigation.
Cite the moment of each point as a link. Keep decisions apart from suggestions, hypotheses and your own interpretation, and say where the transcript is unclear. Finally propose the action items with suggest_tasks.`

/**
 * Starts an agent about a meeting. The user is asked first, because from then on what was recorded can reach the agent's provider.
 * The agent gets only the meeting's id and title at start; everything else it reads on demand.
 */
export async function discuss(detail: MeetingDetail, agentType: 'claude' | 'codex' | 'kiro', review: boolean): Promise<void> {
  const m = detail.meeting
  if (!m.agentsAllowed) {
    if (!confirm(`Let agents read "${m.title}"?\n\nThe transcript, notes and screenshots you ask about are sent to the agent's provider. Check that you are allowed to share this meeting.`)) return
    await window.echo.meetings.update({ id: m.id, agentsAllowed: true })
  }
  const title = `${review ? 'Review' : 'Discuss'}: ${m.title}`.slice(0, 80)
  const before = new Set(store.sessions.map((s) => s.id))
  let id: string | undefined
  if (m.projectId && projects.list.some((p) => p.id === m.projectId && p.dir)) {
    await openProject(m.projectId)
    if (await newProjectSession(agentType, title)) id = store.sessions.find((s) => !before.has(s.id))?.id
  } else {
    const v = await guard(() => window.echo.sessions.create({ agentType, title, workingDirectory: '~' }) as Promise<SessionView>)
    if (v) { upsertSession(v); id = v.id }
  }
  if (!id) return
  // linked before the agent starts, so it knows which meeting it is about
  await guard(() => window.echo.meetings.linkSession({ meetingId: m.id, sessionId: id! }) as Promise<void>)
  if (review) drafts[id] = { status: 'review', seconds: 0, text: REVIEW, error: '', note: 'Send it when the agent is ready.' }
  store.selectedId = id
  void window.echo.sessions.select(id)
  if (store.page !== 'projects') store.page = null
}
