import type { FolderRecord } from '@shared/types'

/**
 * The time record behind the Personal tab: one row per minute and session, saying whether you did something there and whether
 * its agent was working. Only times are kept, never what was typed. Idle gaps are decided when it is read, not here.
 */
export interface MinuteFlags { user?: boolean; agent?: boolean }
/** What a session was at that minute. Kept in the row, so renaming, moving or deleting it later does not rewrite the past. */
export interface SessionInfo { title: string; agentType: string; folderId: string | null; folderPath: Array<{ id: string; name: string }>; /** the project the session belongs to, if any */ projectId?: string | null }
export interface MinuteRow extends SessionInfo { minute: number; sessionId: string; user: boolean; agent: boolean; estimated: boolean }

export const minuteOf = (ms: number): number => Math.floor(ms / 60_000)

/** From the top folder down to the one holding the session. A broken or circular parent chain just stops. */
export function folderPath(folderId: string | null, folders: Array<Pick<FolderRecord, 'id' | 'name' | 'parentId'>>): Array<{ id: string; name: string }> {
  const byId = new Map(folders.map((f) => [f.id, f]))
  const path: Array<{ id: string; name: string }> = []
  const seen = new Set<string>()
  for (let f = folderId ? byId.get(folderId) : undefined; f && !seen.has(f.id); f = f.parentId ? byId.get(f.parentId) : undefined) {
    seen.add(f.id)
    path.unshift({ id: f.id, name: f.name })
  }
  return path
}
