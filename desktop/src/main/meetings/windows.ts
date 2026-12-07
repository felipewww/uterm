/** How a long track is cut for Whisper: pieces of up to 30 s, split at the quietest moment near the end, silent ones skipped. */
export const STT_RATE = 16000
const MAX = 30 * STT_RATE
const MIN = 20 * STT_RATE
const BLOCK = STT_RATE / 10

export function cutPoint(buf: Float32Array): number {
  let best = MAX
  let quietest = Infinity
  for (let at = MIN; at + BLOCK <= MAX; at += BLOCK) {
    let sum = 0
    for (let i = at; i < at + BLOCK; i++) sum += buf[i]! * buf[i]!
    if (sum < quietest) { quietest = sum; best = at + BLOCK / 2 }
  }
  return best
}

/** True when there is nothing that could be speech (Whisper invents sentences out of silence). */
export function isSilent(buf: Float32Array): boolean {
  for (let at = 0; at + BLOCK <= buf.length; at += BLOCK) {
    let sum = 0
    for (let i = at; i < at + BLOCK; i++) sum += buf[i]! * buf[i]!
    if (Math.sqrt(sum / BLOCK) > 0.006) return false
  }
  return true
}

export function* windows(chunks: Iterable<Float32Array>): Generator<{ startMs: number; audio: Float32Array }> {
  const buf = new Float32Array(MAX * 2)
  let fill = 0
  let taken = 0
  const take = (n: number) => {
    const out = { startMs: Math.round((taken / STT_RATE) * 1000), audio: buf.slice(0, n) }
    buf.copyWithin(0, n, fill)
    fill -= n
    taken += n
    return out
  }
  for (const c of chunks) {
    buf.set(c, fill)
    fill += c.length
    while (fill >= MAX) yield take(cutPoint(buf))
  }
  if (fill > STT_RATE / 2) yield take(fill)
}
