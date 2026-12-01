import type { MinuteRow } from './minutes'

/**
 * The figures of the Personal tab, computed from the minute rows. Pure: days are local days of whoever runs it.
 * Your time: the minutes you did something, with pauses of up to IDLE minutes filled in; two sessions at once never count
 * twice (a minute shared by two folders is half for each). Agent time: every agent's minutes, added up.
 */
export const IDLE = 5
export const NO_FOLDER = ''

export interface Amount { you: number; agent: number }
export interface SessionStat extends Amount { id: string; title: string; folder: string; sub: string; agentType: string }
export interface DayStat extends Amount {
  key: string
  estimated: boolean
  folders: Map<string, Amount>
  sessions: Map<string, SessionStat>
  /** minute of the day → what of it is yours, per folder (for the timeline and "up to this hour" comparisons) */
  yours: Map<number, string[]>
  agents: Map<number, string[]>
}
export interface Folder { id: string; name: string; /** fixed colour slot, 0-5; -1 = grey */ slot: number }
export interface Stats { days: Map<string, DayStat>; folders: Folder[] }

const pad = (n: number) => String(n).padStart(2, '0')
export const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const dayOfKey = (key: string): Date => { const [y, m, d] = key.split('-').map(Number); return new Date(y!, m! - 1, d!) }
export const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
export const weekStart = (d: Date): Date => addDays(d, -((d.getDay() + 6) % 7)) // Monday

export const emptyDay = (key: string): DayStat => ({ key, you: 0, agent: 0, estimated: false, folders: new Map(), sessions: new Map(), yours: new Map(), agents: new Map() })

const rootOf = (r: MinuteRow): string => r.folderPath[0]?.id ?? NO_FOLDER

export function computeStats(rows: MinuteRow[], idle = IDLE): Stats {
  const sorted = [...rows].sort((a, b) => a.minute - b.minute)
  const days = new Map<string, DayStat>()
  const names = new Map<string, string>() // latest name of each top folder, in order of first appearance
  const locate = (minute: number) => {
    const at = new Date(minute * 60_000)
    const key = dayKey(at)
    let day = days.get(key)
    if (!day) days.set(key, (day = emptyDay(key)))
    return { day, ofDay: at.getHours() * 60 + at.getMinutes() }
  }
  const add = (day: DayStat, r: MinuteRow, kind: keyof Amount, n: number) => {
    const folder = rootOf(r)
    day[kind] += n
    let f = day.folders.get(folder)
    if (!f) day.folders.set(folder, (f = { you: 0, agent: 0 }))
    f[kind] += n
    let s = day.sessions.get(r.sessionId)
    if (!s) day.sessions.set(r.sessionId, (s = { id: r.sessionId, title: r.title, folder, sub: '', agentType: r.agentType, you: 0, agent: 0 }))
    s.title = r.title; s.folder = folder; s.sub = r.folderPath.slice(1).map((p) => p.name).join(' / ')
    s[kind] += n
  }
  const note = (map: Map<number, string[]>, ofDay: number, folder: string) => {
    const list = map.get(ofDay)
    if (!list) map.set(ofDay, [folder])
    else if (!list.includes(folder)) list.push(folder)
  }

  const mine = new Map<number, MinuteRow[]>()
  for (const r of sorted) {
    const root = rootOf(r)
    if (root !== NO_FOLDER) names.set(root, r.folderPath[0]!.name)
    const { day, ofDay } = locate(r.minute)
    if (r.estimated) day.estimated = true
    if (r.agent) { add(day, r, 'agent', 1); note(day.agents, ofDay, root) }
    if (r.user) { const list = mine.get(r.minute); if (list) list.push(r); else mine.set(r.minute, [r]) }
  }

  // your minutes: each marked one, plus the short pauses between two of them (credited to where you were)
  const marked = [...mine.keys()].sort((a, b) => a - b)
  marked.forEach((minute, i) => {
    const owners = mine.get(minute)!
    const next = marked[i + 1]
    const end = next !== undefined && next - minute - 1 <= idle ? next : minute + 1
    const folders = [...new Set(owners.map(rootOf))]
    for (let m = minute; m < end; m++) {
      const { day, ofDay } = locate(m)
      for (const folder of folders) {
        const inFolder = owners.filter((o) => rootOf(o) === folder)
        for (const o of inFolder) add(day, o, 'you', 1 / folders.length / inFolder.length)
        note(day.yours, ofDay, folder)
      }
    }
  })

  let slot = 0
  const folders: Folder[] = [...names].map(([id, name]) => ({ id, name, slot: slot < 6 ? slot++ : -1 }))
  folders.push({ id: NO_FOLDER, name: 'No folder', slot: -1 })
  return { days, folders }
}

/** Your minutes of a day up to a minute of the day (for "today until now against yesterday until the same hour"). */
export const yoursUntil = (day: DayStat | undefined, ofDay: number): number => (day ? [...day.yours.keys()].filter((m) => m <= ofDay).length : 0)

export interface Comparisons { today: number; yesterday: number; week: number; lastWeek: number; agentsToday: number }
export function compare(stats: Stats, now: Date): Comparisons {
  const cut = now.getHours() * 60 + now.getMinutes()
  const get = (d: Date) => stats.days.get(dayKey(d))
  const weekTo = (start: Date, upto: number) => {
    let n = 0
    for (let i = 0; i < upto; i++) n += get(addDays(start, i))?.you ?? 0
    return n + yoursUntil(get(addDays(start, upto)), cut)
  }
  const into = (now.getDay() + 6) % 7
  return {
    today: get(now)?.you ?? 0, yesterday: yoursUntil(get(addDays(now, -1)), cut),
    week: weekTo(weekStart(now), into), lastWeek: weekTo(addDays(weekStart(now), -7), into),
    agentsToday: get(now)?.agent ?? 0
  }
}

/** How strong a day was: 0 none, then under 1h, under 3h, under 5h, more. */
export const level = (you: number): 0 | 1 | 2 | 3 | 4 => (you <= 0 ? 0 : you < 60 ? 1 : you < 180 ? 2 : you < 300 ? 3 : 4)

/** Your minutes in each of the 24 hours, per folder. A minute shared by two folders is half for each, as in the totals. */
export function hourly(day: DayStat): Map<string, number[]> {
  const out = new Map<string, number[]>()
  for (const [minute, folders] of day.yours) {
    for (const folder of folders) {
      let hours = out.get(folder)
      if (!hours) out.set(folder, (hours = Array<number>(24).fill(0)))
      hours[Math.floor(minute / 60)]! += 1 / folders.length
    }
  }
  return out
}

export function duration(minutes: number): string {
  const m = Math.round(minutes)
  if (m < 60) return `${m}m`
  return m % 60 ? `${Math.floor(m / 60)}h ${pad(m % 60)}m` : `${m / 60}h`
}
