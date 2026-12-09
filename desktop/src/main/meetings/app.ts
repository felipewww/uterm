/** Everything of Meetings that touches Electron: IPC, files to the player, screen capture, shortcuts and the transcription process. */
import { createReadStream, existsSync, statSync, writeFileSync, readFileSync } from 'node:fs'
import { join, resolve, sep, basename } from 'node:path'
import { Readable } from 'node:stream'
import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, Notification, powerSaveBlocker, protocol, session, shell, utilityProcess, type IpcMain } from 'electron'
import type { z } from 'zod'
import { meetingSchemas as s, type MeetingPrefs, type ShortcutAction } from '@shared/meetings'
import type { LocalDb } from '../db/sqliteStore'
import type { ProjectService } from '../projects/service'
import type { TaskService } from '../tasks/service'
import { MeetingSync } from './sync'
import { parseTranscript } from './importTranscript'
import { MeetingService } from './service'
import { Transcriber, type Worker } from './transcribe'
import { PushSource, PwSource, pwDevices, type Source } from './sources'
import workerPath from './sttWorker?modulePath'

export const MEETING_SCHEME = 'uterm-meet'
const TYPES: Record<string, string> = { opus: 'audio/ogg', webm: 'video/webm', png: 'image/png', jpg: 'image/jpeg' }

export interface MeetingsApp {
  service: MeetingService
  transcriber: Transcriber
  sync: MeetingSync
  shutdown(): void
}

/** `uterm-meet://<meeting id>/<file inside its folder>`, with byte ranges so the player can seek. */
function serveMedia(service: MeetingService): void {
  protocol.handle(MEETING_SCHEME, (request) => {
    const url = new URL(request.url)
    const m = service.store.get(url.hostname)
    if (!m) return new Response(null, { status: 404 })
    const file = resolve(m.dir, '.' + decodeURIComponent(url.pathname))
    const type = TYPES[file.split('.').pop() ?? '']
    if (!type || !file.startsWith(resolve(m.dir) + sep) || !existsSync(file)) return new Response(null, { status: 404 })
    const size = statSync(file).size
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '')
    let start = 0
    let end = size - 1
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])) } else start = Math.max(0, size - Number(range[2]))
      if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
    }
    const headers: Record<string, string> = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'content-length': String(size ? end - start + 1 : 0) }
    if (range) headers['content-range'] = `bytes ${start}-${end}/${size}`
    const body = size ? (Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream) : null
    return new Response(body, { status: range ? 206 : 200, headers })
  })
}

