// Turns what the user types into a JMAP search filter.
// Supported: plain words (searches everything), from:, to:, cc:, subject:, body:,
// has:attachment, is:unread, and "quoted phrases". Example: from:budi has:attachment "monthly report"
export function parseSearch(q: string): Record<string, unknown> | null {
  const conditions: Record<string, unknown>[] = []
  const words: string[] = []
  const re = /(\w+):(?:"([^"]*)"|(\S+))|"([^"]*)"|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(q))) {
    const [, key, quotedVal, plainVal, quotedWord, word] = m
    if (key) {
      const k = key.toLowerCase()
      const val = quotedVal ?? plainVal ?? ''
      if (['from', 'to', 'cc', 'subject', 'body'].includes(k)) conditions.push({ [k]: val })
      else if (k === 'has' && val.toLowerCase().startsWith('attach')) conditions.push({ hasAttachment: true })
      else if (k === 'is' && val.toLowerCase() === 'unread') conditions.push({ notKeyword: '$seen' })
      else words.push(`${key}:${val}`) // unknown "x:y" is searched as normal text
    } else {
      const w = quotedWord ?? word
      if (w) words.push(w)
    }
  }
  if (words.length) conditions.push({ text: words.join(' ') })
  if (conditions.length === 0) return null
  return conditions.length === 1 ? conditions[0] : { operator: 'AND', conditions }
}
