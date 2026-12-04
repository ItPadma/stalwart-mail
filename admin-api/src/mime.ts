// Small helpers to read an email (no extra npm package needed).
// Only what quarantine needs: attachment names, subject/from, and a plain-text preview.

// "=?UTF-8?B?SW52b2ljZQ==?=" -> "Invoice"
export function decodeWords(s: string): string {
  return s
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_m, charset: string, enc: string, text: string) => {
      try {
        const bytes =
          enc.toUpperCase() === 'B'
            ? Buffer.from(text, 'base64')
            : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), 'binary')
        return new TextDecoder(charset.toLowerCase()).decode(bytes)
      } catch {
        return text
      }
    })
}

type Part = { headers: string; body: string }

function split(raw: string): Part {
  const i = raw.search(/\r?\n\r?\n/)
  if (i < 0) return { headers: raw, body: '' }
  const sep = raw.slice(i).match(/^\r?\n\r?\n/)![0]
  return { headers: raw.slice(0, i), body: raw.slice(i + sep.length) }
}

function header(headers: string, name: string): string {
  const unfolded = headers.replace(/\r?\n[ \t]+/g, ' ')
  const m = unfolded.match(new RegExp(`^${name}:\\s*(.*)$`, 'im'))
  return m ? m[1].trim() : ''
}

function param(value: string, name: string): string | null {
  // RFC 2231: name*=utf-8''In%20voice.pdf   (also split parts name*0*=...)
  const star = [...value.matchAll(new RegExp(`${name}\\*(?:\\d+)?\\*?=\\s*"?([^";]+)"?`, 'gi'))].map((m) => m[1]).join('')
  if (star) {
    const m = star.match(/^([^']*)'[^']*'(.*)$/)
    try {
      return decodeURIComponent(m ? m[2] : star)
    } catch {
      return m ? m[2] : star
    }
  }
  const plain = value.match(new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*("([^"]*)"|[^;\\s]+)`, 'i'))
  return plain ? decodeWords(plain[2] ?? plain[1]) : null
}

// Walks all MIME parts (depth-limited)
function* parts(raw: string, depth = 0): Generator<Part> {
  const p = split(raw)
  yield p
  if (depth > 10) return
  const type = header(p.headers, 'Content-Type')
  const boundary = /multipart\//i.test(type) ? param(type, 'boundary') : null
  if (!boundary) return
  for (const chunk of p.body.split(`--${boundary}`).slice(1)) {
    if (chunk.startsWith('--')) break
    yield* parts(chunk.replace(/^\r?\n/, ''), depth + 1)
  }
}

export function attachmentNames(raw: string): string[] {
  const names = new Set<string>()
  for (const p of parts(raw)) {
    const n = param(header(p.headers, 'Content-Disposition'), 'filename') ?? param(header(p.headers, 'Content-Type'), 'name')
    if (n) names.add(n.trim())
  }
  return [...names]
}

export const extensionOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase().trim() : '')

export function summary(raw: string) {
  const { headers } = split(raw)
  return {
    from: decodeWords(header(headers, 'From')),
    subject: decodeWords(header(headers, 'Subject')) || '(no subject)',
    messageId: header(headers, 'Message-ID'),
  }
}

function decodeBody(p: Part): string {
  const enc = header(p.headers, 'Content-Transfer-Encoding').toLowerCase()
  const charset = (param(header(p.headers, 'Content-Type'), 'charset') ?? 'utf-8').toLowerCase()
  let bytes: Buffer
  if (enc === 'base64') bytes = Buffer.from(p.body.replace(/\s+/g, ''), 'base64')
  else if (enc === 'quoted-printable')
    bytes = Buffer.from(p.body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), 'binary')
  else return p.body // not encoded: already text
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return bytes.toString('utf8')
  }
}

// Plain-text preview for admins: the text part, or the HTML part with all tags removed. Never runs anything.
export function textPreview(raw: string, max = 20_000): string {
  let html: string | null = null
  for (const p of parts(raw)) {
    const type = header(p.headers, 'Content-Type').toLowerCase() || 'text/plain'
    const disp = header(p.headers, 'Content-Disposition').toLowerCase()
    if (disp.startsWith('attachment')) continue
    if (type.startsWith('text/plain')) return decodeBody(p).slice(0, max)
    if (type.startsWith('text/html') && html === null) html = decodeBody(p)
  }
  if (html === null) return '(no text in this email)'
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n')
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '$2 [link: $1]')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max)
}
