import { describe, expect, it } from 'vitest'
import { crc32, deflateRawSync } from 'node:zlib'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findOffset, parseDocx, parseVtt } from '../src/main/meetings/importTranscript'
import { LocalDb } from '../src/main/db/sqliteStore'
import { MeetingService } from '../src/main/meetings/service'
import { PushSource } from '../src/main/meetings/sources'

const VTT = `WEBVTT

8d1/1-0
00:00:03.500 --> 00:00:07.000
<v Ana Souza>We should ship the new billing screen</v>

8d1/2-0
00:00:08.000 --> 00:00:12.000
<v Bruno Lima>The migration script still needs a review &amp; tests</v>

00:00:13.000 --> 00:00:16.000
<v Ana Souza>Let us decide the release date on Friday</v>
`

/** the smallest zip that holds one file */
function zip(name: string, text: string): Buffer {
  const data = Buffer.from(text); const packed = deflateRawSync(data); const n = Buffer.from(name)
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26)
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28)
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + packed.length, 16)
  return Buffer.concat([local, n, packed, central, n, end])
}

describe('transcripts made elsewhere', () => {
  it('reads names and times from a .vtt', () => {
    const lines = parseVtt(VTT)
    expect(lines).toHaveLength(3)
    expect(lines[1]).toEqual({ name: 'Bruno Lima', startMs: 8000, endMs: 12_000, text: 'The migration script still needs a review & tests' })
  })
  it('reads the turns of a Word export', () => {
    const p = (...parts: string[]) => `<w:p><w:r>${parts.join('<w:br/>')}</w:r></w:p>`
    const t = (s: string) => `<w:t xml:space="preserve">${s}</w:t>`
    const xml = `<w:document>${p(t('Weekly sync'))}${p(t('Ana Souza   0:03'), t('We should ship it'))}${p(t('Bruno Lima 1:02:05'))}${p(t('Not yet'))}</w:document>`
    expect(parseDocx(zip('word/document.xml', xml))).toEqual([
      { name: 'Ana Souza', startMs: 3000, endMs: 3_725_000, text: 'We should ship it' },
      { name: 'Bruno Lima', startMs: 3_725_000, endMs: 3_730_000, text: 'Not yet' }
    ])
  })
  it('finds how far their clock is from ours, and says nothing when it cannot', () => {
    const theirs = parseVtt(VTT)
    const heard = [{ startMs: 23_600, text: 'we should ship the new billing screen' }, { startMs: 28_200, text: 'the migration script still needs review' }, { startMs: 33_100, text: 'let us decide the release date on friday' }]
    expect(Math.abs(findOffset(heard, theirs)! - 20_100)).toBeLessThan(500)
    expect(findOffset([{ startMs: 1000, text: 'something nobody said in that meeting at all' }], theirs)).toBeNull()
  })
  it('keeps names, and moving the lines again starts from their own times', () => {
    const dir = mkdtempSync(join(tmpdir(), 'imp-'))
    const service = new MeetingService({ db: new LocalDb(':memory:'), defaultDir: dir, changed: () => {}, status: () => {}, sources: () => new PushSource() })
    const m = service.importLines(null, 'Weekly', parseVtt(VTT))
    expect(m).toMatchObject({ mode: 'none', transcript: 'done', durationMs: 16_000 })
    expect(service.detail(m.id).speakers).toEqual({ '1': 'Ana Souza', '2': 'Bruno Lima' })
    expect(service.detail(m.id).imported).toBe(true)
    const times = () => service.store.segments(m.id).map((s) => s.startMs)
    service.shift(m.id, -10_000)
    expect(times()).toEqual([0, 0, 3000])
    service.shift(m.id, 5000)
    expect(times()).toEqual([8500, 13_000, 18_000])
    service.alignAt({ segmentId: service.store.segments(m.id)[1]!.id, atMs: 40_000, onlyAfter: true })
    expect(times()).toEqual([8500, 40_000, 45_000])
    rmSync(dir, { recursive: true, force: true })
  })
})
