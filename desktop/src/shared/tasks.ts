import { z } from 'zod'

/** Personal tasks: what the person is responsible for, in a project or not. The rules here are used by the app, the MCP server and the sync. */
export const TASK_STATUSES = ['backlog', 'todo', 'doing', 'waiting', 'done'] as const
export const TASK_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]
export type TaskPriority = (typeof TASK_PRIORITIES)[number]
export const STATUS_LABEL: Record<TaskStatus, string> = { backlog: 'Backlog', todo: 'To Do', doing: 'In Progress', waiting: 'Waiting', done: 'Done' }
export const PRIORITY_LABEL: Record<TaskPriority, string> = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' }

export interface ChecklistItem { id: string; text: string; done: boolean }
export interface TaskRef { kind: 'doc' | 'diagram' | 'task' | 'url'; ref: string; label: string }
export interface TaskEvent { id: string; at: number; kind: 'created' | 'change' | 'note'; text: string; by: 'you' | 'agent' }
export interface Task {
  id: string
  /** the readable identifier is `prefix-number`, e.g. ATL-007 */
  prefix: string
  number: number
  projectId: string | null
  title: string
  description: string
  status: TaskStatus
  priority: TaskPriority
  tags: string[]
  checklist: ChecklistItem[]
  refs: TaskRef[]
  /** `YYYY-MM-DD`: a day, not an instant, so it does not move with the time zone */
  due: string | null
  followUp: string | null
  waitingFor: string
  /** order inside a status column */
  rank: string
  createdAt: number
  updatedAt: number
  completedAt: number | null
}
export interface TaskDetail extends Task { events: TaskEvent[] }
export interface TaskPrefs { syncLoose: boolean; reminders: boolean; reminderHour: number }
export const DEFAULT_TASK_PREFS: TaskPrefs = { syncLoose: true, reminders: false, reminderHour: 9 }

export const MAX_EVENTS = 500
export const MAX_DESCRIPTION = 60_000
/** Prefix of the tasks that belong to no project. */
export const LOOSE_PREFIX = 'T'
export const taskKey = (t: { prefix: string; number: number }): string => `${t.prefix}-${String(t.number).padStart(3, '0')}`

/** Initials of the words, or the first letters of a single word. */
export function derivePrefix(name: string): string {
  const words = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean)
  const p = words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 4) : (words[0] ?? '').slice(0, 3)
  return p.length >= 2 ? p : 'PRJ'
}

// ---------------------------------------------------------------- days
export const dayOf = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export function addDays(day: string, n: number): string { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + n); return dayOf(d) }
export const isOpen = (t: Task): boolean => t.status !== 'done'
export const isOverdue = (t: Task, today: string): boolean => isOpen(t) && !!t.due && t.due < today
export const followUpIsDue = (t: Task, today: string): boolean => isOpen(t) && !!t.followUp && t.followUp <= today

export const FOCUS_SECTIONS = [
  { id: 'overdue', label: 'Overdue' }, { id: 'followup', label: 'Follow up now' }, { id: 'today', label: 'Due today' }, { id: 'doing', label: 'In progress' },
  { id: 'priority', label: 'High and critical' }, { id: 'next', label: 'Next 7 days' }, { id: 'waiting', label: 'Waiting on others' }
] as const
export type FocusSection = (typeof FOCUS_SECTIONS)[number]['id']
/** Where a task shows on My Focus: the first section that fits, so each appears once. */
export function focusSectionOf(t: Task, today: string): FocusSection | null {
  if (!isOpen(t)) return null
  if (isOverdue(t, today)) return 'overdue'
  if (followUpIsDue(t, today)) return 'followup'
  if (t.due === today) return 'today'
  if (t.status === 'doing') return 'doing'
  if ((t.priority === 'high' || t.priority === 'critical') && t.status !== 'waiting') return 'priority'
  const soon = addDays(today, 7)
  if ((t.due && t.due <= soon) || (t.followUp && t.followUp <= soon)) return 'next'
  if (t.status === 'waiting') return 'waiting'
  return null
}

// ---------------------------------------------------------------- order
const DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz'
const STEP = 36 ** 3
const WIDTH = 8
const fixed = (r: string): number => parseInt(r.padEnd(WIDTH, '0').slice(0, WIDTH), 36)
const text = (n: number): string => n.toString(36).padStart(WIDTH, '0').replace(/0+$/, '')
/** A string that sorts after `a` and before `b` (either may be missing), so moving a card writes only that card. */
export function rankBetween(a: string | null, b: string | null): string {
  if (a === null && b === null) return 'i'
  if (b === null) { const n = fixed(a!) + STEP; if (n < 36 ** WIDTH) return text(n) }
  if (a === null) { const n = fixed(b!) - STEP; if (n > 0) return text(n) }
  const low = a ?? ''
  let high = b
  let out = ''
  for (let i = 0; ; i++) {
    const x = i < low.length ? DIGITS.indexOf(low[i]!) : 0
    const y = high !== null && i < high.length ? DIGITS.indexOf(high[i]!) : 36
    if (x === y) { out += DIGITS[x]; continue }
    const m = Math.floor((x + y) / 2)
    if (m > x) return out + DIGITS[m]
    out += DIGITS[x]
    high = null
  }
}
export const byRank = (a: Task, b: Task): number => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1)

