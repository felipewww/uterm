import { inflateRawSync } from 'node:zlib'
import { fold } from '@shared/meetings'

/**
 * A transcript made elsewhere (Microsoft Teams: .vtt or .docx), and finding where it falls in our recording. The other tool's clock
 * started at another moment, so its times differ from ours by a constant (unless one of the two was paused).
 */
export interface ImportedLine { name: string; startMs: number; endMs: number; text: string }

const MAX_LINES = 20_000
const TIME = /(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?/
const toMs = (t: string): number => {
  const m = TIME.exec(t)!
  return (Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 + Number((m[4] ?? '').padEnd(3, '0'))
}
const entities = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')

export function parseVtt(source: string): ImportedLine[] {
  const out: ImportedLine[] = []
  for (const block of source.replace(/^﻿/, '').replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n')
    const at = lines.findIndex((l) => l.includes('-->'))
    if (at < 0) continue
    const [from, to] = lines[at]!.split('-->') as [string, string]
    if (!TIME.test(from) || !TIME.test(to)) continue
    const body = lines.slice(at + 1).join(' ')
    const voice = /<v(?:\.[^ >]*)?\s+([^>]+)>/.exec(body)
    const text = entities(body.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
    if (text) out.push({ name: voice ? entities(voice[1]!).trim() : '', startMs: toMs(from), endMs: toMs(to), text })
  }
  return out
}

/** One entry of a zip file (a .docx is one), found through the central directory. */
function unzip(zip: Buffer, name: string): Buffer | null {
  let end = zip.length - 22
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) return null
  let at = zip.readUInt32LE(end + 16)
  for (let i = zip.readUInt16LE(end + 10); i > 0; i--) {
    const method = zip.readUInt16LE(at + 10)
    const size = zip.readUInt32LE(at + 20)
    const nameLength = zip.readUInt16LE(at + 28)
    if (zip.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const local = zip.readUInt32LE(at + 42)
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const data = zip.subarray(start, start + size)
      return method === 0 ? data : inflateRawSync(data, { maxOutputLength: 50_000_000 })
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return null
}

/** Teams' Word export: for each turn, "Name   0:03" and then what was said (in one paragraph with line breaks, or the next ones). */
export function parseDocx(file: Buffer): ImportedLine[] {
  const xml = unzip(file, 'word/document.xml')?.toString('utf8')
  if (!xml) throw new Error('That is not a Word document.')
  const rows = xml.split('</w:p>').flatMap((p) => {
    const text = [...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(br|tab|cr)\b[^>]*\/>/g)].map((m) => (m[2] ? (m[2] === 'tab' ? '  ' : '\n') : m[1])).join('')
    return entities(text).split('\n')
  }).map((r) => r.trim()).filter(Boolean)
  const header = /^(.{1,80}?)\s{1,}((?:\d+:)?\d{1,2}:\d{2})$/
  const range = /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d+)\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d+)$/
  const out: ImportedLine[] = []
  let current: ImportedLine | null = null
  const close = (): void => { if (current?.text) out.push(current); current = null }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    const h = header.exec(row)
    const r = range.exec(row)
    if (r) { close(); current = { name: rows[i + 1] ?? '', startMs: toMs(r[1]!), endMs: toMs(r[2]!), text: '' }; i++; continue }
    if (h && !/(started|stopped) transcription/i.test(row)) { close(); current = { name: h[1]!.trim(), startMs: toMs(h[2]!), endMs: 0, text: '' }; continue }
    if (current && !/(started|stopped) transcription/i.test(row)) current.text = `${current.text} ${row}`.trim()
  }
  close()
  // without an end, a turn lasts until the next one
  out.forEach((l, i) => { if (!l.endMs) l.endMs = Math.max(l.startMs, out[i + 1]?.startMs ?? l.startMs + 5000) })
  return out
}

export function parseTranscript(name: string, file: Buffer): ImportedLine[] {
  const lines = /\.docx$/i.test(name) ? parseDocx(file) : parseVtt(file.toString('utf8'))
  if (!lines.length) throw new Error('No lines with times were found in that file.')
  return lines.slice(0, MAX_LINES).map((l) => ({ ...l, name: l.name.slice(0, 80), text: l.text.slice(0, 5000) }))
}

const words = (t: string): string[] => fold(t).split(/[^a-z0-9]+/).filter((w) => w.length > 2)
const NEAR = 4000

/**
 * How much later our recording says the same things (ours = theirs + offset), from what speech recognition heard.
 * Null when too few sentences agree on one value.
 */
export function findOffset(heard: Array<{ startMs: number; text: string }>, theirs: ImportedLine[], needed = 3): number | null {
  const lines = theirs.map((l) => ({ ...l, words: words(l.text) }))
  const votes: number[] = []
  for (const h of heard) {
    const mine = words(h.text)
    if (mine.length < 4) continue
    for (const l of lines) {
      const have = new Set(l.words)
      if (mine.filter((w) => have.has(w)).length / mine.length < 0.7) continue
      // where in their line our sentence begins
      const at = Math.max(0, l.words.indexOf(mine.find((w) => have.has(w))!))
      votes.push(h.startMs - (l.startMs + (l.endMs - l.startMs) * (at / Math.max(1, l.words.length))))
    }
  }
  let best: number[] = []
  for (const v of votes) {
    const group = votes.filter((x) => Math.abs(x - v) <= NEAR)
    if (group.length > best.length) best = group
  }
  if (best.length < needed) return null
  best.sort((a, b) => a - b)
  return Math.round(best[Math.floor(best.length / 2)]!)
}
