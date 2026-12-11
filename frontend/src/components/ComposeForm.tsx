import { Check, Loader2, Paperclip, Save, Send, ShieldAlert, Trash2, X } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { LIMITS, OWN_DOMAIN } from '../config'
import { useMailboxes, useRefreshMail } from '../hooks/useMail'
import { useAuth } from 'react-oidc-context'
import { adminApi } from '../api/admin'
import { useConfirm } from '../hooks/useConfirm'
import { useMailApi } from '../hooks/useMailApi'
import { useOnline } from '../hooks/useOnline'
import type { Attachment } from '../types/mail'
import type { ComposeInitial } from '../utils/compose'
import { MB, isValidAddress, mb, roleId, splitAddresses, timeOnly } from '../utils/format'

const TITLES = { new: 'New email', reply: 'Reply', replyAll: 'Reply all', forward: 'Forward', draft: 'Draft' }
const AUTOSAVE_MS = 3000

type Snapshot = { to: string; cc: string; subject: string; body: string; files: File[]; existing: Attachment[] }
// A short "fingerprint" of the form, to know whether anything changed since the last save
const keyOf = (s: Snapshot) =>
  JSON.stringify([s.to, s.cc, s.subject, s.body, s.existing.map((a) => a.blobId), s.files.map((f) => [f.name, f.size, f.lastModified])])
const isEmpty = (s: Snapshot) => !s.to.trim() && !s.cc.trim() && !s.subject.trim() && !s.body.trim() && s.files.length === 0 && s.existing.length === 0

