import { describe, expect, it } from 'vitest'
import type { MinuteRow } from '../src/shared/minutes'
import { compare, computeStats, dayKey, duration, hourly, level } from '../src/shared/stats'

const base = new Date(2026, 11, 2, 10, 0) // a Wednesday, local time
const at = (min: number, days = 0) => Math.floor(new Date(2026, 11, 2 + days, 10, min).getTime() / 60_000)
const row = (minute: number, sessionId: string, folder: string | null, p: Partial<MinuteRow> = {}): MinuteRow => ({
  minute, sessionId, user: true, agent: false, estimated: false, title: sessionId, agentType: 'claude', folderId: folder,
  folderPath: folder ? [{ id: folder, name: folder.toUpperCase() }] : [], ...p
})
const today = (rows: MinuteRow[]) => computeStats(rows).days.get(dayKey(base))!

describe('stats', () => {
  it('joins pauses of up to five minutes, not longer ones', () => {
    expect(today([row(at(0), 's', 'a'), row(at(6), 's', 'a')]).you).toBe(7) // five idle minutes
    expect(today([row(at(0), 's', 'a'), row(at(7), 's', 'a')]).you).toBe(2)
  })

  it('never counts you twice, splits a shared minute between folders, and adds agents up', () => {
    const d = today([row(at(0), 's1', 'a', { agent: true }), row(at(0), 's2', 'a', { agent: true }), row(at(0), 's3', 'b', { agent: true })])
    expect(d.you).toBeCloseTo(1)
    expect(d.agent).toBe(3)
    expect(d.folders.get('a')!.you).toBeCloseTo(0.5)
    expect(d.sessions.get('s1')!.you).toBeCloseTo(0.25)
  })

  it('an agent working alone is not your time', () => {
    const d = today([row(at(0), 's', 'a', { user: false, agent: true })])
    expect([d.you, d.agent]).toEqual([0, 1])
  })

  it('compares with the same hour of yesterday and of last week', () => {
    const stats = computeStats([
      row(at(0), 's', 'a'),
      row(at(-30, -1), 's', 'a'), row(at(120, -1), 's', 'a'), // yesterday: one before now's hour, one after
      row(at(0, -7), 's', 'a'), row(at(0, -6), 's', 'a') // last week: same weekday counts, the day after does not
    ])
    const c = compare(stats, new Date(2026, 11, 2, 10, 30))
    expect(c).toMatchObject({ today: 1, yesterday: 1, week: 3, lastWeek: 1 })
  })

  it('gives folders a fixed colour by first appearance and groups the rest', () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((f, i) => row(at(i * 20), f, f))
    expect(computeStats(rows).folders.map((f) => f.slot)).toEqual([0, 1, 2, 3, 4, 5, -1, -1])
  })

  it('small helpers', () => {
    const hours = hourly(today([row(at(0), 's1', 'a'), row(at(0), 's2', 'b')]))
    expect([hours.get('a')![10], hours.get('b')![10], hours.get('a')![11]]).toEqual([0.5, 0.5, 0])
    expect([0, 30, 60, 200, 400].map(level)).toEqual([0, 1, 2, 3, 4])
    expect([duration(5), duration(60), duration(125)]).toEqual(['5m', '1h', '2h 05m'])
  })
})