// ---------------------------------------------------------------- merge (sync)
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
/** Items by key: added on either side stays, removed on either side goes, changed on one side wins over unchanged. */
function mergeList<T>(base: T[], mine: T[], theirs: T[], key: (v: T) => string): T[] {
  const b = new Map(base.map((v) => [key(v), v])); const m = new Map(mine.map((v) => [key(v), v])); const t = new Map(theirs.map((v) => [key(v), v]))
  const order = same(mine.map(key), base.map(key)) ? [...t.keys(), ...m.keys()] : [...m.keys(), ...t.keys()]
  return [...new Set(order)].flatMap((k) => {
    const x = m.get(k); const y = t.get(k); const was = b.get(k)
    if (was !== undefined && (x === undefined || y === undefined)) return []
    if (x === undefined) return [y!]
    if (y === undefined) return [x]
    return [was !== undefined && same(x, was) ? y : x]
  })
}
export type SyncedTask = Task & { events: TaskEvent[] }
/**
 * Three-way merge of a task: `base` is what both sides last agreed on. Only a title or description changed differently on both sides is a
 * conflict (reported, and the local one kept in the result until the person chooses).
 */
export function mergeTask(base: SyncedTask | null, mine: SyncedTask, theirs: SyncedTask): { task: SyncedTask; conflict: boolean } {
  let conflict = false
  const out: SyncedTask = { ...mine }
  const fields = ['prefix', 'number', 'projectId', 'title', 'description', 'status', 'priority', 'due', 'followUp', 'waitingFor', 'rank', 'completedAt'] as const
  for (const f of fields) {
    if (same(mine[f], theirs[f])) continue
    if (base && same(mine[f], base[f])) (out as unknown as Record<string, unknown>)[f] = theirs[f]
    else if ((!base || !same(theirs[f], base[f])) && (f === 'title' || f === 'description')) conflict = true
  }
  out.tags = mergeList(base?.tags ?? [], mine.tags, theirs.tags, (v) => v)
  out.checklist = mergeList(base?.checklist ?? [], mine.checklist, theirs.checklist, (v) => v.id)
  out.refs = mergeList(base?.refs ?? [], mine.refs, theirs.refs, (v) => `${v.kind}:${v.ref}`)
  // notes can be rewritten and removed, so they merge like a list; the rest of the history only grows
  const notes = (t: SyncedTask | null): TaskEvent[] => t?.events.filter((e) => e.kind === 'note') ?? []
  const log = [...theirs.events, ...mine.events].filter((e) => e.kind !== 'note')
  out.events = capEvents([...new Map(log.map((e) => [e.id, e])).values(), ...mergeList(notes(base), notes(mine), notes(theirs), (e) => e.id)])
  out.createdAt = Math.min(mine.createdAt, theirs.createdAt)
  out.updatedAt = Math.max(mine.updatedAt, theirs.updatedAt)
  return { task: out, conflict }
}
/** Oldest automatic entries go first; notes are kept as long as possible. */
export function capEvents(events: TaskEvent[]): TaskEvent[] {
  const sorted = [...events].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
  let extra = sorted.length - MAX_EVENTS
  if (extra <= 0) return sorted
  return sorted.filter((e) => !(extra > 0 && e.kind === 'change' && extra--)).slice(-MAX_EVENTS)
}

// ---------------------------------------------------------------- inputs
const Id = z.string().uuid()
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const Url = z.string().max(2000).regex(/^https?:\/\//i)
export const taskRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('url'), ref: Url, label: z.string().max(200) }).strict(),
  z.object({ kind: z.enum(['doc', 'diagram', 'task']), ref: Id, label: z.string().max(200) }).strict()
])
export const checklistSchema = z.array(z.object({ id: z.string().min(1).max(60), text: z.string().max(500), done: z.boolean() }).strict()).max(200)
const fields = {
  projectId: Id.nullable(),
  title: z.string().trim().min(1).max(250),
  description: z.string().max(MAX_DESCRIPTION),
  status: z.enum(TASK_STATUSES),
  priority: z.enum(TASK_PRIORITIES),
  tags: z.array(z.string().trim().min(1).max(40)).max(20),
  checklist: checklistSchema,
  refs: z.array(taskRefSchema).max(100),
  due: Day.nullable(),
  followUp: Day.nullable(),
  waitingFor: z.string().max(200)
}
export const taskPatchSchema = z.object(fields).partial().strict()
export type TaskPatch = z.infer<typeof taskPatchSchema>
export const taskSchemas = {
  create: taskPatchSchema.extend({ title: fields.title }),
  id: z.object({ id: Id }),
  update: z.object({ id: Id, patch: taskPatchSchema }),
  bulk: z.object({ ids: z.array(Id).min(1).max(2000), patch: taskPatchSchema.pick({ status: true, priority: true, projectId: true, tags: true }) }),
  removeMany: z.object({ ids: z.array(Id).min(1).max(2000) }),
  move: z.object({ id: Id, status: z.enum(TASK_STATUSES), before: Id.nullable() }),
  editNote: z.object({ id: Id, noteId: Id, text: z.string().trim().min(1).max(4000).nullable() }),
  note: z.object({ id: Id, text: z.string().trim().min(1).max(4000), followUp: Day.nullable().optional() }),
  prefs: z.object({ syncLoose: z.boolean(), reminders: z.boolean(), reminderHour: z.number().int().min(0).max(23) }).partial()
}

/** A task as it may arrive from another computer: anything else is refused. */
export const syncedTaskSchema = z.object({
  ...fields,
  prefix: z.string().regex(/^[A-Z0-9]{1,8}$/),
  number: z.number().int().min(1),
  rank: z.string().regex(/^[0-9a-z]{1,200}$/),
  createdAt: z.number(),
  updatedAt: z.number(),
  completedAt: z.number().nullable(),
  events: z.array(z.object({ id: Id, at: z.number(), kind: z.enum(['created', 'change', 'note']), text: z.string().max(4000), by: z.enum(['you', 'agent']) }).strict()).max(MAX_EVENTS)
}).strict()
