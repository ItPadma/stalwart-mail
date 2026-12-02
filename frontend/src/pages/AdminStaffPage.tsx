import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, Search, UserPlus, Users, X } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { useAuth } from 'react-oidc-context'
import { adminApi, type CreatedStaff } from '../api/admin'
import AppLayout from '../components/AppLayout'
import Avatar from '../components/Avatar'
import { OWN_DOMAIN } from '../config'
import { useNotice } from '../hooks/useNotice'
import { usePresence } from '../hooks/usePresence'
import { useRoles } from '../hooks/useRoles'
import { MB } from '../utils/format'

const GB = 1024 * MB
const gb = (bytes: number) => (bytes / GB).toFixed(bytes >= 10 * GB ? 0 : 1)

// "Sari Dewi" -> "sari.dewi" (same rule as the backend)
const suggestUsername = (first: string, last: string) =>
  [first, last]
    .map((s) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ''))
    .filter(Boolean)
    .join('.')

export default function AdminStaffPage() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  const roles = useRoles()
  const canCreate = roles.includes('mail-super-admin') || roles.includes('mail-admin')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)

  const { data: staff = [], isLoading, error } = useQuery({
    queryKey: ['admin', 'staff', query],
    queryFn: () => adminApi.listStaff(token.current, query),
  })

  return (
    <AppLayout>
      <article className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-5xl animate-fade-up">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <Users size={24} className="text-brand-800" />
            <h1 className="text-xl font-semibold">Staff</h1>
            <span className="text-gray-500">{staff.length} people</span>
            {canCreate && (
              <button
                className="ml-auto inline-flex items-center gap-2 rounded-full bg-brand-800 px-4 py-2.5 font-medium text-white hover:bg-brand-900"
                onClick={() => setAdding(true)}
              >
                <UserPlus size={18} /> Add staff
              </button>
            )}
          </div>

          <form
            className="mb-4 flex items-center gap-2 rounded-xl bg-white px-3 py-2 shadow-sm ring-1 ring-black/5"
            onSubmit={(e) => {
              e.preventDefault()
              setQuery(search.trim())
            }}
          >
            <Search size={16} className="text-gray-400" />
            <input className="min-w-0 flex-1 outline-none" placeholder="Search name or username, then Enter" value={search} onChange={(e) => setSearch(e.target.value)} />
          </form>

          {error && <p className="mb-4 rounded-xl bg-red-50 p-3 text-red-800">{String(error instanceof Error ? error.message : error)}</p>}

          <div className="space-y-2">
            {isLoading &&
              Array.from({ length: 5 }).map((_, i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-white shadow-sm ring-1 ring-black/5" />)}
            {staff.map((p, i) => {
              const name = `${p.firstName} ${p.lastName}`.trim() || p.username
              const quota = p.mailbox?.quotaBytes ?? null
              const used = p.mailbox?.usedBytes ?? 0
              const pct = quota ? Math.min(100, Math.round((used / quota) * 100)) : 0
              return (
                <div
                  key={p.id}
                  className="flex animate-fade-up flex-wrap items-center gap-3 rounded-xl bg-white px-4 py-3 shadow-sm ring-1 ring-black/5"
                  style={{ animationDelay: `${Math.min(i, 12) * 25}ms` }}
                >
                  <Avatar name={name} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{name}</div>
                    <div className="truncate text-gray-500">{p.email}</div>
                  </div>
                  <div className="w-full sm:w-56">
                    {p.mailbox ? (
                      <>
                        <div className="mb-1 flex justify-between text-xs text-gray-500">
                          <span>Mailbox</span>
                          <span>{quota ? `${gb(used)} / ${gb(quota)} GB` : `${gb(used)} GB, no limit`}</span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-gray-100">
                          <div className={`h-full rounded-full ${pct >= 90 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-brand-600'}`} style={{ width: `${pct}%` }} />
                        </div>
                      </>
                    ) : (
                      <span className="text-xs text-amber-700">No mailbox yet</span>
                    )}
                  </div>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${p.enabled ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
                    {p.enabled ? 'Active' : 'Disabled'}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      </article>

      <AddStaffDialog open={adding} onClose={() => setAdding(false)} getToken={() => token.current} />
    </AppLayout>
  )
}

function AddStaffDialog({ open, onClose, getToken }: { open: boolean; onClose: () => void; getToken: () => string }) {
  const { mounted, visible } = usePresence(open, 200)
  const qc = useQueryClient()
  const { notify } = useNotice()
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [username, setUsername] = useState('')
  const [quotaGB, setQuotaGB] = useState(2)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<CreatedStaff | null>(null)
  const [copied, setCopied] = useState(false)
  const suggested = suggestUsername(firstName, lastName)

  function close() {
    onClose()
    window.setTimeout(() => {
      setFirstName('')
      setLastName('')
      setUsername('')
      setQuotaGB(2)
      setError('')
      setCreated(null)
      setCopied(false)
    }, 250)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const result = await adminApi.createStaff(getToken(), { firstName, lastName, username: username.trim() || undefined, quotaGB })
      setCreated(result)
      qc.invalidateQueries({ queryKey: ['admin', 'staff'] })
      notify(`${result.email} created`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  if (!mounted) return null
  const field = 'w-full rounded-xl bg-gray-50 px-3 py-2.5 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200'

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button aria-label="Close" className={`absolute inset-0 bg-black/30 transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`} onClick={close} />
      <div
        className={`relative w-full max-w-md rounded-t-2xl bg-white p-6 shadow-xl transition duration-200 ease-out sm:rounded-2xl ${
          visible ? 'translate-y-0 opacity-100' : 'translate-y-6 opacity-0'
        }`}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{created ? 'Staff created' : 'Add staff'}</h2>
          <button className="rounded-full p-1.5 hover:bg-gray-100" onClick={close} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {created ? (
          <div className="space-y-3">
            <p>
              <b>{created.email}</b> is ready. Give this <b>temporary password</b> to the person. They must change it at first sign-in. It is shown
              only once.
            </p>
            <div className="flex items-center gap-2 rounded-xl bg-gray-50 px-3 py-3 font-mono text-base ring-1 ring-gray-200">
              <span className="flex-1 select-all">{created.temporaryPassword}</span>
              <button
                className="rounded-full p-1.5 hover:bg-gray-200"
                title="Copy"
                onClick={() => {
                  navigator.clipboard.writeText(created.temporaryPassword).then(() => setCopied(true))
                }}
              >
                {copied ? <Check size={18} className="text-green-600" /> : <Copy size={18} />}
              </button>
            </div>
            <button className="w-full rounded-full bg-brand-800 px-4 py-2.5 font-medium text-white hover:bg-brand-900" onClick={close}>
              Done
            </button>
          </div>
        ) : (
          <form className="space-y-3" onSubmit={submit}>
            <div className="grid grid-cols-2 gap-2">
              <input className={field} placeholder="First name" value={firstName} onChange={(e) => setFirstName(e.target.value)} required />
              <input className={field} placeholder="Last name" value={lastName} onChange={(e) => setLastName(e.target.value)} />
            </div>
            <div>
              <div className="flex items-center rounded-xl bg-gray-50 ring-1 ring-gray-200 focus-within:bg-white focus-within:ring-2 focus-within:ring-brand-200">
                <input className="min-w-0 flex-1 bg-transparent px-3 py-2.5 outline-none" placeholder={suggested || 'username'} value={username} onChange={(e) => setUsername(e.target.value)} />
                <span className="pr-3 text-gray-500">@{OWN_DOMAIN}</span>
              </div>
              <p className="mt-1 text-xs text-gray-500">Leave empty to use {suggested ? <b>{suggested}</b> : 'firstname.lastname'}.</p>
            </div>
            <label className="flex items-center justify-between gap-3">
              <span className="text-gray-700">Mailbox size</span>
              <select className="rounded-xl bg-gray-50 px-3 py-2 ring-1 ring-gray-200" value={quotaGB} onChange={(e) => setQuotaGB(Number(e.target.value))}>
                {[1, 2, 5, 10].map((n) => (
                  <option key={n} value={n}>
                    {n} GB
                  </option>
                ))}
              </select>
            </label>
            {error && <p className="rounded-xl bg-red-50 p-3 text-red-800">{error}</p>}
            <button disabled={busy} className="w-full rounded-full bg-brand-800 px-4 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-50">
              {busy ? 'Creating…' : 'Create staff'}
            </button>
          </form>
        )}
      </div>
    </div>
  )
}
