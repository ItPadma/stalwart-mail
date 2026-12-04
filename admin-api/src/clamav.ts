import { connect } from 'node:net'
import { cfg } from './config.js'

// Talks to the ClamAV container (clamd, TCP 3310) with the INSTREAM command.
// ClamAV understands whole emails: it unpacks every attachment (and zip inside zip) and scans each.
export type ScanResult =
  | { status: 'clean' }
  | { status: 'virus'; name: string } // a real virus: delete-only
  | { status: 'encrypted'; name: string } // password-protected file: can't be checked
  | { status: 'unscannable'; name: string } // too big / too deep / scanner error

const CHUNK = 64 * 1024

export function scan(data: Buffer | string, timeoutMs = 300_000): Promise<ScanResult> {
  const buf = typeof data === 'string' ? Buffer.from(data, 'binary') : data
  return new Promise((resolve) => {
    const socket = connect({ host: cfg.clamavHost, port: cfg.clamavPort })
    let reply = ''
    let done = false
    const finish = (r: ScanResult) => {
      if (done) return
      done = true
      socket.destroy()
      resolve(r)
    }
    socket.setTimeout(timeoutMs, () => finish({ status: 'unscannable', name: 'Scanner timeout' }))
    socket.on('error', (e) => finish({ status: 'unscannable', name: `Scanner unreachable: ${e.message}` }))
    socket.on('data', (d) => (reply += d.toString('utf8')))
    socket.on('end', () => {
      const text = reply.replace(/\0/g, '').trim() // e.g. "stream: OK" or "stream: Eicar-Signature FOUND"
      if (/:\s*OK$/.test(text)) return finish({ status: 'clean' })
      const found = text.match(/:\s*(.+)\s+FOUND$/)
      if (found) {
        const name = found[1]
        if (name.startsWith('Heuristics.Encrypted')) return finish({ status: 'encrypted', name })
        if (name.startsWith('Heuristics.Limits.Exceeded')) return finish({ status: 'unscannable', name })
        return finish({ status: 'virus', name })
      }
      finish({ status: 'unscannable', name: text || 'No answer from scanner' })
    })
    socket.on('connect', () => {
      socket.write('zINSTREAM\0')
      for (let i = 0; i < buf.length; i += CHUNK) {
        const part = buf.subarray(i, i + CHUNK)
        const len = Buffer.alloc(4)
        len.writeUInt32BE(part.length)
        socket.write(len)
        socket.write(part)
      }
      socket.write(Buffer.alloc(4)) // length 0 = end of data
    })
  })
}
