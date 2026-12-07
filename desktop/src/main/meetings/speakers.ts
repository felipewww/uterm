/**
 * Who speaks when, within one recording: turns of speech are found, each gets a voice print, and alike prints are grouped.
 * Prints only live while this runs: nothing that identifies a voice is stored or compared between meetings.
 */
export const SEGMENTATION_REPO = 'onnx-community/pyannote-segmentation-3.0'
export const VOICE_REPO = 'onnx-community/wespeaker-voxceleb-resnet34-LM'

export interface Turn { startMs: number; endMs: number; speaker: number }
export interface Print { startMs: number; endMs: number; v: number[] }

const ALIKE = 0.4
/** shorter turns give unreliable prints: they join a group afterwards instead of forming one */
const SOLID_MS = 1500
/** a "voice" heard for less than this in total is almost always noise */
const HEARD_MS = 5000
const MAX_SOLID = 1500

const dot = (a: number[], b: number[]): number => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s }

/** Average-linkage grouping of the prints (unit vectors). Speakers are numbered by who is heard first. */
export function groupVoices(prints: Print[]): Turn[] {
  const length = (p: Print): number => p.endMs - p.startMs
  const solid = prints.filter((p) => length(p) >= SOLID_MS).sort((a, b) => length(b) - length(a)).slice(0, MAX_SOLID)
  const groups: Array<Print[] | null> = solid.map((p) => [p])
  const sim = solid.map((a) => Float64Array.from(solid, (b) => dot(a.v, b.v)))
  for (;;) {
    let best = ALIKE, x = -1, y = -1
    for (let i = 0; i < groups.length; i++) {
      if (!groups[i]) continue
      for (let j = i + 1; j < groups.length; j++) if (groups[j] && sim[i]![j]! >= best) { best = sim[i]![j]!; x = i; y = j }
    }
    if (x < 0) break
    const a = groups[x]!.length, b = groups[y]!.length
    for (let k = 0; k < groups.length; k++) {
      const s = (sim[x]![k]! * a + sim[y]![k]! * b) / (a + b)
      sim[x]![k] = s; sim[k]![x] = s
    }
    groups[x] = groups[x]!.concat(groups[y]!)
    groups[y] = null
  }
  const voices = groups.filter((g): g is Print[] => !!g && g.reduce((s, p) => s + length(p), 0) >= HEARD_MS)
    .sort((a, b) => Math.min(...a.map((p) => p.startMs)) - Math.min(...b.map((p) => p.startMs)))
  if (!voices.length) return []
  return prints.map((p) => {
    let best = -Infinity, speaker = 1
    voices.forEach((g, i) => { const s = g.reduce((sum, q) => sum + dot(p.v, q.v), 0) / g.length; if (s > best) { best = s; speaker = i + 1 } })
    return { startMs: p.startMs, endMs: p.endMs, speaker }
  })
}

/** The speaker heard the most during a stretch of the transcript, or null. */
export function speakerOf(turns: Turn[], startMs: number, endMs: number): number | null {
  const heard = new Map<number, number>()
  for (const t of turns) {
    const both = Math.min(endMs, t.endMs) - Math.max(startMs, t.startMs)
    if (both > 0) heard.set(t.speaker, (heard.get(t.speaker) ?? 0) + both)
  }
  return [...heard].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
}
