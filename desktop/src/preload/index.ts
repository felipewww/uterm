import { contextBridge, ipcRenderer } from 'electron'
import type { AudioState } from '../shared/types'

type Unsub = () => void
const on = <T>(channel: string, cb: (payload: T) => void): Unsub => {
  const h = (_e: unknown, payload: T) => cb(payload)
  ipcRenderer.on(channel, h)
  return () => ipcRenderer.removeListener(channel, h)
}
const call = (channel: string, payload?: unknown) => ipcRenderer.invoke(channel, payload)

// Restricted bridge: only these named operations are reachable from the renderer.
const api = {
  sessions: {
    list: () => call('sessions:list'),
    create: (p: unknown) => call('sessions:create', p),
    start: (p: unknown) => call('sessions:start', p),
    listImportable: () => call('sessions:listImportable'),
    claudeProfiles: () => call('sessions:claudeProfiles'),
    importSession: (p: unknown) => call('sessions:import', p),
    stop: (p: unknown) => call('sessions:stop', p),
    rename: (p: unknown) => call('sessions:rename', p),
    remove: (p: unknown) => call('sessions:delete', p),
    mute: (p: unknown) => call('sessions:mute', p),
    moveToFolder: (p: unknown) => call('sessions:moveToFolder', p),
    popOut: (p: unknown) => call('sessions:popOut', p),
    update: (p: unknown) => call('sessions:update', p),
    select: (p: unknown) => call('sessions:select', p),
    openInVscode: (p: unknown) => call('sessions:openInVscode', p),
    activity: (p: unknown) => call('sessions:activity', p),
    pickDirectory: () => call('dialog:pickDirectory')
  },
  folders: {
    list: () => call('folders:list'),
    create: (p: unknown) => call('folders:create', p),
    rename: (p: unknown) => call('folders:rename', p),
    move: (p: unknown) => call('folders:move', p),
    remove: (p: unknown) => call('folders:delete', p)
  },
  pty: {
    write: (p: unknown) => call('pty:write', p),
    resize: (p: unknown) => call('pty:resize', p),
    attach: (p: unknown) => call('pty:attach', p)
  },
  voice: {
    transcribe: (wav: ArrayBuffer) => ipcRenderer.invoke('voice:transcribe', wav),
    send: (p: unknown) => call('voice:send', p),
    recording: (p: unknown) => call('voice:recording', p),
    stopPlayback: () => call('voice:stop'),
    listen: (p: unknown) => call('voice:listen', p),
    preview: (p: unknown) => call('voice:preview', p),
    list: () => call('voices:list'),
    create: (name: string, wav: ArrayBuffer) => ipcRenderer.invoke('voices:create', { name, wav }),
    remove: (p: unknown) => call('voices:delete', p),
    audioEnded: (p: unknown) => call('audio:ended', p)
  },
  settings: { get: () => call('settings:get'), save: (p: unknown) => call('settings:save', p) },
  status: { get: () => call('status:get') },
  cloud: { models: (p: unknown) => call('cloud:models', p), test: (p: unknown) => call('cloud:test', p) },
  coach: { improve: (p: unknown) => call('coach:improve', p) },
  commands: {
    list: (p: unknown) => call('commands:list', p), add: (p: unknown) => call('commands:add', p),
    reorder: (p: unknown) => call('commands:reorder', p),
    remove: (p: unknown) => call('commands:remove', p), run: (p: unknown) => call('commands:run', p)
  },
  chatgpt: { state: () => call('chatgpt:state'), save: (p: unknown) => call('chatgpt:save', p) },
  mcp: {
    state: () => call('mcp:state'), saveInternal: (p: unknown) => call('mcp:saveInternal', p), save: (p: unknown) => call('mcp:save', p),
    setEnabled: (p: unknown) => call('mcp:setEnabled', p), remove: (p: unknown) => call('mcp:remove', p)
  },
  projects: {
    list: () => call('projects:list'), create: (p: unknown) => call('projects:create', p), update: (p: unknown) => call('projects:update', p),
    remove: (p: { id: string }) => call('projects:remove', p), link: (p: unknown) => call('projects:link', p), open: (p: { id: string }) => call('projects:open', p),
    tabs: (p: { id: string }) => call('projects:tabs', p), setTabs: (p: unknown) => call('projects:setTabs', p),
    newSession: (p: unknown) => call('projects:newSession', p)
  },
  meetings: {
    list: () => call('meetings:list'), status: () => call('meetings:status'), prefs: () => call('meetings:prefs'), setPrefs: (p: unknown) => call('meetings:setPrefs', p),
    devices: () => call('meetings:devices'), storage: () => call('meetings:storage'), chooseDir: () => call('meetings:chooseDir'),
    screens: () => call('meetings:screens'), chooseScreen: (id: string) => call('meetings:chooseScreen', id),
    get: (id: string) => call('meetings:get', { id }), peaks: (id: string) => call('meetings:peaks', { id }), search: (query: string) => call('meetings:search', { query }),
    start: (p: unknown) => call('meetings:start', p), pause: () => call('meetings:pause'), stillHere: (forGood = false) => call('meetings:stillHere', { forGood }), resume: () => call('meetings:resume'), stop: () => call('meetings:stop'), toggleMic: () => call('meetings:toggleMic'), setSync: (p: unknown) => call('meetings:setSync', p), importTranscript: (p: unknown) => call('meetings:importTranscript', p), alignAt: (p: unknown) => call('meetings:alignAt', p), nameSpeaker: (p: unknown) => call('meetings:nameSpeaker', p),
    test: (p: unknown) => call('meetings:test', p), testStop: () => call('meetings:testStop'), pcm: (p: unknown) => ipcRenderer.send('meetings:pcm', p),
    update: (p: unknown) => call('meetings:update', p), remove: (id: string) => call('meetings:remove', { id }),
    saveFolder: (p: unknown) => call('meetings:saveFolder', p), removeFolder: (id: string) => call('meetings:removeFolder', { id }),
    addEvent: (p: unknown) => call('meetings:addEvent', p), addShot: (p: unknown) => call('meetings:addShot', p), editEvent: (p: unknown) => call('meetings:editEvent', p), removeEvent: (id: string) => call('meetings:removeEvent', { id }),
    editSegment: (p: unknown) => call('meetings:editSegment', p), transcribe: (p: unknown) => call('meetings:transcribe', p), cancelTranscribe: (id: string) => call('meetings:cancelTranscribe', { id }),
    exportAs: (p: unknown) => call('meetings:export', p), reveal: (id: string) => call('meetings:reveal', { id }),
    linkTask: (p: unknown) => call('meetings:linkTask', p), ofTask: (id: string) => call('meetings:ofTask', { id }),
    clipStart: (p: unknown) => call('meetings:clipStart', p), clipChunk: (p: unknown) => call('meetings:clipChunk', p), clipEnd: (id: string) => call('meetings:clipEnd', { id }),
    onChanged: (cb: (p: { id: string | null }) => void) => on('meetings:changed', cb), onStatus: (cb: (p: unknown) => void) => on('meetings:status', cb),
    onLevels: (cb: (p: unknown) => void) => on('meetings:levels', cb), onProgress: (cb: (p: unknown) => void) => on('meetings:progress', cb),
    onShortcut: (cb: (p: { action: string }) => void) => on('meetings:shortcut', cb),
    onNotice: (cb: (p: { text: string }) => void) => on('meetings:notice', cb)
  },
  tasks: {
    list: () => call('tasks:list'), get: (p: { id: string }) => call('tasks:get', p), create: (p: unknown) => call('tasks:create', p), update: (p: unknown) => call('tasks:update', p),
    bulk: (p: unknown) => call('tasks:bulk', p), move: (p: unknown) => call('tasks:move', p), note: (p: unknown) => call('tasks:note', p), editNote: (p: unknown) => call('tasks:editNote', p), remove: (p: { ids: string[] }) => call('tasks:remove', p),
    prefs: () => call('tasks:prefs'), setPrefs: (p: unknown) => call('tasks:setPrefs', p)
  },
  kb: {
    list: (p: { id: string }) => call('kb:list', p), read: (p: { id: string; doc: string }) => call('kb:read', p), write: (p: unknown) => call('kb:write', p),
    create: (p: { id: string; path: string }) => call('kb:create', p), mkdir: (p: { id: string; path: string }) => call('kb:mkdir', p),
    move: (p: { id: string; from: string; to: string }) => call('kb:move', p), remove: (p: { id: string; path: string }) => call('kb:remove', p),
    attach: (p: unknown) => call('kb:attach', p), search: (p: { id: string; query: string }) => call('kb:search', p), links: (p: { id: string; doc: string }) => call('kb:links', p),
    graph: (p: { id: string }) => call('kb:graph', p), reveal: (p: { id: string; path: string }) => call('kb:reveal', p)
  },
  diagrams: {
    list: () => call('diagrams:list'), get: (p: unknown) => call('diagrams:get', p), create: (p: unknown) => call('diagrams:create', p),
    save: (p: unknown) => call('diagrams:save', p), rename: (p: unknown) => call('diagrams:rename', p), setFolder: (p: unknown) => call('diagrams:setFolder', p),
    duplicate: (p: unknown) => call('diagrams:duplicate', p), library: () => call('diagrams:library'), librarySave: (p: unknown) => call('diagrams:librarySave', p), libraryRemove: (p: unknown) => call('diagrams:libraryRemove', p), remove: (p: unknown) => call('diagrams:remove', p)
  },
  sync: {
    status: () => call('sync:status'), setUrl: (p: unknown) => call('sync:setUrl', p), login: () => call('sync:login'), cancelLogin: () => call('sync:cancelLogin'),
    logout: () => call('sync:logout'), devices: () => call('sync:devices'), removeDevice: (p: unknown) => call('sync:removeDevice', p),
    useFolder: (p: unknown) => call('sync:useFolder', p), stopFolder: () => call('sync:stopFolder'), syncNow: () => call('sync:now'), setFolderEvery: (p: { seconds: number }) => call('sync:setFolderEvery', p),
    enable: (p: unknown) => call('sync:enable', p), disable: (p: unknown) => call('sync:disable', p), disableAll: () => call('sync:disableAll'),
    activate: (p: unknown) => call('sync:activate', p), conflicts: () => call('sync:conflicts'), resolve: (p: unknown) => call('sync:resolve', p),
    reportLocalEdit: (p: unknown) => call('sync:reportLocalEdit', p)
  },
  databases: {
    list: () => call('databases:list'), create: (p: unknown) => call('databases:create', p), update: (p: unknown) => call('databases:update', p), remove: (p: unknown) => call('databases:remove', p),
    test: (p: unknown) => call('databases:test', p), schemas: (p: unknown) => call('databases:schemas', p), columns: (p: unknown) => call('databases:columns', p), allColumns: (p: unknown) => call('databases:allColumns', p),
    query: (p: unknown) => call('databases:query', p), toModel: (p: unknown) => call('databases:toModel', p), describe: (p: unknown) => call('databases:describe', p), dropTables: (p: unknown) => call('databases:dropTables', p), ddl: (p: unknown) => call('databases:ddl', p), createSchema: (p: unknown) => call('databases:createSchema', p), updateRows: (p: unknown) => call('databases:updateRows', p), history: (p: unknown) => call('databases:history', p), historyClear: (p: unknown) => call('databases:historyClear', p), cancel: (p: unknown) => call('databases:cancel', p)
  },
  time: { presence: (p: unknown) => call('time:presence', p), range: (p: unknown) => call('time:range', p) },
  system: { sample: (p: unknown) => call('system:sample', p) },
  docker: { list: () => call('docker:list'), stats: () => call('docker:stats'), action: (p: unknown) => call('docker:action', p), details: (p: unknown) => call('docker:details', p), openFolder: (p: unknown) => call('docker:openFolder', p), remove: (p: unknown) => call('docker:remove', p), logs: (p: unknown) => call('docker:logs', p), logsStop: (p: unknown) => call('docker:logsStop', p), logsExternal: (p: unknown) => call('docker:logsExternal', p) },
  usage: { summary: () => call('usage:summary') },
  secrets: { set: (p: unknown) => call('secrets:set', p), remove: (p: unknown) => call('secrets:remove', p) },
  engine: { testChatterbox: (p: unknown) => call('engine:testChatterbox', p) },
  openUrl: (p: unknown) => call('app:openUrl', p),
  clipboard: { read: () => call('clipboard:read'), write: (p: unknown) => call('clipboard:write', p) },
  events: {
    onDockerLogData: (cb: (p: { stream: string; data: string }) => void) => on('docker:logData', cb),
    onDockerLogEnd: (cb: (p: { stream: string; failed: boolean }) => void) => on('docker:logEnd', cb),
    onPtyData: (cb: (p: { id: string; data: string }) => void) => on('pty:data', cb),
    onPtyExit: (cb: (p: { id: string }) => void) => on('pty:exit', cb),
    onSessionRemoved: (cb: (p: { id: string }) => void) => on('session:removed', cb),
    onCoachNatural: (cb: (p: { sessionId: string; eventId: string; natural: string }) => void) => on('coach:natural', cb),
    onFolders: (cb: (p: unknown) => void) => on('folders:changed', cb),
    onSessionView: (cb: (p: unknown) => void) => on('session:view', cb),
    onActivity: (cb: (p: unknown) => void) => on('activity:event', cb),
    onAudioChunk: (cb: (p: { requestId: string; eventId: string; sessionId: string; index: number; total: number; speed: number; data: ArrayBuffer }) => void) => on('audio:chunk', cb),
    onAudioStop: (cb: () => void) => on('audio:stop', cb),
    onAudioState: (cb: (p: AudioState) => void) => on('audio:state', cb),
    onSpoken: (cb: (p: { sessionId: string; eventId: string }) => void) => on('activity:spoken', cb),
    onDiagramsChanged: (cb: () => void) => on('diagrams:changed', cb),
    onTasksChanged: (cb: () => void) => on('tasks:changed', cb),
    onTaskOpen: (cb: (p: { id: string | null }) => void) => on('tasks:open', cb),
    onProjectsChanged: (cb: (p: { id: string | null }) => void) => on('projects:changed', cb),
    onSyncStatus: (cb: (p: unknown) => void) => on('sync:status', cb),
    onSyncApplied: (cb: (p: { id: string; force: boolean }) => void) => on('sync:applied', cb),
    onNotice: (cb: (p: { level: 'info' | 'warn' | 'error'; message: string }) => void) => on('notice', cb),
    onSettings: (cb: (p: unknown) => void) => on('settings:changed', cb),
    onConfirmQuit: (cb: () => void) => on('app:confirm-quit', cb)
  },
  app: { confirmQuit: () => call('app:quit-confirmed'), restoreTabs: () => call('app:restoreTabs') }
}

contextBridge.exposeInMainWorld('echo', api)
export type EchoApi = typeof api
