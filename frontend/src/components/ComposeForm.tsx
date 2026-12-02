import { useState } from 'react'
import { LIMITS, OWN_DOMAIN } from '../config'
import { useMailboxes } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import type { Attachment } from '../types/mail'
import type { ComposeInitial } from '../utils/compose'
import { MB, isValidAddress, mb, roleId, splitAddresses } from '../utils/format'

const TITLES = { new: 'New email', reply: 'Reply', replyAll: 'Reply all', forward: 'Forward' }

export default function ComposeForm({ initial, onSent, onCancel }: { initial: ComposeInitial; onSent: () => void; onCancel: () => void }) {
  const { api, me } = useMailApi()
  const { data: mailboxes = [] } = useMailboxes()
  const [to, setTo] = useState(initial.to ?? '')
  const [cc, setCc] = useState(initial.cc ?? '')
  const [subject, setSubject] = useState(initial.subject ?? '')
  const [body, setBody] = useState(initial.body ?? '')
  const [files, setFiles] = useState<File[]>([])
  const [existing, setExisting] = useState<Attachment[]>(initial.existing ?? [])
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  // Per-file limit: ours, or the server's upload limit if that is smaller
  const serverMax = api?.session.capabilities['urn:ietf:params:jmap:core']?.maxSizeUpload ?? Infinity
  const maxFile = Math.min(LIMITS.maxFileMB * MB, serverMax)
  const total = files.reduce((s, f) => s + f.size, 0) + existing.reduce((s, f) => s + f.size, 0)
  const count = files.length + existing.length

  function addFiles(list: FileList | null) {
    if (!list) return
    const next = [...files]
    const tooMany: string[] = []
    const tooBig: string[] = []
    for (const f of Array.from(list)) {
      if (f.size > maxFile) tooBig.push(`${f.name} (${mb(f.size)} MB)`)
      else if (next.length + existing.length >= LIMITS.maxFiles) tooMany.push(f.name)
      else next.push(f)
    }
    const msgs: string[] = []
    if (tooMany.length) msgs.push(`${tooMany.length} file(s) not attached, max ${LIMITS.maxFiles} files per email: ${tooMany.join(', ')}`)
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
    const bad = all.filter((a) => !isValidAddress(a))
    if (bad.length) return setError(`Invalid address: ${bad.join(', ')}`)

    const external = all.filter((a) => !a.toLowerCase().endsWith('@' + OWN_DOMAIN))
    if (
      external.length > 0 &&
      total > LIMITS.externalWarnMB * MB &&
      !window.confirm(`Attachments total ${mb(total)} MB. Outside recipients (${external.join(', ')}) may refuse emails over about ${LIMITS.externalWarnMB} MB. Send anyway?`)
    )
      return

    const draftsId = roleId(mailboxes, 'drafts')
    const sentId = roleId(mailboxes, 'sent')
    if (!api || !draftsId || !sentId) return setError('Drafts or Sent folder not found.')

    setBusy(true)
    try {
      await api.send(
        {
          fromEmail: me.email,
          fromName: me.name,
          to: toList,
          cc: ccList,
          subject,
          body,
          files,
          existing,
          inReplyTo: initial.inReplyTo,
          references: initial.references,
          originalId: initial.originalId,
          originalKeyword: initial.mode === 'forward' ? '$forwarded' : initial.mode === 'new' ? undefined : '$answered',
          draftsId,
          sentId,
        },
        setStatus,
      )
      onSent()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
      setStatus('')
    }
  }

  const field = 'w-full rounded border px-3 py-2'
  return (
    <div className="flex h-full flex-col gap-3">
      <h1 className="text-lg font-semibold">{TITLES[initial.mode]}</h1>
      <input className={field} placeholder="To (separate with commas)" value={to} onChange={(e) => setTo(e.target.value)} />
      <input className={field} placeholder="Cc" value={cc} onChange={(e) => setCc(e.target.value)} />
      <input className={field} placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
      <textarea className={`${field} min-h-48 flex-1`} placeholder="Message" value={body} onChange={(e) => setBody(e.target.value)} />

      <div>
        <label className="inline-block cursor-pointer rounded border px-3 py-1 hover:bg-gray-100">
          📎 Attach files
          <input
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              addFiles(e.target.files)
              e.target.value = ''
            }}
          />
        </label>
        <span className="ml-3 text-gray-500">
          {count}/{LIMITS.maxFiles} files, {mb(total)} MB (max {Math.floor(maxFile / MB)} MB each)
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
              <li key={`f${i}`} className="flex items-center gap-2 rounded border px-2 py-1">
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
        <button disabled={busy} className="rounded border px-4 py-2 hover:bg-gray-100" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}
