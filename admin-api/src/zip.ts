import { crc32 } from 'node:zlib'
import type { Writable } from 'node:stream'

// Minimal streaming ZIP writer (stored, no compression; ZIP64 so archives over 4 GB work).
// Emails are written one by one straight to the response, so memory stays small.
// No extra npm package needed; crc32 comes with Node 22.
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b }
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b }
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }
const MAX32 = 0xffffffff
const FLAGS = 0x0808 // bit 3: sizes after the data, bit 11: UTF-8 file names

function dosTime(d: Date) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2)
  const date = ((Math.max(d.getFullYear(), 1980) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  return { time, date }
}

type Entry = { name: Buffer; crc: number; size: number; offset: number; time: number; date: number }

export class ZipWriter {
  private entries: Entry[] = []
  private offset = 0
  private out: Writable
  constructor(out: Writable) {
    this.out = out
  }

  private async write(buf: Buffer) {
    this.offset += buf.length
    if (!this.out.write(buf)) await new Promise<void>((resolve, reject) => {
      const done = () => { this.out.off('error', fail); resolve() }
      const fail = (e: Error) => { this.out.off('drain', done); reject(e) }
      this.out.once('drain', done).once('error', fail)
    })
  }

  // Add one file; data comes as a stream of chunks (e.g. a fetch body)
  async add(fileName: string, data: AsyncIterable<Uint8Array>, modified = new Date()) {
    const name = Buffer.from(fileName, 'utf8')
    const { time, date } = dosTime(modified)
    const offset = this.offset
    await this.write(Buffer.concat([
      u32(0x04034b50), u16(45), u16(FLAGS), u16(0), u16(time), u16(date),
      u32(0), u32(MAX32), u32(MAX32), u16(name.length), u16(20), name,
      u16(0x0001), u16(16), u64(0), u64(0),
    ]))
    let crc = 0
    let size = 0
    for await (const chunk of data) {
      const buf = Buffer.from(chunk)
      crc = crc32(buf, crc)
      size += buf.length
      await this.write(buf)
    }
    await this.write(Buffer.concat([u32(0x08074b50), u32(crc), u64(size), u64(size)]))
    this.entries.push({ name, crc, size, offset, time, date })
  }

  // Write the table of contents at the end
  async finish() {
    const start = this.offset
    for (const e of this.entries) {
      await this.write(Buffer.concat([
        u32(0x02014b50), u16(45), u16(45), u16(FLAGS), u16(0), u16(e.time), u16(e.date),
        u32(e.crc), u32(MAX32), u32(MAX32), u16(e.name.length), u16(28), u16(0), u16(0), u16(0), u32(0), u32(MAX32), e.name,
        u16(0x0001), u16(24), u64(e.size), u64(e.size), u64(e.offset),
      ]))
    }
    const cdSize = this.offset - start
    const zip64End = this.offset
    const n = this.entries.length
    await this.write(Buffer.concat([
      u32(0x06064b50), u64(44), u16(45), u16(45), u32(0), u32(0), u64(n), u64(n), u64(cdSize), u64(start),
      u32(0x07064b50), u32(0), u64(zip64End), u32(1),
      u32(0x06054b50), u16(0), u16(0), u16(Math.min(n, 0xffff)), u16(Math.min(n, 0xffff)),
      u32(Math.min(cdSize, MAX32)), u32(Math.min(start, MAX32)), u16(0),
    ]))
  }
}
