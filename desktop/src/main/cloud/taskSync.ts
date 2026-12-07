import type { CloudConflict } from '@shared/cloud'
import { MAX_DESCRIPTION, mergeTask, syncedTaskSchema, taskKey, type SyncedTask } from '@shared/tasks'
import type { ProjectService } from '../projects/service'
import type { TaskLink, TaskService } from '../tasks/service'
import { CloudHttpError, type RemoteApi, type RemoteItem } from './api'

const stale = (e: unknown): boolean => e instanceof CloudHttpError && e.status === 409
const gone = (e: unknown): boolean => e instanceof CloudHttpError && (e.status === 404 || e.status === 410)

/** What travels for a task, in one order, so two copies can be compared as text. Sessions and anything of this computer are not in it. */
export function taskContent(t: SyncedTask): Omit<SyncedTask, 'id'> {
  return {
    prefix: t.prefix, number: t.number, projectId: t.projectId, title: t.title, description: t.description, status: t.status, priority: t.priority,
    tags: t.tags, checklist: t.checklist.map((c) => ({ id: c.id, text: c.text, done: c.done })), refs: t.refs.map((r) => ({ kind: r.kind, ref: r.ref, label: r.label }) as SyncedTask['refs'][number]),
    due: t.due, followUp: t.followUp, waitingFor: t.waitingFor, rank: t.rank, createdAt: t.createdAt, updatedAt: t.updatedAt, completedAt: t.completedAt,
    events: t.events.map((e) => ({ id: e.id, at: e.at, kind: e.kind, text: e.text, by: e.by }))
  }
}
const text = (t: SyncedTask): string => JSON.stringify(taskContent(t))

export interface TaskSyncDeps {
  target: 'cloud' | 'folder'
  tasks: TaskService
  projects: ProjectService
  api: RemoteApi
  online: () => boolean
  say: (message: string) => void
  changed: () => void
  debounceMs?: number
}

/**
 * Keeps tasks in step with one destination. Like the project sync it compares three states (here, last agreed, there), so a pass can run
 * any number of times. Different fields changed on two computers are merged; only the same title or description is asked about.
 */
export class TaskSync {
  private chain: Promise<void> = Promise.resolve()
  private timer: NodeJS.Timeout | null = null
  /** Refusals already reported: a server that does not take tasks yet must not fill the screen. */
  private readonly reported = new Set<string>()
  constructor(private d: TaskSyncDeps) {}
  private get t(): 'cloud' | 'folder' { return this.d.target }

