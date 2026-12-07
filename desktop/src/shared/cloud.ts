import { z } from 'zod'

/** Where the app stands with the cloud account, as the interface shows it. */
export type CloudConn = 'signed-out' | 'connecting' | 'online' | 'offline' | 'expired'
/** One synced resource: `saving` = a local change the cloud has not confirmed yet; `offline` = the same, and the cloud cannot be reached. */
export type SyncState = 'synced' | 'saving' | 'offline' | 'conflict' | 'error' | 'deleting'

export interface CloudUser { id: string; email: string; name: string; avatarUrl: string | null }
/** Where a synced diagram goes. A computer can use both at once, and then passes changes from one to the other. */
export type SyncTarget = 'cloud' | 'folder'
/**
 * `folder`: the shared folder's path here, or null.
 * `avatar` is the profile picture as a data URL (fetched by the main process), or null when there is none yet.
 */
export interface CloudAccount { apiUrl: string; user: CloudUser | null; deviceId: string | null; deviceName: string; avatar: string | null; folder: string | null; /** seconds between looks at the folder; 0 = only on "Sync now" */ folderEvery?: number }
export interface SyncInfo { state: SyncState; version: number; error?: string }
export interface CloudStatus {
  /** The link to the cloud account, and to the shared folder. */
  conn: CloudConn
  folderConn: CloudConn
  account: CloudAccount
  /** What is linked to the cloud, by diagram / folder id. Anything absent is local-only. */
  links: Record<string, SyncInfo & { kind: 'folder' | 'diagram' }>
  conflicts: number
  /** A short message about the last thing that went wrong, if it still matters. */
  notice: string | null
}
export interface CloudDevice { id: string; name: string; platform: string; appVersion: string; createdAt: string; lastSeenAt: string; current: boolean }
export interface CloudConflict { id: string; name: string; kind: 'flow' | 'er' | 'doc' | 'task'; remoteVersion: number; since: number; target?: SyncTarget }

/** What the local database reports when something syncable changes. */
export interface LocalChange { kind: 'diagram' | 'folder'; op: 'create' | 'save' | 'meta' | 'remove'; id: string }

/** Only http(s) to a real host; plain http is for this machine only (development and self-hosting behind a tunnel). */
export function normalizeApiUrl(raw: string): string | null {
  let u: URL
  try { u = new URL(raw.trim()) } catch { return null }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))) return null
  if (u.username || u.password || u.search || u.hash) return null
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
}
export const wsUrlOf = (apiUrl: string): string => `${apiUrl.replace(/^http/, 'ws')}/v1/ws`

const Id = z.string().uuid()
export const cloudSchemas = {
  setUrl: z.object({ apiUrl: z.string().max(300) }),
  folder: z.object({ path: z.string().min(1).max(1000) }),
  folderEvery: z.object({ seconds: z.union([z.literal(0), z.literal(3), z.literal(15), z.literal(60), z.literal(300), z.literal(900)]) }),
  sync: z.object({ ids: z.array(Id).min(1).max(500) }),
  unsync: z.object({ ids: z.array(Id).min(1).max(500), deleteRemote: z.boolean().optional() }),
  activate: z.object({ id: Id.nullable() }),
  resolve: z.object({ id: Id, keep: z.enum(['mine', 'cloud']) }),
  deviceId: z.object({ id: Id }),
  localEdit: z.object({ id: Id, doc: z.record(z.string(), z.unknown()) })
}
