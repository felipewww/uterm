import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { estimateMinutes } from '../src/main/activity/backfill'
import { folderPath, minuteOf, type SessionInfo } from '../src/shared/minutes'
import { TimeRecorder } from '../src/main/activity/recorder'
import { LocalDb, SqliteSessionRepo, SqliteTimeStore } from '../src/main/db/sqliteStore'

const MIN = 60_000
const info: SessionInfo = { title: 'api', agentType: 'claude', folderId: 'f2', folderPath: [{ id: 'f1', name: 'work' }, { id: 'f2', name: 'hub' }] }
const range = (db: LocalDb) => new SqliteTimeStore(db).range(0, Number.MAX_SAFE_INTEGER)

describe('time record', () => {
  it('keeps one row per minute and session, adding to what is already true', () => {
    const db = new LocalDb(':memory:')
    const store = new SqliteTimeStore(db)
    store.mark('s', 10, { user: true }, info)
    store.mark('s', 10, { agent: true }, { ...info, title: 'renamed' })
    expect(range(db)).toEqual([{ minute: 10, sessionId: 's', user: true, agent: true, estimated: false, ...info, title: 'renamed', projectId: null }])
  })

  it('survives the session being deleted', async () => {
    const db = new LocalDb(':memory:')
    new SqliteTimeStore(db).mark('s', 10, { user: true }, info)
    await new SqliteSessionRepo(db).delete('s')
    expect(range(db)).toHaveLength(1)
  })

  it('counts a working agent only while its screen moves; waiting, shells and closed ones never', () => {
    const marks: string[] = []
    let now = 100 * MIN
    const r = new TimeRecorder({ mark: (id) => marks.push(id) }, () => info, () => now)
    const s = (id: string, runtimeState: 'WORKING' | 'WAITING_FOR_INPUT', agentType = 'claude', running = true) => ({ id, agentType, running, runtimeState })
    const all = [s('a', 'WORKING'), s('waiting', 'WAITING_FOR_INPUT'), s('shell', 'WORKING', 'shell'), s('closed', 'WORKING', 'claude', false)]
    for (const x of all) r.sawOutput(x.id)
    r.sample(all)
    expect(marks).toEqual(['a'])
    now += 3 * MIN
    r.sample(all)
    expect(marks).toEqual(['a'])
  })

  it('never throws into the app', () => {
    const r = new TimeRecorder({ mark: () => { throw new Error('disk full') } }, () => info)
    expect(() => r.user('s')).not.toThrow()
  })

  it('builds the folder path from the top, and stops on a loop', () => {
    const f = [{ id: 'f1', name: 'work', parentId: null }, { id: 'f2', name: 'hub', parentId: 'f1' }]
    expect(folderPath('f2', f)).toEqual(info.folderPath)
    expect(folderPath(null, f)).toEqual([])
    expect(folderPath('a', [{ id: 'a', name: 'a', parentId: 'b' }, { id: 'b', name: 'b', parentId: 'a' }])).toHaveLength(2)
  })

  it('estimates the past: work between messages, but not waiting nor long silences', () => {
    const e = (type: string, min: number) => ({ sessionId: 's', type, at: min * MIN })
    const rows = estimateMinutes([
      e('USER_PROMPT_SUBMITTED', 0), e('AGENT_PROGRESS', 3), e('PERMISSION_REQUESTED', 4), // asked: works until here
      e('AGENT_PROGRESS', 20), e('TURN_COMPLETED', 22), // waiting from 4 to 20 is not work
      e('USER_PROMPT_SUBMITTED', 60), e('TURN_COMPLETED', 90) // 30 silent minutes: only the ends
    ])
    const minutes = (k: 'user' | 'agent') => rows.filter((r) => r[k]).map((r) => r.minute).sort((a, b) => a - b)
    expect(minutes('user')).toEqual([0, 60])
    expect(minutes('agent')).toEqual([0, 1, 2, 3, 4, 20, 21, 22, 90])
  })

  it('fills an older database from its messages, once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uterm-time-'))
    const file = join(dir, 'u.db')
    try {
      const old = new LocalDb(file)
      old.run('INSERT INTO session_folders (id, name, parent_id, created_at) VALUES (?,?,?,?)', 'f1', 'work', null, 1)
      old.run('INSERT INTO sessions (id, agent_type, title, working_directory, created_at, last_activity_at, folder_id) VALUES (?,?,?,?,?,?,?)', 's', 'claude', 'api', '/p', 1, 1, 'f1')
      old.run('INSERT INTO agent_events (id, session_id, event_type, payload, occurred_at) VALUES (?,?,?,?,?)', 'e1', 's', 'USER_PROMPT_SUBMITTED', '{}', 5 * MIN)
      old.run('PRAGMA user_version = 1'); old.run('DROP TABLE activity_minutes'); old.close()
      const upgraded = new LocalDb(file)
      expect(range(upgraded)).toMatchObject([{ minute: minuteOf(5 * MIN), user: true, estimated: true, title: 'api', folderPath: [{ id: 'f1', name: 'work' }] }])
      upgraded.run('DELETE FROM activity_minutes'); upgraded.close()
      const again = new LocalDb(file)
      expect(range(again)).toEqual([])
      again.close()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
