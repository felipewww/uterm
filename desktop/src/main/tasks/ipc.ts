import type { IpcMain } from 'electron'
import type { z } from 'zod'
import { taskSchemas as s } from '@shared/tasks'
import type { TaskService } from './service'

export interface TaskIpcDeps {
  ipcMain: IpcMain
  tasks: TaskService | null
}

export function registerTaskIpc(d: TaskIpcDeps): void {
  const t = (): TaskService => { if (!d.tasks) throw new Error('Tasks need the local database, which is not available.'); return d.tasks }
  const on = <T extends z.ZodType>(channel: string, schema: T, fn: (a: z.infer<T>) => unknown): void => {
    d.ipcMain.handle(channel, (_e, payload) => {
      const r = schema.safeParse(payload)
      if (!r.success) throw new Error('Invalid request')
      return fn(r.data as z.infer<T>)
    })
  }
  d.ipcMain.handle('tasks:list', () => d.tasks?.list() ?? [])
  d.ipcMain.handle('tasks:prefs', () => t().prefs())
  on('tasks:get', s.id, (a) => t().detail(a.id))
  on('tasks:create', s.create, (a) => t().create(a))
  on('tasks:update', s.update, (a) => t().update(a.id, a.patch))
  on('tasks:bulk', s.bulk, (a) => t().bulk(a.ids, a.patch))
  on('tasks:move', s.move, (a) => t().move(a.id, a.status, a.before))
  on('tasks:note', s.note, (a) => t().note(a.id, a.text, a.followUp))
  on('tasks:editNote', s.editNote, (a) => t().editNote(a.id, a.noteId, a.text))
  on('tasks:remove', s.removeMany, (a) => t().remove(a.ids))
  on('tasks:setPrefs', s.prefs, (a) => t().setPrefs(a))
}
