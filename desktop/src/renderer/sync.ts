import { reactive, watch } from 'vue'
import type { CloudConflict, CloudStatus, SyncInfo } from '@shared/cloud'
import { liveResource } from './projects'
import { inDiagrams, notify, store } from './store'

/** What the interface knows about the uTerm cloud account and which diagrams are synced. Everything is read from the main process. */
export const sync = reactive({ status: null as CloudStatus | null, conflicts: [] as CloudConflict[], conflictsOpen: false })
const clean = (e: unknown): string => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/** A shared folder is set up on this computer, and a cloud account is signed in. Either, or both. */
export const folderOn = (): boolean => !!sync.status?.account.folder
export const cloudOn = (): boolean => !!sync.status?.account.user && sync.status.conn !== 'signed-out' && sync.status.conn !== 'expired'
export const signedIn = (): boolean => cloudOn() || folderOn()
/** Whether at least one destination can be reached right now. */
export const reachable = (): boolean => (cloudOn() && sync.status?.conn === 'online') || (folderOn() && sync.status?.folderConn === 'online')
export const syncInfo = (id: string): (SyncInfo & { kind: 'folder' | 'diagram' }) | null => sync.status?.links[id] ?? null
/** Where synced diagrams go, as a phrase for sentences. */
export const where = (): string => (!folderOn() ? 'the cloud' : cloudOn() ? 'the cloud and the shared folder' : 'the shared folder')

const LABELS = (): Record<SyncInfo['state'], string> => ({ synced: 'Synced', saving: `Saving to ${where()}…`, offline: !folderOn() ? 'Waiting for the connection' : cloudOn() ? 'Waiting to be sent' : 'Waiting for the folder', conflict: 'Needs your attention', error: `Not saved to ${where()}`, deleting: `Removing from ${where()}…` })
export const stateLabel = (state: SyncInfo['state']): string => LABELS()[state]

export async function refreshSync(): Promise<void> {
  try { sync.status = await window.echo.sync.status() as CloudStatus | null } catch { /* the database is unavailable: no cloud */ }
  if (sync.status?.conflicts) { try { sync.conflicts = await window.echo.sync.conflicts() as CloudConflict[] } catch { sync.conflicts = [] } } else sync.conflicts = []
}

/** Tells the main process which diagram is on screen: only that one has a live channel. */
export function initSync(): () => void {
  void refreshSync()
  const ev = window.echo.events
  const offs = [ev.onSyncStatus((s) => { sync.status = s as CloudStatus; void refreshSync() })]
  const activate = (): void => { void window.echo.sync.activate({ id: inDiagrams.value ? store.diagramId : liveResource.value }).catch(() => undefined) }
  const stop = watch([() => inDiagrams.value, () => store.diagramId, () => liveResource.value], activate, { immediate: true })
  return () => { stop(); for (const o of offs) o() }
}

export async function enableSync(ids: string[]): Promise<void> {
  try { const r = await window.echo.sync.enable({ ids }) as { linked: number }; notify('info', r.linked ? `Now syncing ${r.linked} ${r.linked === 1 ? 'diagram' : 'diagrams'}.` : 'Already synced.', 3500) } catch (e) { notify('error', clean(e), 7000) }
}
export async function disableSync(ids: string[], deleteRemote = false): Promise<void> {
  try { await window.echo.sync.disable({ ids, deleteRemote }) } catch (e) { notify('error', clean(e), 7000) }
}
export async function resolveConflict(id: string, keep: 'mine' | 'cloud'): Promise<void> {
  try { await window.echo.sync.resolve({ id, keep }); await refreshSync() } catch (e) { notify('error', clean(e), 7000) }
}
