import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDownLeft, ArrowUpRight, Eye, Paperclip, ShieldAlert, ShieldX, Trash2, Undo2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { useAuth } from 'react-oidc-context'
import { adminApi, type Held } from '../api/admin'
import AppLayout from '../components/AppLayout'
import Dialog from '../components/Dialog'
import { useConfirm } from '../hooks/useConfirm'
import { useNotice } from '../hooks/useNotice'
import { useRoles } from '../hooks/useRoles'
import { MB } from '../utils/format'

// Admin › Quarantine: emails held because of a virus or a risky attachment.
//   helpdesk: list only
//   admin / super admin: + plain-text preview, Release (warning + "I understand"), Delete (confirm)
// Viruses can only be deleted. Items are deleted automatically after 30 days.
const REASON_LABEL: Record<string, string> = { virus: 'Virus', fileType: 'Risky file type', encrypted: 'Password-protected', unscannable: 'Could not be scanned' }
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
const size = (b: number) => (b >= MB ? `${(b / MB).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)

function useToken() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  return () => token.current
}

export default function AdminQuarantinePage() {
  const roles = useRoles()
  const canAct = roles.includes('mail-super-admin') || roles.includes('mail-admin')
  const getToken = useToken()
  const qc = useQueryClient()
  const { notify, fail } = useNotice()
  const confirm = useConfirm()
  const { data = [], isLoading, error } = useQuery({ queryKey: ['admin', 'quarantine'], queryFn: () => adminApi.listQuarantine(getToken()), refetchInterval: 60_000 })
  const [preview, setPreview] = useState<Held | null>(null)
  const [releasing, setReleasing] = useState<Held | null>(null)
  const [busy, setBusy] = useState(false)

  async function run(action: () => Promise<unknown>, message: string) {
    setBusy(true)
    try {
      await action()
      await qc.invalidateQueries({ queryKey: ['admin', 'quarantine'] })
      notify(message)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  async function remove(h: Held) {
    const virus = !h.releasable
    const ok = await confirm({
      title: 'Delete for good?',
      message: virus
        ? `This email from ${h.mailFrom || h.from} contains a virus. It will be deleted permanently and never delivered.`
        : `This email from ${h.mailFrom || h.from} will be deleted permanently and never delivered. This cannot be undone.`,
      confirmText: 'Delete',
      danger: true,
    })
    if (ok) await run(() => adminApi.deleteHeld(getToken(), h.id), 'Deleted from quarantine')
  }

  return (
    <AppLayout>
      <article className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-5xl animate-fade-up">
          <div className="mb-2 flex items-center gap-3">
            <ShieldAlert size={24} className="text-brand-800" />
            <h1 className="text-xl font-semibold">Quarantine</h1>
            <span className="text-gray-500">{data.length ? `${data.length} held` : ''}</span>
          </div>
          <p className="mb-4 text-sm text-gray-500">
            Emails held because of a virus or a risky attachment. Nobody receives them unless an admin releases them. Emails with a virus can only be deleted.
            Everything here is deleted automatically after 30 days.
          </p>

          {error && <p className="mb-4 rounded-xl bg-red-50 p-3 text-red-800">{error instanceof Error ? error.message : String(error)}</p>}
          {isLoading && <div className="h-24 animate-pulse rounded-xl bg-white shadow-sm ring-1 ring-black/5" />}
          {!isLoading && !error && data.length === 0 && (
            <div className="rounded-xl bg-white p-10 text-center text-gray-500 shadow-sm ring-1 ring-black/5">Nothing in quarantine. All clear.</div>
          )}

          <div className="space-y-2">
            {data.map((h, i) => {
              const virus = !h.releasable
              return (
                <div key={h.id} className="animate-fade-up rounded-xl bg-white px-4 py-3 shadow-sm ring-1 ring-black/5" style={{ animationDelay: `${i * 20}ms` }}>
                  <div className="flex flex-wrap items-start gap-3">
                    <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${virus ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'}`}>
                      {virus ? <ShieldX size={20} /> : <ShieldAlert size={20} />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate font-medium">{h.subject}</span>
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${h.direction === 'incoming' ? 'bg-sky-50 text-sky-800' : 'bg-violet-50 text-violet-800'}`}>
                          {h.direction === 'incoming' ? <ArrowDownLeft size={12} /> : <ArrowUpRight size={12} />}
                          {h.direction === 'incoming' ? 'Incoming' : 'Outgoing'}
                        </span>
                      </div>
                      <div className="truncate text-sm text-gray-600">
                        From {h.from || h.mailFrom} → {h.to.join(', ')}
                      </div>
                      <div className="text-xs text-gray-500">
                        {when(h.at)} · {size(h.size)}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {h.reasons.map((r, j) => (
                          <span
                            key={j}
                            title={r.detail}
                            className={`max-w-full truncate rounded-full px-2 py-0.5 text-xs font-medium ${r.type === 'virus' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-900'}`}
                          >
                            {REASON_LABEL[r.type]}: {r.detail}
                          </span>
                        ))}
                      </div>
                      {h.attachments.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs text-gray-600">
                          {h.attachments.map((a) => (
                            <span key={a} className="inline-flex max-w-full items-center gap-1 truncate rounded-lg bg-gray-100 px-2 py-0.5">
                              <Paperclip size={11} /> {a}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    {canAct && (
                      <div className="flex flex-wrap items-center gap-1">
                        <button className="rounded-full p-2 text-gray-600 hover:bg-gray-100" title="Preview text" onClick={() => setPreview(h)}>
                          <Eye size={18} />
                        </button>
                        {!virus && (
                          <button
                            disabled={busy}
                            className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm text-amber-900 ring-1 ring-amber-200 hover:bg-amber-50"
                            onClick={() => setReleasing(h)}
                          >
                            <Undo2 size={16} /> Release
                          </button>
                        )}
                        <button disabled={busy} className="rounded-full p-2 text-gray-500 hover:bg-red-50 hover:text-red-700" title="Delete" onClick={() => remove(h)}>
                          <Trash2 size={18} />
                        </button>
                      </div>
                    )}
                  </div>
                  {virus && <p className="mt-2 text-xs font-medium text-red-700">Contains a virus: can only be deleted.</p>}
                </div>
              )
            })}
          </div>
        </div>
      </article>

      <PreviewDialog held={preview} onClose={() => setPreview(null)} />
      <ReleaseDialog
        held={releasing}
        busy={busy}
        onClose={() => setReleasing(null)}
        onRelease={async (h) => {
          setReleasing(null)
          await run(
            () => adminApi.releaseHeld(getToken(), h.id),
            h.direction === 'outgoing' ? `Released: sent to ${h.to.join(', ')}` : `Released: delivered to ${h.to.join(', ')}`,
          )
        }}
      />
    </AppLayout>
  )
}