export function setupMeetings(d: {
  ipcMain: IpcMain
  db: LocalDb | null
  projects: () => ProjectService | null
  tasks: () => TaskService | null
  send: (channel: string, payload?: unknown) => void
  /** the Whisper model that comes with the app, if it does */
  bundledModels: string | null
  /** the shared folder chosen on this computer, and how often to look at it (0 = only when asked) */
  folder: () => { path: string; every: number } | null
}): MeetingsApp | null {
  if (!d.db) return null
  const linux = process.platform === 'linux'
  const push = new Map<string, PushSource>()
  let blocker: number | null = null
  const service = new MeetingService({
    db: d.db,
    defaultDir: join(app.getPath('userData'), 'recordings'),
    changed: (id) => d.send('meetings:changed', { id }),
    status: (st) => d.send('meetings:status', st),
    notice: (text) => d.send('meetings:notice', { text }),
    // the system's own notification (Linux and macOS); the sound is uTerm's chime, so it is silent
    alert: (title, body, action) => {
      if (!Notification.isSupported()) return
      // the button is shown on macOS; Linux notifications only have the click, which brings uTerm to the front
      const n = new Notification({ title, body, silent: true, ...(action ? { actions: [{ type: 'button' as const, text: action.text }] } : {}) })
      if (action) n.on('action', () => action.run())
      // clicking the notification is answering it too, also where there is no button (Linux)
      n.on('click', () => { action?.run(); const w = BrowserWindow.getAllWindows()[0]; if (w) { if (w.isMinimized()) w.restore(); w.show(); w.focus() } })
      n.show()
    },
    sources: (track, device): Source => {
      if (linux) return new PwSource(track, device)
      const src = new PushSource()
      push.set(track, src)
      return src
    },
    awake: (on) => {
      if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension')
      else if (!on && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null }
    }
  })
  const transcriber = new Transcriber({
    meetings: service,
    spawn: (): Worker => utilityProcess.fork(workerPath, [], { serviceName: 'uTerm transcription' }) as unknown as Worker,
    // the bundled model is read from the app; anything else is downloaded once to the app's data folder
    cacheDir: (repo) => (d.bundledModels && existsSync(join(d.bundledModels, repo)) ? d.bundledModels : join(app.getPath('userData'), 'models')),
    progress: (p) => d.send('meetings:progress', p)
  })
  serveMedia(service)

  // Global shortcuts: registered only so the user can mark a moment from the meeting app. The window decides what each does.
  let failed: ShortcutAction[] = []
  const registerShortcuts = (): void => {
    globalShortcut.unregisterAll()
    failed = []
    for (const [action, keys] of Object.entries(service.prefs().shortcuts) as Array<[ShortcutAction, string]>) {
      if (!keys) continue
      let ok = false
      try { ok = globalShortcut.register(keys, () => d.send('meetings:shortcut', { action })) } catch { ok = false }
      if (!ok) failed.push(action)
    }
  }
  registerShortcuts()

  // Screen capture only ever starts from a button or a shortcut of the user. Where the system has its own picker (Wayland) it is the
  // one asking; elsewhere the window shows the list and says which one was chosen.
  const wayland = linux && process.env.XDG_SESSION_TYPE === 'wayland'
  let chosen = ''
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    void desktopCapturer.getSources({ types: ['screen', 'window'] }).then((sources) => {
      const source = sources.find((x) => x.id === chosen) ?? sources[0]
      if (!source) return callback({})
      callback(request.audioRequested && process.platform === 'darwin' ? { video: source, audio: 'loopback' } : { video: source })
    }).catch(() => callback({}))
  })

  const sync = new MeetingSync(service, () => d.folder()?.path ?? null, (text) => d.send('meetings:notice', { text }))
  let looked = 0
  const auto = setInterval(() => {
    const f = d.folder()
    if (!f?.every || Date.now() - looked < Math.max(f.every, 30) * 1000) return
    looked = Date.now()
    void sync.pass().catch(() => undefined)
  }, 5000)
  auto.unref?.()

  const on = <T extends z.ZodType>(channel: string, schema: T, fn: (a: z.infer<T>) => unknown): void => {
    d.ipcMain.handle(channel, (_e, payload) => {
      const r = schema.safeParse(payload)
      if (!r.success) throw new Error('Invalid request')
      return fn(r.data as z.infer<T>)
    })
  }
  const h = (channel: string, fn: () => unknown): void => { d.ipcMain.handle(channel, () => fn()) }

  h('meetings:list', () => ({ meetings: service.store.list(), folders: service.store.folders() }))
  h('meetings:status', () => service.status())
  h('meetings:prefs', () => ({ prefs: service.prefs(), failedShortcuts: failed, platform: process.platform, wayland }))
  h('meetings:devices', () => (linux ? pwDevices() : []))
  h('meetings:storage', () => service.storage())
  h('meetings:chooseDir', async () => {
    const r = await dialog.showOpenDialog({ title: 'Folder for new recordings', properties: ['openDirectory', 'createDirectory'] })
    if (!r.canceled && r.filePaths[0]) service.setRoot(r.filePaths[0])
    return service.storage()
  })
  h('meetings:screens', async () => (wayland ? [] : (await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 240, height: 150 } }))
    .map((x) => ({ id: x.id, name: x.name, thumbnail: x.thumbnail.toDataURL() }))))
  d.ipcMain.handle('meetings:chooseScreen', (_e, id) => { chosen = typeof id === 'string' ? id.slice(0, 200) : '' })
  on('meetings:setPrefs', s.prefs, (a) => { const p = service.setPrefs(a as Partial<MeetingPrefs>); if (a.shortcuts) registerShortcuts(); return { prefs: p, failedShortcuts: failed } })
  on('meetings:get', s.id, (a) => service.detail(a.id))
  on('meetings:peaks', s.id, (a) => service.peaks(a.id))
  on('meetings:search', s.search, (a) => service.store.search(a.query))
  on('meetings:start', s.start, (a) => service.start(a))
  h('meetings:pause', () => service.pause())
  on('meetings:stillHere', s.stillHere, (a) => service.stillHere(a.forGood))
  h('meetings:resume', () => service.resume())
  h('meetings:stop', () => service.stop())
  h('meetings:toggleMic', () => service.toggleMic())
  on('meetings:test', s.test, (a) => service.startTest(a, (tracks) => d.send('meetings:levels', tracks)))
  h('meetings:testStop', () => service.stopTest())
  d.ipcMain.on('meetings:pcm', (_e, p) => {
    const r = s.pcm.safeParse(p)
    if (r.success) push.get(r.data.track)?.push(new Int16Array(r.data.data.buffer.slice(r.data.data.byteOffset, r.data.data.byteOffset + r.data.data.byteLength)))
  })
  on('meetings:update', s.update, (a) => service.update(a))
  on('meetings:remove', s.id, (a) => { transcriber.cancel(a.id); service.remove(a.id); void sync.pass().catch(() => undefined) })
  on('meetings:nameSpeaker', s.speaker, (a) => service.nameSpeaker(a))
  on('meetings:importTranscript', s.importTranscript, async (a) => {
    const r = await dialog.showOpenDialog({ title: 'Import a transcript', properties: ['openFile'], filters: [{ name: 'Teams transcript', extensions: ['vtt', 'docx'] }] })
    const file = r.filePaths[0]
    if (r.canceled || !file) return null
    if (statSync(file).size > 20_000_000) throw new Error('That file is too large for a transcript.')
    const m = service.importLines(a.id, basename(file).replace(/\.(vtt|docx)$/i, ''), parseTranscript(file, readFileSync(file)))
    if (m.mode !== 'none') {
      d.send('meetings:notice', { text: 'Transcript imported. Finding where it falls in the audio…' })
      transcriber.align(m.id, (text) => d.send('meetings:notice', { text }))
    }
    return m.id
  })
  on('meetings:alignAt', s.alignAt, (a) => service.alignAt(a))
  on('meetings:setSync', s.setSync, (a) => sync.set(a.id, a.on))
  on('meetings:saveFolder', s.folder, (a) => service.saveFolder(a))
  on('meetings:removeFolder', s.id, (a) => service.removeFolder(a.id))
  on('meetings:addEvent', s.addEvent, (a) => service.addEvent(a))
  on('meetings:addShot', s.shot, (a) => service.addScreenshot(a))
  on('meetings:editEvent', s.editEvent, (a) => service.editEvent(a))
  on('meetings:removeEvent', s.id, (a) => service.removeEvent(a.id))
  on('meetings:editSegment', s.segment, (a) => service.editSegment(a.id, a.text))
  on('meetings:transcribe', s.transcribe, (a) => transcriber.start(a.id, a.model, a.language))
  on('meetings:cancelTranscribe', s.id, (a) => transcriber.cancel(a.id))
  on('meetings:export', s.exportAs, async (a) => {
    const text = service.exportText(a.id, a.format)
    const title = service.detail(a.id).meeting.title.replace(/[/\\:*?"<>|]+/g, '-')
    const r = await dialog.showSaveDialog({ title: 'Export transcript', defaultPath: `${title}.${a.format}`, filters: [{ name: a.format.toUpperCase(), extensions: [a.format] }] })
    if (r.canceled || !r.filePath) return false
    writeFileSync(r.filePath, text)
    return true
  })
  on('meetings:reveal', s.id, (a) => shell.openPath(service.detail(a.id).meeting.dir))
  on('meetings:linkTask', s.taskLink, (a) => service.linkTask(a.meetingId, a.taskId, a.on))
  on('meetings:ofTask', s.id, (a) => service.store.meetingsOfTask(a.id))
  on('meetings:clipStart', s.clipStart, (a) => service.clipStart(a.meetingId))
  on('meetings:clipChunk', s.clipChunk, (a) => service.clipChunk(a.id, a.data))
  on('meetings:clipEnd', s.id, (a) => service.clipEnd(a.id))

  return {
    service,
    transcriber,
    sync,
    shutdown: () => { clearInterval(auto); transcriber.stop(); service.stopTest(); service.stop(); globalShortcut.unregisterAll() }
  }
}
