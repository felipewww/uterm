import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProjectService } from '../../src/main/projects/service'
import { SqliteProjectStore } from '../../src/main/projects/store'
import { TaskService } from '../../src/main/tasks/service'
import { CloudService } from '../../src/main/cloud/service'
import { LocalDb, SqliteCloudStore, SqliteDiagramStore, SqliteSessionRepo } from '../../src/main/db/sqliteStore'

/**
 * End to end against a real uTerm API with its MySQL (the uterm-pro project, folder api/), started with AUTH_DEV_LOGIN=true:
 *   UTERM_LIVE_API=http://127.0.0.1:3190 npx vitest run tests/live
 * Skipped otherwise, so the normal test run needs no server.
 */
const URL = process.env.UTERM_LIVE_API ?? ''
const until = async (fn: () => boolean | Promise<boolean>, ms = 6000, what = ''): Promise<void> => { const end = Date.now() + ms; while (!(await fn())) { if (Date.now() > end) throw new Error('timed out: ' + what); await new Promise((r) => setTimeout(r, 25)) } }
const flow = (n: number) => ({ nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, x: i * 10, y: 0, label: `S${i}`, kind: 'step' })), edges: [] })

async function computer(name: string, email = 'live@example.com', withProjects = false) {
  const db = new LocalDb(':memory:');
  const projects = withProjects ? new ProjectService({ kbRoot: mkdtempSync(join(tmpdir(), 'live-kb-')), store: new SqliteProjectStore(db), trash: async (p) => rmSync(p, { recursive: true, force: true }), changed: () => undefined }) : null; const store = new SqliteCloudStore(db); const diagrams = new SqliteDiagramStore(db); const repo = new SqliteSessionRepo(db)
  let refresh: string | null = null
  const events: Array<{ ch: string; p: any }> = []
  const svc = new CloudService({
    store, projects, tasks: projects ? new TaskService({ db, projectName: (id) => projects.view(id)?.name ?? null, changed: () => undefined }) : null, platform: 'linux', appVersion: '2.1.1', defaultUrl: URL, devEmail: email,
    secrets: { get: () => refresh, set: async (_n, v) => { refresh = v; return true }, remove: () => { refresh = null }, persistent: () => true },
    send: (ch, p) => events.push({ ch, p }),
    // the "browser": follows the API's redirect and then calls the app's loopback address, like a real browser would
    openExternal: async (u) => { const r = await fetch(u, { redirect: 'manual' }); const loc = r.headers.get('location'); if (loc) await fetch(loc) }
  })
  db.onChange((c) => svc.sync.onLocalChange(c))
  await svc.login()
  await until(() => svc.status().conn === 'online', 6000, 'online ' + name)
  const state = (id: string) => svc.status().links[id]?.state
  const tasks = (svc as unknown as { d: { tasks: TaskService } }).d.tasks
  return { tasks, projects, db, store, diagrams, repo, svc, name, events, state, refreshToken: () => refresh }
}
type C = Awaited<ReturnType<typeof computer>>
const nodes = (c: C, id: string) => (JSON.parse(c.store.diagram(id)!.json).nodes ?? []).length

