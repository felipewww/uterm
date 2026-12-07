import { computed, reactive, ref, watch } from 'vue'
import { dayOf, TASK_PRIORITIES, taskKey, type Task, type TaskPatch, type TaskPriority, type TaskStatus } from '@shared/tasks'
import { guard, projects } from './projects'
import { openPage, store } from './store'

/** The Tasks module. One list in memory and one set of filters serve My Focus, the board, the list and the board of a project. */
export type TaskViewId = 'focus' | 'board' | 'list'
const stored = <T>(key: string, fallback: T): T => { try { return { ...fallback, ...JSON.parse(localStorage.getItem(key) ?? '{}') as T } } catch { return fallback } }

export const tasks = reactive({
  list: [] as Task[],
  /** bumps with every change, so an open task reads its history again */
  rev: 0,
  view: 'focus' as TaskViewId,
  /** the task shown in its dialog */
  viewing: null as string | null,
  /** the new-task dialog, with where it was asked from */
  dialog: null as null | { projectId: string | null; status?: TaskStatus }
})
export const filters = reactive(stored('uterm.tasks.filters', { project: 'all', priority: '' as TaskPriority | '', tag: '', search: '' }))
watch(filters, (f) => localStorage.setItem('uterm.tasks.filters', JSON.stringify({ ...f, search: '' })))
export const inTasks = computed(() => store.page === 'tasks')

/** Today, kept current: the app stays open past midnight and through sleep. */
export const today = ref(dayOf(new Date()))
const tick = (): void => { today.value = dayOf(new Date()) }

/** Plain copies: Vue's reactive objects cannot cross to the main process. */
export const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
export async function refreshTasks(): Promise<void> {
  try { tasks.list = await window.echo.tasks.list() as Task[] } catch { tasks.list = [] }
  tasks.rev++
}
export function initTasks(): () => void {
  void refreshTasks()
  const timer = window.setInterval(tick, 60_000)
  window.addEventListener('focus', tick)
  const offs = [
    window.echo.events.onTasksChanged(() => { void refreshTasks() }),
    window.echo.events.onTaskOpen(({ id }) => { openPage('tasks'); if (id) openTask(id); else tasks.view = 'focus' })
  ]
  return () => { clearInterval(timer); window.removeEventListener('focus', tick); offs.forEach((o) => o()) }
}

/** The filters over a list; `project` overrides the chosen one (the board inside a project). */
export function filtered(project?: string): Task[] {
  const p = project ?? filters.project
  const q = filters.search.trim().toLowerCase()
  return tasks.list.filter((t) =>
    (p === 'all' || (p === 'none' ? !t.projectId : t.projectId === p)) && (!filters.priority || t.priority === filters.priority) &&
    (!filters.tag || t.tags.includes(filters.tag)) && (!q || `${taskKey(t)} ${t.title} ${t.description}`.toLowerCase().includes(q)))
}
/** Asks for a new task. Without a project given, the one being looked at is suggested. */
export function newTask(from: { projectId?: string | null; status?: TaskStatus } = {}): void {
  const looking = store.page === 'projects' ? projects.current : filters.project !== 'all' && filters.project !== 'none' ? filters.project : null
  tasks.dialog = { projectId: from.projectId !== undefined ? from.projectId : looking, status: from.status }
}
export const allTags = computed(() => [...new Set(tasks.list.flatMap((t) => t.tags))].sort())
export const projectName = (id: string | null): string => (id ? projects.list.find((p) => p.id === id)?.name ?? 'Unknown project' : '')
export const PRIORITY_RANK: Record<TaskPriority, number> = Object.fromEntries(TASK_PRIORITIES.map((p, i) => [p, i])) as Record<TaskPriority, number>

/** Opens a task: in the tab bar of its project when that project is on screen, else in the Tasks module. */
export function openTask(id: string): void { tasks.viewing = id }
export function showView(view: TaskViewId): void { tasks.view = view; openPage('tasks') }

export const createTask = async (input: TaskPatch & { title: string }): Promise<Task | undefined> => {
  const t = await guard(() => window.echo.tasks.create(plain(input)) as Promise<Task>)
  if (t) await refreshTasks()
  return t
}
export async function updateTask(id: string, patch: TaskPatch): Promise<void> { await guard(() => window.echo.tasks.update(plain({ id, patch }))); await refreshTasks() }
export async function moveTask(id: string, status: TaskStatus, before: string | null): Promise<void> {
  const t = tasks.list.find((x) => x.id === id)
  if (t) t.status = status // the card stays where it was dropped while the order is written
  await guard(() => window.echo.tasks.move({ id, status, before }))
  await refreshTasks()
}
export async function removeTasks(ids: string[]): Promise<void> { await guard(() => window.echo.tasks.remove(plain({ ids }))); await refreshTasks() }