// Plain text only: links show as text, nothing runs, attachments are never offered
function PreviewDialog({ held, onClose }: { held: Held | null; onClose: () => void }) {
  const getToken = useToken()
  const { data, isLoading, error } = useQuery({
    queryKey: ['admin', 'quarantine', 'preview', held?.id],
    queryFn: () => adminApi.previewHeld(getToken(), held!.id),
    enabled: !!held,
  })
  return (
    <Dialog open={!!held} title="Preview (text only)" onClose={onClose}>
      {held && (
        <div className="space-y-3">
          <div className="text-sm text-gray-600">
            <div className="truncate">
              <b>From:</b> {held.from || held.mailFrom}
            </div>
            <div className="truncate">
              <b>Subject:</b> {held.subject}
            </div>
          </div>
          <p className="rounded-xl bg-amber-50 p-2 text-xs text-amber-900">Shown as plain text. Links are not clickable and attachments can't be opened here.</p>
          {isLoading && <p className="text-gray-500">Loading…</p>}
          {error && <p className="text-red-700">{error instanceof Error ? error.message : String(error)}</p>}
          {data && <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-gray-50 p-3 font-sans text-sm text-gray-800">{data.text}</pre>}
        </div>
      )}
    </Dialog>
  )
}

// Release: big warning + "I understand the consequences" must be ticked
function ReleaseDialog({ held, busy, onClose, onRelease }: { held: Held | null; busy: boolean; onClose: () => void; onRelease: (h: Held) => void }) {
  const [understood, setUnderstood] = useState(false)
  const [last, setLast] = useState<string | null>(null)
  if ((held?.id ?? null) !== last) {
    setLast(held?.id ?? null)
    setUnderstood(false)
  }
  return (
    <Dialog open={!!held} title="Release this email?" onClose={onClose}>
      {held && (
        <div className="space-y-4">
          <div className="flex gap-3 rounded-xl bg-red-50 p-3 text-red-900">
            <ShieldAlert size={20} className="mt-0.5 shrink-0" />
            <div className="space-y-1 text-sm">
              <p className="font-semibold">This email was held because it may be dangerous.</p>
              <p>{held.reasons.map((r) => `${REASON_LABEL[r.type]}: ${r.detail}`).join(' · ')}</p>
              <p>
                {held.direction === 'outgoing'
                  ? `Releasing sends it to ${held.to.join(', ')}.`
                  : `Releasing delivers it to ${held.to.join(', ')}.`}{' '}
                If an attachment is harmful, opening it can infect computers and spread through the office. Only release it if you are sure the sender and
                the file are genuine (for example, you confirmed by phone).
              </p>
            </div>
          </div>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl p-2 ring-1 ring-gray-200">
            <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-red-700" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            <span className="font-medium">I understand the consequences.</span>
          </label>
          <div className="flex justify-end gap-2">
            <button className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onClose}>
              Cancel
            </button>
            <button
              disabled={!understood || busy}
              className="rounded-full bg-red-600 px-5 py-2.5 font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-40"
              onClick={() => onRelease(held)}
            >
              Release
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
