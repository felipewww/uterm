import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalDb } from '../src/main/db/sqliteStore'
import { MeetingService } from '../src/main/meetings/service'
import { MeetingSync } from '../src/main/meetings/sync'
import { PushSource } from '../src/main/meetings/sources'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), 'msync-')); dirs.push(d); return d }
const shared = (): string => { const d = temp(); writeFileSync(join(d, '.uterm-sync.json'), '{}'); return d }

function computer(folder: string) {
  const service = new MeetingService({ db: new LocalDb(':memory:'), defaultDir: temp(), changed: () => {}, status: () => {}, sources: () => new PushSource() })
  const said: string[] = []
  return { service, said, sync: new MeetingSync(service, () => folder, (t) => said.push(t)) }
}
function record(c: ReturnType<typeof computer>): string {
  const m = c.service.start({ title: 'Planning', projectId: null, folderId: null, mode: 'both', micId: '', outputId: '', language: 'pt' })
  c.service.stop()
  c.service.addEvent({ meetingId: m.id, type: 'note', atMs: 0, text: 'first note' })
  c.service.addScreenshot({ meetingId: m.id, atMs: 0, data: Uint8Array.of(0x89, 0x50, 1, 2) })
  return m.id
}

describe('meetings through the shared folder', () => {
  it('copies only what was marked, with its files, and carries later changes both ways', async () => {
    const folder = shared()
    const mac = computer(folder); const linux = computer(folder)
    const id = record(mac)
    const other = record(mac)
    await mac.sync.set(id, true)
    expect(readdirSync(join(folder, 'meetings'))).toEqual([id])
    expect(mac.service.detail(id).sync).toBe('on')

    await linux.sync.pass()
    const got = linux.service.detail(id)
    expect(got.meeting).toMatchObject({ title: 'Planning', projectId: null })
    expect(got.events.map((e) => e.type).sort()).toEqual(['note', 'screenshot'])
    const shot = got.events.find((e) => e.type === 'screenshot')!
    expect(existsSync(join(got.meeting.dir, shot.file!))).toBe(true)
    expect(existsSync(join(got.meeting.dir, 'system.opus'))).toBe(true)
    expect(linux.service.store.get(other)).toBeNull()

    linux.service.update({ id, title: 'Renamed on Linux' })
    linux.service.removeEvent(shot.id)
    await linux.sync.pass()
    await mac.sync.pass()
    const back = mac.service.detail(id)
    expect(back.meeting.title).toBe('Renamed on Linux')
    expect(back.events.map((e) => e.type)).toEqual(['note'])
    expect(existsSync(join(back.meeting.dir, shot.file!))).toBe(false)
  })

  it('keeps this computer\'s version beside the meeting when both changed it', async () => {
    const folder = shared()
    const mac = computer(folder); const linux = computer(folder)
    const id = record(mac)
    await mac.sync.set(id, true)
    await linux.sync.pass()
    mac.service.update({ id, title: 'From the Mac' })
    linux.service.update({ id, title: 'From Linux' })
    await mac.sync.pass()
    await linux.sync.pass()
    const m = linux.service.detail(id).meeting
    expect(m.title).toBe('From the Mac')
    const kept = readdirSync(m.dir).find((f) => f.startsWith('my-version-'))!
    expect(readFileSync(join(m.dir, kept), 'utf8')).toContain('From Linux')
    expect(linux.said).toHaveLength(1)
  })

  it('removes the folder copy on delete without bringing it back, and the other computer keeps its own', async () => {
    const folder = shared()
    const mac = computer(folder); const linux = computer(folder)
    const id = record(mac)
    await mac.sync.set(id, true)
    await linux.sync.pass()
    mac.service.remove(id)
    await mac.sync.pass()
    expect(existsSync(join(folder, 'meetings', id, 'files'))).toBe(false)
    expect(mac.service.store.get(id)).toBeNull()
    await linux.sync.pass()
    expect(linux.service.detail(id).sync).toBe('off')
    await mac.sync.pass()
    expect(mac.service.store.get(id)).toBeNull()
  })

  it('refuses a description that points outside the meeting', async () => {
    const folder = shared()
    const linux = computer(folder)
    const id = '11111111-2222-3333-4444-555555555555'
    mkdirSync(join(folder, 'meetings', id), { recursive: true })
    writeFileSync(join(folder, 'meetings', id, 'meeting.json'), JSON.stringify({
      deleted: false, digest: 'x', events: [], segments: [], speakers: {}, files: [{ path: '../../escape', sig: '1' }],
      meeting: { title: 'x', state: 'ready', mode: 'mic', createdAt: 1, durationMs: 1, language: 'pt', transcript: 'none' }
    }))
    await expect(linux.sync.pass()).rejects.toThrow('could not be synced')
    expect(linux.service.store.get(id)).toBeNull()
  })
})
