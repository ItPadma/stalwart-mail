import { useState } from 'react'
import { getIdentityId, jmap, mailAccountId, uploadBlob, type Session } from './jmap'

// Limits (later these come from the super-admin Limits page)
const MAX_FILES = 10
const MAX_FILE_MB = 35
const OWN_DOMAIN = 'company.test'
const EXTERNAL_WARN_MB = 20
const MB = 1024 * 1024

export type ExistingFile = { blobId: string; name: string | null; size: number; type: string }
export type ComposeInitial = {
  mode?: 'new' | 'reply' | 'forward'
  to?: string
  cc?: string
  subject?: string
  body?: string
  inReplyTo?: string[]
  references?: string[]
  existing?: ExistingFile[] // attachments kept from the original (forward)
  originalId?: string // the email we reply to / forward, to mark it answered/forwarded
}

type Props = {
  initial: ComposeInitial
  session: Session
  getToken: () => string
  draftsId: string
  sentId: string
  fromEmail: string
  fromName: string
  onClose: () => void
  onSent: () => void
}

const splitAddresses = (text: string) => text.split(/[,;]/).map((s) => s.trim()).filter(Boolean)
const isValid = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)
const mb = (bytes: number) => (bytes / MB).toFixed(1)

export default function Compose(p: Props) {
  const init = p.initial
  const [to, setTo] = useState(init.to ?? '')
  const [cc, setCc] = useState(init.cc ?? '')
  const [subject, setSubject] = useState(init.subject ?? '')
  const [body, setBody] = useState(init.body ?? '')
  const [files, setFiles] = useState<File[]>([])
  const [existing, setExisting] = useState<ExistingFile[]>(init.existing ?? [])
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  // Per-file limit: our 35 MB, or the server's upload limit if that is smaller
  const serverMax = p.session.capabilities['urn:ietf:params:jmap:core']?.maxSizeUpload ?? Infinity
  const maxFile = Math.min(MAX_FILE_MB * MB, serverMax)
  const total = files.reduce((sum, f) => sum + f.size, 0) + existing.reduce((sum, f) => sum + f.size, 0)
  const count = files.length + existing.length

  function addFiles(list: FileList | null) {
    if (!list) return
    const next = [...files]
    const tooMany: string[] = []
    const tooBig: string[] = []
    for (const f of Array.from(list)) {
      if (f.size > maxFile) tooBig.push(`${f.name} (${mb(f.size)} MB)`)
      else if (next.length + existing.length >= MAX_FILES) tooMany.push(f.name)
      else next.push(f)
    }
    const msgs: string[] = []
    if (tooMany.length) msgs.push(`${tooMany.length} file(s) not attached, max ${MAX_FILES} files per email: ${tooMany.join(', ')}`)
    if (tooBig.length) msgs.push(`${tooBig.length} file(s) not attached, over ${Math.floor(maxFile / MB)} MB: ${tooBig.join(', ')}`)
    setError(msgs.join('. '))
    setFiles(next)
  }

  async function send() {
    setError('')
    const toList = splitAddresses(to)
    const ccList = splitAddresses(cc)
    const all = [...toList, ...ccList]
    if (toList.length === 0) return setError('Add at least one recipient.')
    const bad = all.filter((a) => !isValid(a))
    if (bad.length) return setError(`Invalid address: ${bad.join(', ')}`)

    const external = all.filter((a) => !a.toLowerCase().endsWith('@' + OWN_DOMAIN))
    if (
      external.length > 0 &&
      total > EXTERNAL_WARN_MB * MB &&
      !window.confirm(
        `Attachments total ${mb(total)} MB. Outside recipients (${external.join(', ')}) may refuse emails over about ${EXTERNAL_WARN_MB} MB. Send anyway?`,
      )
    )
      return

    setBusy(true)
    try {
      const acc = mailAccountId(p.session)

      // 1. Upload files one by one
      const attachments: Record<string, string>[] = existing.map((f) => ({
        blobId: f.blobId,
        type: f.type || 'application/octet-stream',
        name: f.name || 'attachment',
        disposition: 'attachment',
      }))
      for (let i = 0; i < files.length; i++) {
        setStatus(`Uploading ${i + 1}/${files.length}: ${files[i].name} (${mb(files[i].size)} MB)…`)
        const blob = await uploadBlob(p.getToken(), p.session, files[i])
        attachments.push({ blobId: blob.blobId, type: files[i].type || 'application/octet-stream', name: files[i].name, disposition: 'attachment' })
      }

      // 2. Create the email in Drafts, then send it and move it to Sent
      setStatus('Sending…')
      const identityId = await getIdentityId(p.getToken(), p.session, p.fromEmail, p.fromName)
      const res = await jmap(p.getToken(), p.session, [
        [
          'Email/set',
          {
            accountId: acc,
            create: {
              draft: {
                mailboxIds: { [p.draftsId]: true },
                keywords: { $draft: true, $seen: true },
                from: [{ name: p.fromName, email: p.fromEmail }],
                to: toList.map((email) => ({ email })),
                ...(ccList.length ? { cc: ccList.map((email) => ({ email })) } : {}),
                subject,
                ...(init.inReplyTo?.length ? { inReplyTo: init.inReplyTo } : {}),
                ...(init.references?.length ? { references: init.references } : {}),
                bodyValues: { body: { value: body } },
                textBody: [{ partId: 'body', type: 'text/plain' }],
                attachments,
              },
            },
          },
          'c',
        ],
        [
          'EmailSubmission/set',
          {
            accountId: acc,
            create: { send: { emailId: '#draft', identityId } },
            onSuccessUpdateEmail: {
              '#send': { [`mailboxIds/${p.draftsId}`]: null, [`mailboxIds/${p.sentId}`]: true, 'keywords/$draft': null },
            },
          },
          's',
        ],
        ...(init.originalId
          ? [[
              'Email/set',
              { accountId: acc, update: { [init.originalId]: { [init.mode === 'forward' ? 'keywords/$forwarded' : 'keywords/$answered']: true } } },
              'o',
            ] as [string, Record<string, unknown>, string]]
          : []),
      ])
      const notCreated = res[0][1].notCreated?.draft
      if (notCreated) throw new Error(`Email not created: ${notCreated.type} ${notCreated.description ?? ''}`)
      const notSent = res[1][1].notCreated?.send
      if (notSent) throw new Error(`Not sent: ${notSent.type} ${notSent.description ?? ''}`)

      p.onSent()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
      setStatus('')
    }
  }

  const field = 'w-full rounded border px-3 py-2'
  return (
    <div className="flex h-full flex-col gap-3">
      <h1 className="text-lg font-semibold">{init.mode === 'reply' ? 'Reply' : init.mode === 'forward' ? 'Forward' : 'New email'}</h1>
      <input className={field} placeholder="To (separate with commas)" value={to} onChange={(e) => setTo(e.target.value)} />
      <input className={field} placeholder="Cc" value={cc} onChange={(e) => setCc(e.target.value)} />
      <input className={field} placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
      <textarea className={`${field} min-h-48 flex-1`} placeholder="Message" value={body} onChange={(e) => setBody(e.target.value)} />

      <div>
        <label className="inline-block cursor-pointer rounded border px-3 py-1 hover:bg-gray-100">
          📎 Attach files
          <input type="file" multiple className="hidden" onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
        </label>
        <span className="ml-3 text-gray-500">
          {count}/{MAX_FILES} files, {mb(total)} MB (max {Math.floor(maxFile / MB)} MB each)
        </span>
        {count > 0 && (
          <ul className="mt-2 flex flex-wrap gap-2">
            {existing.map((f, i) => (
              <li key={`e${i}`} className="flex items-center gap-2 rounded border bg-gray-50 px-2 py-1">
                {f.name || 'attachment'} ({mb(f.size)} MB)
                <button className="text-gray-500 hover:text-red-600" onClick={() => setExisting(existing.filter((_, j) => j !== i))}>
                  ✕
                </button>
              </li>
            ))}
            {files.map((f, i) => (
              <li key={i} className="flex items-center gap-2 rounded border px-2 py-1">
                {f.name} ({mb(f.size)} MB)
                <button className="text-gray-500 hover:text-red-600" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {error && <p className="text-red-600">{error}</p>}
      {status && <p className="text-blue-600">{status}</p>}

      <div className="flex gap-2">
        <button disabled={busy} className="rounded bg-blue-600 px-4 py-2 text-white disabled:opacity-50" onClick={send}>
          {busy ? 'Sending…' : 'Send'}
        </button>
        <button disabled={busy} className="rounded border px-4 py-2 hover:bg-gray-100" onClick={p.onClose}>
          Cancel
        </button>
      </div>
    </div>
  )
}
