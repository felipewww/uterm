import { describe, expect, it } from 'vitest'
import { groupVoices, speakerOf } from '../src/main/meetings/speakers'
import { speakerLabel } from '../src/shared/meetings'

const print = (startMs: number, endMs: number, v: number[]) => ({ startMs, endMs, v })
const A = [1, 0, 0]; const B = [0, 1, 0]; const nearA = [0.98, 0.2, 0]

describe('who speaks', () => {
  it('groups alike voices, numbers them by who is heard first, and lets short turns join', () => {
    const turns = groupVoices([print(0, 4000, B), print(4000, 8000, A), print(8000, 12000, nearA), print(12000, 15000, B), print(15000, 15600, nearA)])
    expect(turns.map((t) => t.speaker)).toEqual([1, 2, 2, 1, 2])
  })
  it('does not make a speaker of a few seconds of noise', () => {
    expect(groupVoices([print(0, 8000, A), print(8000, 10000, [0, 0, 1])]).map((t) => t.speaker)).toEqual([1, 1])
    expect(groupVoices([print(0, 2000, A)])).toEqual([])
  })
  it('gives a line the voice heard the most in it, and shows the chosen name', () => {
    const turns = [{ startMs: 0, endMs: 1000, speaker: 1 }, { startMs: 1000, endMs: 5000, speaker: 2 }]
    expect(speakerOf(turns, 0, 4000)).toBe(2)
    expect(speakerOf(turns, 9000, 9500)).toBeNull()
    expect(speakerLabel({ track: 'system', speaker: 2 }, { 2: 'Ana' })).toBe('Ana')
    expect(speakerLabel({ track: 'system', speaker: 1 })).toBe('Speaker 1')
    expect(speakerLabel({ track: 'mic', speaker: null })).toBe('You')
  })
})
