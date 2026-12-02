import { Loader2, Paperclip, Send, X } from 'lucide-react'
import { useState } from 'react'
import { LIMITS, OWN_DOMAIN } from '../config'
import { useMailboxes } from '../hooks/useMail'
import { useMailApi } from '../hooks/useMailApi'
import { useOnline } from '../hooks/useOnline'
import type { Attachment } from '../types/mail'
import type { ComposeInitial } from '../utils/compose'
import { MB, isValidAddress, mb, roleId, splitAddresses } from '../utils/format'

const TITLES = { new: 'New email', reply: 'Reply', replyAll: 'Reply all', forward: 'Forward' }

export default function ComposeForm({ initial, onSent, onCancel }: { initial: ComposeInitial; onSent: () => void; onCancel: () => void }) {
  const { api, me } = useMailApi()
  const { data: mailboxes = [] } = useMailboxes()
  const online = useOnline()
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

  const row = 'flex items-center gap-2 border-b border-gray-100 px-1 py-2'
  const input = 'min-w-0 flex-1 bg-transparent py-1 outline-none'
  return (
    <div className="mx-auto flex h-full max-w-4xl animate-fade-up flex-col">
      <h1 className="mb-2 text-lg font-semibold">{TITLES[initial.mode]}</h1>
      <div className={row}>
        <span className="w-16 shrink-0 text-gray-500">To</span>
        <input className={input} placeholder="name@company, separate with commas" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <div className={row}>
        <span className="w-16 shrink-0 text-gray-500">Cc</span>
        <input className={input} value={cc} onChange={(e) => setCc(e.target.value)} />
      </div>
      <div className={row}>
        <span className="w-16 shrink-0 text-gray-500">Subject</span>
        <input className={input} value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <textarea
        className="my-3 min-h-48 flex-1 resize-none rounded-xl bg-gray-50 p-3 outline-none focus:bg-white focus:ring-2 focus:ring-brand-100"
        placeholder="Write your message…"
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />

      {count > 0 && (
        <ul className="mb-3 flex flex-wrap gap-2">
          {existing.map((f, i) => (
            <li key={`e${i}`} className="flex max-w-full items-center gap-2 rounded-xl bg-gray-100 px-3 py-1.5">
              <Paperclip size={14} className="shrink-0 text-gray-500" />
              <span className="truncate">{f.name || 'attachment'}</span>
              <span className="shrink-0 text-gray-500">({mb(f.size)} MB)</span>
              <button className="text-gray-500 hover:text-red-600" aria-label="Remove" onClick={() => setExisting(existing.filter((_, j) => j !== i))}>
                <X size={14} />
              </button>
            </li>
          ))}
          {files.map((f, i) => (
            <li key={`f${i}`} className="flex max-w-full items-center gap-2 rounded-xl bg-gray-50 px-3 py-1.5">
              <Paperclip size={14} className="shrink-0 text-gray-500" />
              <span className="truncate">{f.name}</span>
              <span className="shrink-0 text-gray-500">({mb(f.size)} MB)</span>
              <button className="text-gray-500 hover:text-red-600" aria-label="Remove" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {!online && <p className="mb-2 text-gray-600">You're offline. Your text is kept; Send works again when you're back online.</p>}
      {error && <p className="mb-2 text-red-600">{error}</p>}
      {status && <p className="mb-2 text-brand-800">{status}</p>}

      <div className="flex flex-wrap items-center gap-2 pb-2">
        <button
          disabled={busy || !online}
          title={online ? undefined : 'You are offline'}
          className="flex items-center gap-2 rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-50"
          onClick={send}
        >
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
          {busy ? 'Sending…' : 'Send'}
        </button>
        <label className="flex cursor-pointer items-center gap-2 rounded-full px-3 py-2.5 text-gray-700 hover:bg-gray-100" title="Attach files">
          <Paperclip size={16} />
          <span className="hidden sm:inline">Attach</span>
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
        <span className="text-xs text-gray-500">
          {count}/{LIMITS.maxFiles} files · {mb(total)} MB · max {Math.floor(maxFile / MB)} MB each
        </span>
        <button disabled={busy} className="ml-auto rounded-full px-4 py-2.5 text-gray-600 hover:bg-gray-100" onClick={onCancel}>
          Discard
        </button>
      </div>
    </div>
  )
}