  poke(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = null; void this.pass() }, this.d.debounceMs ?? 1200)
    this.timer.unref?.()
  }
  dispose(): void { if (this.timer) clearTimeout(this.timer) }
  pass(): Promise<void> {
    this.chain = this.chain.then(() => this.once()).catch((e) => this.d.say(`Syncing tasks failed: ${(e as Error).message}`))
    return this.chain
  }
  since(id: string): number | null { return this.d.tasks.links(this.t).find((l) => l.id === id)?.version ?? null }
  forgetAll(): void { this.d.tasks.dropLink(this.t) }

  /** A task goes where its project goes; one of no project follows its own switch. */
  private carries(projectId: string | null): boolean { return projectId ? !!this.d.projects.view(projectId)?.sync : this.d.tasks.prefs().syncLoose }
  private link(id: string, version: number, base: SyncedTask | null, more: Partial<Pick<TaskLink, 'conflict' | 'detached'>> = {}): void { this.d.tasks.putLink({ target: this.t, id, version, base, ...more }) }
  private async fetch(id: string): Promise<{ version: number; task: SyncedTask } | null> {
    const full = await this.d.api.get(id)
    const parsed = syncedTaskSchema.safeParse(full.content)
    if (!parsed.success) { this.d.say('A task from another computer was not understood and was left alone. Update uTerm there and here.'); return null }
    return { version: full.version, task: { id, ...parsed.data } }
  }

  private async once(): Promise<void> {
    if (!this.d.online()) return
    const items = new Map((await this.d.api.index()).items.filter((i) => i.type === 'task').map((i) => [i.id, i]))
    let touched = false
    const one = async (name: string, fn: () => Promise<boolean>): Promise<void> => {
      try { touched = (await fn()) || touched } catch (e) {
        if (!(e instanceof CloudHttpError)) throw e
        if (this.reported.has(e.message)) return
        this.reported.add(e.message)
        this.d.say(`Task “${name}” could not be synced: ${e.message}`)
      }
    }
    for (const l of this.d.tasks.links(this.t)) await one(l.base?.title ?? l.id, () => this.known(l, items.get(l.id)))
    const linked = new Set(this.d.tasks.links(this.t).map((l) => l.id))
    // made elsewhere
    for (const it of items.values()) {
      const projectId = typeof it.meta.projectId === 'string' ? it.meta.projectId : null
      if (it.deletedAt || linked.has(it.id) || !this.carries(projectId)) continue
      await one(it.name, async () => {
        const theirs = await this.fetch(it.id)
        if (!theirs) return false
        linked.add(it.id)
        const local = this.d.tasks.find(it.id)
        if (!local) { this.d.tasks.put(theirs.task); this.link(it.id, theirs.version, theirs.task); return true }
        return this.bring(it.id, null, this.d.tasks.synced(local), theirs)
      })
    }
    // made here
    for (const t of this.d.tasks.list()) {
      if (linked.has(t.id) || !this.carries(t.projectId)) continue
      await one(t.title, async () => {
        const mine = this.d.tasks.synced(t)
        try {
          const r = await this.d.api.create({ id: t.id, type: 'task', name: t.title, meta: { projectId: t.projectId }, content: taskContent(mine) })
          this.link(t.id, r.version, mine)
        } catch (e) {
          if (!stale(e)) throw e
          this.link(t.id, 0, mine, { detached: true }) // the id was removed from sync before: it stays here only
        }
        return false
      })
    }
    if (this.d.tasks.renumberDuplicates().length) { touched = true; this.poke() }
    if (touched) this.d.tasks.applied()
    this.d.changed()
  }

  /** A task both sides have met. Returns true when something here changed. */
  private async known(l: TaskLink, it: RemoteItem | undefined): Promise<boolean> {
    if (l.detached) return false
    const local = this.d.tasks.find(l.id)
    if (!it) { if (!local) this.d.tasks.dropLink(this.t, l.id); return false }
    if (it.deletedAt) {
      if (!local) { this.d.tasks.dropLink(this.t, l.id); return false }
      if (l.base && text(this.d.tasks.synced(local)) === text(l.base)) { this.d.tasks.forget(l.id); this.d.tasks.dropLink(this.t, l.id); return true }
      this.link(l.id, l.version, l.base, { detached: true })
      this.d.say(`${taskKey(local)} was removed elsewhere but has changes here, so it was kept.`)
      return false
    }
    const remove = async (): Promise<boolean> => {
      await this.d.api.remove(l.id).catch((e) => { if (!gone(e)) throw e })
      this.d.tasks.dropLink(this.t, l.id)
      return false
    }
    if (!local) return remove() // removed here
    if (!this.carries(local.projectId)) {
      if (l.base && l.base.projectId !== local.projectId) return remove() // moved somewhere that does not sync
      this.d.tasks.dropLink(this.t, l.id) // sync was switched off: the other copy stays
      return false
    }
    if (l.conflict) {
      if (it.version > l.conflict.version) { const theirs = await this.fetch(l.id); if (theirs) this.link(l.id, l.version, l.base, { conflict: theirs }) }
      return false
    }
    const mine = this.d.tasks.synced(local)
    if (it.version > l.version) {
      const theirs = await this.fetch(l.id)
      return theirs ? this.bring(l.id, l.base, mine, theirs) : false
    }
    if (l.base && text(mine) === text(l.base)) return false
    try {
      const r = await this.d.api.put(l.id, l.version, taskContent(mine))
      await this.describe(l.id, mine, l.base)
      this.link(l.id, r.version, mine)
      return false
    } catch (e) {
      if (!stale(e)) throw e
      const theirs = await this.fetch(l.id)
      return theirs ? this.bring(l.id, l.base, mine, theirs) : false
    }
  }
  private async describe(id: string, now: SyncedTask, was: SyncedTask | null): Promise<void> {
    if (!was || was.title !== now.title || was.projectId !== now.projectId) await this.d.api.patch(id, { name: now.title, meta: { projectId: now.projectId } })
  }
  /** Merges what is there into what is here, and sends back what only this side had. */
  private async bring(id: string, base: SyncedTask | null, mine: SyncedTask, theirs: { version: number; task: SyncedTask }): Promise<boolean> {
    const { task, conflict } = mergeTask(base, mine, theirs.task)
    if (conflict) {
      this.link(id, theirs.version, base, { conflict: theirs })
      this.d.say(`${taskKey(mine)} was changed in two places. What is here was not touched; choose which version stays.`)
      return false
    }
    const changed = text(task) !== text(mine)
    if (changed) this.d.tasks.put(task)
    let version = theirs.version
    if (text(task) !== text(theirs.task)) { version = (await this.d.api.put(id, version, taskContent(task))).version; await this.describe(id, task, theirs.task) }
    this.link(id, version, task)
    return changed
  }

  conflicts(): CloudConflict[] {
    return this.d.tasks.links(this.t).flatMap((l) => {
      const t = l.conflict ? this.d.tasks.find(l.id) : null
      return t ? [{ id: l.id, name: `${taskKey(t)} ${t.title}`, kind: 'task' as const, remoteVersion: l.conflict!.version, since: l.updatedAt }] : []
    })
  }
  async resolve(id: string, keep: 'mine' | 'cloud'): Promise<void> {
    const l = this.d.tasks.links(this.t).find((x) => x.id === id)
    const local = this.d.tasks.find(id)
    if (!l?.conflict || !local) return
    const mine = this.d.tasks.synced(local)
    const theirs = l.conflict.task
    // the other fields and the history are merged either way; the choice is about the title and the description
    const merged = mergeTask(l.base, mine, theirs).task
    if (keep === 'cloud') {
      if (mine.description !== theirs.description && mine.description.trim()) {
        merged.events.push({ id: crypto.randomUUID(), at: Date.now(), kind: 'note', by: 'you', text: `Description replaced by the other computer's. It was:\n${mine.description}`.slice(0, Math.min(4000, MAX_DESCRIPTION)) })
      }
      merged.title = theirs.title; merged.description = theirs.description
    }
    this.d.tasks.put(merged)
    const r = await this.d.api.put(id, l.conflict.version, taskContent(merged))
    await this.describe(id, merged, theirs)
    this.link(id, r.version, merged)
    this.d.tasks.applied()
    this.d.changed()
  }
}
