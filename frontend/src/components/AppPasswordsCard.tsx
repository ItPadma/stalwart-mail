import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, Smartphone, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { adminApi } from '../api/admin'
import { useConfirm } from '../hooks/useConfirm'
import { useNotice } from '../hooks/useNotice'
import Dialog from './Dialog'

// Account & security › App passwords: for mail apps that can't use the sign-in page
// (phone mail app, Outlook, Thunderbird). Each device gets its own; the password is shown once.
const card = 'rounded-xl bg-white p-5 shadow-sm ring-1 ring-black/5'
const field = 'w-full rounded-xl bg-gray-50 px-3 py-2.5 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200'
const primary = 'rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-40'
const secondary = 'rounded-full px-4 py-2.5 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50 disabled:opacity-40'
const date = (s?: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '')

function CopyRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center gap-2 py-1.5">
      <span className="w-24 shrink-0 text-sm text-gray-500">{label}</span>
      <span className={`min-w-0 flex-1 break-all select-all ${mono ? 'font-mono' : 'font-medium'}`}>{value}</span>
      <button
        type="button"
        className="rounded-full p-1.5 hover:bg-gray-100"
        title="Copy"
        onClick={() => navigator.clipboard.writeText(value).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
      >
        {copied ? <Check size={16} className="text-green-600" /> : <Copy size={16} />}
      </button>
    </div>
  )
}

export default function AppPasswordsCard({ getToken }: { getToken: () => string }) {
  const qc = useQueryClient()
  const { notify, fail } = useNotice()
  const confirm = useConfirm()
  const { data, isLoading, error } = useQuery({ queryKey: ['account', 'app-passwords'], queryFn: () => adminApi.myAppPasswords(getToken()) })
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<{ name: string; secret: string } | null>(null)
  const reload = () => qc.invalidateQueries({ queryKey: ['account', 'app-passwords'] })
  const full = !!data && data.list.length >= data.max

  async function create(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    try {
      const r = await adminApi.createAppPassword(getToken(), name.trim())
      setMade({ name: r.name, secret: r.secret })
      setAdding(false)
      setName('')
      await reload()
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string, label: string) {
    const ok = await confirm({
      title: `Delete "${label}"?`,
      message: 'The device using this app password stops getting mail right away. Your other devices keep working.',
      confirmText: 'Delete',
      danger: true,
    })
    if (!ok) return
    try {
      await adminApi.deleteAppPassword(getToken(), id)
      await reload()
      notify('App password deleted')
    } catch (err) {
      fail(err)
    }
  }

  return (
    <section className={card}>
      <h2 className="mb-1 flex items-center gap-2 font-semibold">
        <Smartphone size={18} className="text-gray-500" /> App passwords
      </h2>
      <p className="mb-3 text-sm text-gray-600">
        For the mail app on your phone, Outlook or Thunderbird. They can't use the sign-in page, so each device gets its own app password. Your normal password does not work there.
      </p>

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error instanceof Error ? error.message : String(error)}</p>
      ) : isLoading || !data ? (
        <div className="h-10 animate-pulse rounded-xl bg-gray-100" />
      ) : (
        <div className="space-y-3">
          {data.list.length === 0 ? (
            <p className="text-sm text-gray-500">No app passwords yet.</p>
          ) : (
            <ul className="divide-y divide-gray-100 rounded-xl ring-1 ring-gray-100">
              {data.list.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{p.description}</div>
                    {p.createdAt && <div className="text-xs text-gray-500">Created {date(p.createdAt)}</div>}
                  </div>
                  <button className="rounded-full p-2 text-red-700 hover:bg-red-50" title="Delete" onClick={() => remove(p.id, p.description)}>
                    <Trash2 size={18} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {adding ? (
            <form onSubmit={create} className="space-y-3">
              <input className={field} placeholder="e.g. My phone" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label="Device name" />
              <div className="flex justify-end gap-2">
                <button type="button" className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={() => (setAdding(false), setName(''))}>
                  Cancel
                </button>
                <button className={primary} disabled={busy || !name.trim()}>
                  {busy ? 'Creating…' : 'Create'}
                </button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <button className={secondary} disabled={full} onClick={() => setAdding(true)}>
                Create app password
              </button>
              <span className="text-xs text-gray-500">
                {data.list.length} of {data.max} used{full ? ': delete one you no longer use to make a new one.' : ''}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Shown once */}
      <Dialog open={!!made} title="Your new app password" onClose={() => setMade(null)}>
        {made && data && (
          <div className="space-y-4">
            <p className="text-sm text-gray-700">
              Type this into <b>{made.name}</b> as the password. It is shown <b>only once</b>: after closing, make a new one if you lose it.
            </p>
            <div className="rounded-xl bg-gray-50 px-3 py-1.5 ring-1 ring-gray-200">
              <CopyRow label="Password" value={made.secret} mono />
            </div>
            <div className="rounded-xl px-3 py-1.5 ring-1 ring-gray-100">
              <CopyRow label="Username" value={data.setup.username} />
              <CopyRow label="Server" value={data.setup.server} />
              <div className="flex gap-2 py-1.5 text-sm">
                <span className="w-24 shrink-0 text-gray-500">Incoming</span>
                <span>
                  IMAP, port {data.setup.imap.port}, {data.setup.imap.security}
                </span>
              </div>
              <div className="flex gap-2 py-1.5 text-sm">
                <span className="w-24 shrink-0 text-gray-500">Outgoing</span>
                <span>
                  SMTP, port {data.setup.smtp.port}, {data.setup.smtp.security}
                </span>
              </div>
            </div>
            <button className={`${primary} w-full`} onClick={() => setMade(null)}>
              Done
            </button>
          </div>
        )}
      </Dialog>
    </section>
  )
}