export default function ComposeForm({
  initial,
  onSent,
  onSaved,
  onCancel,
}: {
  initial: ComposeInitial
  onSent: (waitingForApproval: boolean, refused: { email: string; reason: string }[]) => void
  onSaved: () => void
  onCancel: (discarded: boolean) => void
}) {
  const { api, sender } = useMailApi()
  const me = sender // own address, or the shared mailbox (e.g. sales@) when writing from it
  const { data: mailboxes = [] } = useMailboxes()
  const online = useOnline()
  const confirm = useConfirm()
  const auth = useAuth()

  // ---------- Virus scan on attach ----------
  // Every new file is checked before it is accepted. Virus -> refused. Risky type (macro, exe…) or
  // password-protected -> accepted, but the email will wait for admin approval (the server checks again anyway).
  const [scanning, setScanning] = useState<string[]>([])
  const [heldFiles, setHeldFiles] = useState<Map<File, string>>(new Map())
  const { data: heldTypes } = useQuery({
    queryKey: ['heldTypes'],
    queryFn: () => adminApi.heldTypes(auth.user?.access_token ?? ''),
    staleTime: 600_000,
  })
  const [to, setTo] = useState(initial.to ?? '')
  const [cc, setCc] = useState(initial.cc ?? '')
  const [subject, setSubject] = useState(initial.subject ?? '')
  const [body, setBody] = useState(initial.body ?? '')
  const [files, setFiles] = useState<File[]>([])
  const [existing, setExisting] = useState<Attachment[]>(initial.existing ?? [])
  // Attachments that will make this email wait for admin approval (yellow chips)
  const ext = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '')
  const riskyExisting = existing.filter((a) => heldTypes?.extensions.includes(ext(a.name ?? '')))
  const heldList = [...files.filter((f) => heldFiles.has(f)).map((f) => f.name), ...riskyExisting.map((a) => a.name ?? 'attachment')]
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const refreshMail = useRefreshMail()
  const refreshRef = useRef(refreshMail)
  refreshRef.current = refreshMail

  // ---------- Drafts: auto-save a few seconds after typing stops ----------
  const [draftState, setDraftState] = useState<{ saving: boolean; savedAt: Date | null }>({ saving: false, savedAt: null })
  const latest = useRef<Snapshot>({ to, cc, subject, body, files, existing })
  latest.current = { to, cc, subject, body, files, existing }
  const draftId = useRef<string | undefined>(initial.draftId)
  const savedKey = useRef(keyOf(latest.current)) // what is on the server now (nothing changed yet)
  const saving = useRef<Promise<void> | null>(null)
  const finished = useRef(false) // sent or discarded: stop saving

  const saveDraft = useCallback(async (): Promise<void> => {
    while (saving.current) await saving.current // one save at a time
    const snap = latest.current
    const key = keyOf(snap)
    const draftsId = roleId(mailboxes, 'drafts')
    if (finished.current || !api || !draftsId || key === savedKey.current || isEmpty(snap)) return
    const run = (async () => {
      setDraftState((d) => ({ ...d, saving: true }))
      try {
        const { id, uploaded } = await api.saveDraft(
          {
            fromEmail: me.email,
            fromName: me.name,
            to: splitAddresses(snap.to),
            cc: splitAddresses(snap.cc),
            subject: snap.subject,
            body: snap.body,
            files: snap.files,
            existing: snap.existing,
            inReplyTo: initial.inReplyTo,
            references: initial.references,
            draftsId,
          },
          draftId.current,
        )
        draftId.current = id
        // Uploaded files are now on the server: keep them as "existing" so they are not uploaded again
        if (uploaded.length) {
          const done = new Set(snap.files)
          const files = latest.current.files.filter((f) => !done.has(f))
          const existing = [...latest.current.existing, ...uploaded]
          latest.current = { ...latest.current, files, existing }
          setFiles(files)
          setExisting(existing)
        }
        savedKey.current = keyOf({ ...snap, files: [], existing: [...snap.existing, ...uploaded] })
        if (uploaded.length === 0) savedKey.current = key
        // Keep the address bar pointing at the newest draft, so a page reload finds it
        const url = new URL(window.location.href)
        url.searchParams.set('draft', id)
        window.history.replaceState(window.history.state, '', url)
        setDraftState({ saving: false, savedAt: new Date() })
        refreshRef.current()
      } catch {
        setDraftState((d) => ({ ...d, saving: false })) // try again at the next change
      }
    })()
    saving.current = run
    try {
      await run
    } finally {
      if (saving.current === run) saving.current = null
    }
  }, [api, mailboxes, me.email, me.name, initial.inReplyTo, initial.references])

  useEffect(() => {
    const t = setTimeout(saveDraft, AUTOSAVE_MS)
    return () => clearTimeout(t)
  }, [to, cc, subject, body, files, existing, saveDraft])

  // Leaving the page (sidebar, back button): save what was typed
  const saveRef = useRef(saveDraft)
  saveRef.current = saveDraft
  useEffect(() => () => void saveRef.current(), [])

  // Per-file limit: ours, or the server's upload limit if that is smaller
  const serverMax = api?.session.capabilities['urn:ietf:params:jmap:core']?.maxSizeUpload ?? Infinity
  const maxFile = Math.min(LIMITS.maxFileMB * MB, serverMax)
  const total = files.reduce((s, f) => s + f.size, 0) + existing.reduce((s, f) => s + f.size, 0)
  const count = files.length + existing.length

  async function addFiles(list: FileList | null) {
    if (!list) return
    const accepted: File[] = []
    const tooMany: string[] = []
    const tooBig: string[] = []
    const already = files.length + existing.length + scanning.length
    for (const f of Array.from(list)) {
      if (f.size > maxFile) tooBig.push(`${f.name} (${mb(f.size)} MB)`)
      else if (already + accepted.length >= LIMITS.maxFiles) tooMany.push(f.name)
      else accepted.push(f)
    }
    const msgs: string[] = []
    if (tooMany.length) msgs.push(`${tooMany.length} file(s) not attached, max ${LIMITS.maxFiles} files per email: ${tooMany.join(', ')}`)
    if (tooBig.length) msgs.push(`${tooBig.length} file(s) not attached, over ${Math.floor(maxFile / MB)} MB: ${tooBig.join(', ')}`)
    setError(msgs.join('. '))

    for (const f of accepted) {
      setScanning((s) => [...s, f.name])
      try {
        const r = await adminApi.scanFile(auth.user?.access_token ?? '', f)
        if (r.result === 'virus') {
          setError((e) => [e, r.message ?? `${f.name} contains a virus and was removed.`].filter(Boolean).join(' '))
          continue
        }
        if (r.result === 'held') setHeldFiles((m) => new Map(m).set(f, r.message ?? 'Needs admin approval'))
        setFiles((prev) => [...prev, f])
      } catch (e) {
        setError((old) => [old, `${f.name} was not attached: ${e instanceof Error ? e.message : String(e)}`].filter(Boolean).join(' '))
      } finally {
        setScanning((s) => {
          const i = s.indexOf(f.name)
          return i < 0 ? s : [...s.slice(0, i), ...s.slice(i + 1)]
        })
      }
    }
  }

  async function send() {
    setError('')
    const toList = splitAddresses(to)
    const ccList = splitAddresses(cc)
    const all = [...toList, ...ccList]
    if (toList.length === 0) return setError('Add at least one recipient.')
    const bad = all.filter((a) => !isValidAddress(a))
    if (bad.length) return setError(`Invalid address: ${bad.join(', ')}`)

    // Group accounts (e.g. all-staff@) may be limited to some senders: tell the person now,
    // instead of the email silently not arriving. The server checks again anyway.
    try {
      const { blocked } = await adminApi.canSend(auth.user?.access_token ?? '', all)
      if (blocked.length) return setError(blocked.map((b) => b.reason).join(' '))
    } catch {
      /* check unavailable: send anyway, the server still enforces the rule */
    }

    if (heldList.length) {
      const ok = await confirm({
        title: 'Needs admin approval',
        message: `This email will wait for an admin to approve it before it is sent, because it contains: ${heldList.join(', ')}. Send it for approval?`,
        confirmText: 'Send for approval',
      })
      if (!ok) return
    }

    const external = all.filter((a) => !a.toLowerCase().endsWith('@' + OWN_DOMAIN))
    if (external.length > 0 && total > LIMITS.externalWarnMB * MB) {
      const ok = await confirm({
        title: 'Large attachments',
        message: `Attachments total ${mb(total)} MB. Outside recipients (${external.join(', ')}) may refuse emails over about ${LIMITS.externalWarnMB} MB.`,
        confirmText: 'Send anyway',
      })
      if (!ok) return
    }

    const draftsId = roleId(mailboxes, 'drafts')
    const sentId = roleId(mailboxes, 'sent')
    if (!api || !draftsId || !sentId) return setError('Drafts or Sent folder not found.')

    setBusy(true)
    finished.current = true // no more auto-saves
    try {
      while (saving.current) await saving.current
      const snap = latest.current
      const result = await api.send(
        {
          fromEmail: me.email,
          fromName: me.name,
          to: toList,
          cc: ccList,
          subject: snap.subject,
          body: snap.body,
          files: snap.files,
          existing: snap.existing,
          inReplyTo: initial.inReplyTo,
          references: initial.references,
          originalId: initial.originalId,
          originalKeyword: initial.mode === 'forward' ? '$forwarded' : initial.mode === 'new' ? undefined : '$answered',
          draftsId,
          sentId,
        },
        setStatus,
        draftId.current,
      )
      if (result.allRefused) {
        // Nobody got it (e.g. a mistyped address of ours): stay here, the email is back in Drafts
        finished.current = false
        if (result.draftId) draftId.current = result.draftId
        const list = result.refused.map((r) => `${r.email} (${r.reason})`).join(', ')
        return setError(`Not sent: ${list}. Check the address and send again.`)
      }
      onSent(result.waitingForApproval || heldList.length > 0, result.refused)
    } catch (e) {
      finished.current = false
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
      setStatus('')
    }
  }

  async function saveAndClose() {
    await saveDraft()
    const snap = latest.current
    if (!isEmpty(snap) && keyOf(snap) !== savedKey.current) return setError("Couldn't save the draft. Check your connection and try again.")
    if (draftId.current) onSaved()
    else onCancel(false) // nothing to save
  }

  async function discard() {
    const snap = latest.current
    const changed = keyOf(snap) !== savedKey.current && !isEmpty(snap)
    if (draftId.current || changed) {
      const ok = await confirm({
        title: 'Discard this email?',
        message: draftId.current ? 'The saved draft is deleted too.' : 'What you typed will be lost.',
        confirmText: 'Discard',
        danger: true,
      })
      if (!ok) return
    }
    finished.current = true
    while (saving.current) await saving.current
    if (draftId.current && api) {
      try {
        await api.destroy(draftId.current)
        refreshRef.current()
      } catch {
        /* the draft stays in Drafts; the person can delete it there */
      }
    }
    onCancel(!!draftId.current)
  }

  const row = 'flex items-center gap-2 border-b border-gray-100 px-1 py-2'
  const input = 'min-w-0 flex-1 bg-transparent py-1 outline-none'
  return (
    <div className="mx-auto flex h-full max-w-4xl animate-fade-up flex-col">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">{TITLES[initial.mode]}</h1>
        {/* Fixed spot with fixed height: auto-save messages never move the layout */}
        <span className="flex h-5 shrink-0 items-center gap-1 text-xs text-gray-500" aria-live="polite">
          {draftState.saving ? (
            <>
              <Loader2 size={12} className="animate-spin" /> Saving draft…
            </>
          ) : draftState.savedAt ? (
            <>
              <Check size={12} /> Draft saved {timeOnly(draftState.savedAt)}
            </>
          ) : null}
        </span>
      </div>
      <div className={row}>
        <span className="w-16 shrink-0 text-gray-500">From</span>
        <span className="min-w-0 flex-1 truncate py-1 text-gray-700">
          {me.name} &lt;{me.email}&gt;
        </span>
      </div>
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

      {(count > 0 || scanning.length > 0) && (
        <ul className="mb-3 flex flex-wrap gap-2">
          {existing.map((f, i) => (
            <li
              key={`e${i}`}
              className={`flex max-w-full items-center gap-2 rounded-xl px-3 py-1.5 ${riskyExisting.includes(f) ? 'bg-amber-50 text-amber-900 ring-1 ring-amber-200' : 'bg-gray-100'}`}
              title={riskyExisting.includes(f) ? 'This file type needs admin approval' : undefined}
            >
              {riskyExisting.includes(f) ? <ShieldAlert size={14} className="shrink-0" /> : <Paperclip size={14} className="shrink-0 text-gray-500" />}
              <span className="truncate">{f.name || 'attachment'}</span>
              <span className="shrink-0 text-gray-500">({mb(f.size)} MB)</span>
              <button className="text-gray-500 hover:text-red-600" aria-label="Remove" onClick={() => setExisting(existing.filter((_, j) => j !== i))}>
                <X size={14} />
              </button>
            </li>
          ))}
          {files.map((f, i) => (
            <li
              key={`f${i}`}
              className={`flex max-w-full items-center gap-2 rounded-xl px-3 py-1.5 ${heldFiles.has(f) ? 'bg-amber-50 text-amber-900 ring-1 ring-amber-200' : 'bg-gray-50'}`}
              title={heldFiles.get(f)}
            >
              {heldFiles.has(f) ? <ShieldAlert size={14} className="shrink-0" /> : <Paperclip size={14} className="shrink-0 text-gray-500" />}
              <span className="truncate">{f.name}</span>
              <span className="shrink-0 text-gray-500">({mb(f.size)} MB)</span>
              <button className="text-gray-500 hover:text-red-600" aria-label="Remove" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                <X size={14} />
              </button>
            </li>
          ))}
          {scanning.map((name, i) => (
            <li key={`s${i}`} className="flex max-w-full animate-fade-in items-center gap-2 rounded-xl bg-brand-50 px-3 py-1.5 text-brand-900">
              <Loader2 size={14} className="shrink-0 animate-spin" />
              <span className="truncate">{name}</span>
              <span className="shrink-0 text-xs">checking for viruses…</span>
            </li>
          ))}
        </ul>
      )}
      {heldList.length > 0 && (
        <p className="mb-2 flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          <ShieldAlert size={16} className="mt-0.5 shrink-0" />
          <span>Files marked in yellow need admin approval. This email is delivered after an admin releases it.</span>
        </p>
      )}

      {!online && <p className="mb-2 text-gray-600">You're offline. Your text is kept; Send works again when you're back online.</p>}
      {error && <p className="mb-2 text-red-600">{error}</p>}
      {status && <p className="mb-2 text-brand-800">{status}</p>}

      <p className="mb-2 text-xs text-gray-500">
        {count}/{LIMITS.maxFiles} files · {mb(total)} MB · max {Math.floor(maxFile / MB)} MB each
      </p>

      <div className="flex flex-wrap items-center gap-2 pb-2">
        <button
          disabled={busy || !online || scanning.length > 0}
          title={!online ? 'You are offline' : scanning.length ? 'Waiting for the virus check' : undefined}
          className="flex items-center gap-2 rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-50"
          onClick={send}
        >
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
          {busy ? 'Sending…' : 'Send'}
        </button>
        <label className="flex cursor-pointer items-center gap-2 rounded-full px-4 py-2.5 text-gray-700 ring-1 ring-gray-200 hover:bg-gray-50" title="Attach files">
          <Paperclip size={16} />
          Attach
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
        <div className="ml-auto flex items-center gap-2">
          <button
            disabled={busy}
            className="flex items-center gap-2 rounded-full px-4 py-2.5 text-gray-700 ring-1 ring-gray-200 hover:bg-gray-50 disabled:opacity-50"
            onClick={saveAndClose}
          >
            <Save size={16} />
            Save draft
          </button>
          <button
            disabled={busy}
            className="flex items-center gap-2 rounded-full px-4 py-2.5 text-red-700 ring-1 ring-red-200 hover:bg-red-50 disabled:opacity-50"
            onClick={discard}
          >
            <Trash2 size={16} />
            Discard
          </button>
        </div>
      </div>
    </div>
  )
}