describe.skipIf(!URL)('live: two computers, the real API and MySQL', () => {
  it('signs in, syncs, propagates live, resolves conflicts, renames, deletes and signs out', async () => {
    const email = `live-${Date.now()}@example.com`
    const A = await computer('A', email); const B = await computer('B', email)
    expect(A.svc.status().account.user?.email).toBe(email); expect(A.svc.status().account.deviceId).not.toBe(B.svc.status().account.deviceId)
    expect(A.refreshToken()).toBeTruthy()

    // opt in: only the chosen diagram (and the folder it needs) goes up
    const folder = await A.repo.createFolder('Payments', null, 'diagrams'); const secret = A.diagrams.create({ name: 'Private notes', folderId: null })
    const m = A.diagrams.create({ name: 'Checkout', folderId: folder.id }); A.diagrams.save(m.id, flow(3) as any)
    const zoom = A.diagrams.create({ name: 'Zoom', folderId: null, parentId: m.id, parentNodeId: 'n1' }); A.diagrams.save(zoom.id, flow(2) as any)
    expect((await A.svc.sync.enable([m.id])).linked).toBe(2)
    const remote = await A.svc.api.index(); const ids = remote.items.map((i) => i.id).sort()
    expect(ids).toEqual([folder.id, m.id, zoom.id].sort()); expect(ids).not.toContain(secret.id)

    // the other computer learns of it on its own, and loads it when opened
    await until(() => !!B.store.diagram(m.id) && !!B.store.diagram(zoom.id), 6000, 'B sees diagrams')
    expect(B.store.folder(folder.id)?.name).toBe('Payments'); expect(B.store.diagram(secret.id)).toBeNull()
    await B.svc.sync.beforeOpen(m.id); expect(nodes(B, m.id)).toBe(3); expect(B.store.diagram(zoom.id)!.meta.parentId).toBe(m.id)

    // live: B has it on screen, A edits, B gets it without asking
    await B.svc.sync.activate(m.id)
    A.diagrams.save(m.id, flow(5) as any)
    await until(() => nodes(B, m.id) === 5, 6000, 'live edit reaches B'); expect(B.events.some((e) => e.ch === 'sync:applied' && e.p.id === m.id)).toBe(true)
    await until(() => B.state(m.id) === 'synced' && A.state(m.id) === 'synced', 4000, 'both synced')

    await A.svc.sync.activate(m.id) // both have it open now
    // B edits and the same moment A edits: neither wins silently
    B.diagrams.save(m.id, flow(8) as any); A.diagrams.save(m.id, flow(6) as any)
    await until(() => A.svc.status().conflicts + B.svc.status().conflicts >= 1 || A.state(m.id) === 'conflict' || B.state(m.id) === 'conflict', 8000, 'conflict appears')
    await new Promise((r) => setTimeout(r, 600))
    const loser = A.state(m.id) === 'conflict' ? A : B; const winner = loser === A ? B : A
    expect(loser.state(m.id)).toBe('conflict'); expect(loser.svc.conflicts()).toHaveLength(1)
    const mine = nodes(loser, m.id); expect(mine === 8 || mine === 6).toBe(true) // the loser still has its own
    expect((await winner.svc.api.get(m.id)).content).toBeTruthy()
    // keep mine: the other computer receives it live
    await loser.svc.sync.resolve(m.id, 'mine')
    await until(() => nodes(winner, m.id) === mine, 6000, 'resolution reaches the other side'); expect(loser.state(m.id)).toBe('synced')

    // rename and move propagate; the cloud keeps history of nothing but the latest
    A.diagrams.rename(m.id, 'Checkout v2')
    await until(() => B.store.diagram(m.id)!.meta.name === 'Checkout v2', 6000, 'rename')

    // removing: the zoom goes with its parent, on both
    A.diagrams.remove(m.id)
    await until(() => !B.store.diagram(m.id) && !B.store.diagram(zoom.id), 6000, 'removal')

    // a refresh token that is replayed signs the device out
    const old = B.refreshToken()!
    await (B.svc.api as any).token.call(Object.assign(B.svc.api, { access: null }))
    expect(B.refreshToken()).not.toBe(old)
    const replay = await fetch(`${URL}/v1/auth/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: old }) })
    expect(replay.status).toBe(401)

    // removing another computer ends its session and its socket
    const bId = B.svc.status().account.deviceId!
    await A.svc.removeDevice(bId)
    await until(() => B.svc.status().conn !== 'online', 8000, 'B is disconnected')
    await A.svc.logout(); expect(A.svc.status().account.user).toBeNull(); expect(A.svc.status().conn).toBe('signed-out')
    A.svc.dispose(); B.svc.dispose()
  }, 60000)
})

describe.skipIf(!URL)('live: a project between two computers', () => {
  it('brings the knowledge base over, follows edits both ways and sends an attachment', async () => {
    const email = `projects-${Date.now()}@example.com`
    const A = await computer('A', email, true); const B = await computer('B', email, true)
    const made = A.projects!.create({ name: 'Shop' }); const id = made.id; const aKb = made.kbPath!
    writeFileSync(join(aKb, 'auth.md'), 'v1')
    A.projects!.update({ id, sync: true, syncAttachments: true })
    await until(() => !!B.projects!.view(id), 10000, 'B sees the project')
    expect(B.projects!.require(id).dir).toBeNull()
    B.projects!.update({ id, syncAttachments: true })
    const b = (f: string) => join(B.projects!.require(id).kbPath!, f)
    await until(() => existsSync(b('auth.md')), 10000, 'documents arrive')
    writeFileSync(b('auth.md'), 'v2 from B')
    await until(() => readFileSync(join(aKb, 'auth.md'), 'utf8') === 'v2 from B', 15000, 'edit reaches A')
    A.projects!.kb(id).attach('big.png', Buffer.alloc(3_500_000, 7)); A.projects!.touched(id)
    await until(() => existsSync(b('attachments/big.png')), 20000, 'attachment arrives')
    expect(A.svc.conflicts()).toEqual([]); expect(B.svc.conflicts()).toEqual([])
    A.svc.dispose(); B.svc.dispose(); A.projects!.close(); B.projects!.close()
  }, 90000)
})

describe.skipIf(!URL)('live: tasks between two computers', () => {
  it('carries a task, follows edits both ways and removes it', async () => {
    const email = `live-tasks-${Date.now()}@example.com`
    const A = await computer('A', email, true); const B = await computer('B', email, true)
    const p = A.projects!.create({ name: 'Atlas' }); A.projects!.update({ id: p.id, sync: true })
    const t = A.tasks.create({ title: 'Review', projectId: p.id, refs: [{ kind: 'url', ref: 'https://example.com/T-1', label: 'T-1' }] })
    const loose = A.tasks.create({ title: 'Loose' })
    await until(() => !!B.tasks.find(t.id) && !!B.tasks.find(loose.id), 15000, 'B has the tasks')
    B.tasks.update(t.id, { status: 'doing' }); B.tasks.note(t.id, 'from B', undefined)
    await until(() => A.tasks.find(t.id)?.status === 'doing', 15000, 'A sees the change')
    expect(A.tasks.events(t.id).map((e) => e.text)).toContain('from B')
    A.tasks.update(t.id, { title: 'Review the design' })
    await until(() => B.tasks.find(t.id)?.title === 'Review the design', 15000, 'B sees the title')
    B.tasks.remove([loose.id])
    await until(() => !A.tasks.find(loose.id), 15000, 'removal reaches A')
    A.svc.dispose(); B.svc.dispose()
  }, 90000)
})
