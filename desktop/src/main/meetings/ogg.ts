import { closeSync, openSync, readSync, writeSync, fstatSync } from 'node:fs'

/**
 * Just enough of Ogg Opus (RFC 7845) to write a mono track page by page, so that whatever reached the disk stays playable if the app
 * dies, and to read it back packet by packet for transcription.
 */
const CRC = (() => {
  const t = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let r = i << 24
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1
    t[i] = r >>> 0
  }
  return t
})()
function crc(b: Buffer): number {
  let c = 0
  for (let i = 0; i < b.length; i++) c = ((c << 8) ^ CRC[((c >>> 24) ^ b[i]!) & 0xff]!) >>> 0
  return c
}

export const PRE_SKIP = 312

export class OggOpusWriter {
  private fd: number
  private seq = 0
  private granule = PRE_SKIP
  private pending: Buffer[] = []
  private readonly serial = (Math.random() * 0xffffffff) >>> 0

  constructor(path: string, inputRate: number) {
    this.fd = openSync(path, 'w', 0o600)
    const head = Buffer.alloc(19)
    head.write('OpusHead', 0); head[8] = 1; head[9] = 1
    head.writeUInt16LE(PRE_SKIP, 10); head.writeUInt32LE(inputRate, 12)
    this.page([head], 0, 0x02)
    const vendor = Buffer.from('uTerm')
    const tags = Buffer.alloc(8 + 4 + vendor.length + 4)
    tags.write('OpusTags', 0); tags.writeUInt32LE(vendor.length, 8); vendor.copy(tags, 12)
    this.page([tags], 0, 0)
  }

  /** `samples48` is the packet's length at 48 kHz (960 for 20 ms), which is how Ogg Opus counts time. A page goes out every second. */
  write(packet: Uint8Array, samples48: number): void {
    this.pending.push(Buffer.from(packet))
    this.granule += samples48
    if (this.pending.length >= 50) this.flush()
  }

  flush(last = false): void {
    if (!this.pending.length && !last) return
    this.page(this.pending, this.granule, last ? 0x04 : 0)
    this.pending = []
  }

  close(): void {
    if (this.fd < 0) return
    this.flush(true)
    closeSync(this.fd)
    this.fd = -1
  }

  private page(packets: Buffer[], granule: number, flags: number): void {
    const lacing: number[] = []
    for (const p of packets) { for (let n = p.length; ; n -= 255) { lacing.push(Math.min(n, 255)); if (n < 255) break } }
    const head = Buffer.alloc(27 + lacing.length)
    head.write('OggS', 0)
    head[5] = flags
    head.writeBigUInt64LE(BigInt(granule), 6)
    head.writeUInt32LE(this.serial, 14)
    head.writeUInt32LE(this.seq++, 18)
    head[26] = lacing.length
    lacing.forEach((v, i) => { head[27 + i] = v })
    const page = Buffer.concat([head, ...packets])
    page.writeUInt32LE(crc(page), 22)
    writeSync(this.fd, page)
  }
}

/** The audio packets of a file written above, reading it in small pieces. A page cut short by a crash ends the list. */
export function* oggPackets(path: string): Generator<Buffer> {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    let at = 0
    let index = 0
    let carry: Buffer[] = []
    const head = Buffer.alloc(27)
    while (at + 27 <= size) {
      readSync(fd, head, 0, 27, at)
      if (head.toString('latin1', 0, 4) !== 'OggS') return
      const n = head[26]!
      if (at + 27 + n > size) return
      const lacing = Buffer.alloc(n)
      readSync(fd, lacing, 0, n, at + 27)
      const bytes = lacing.reduce((a, v) => a + v, 0)
      if (at + 27 + n + bytes > size) return
      const body = Buffer.alloc(bytes)
      readSync(fd, body, 0, bytes, at + 27 + n)
      at += 27 + n + bytes
      let from = 0
      let len = 0
      for (const v of lacing) {
        len += v
        if (v === 255) continue
        const packet = Buffer.concat([...carry, body.subarray(from, from + len)])
        carry = []; from += len; len = 0
        if (index++ >= 2) yield packet // the first two are the headers
      }
      if (len) carry.push(Buffer.from(body.subarray(from, from + len)))
    }
  } finally { closeSync(fd) }
}

/** The length of a track as far as it reached the disk. */
export function oggDurationMs(path: string): number {
  let packets = 0
  for (const _ of oggPackets(path)) packets++
  return packets * 20
}
