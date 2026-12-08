import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { CheckCircle2, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Download, FileClock, Search, XCircle } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAuth } from 'react-oidc-context'
import { adminApi, type AuditEntry, type AuditQuery } from '../api/admin'
import AppLayout from '../components/AppLayout'
import Dialog from '../components/Dialog'

// Admin › Audit log: who did what, when. Read-only. Super admins and auditors.
const AREAS: [string, string][] = [
  ['all', 'All'],
  ['staff', 'Staff'],
  ['shared', 'Shared & group accounts'],
  ['security', 'Quarantine & virus scan'],
  ['backups', 'Backups'],
  ['archive', 'Archive'],
  ['monitoring', 'Monitoring'],
  ['other', 'Other'],
]

// Plain names for the actions (unknown ones show their technical name)
const ACTION: Record<string, string> = {
  'staff.create': 'Added staff',
  'staff.resetPassword': 'Reset password',
  'staff.disable': 'Suspended',
  'staff.enable': 'Unsuspended',
  'staff.quota': 'Changed mailbox size',
  'staff.leaver': 'Deactivated',
  'staff.reactivate': 'Reactivated',
  'staff.export': 'Exported mailbox',
  'shared.create': 'Created shared account',
  'shared.edit': 'Edited shared account',
  'shared.delete': 'Deleted shared account',
  'shared.quota': 'Changed shared account size',
  'shared.export': 'Exported shared account',
  'shared.member.add': 'Added member',
  'shared.member.remove': 'Removed member',
  'list.create': 'Created group account',
  'list.edit': 'Edited group account',
  'list.delete': 'Deleted group account',
  'list.recipients': 'Changed group members',
  'list.senders': 'Changed who can send',
  'list.everyone': 'Changed "everyone can send"',
  'quarantine.hold': 'Email held in quarantine',
  'quarantine.preview': 'Previewed held email',
  'quarantine.release': 'Released from quarantine',
  'quarantine.delete': 'Deleted from quarantine',
  'scan.refused': 'Outgoing virus refused',
  'scan.upload.virus': 'Virus attachment refused',
  'archive.run': 'Archive run',
  'archive.runNow': 'Started the archive by hand',
  'archive.stop': 'Stopped the archive',
  'archive.settings': 'Changed archive settings',
  'archive.open': 'Opened an archived email',
  'archive.download': 'Downloaded an archived email',
  'archive.export': 'Downloaded archived emails (.zip)',
  'archive.restore': 'Restored an archived email',
  'archive.copy': 'Copied archive between locations',
  'archive.location.add': 'Added an archive location',
  'archive.location.edit': 'Edited an archive location',
  'archive.location.remove': 'Removed an archive location',
  'backup.run': 'Started a backup',
  'backup.officebox.cleanup': 'Office box cleanup',
  'backup.schedule': 'Changed backup schedule',
  'backup.location.add': 'Added backup location',
  'backup.location.edit': 'Changed backup location',
  'backup.location.delete': 'Deleted backup location',
  'backup.location.on': 'Switched on backup location',
  'backup.location.off': 'Switched off backup location',
  'backup.notify': 'Changed backup notifications',
  'backup.settings': 'Changed backup settings',
  'monitor.recipient.add': 'Added alert recipient',
  'monitor.recipient.remove': 'Removed alert recipient',
  'monitor.recipient.ignore': 'Ignored alert request',
  'monitor.alert.edit': 'Changed who gets an alert',
  'monitor.test': 'Sent test alert',
  'staff.unlock': 'Unlocked sign-in',
  'staff.recoveryEmail': 'Changed recovery email',
  'account.recoveryEmail.set': 'Set own recovery email',
  'account.appPassword.create': 'Created an app password',
  'account.appPassword.remove': 'Removed an app password',
  'staff.appPasswords.remove': 'Removed all app passwords',
  'staff.role': 'Changed role',
  'staff.appPassword.remove': 'Removed an app password of someone',
  'account.recoveryEmail.remove': 'Removed own recovery email',
  'password.reset.request': 'Asked for a reset link',
  'password.reset.done': 'Reset password with link',
}
const RESULTS: [string, string][] = [
  ['all', 'All'],
  ['ok', 'Success'],
  ['failed', 'Failed'],
]
const label = (a: string) => ACTION[a] ?? a
// yyyy-mm-dd in the browser's own time zone
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const lastWeek = () => {
  const d = new Date()
  d.setDate(d.getDate() - 7)
  return ymd(d)
}
// The office day start/end as exact times, so "today" means today here (not in UTC)
const dayStart = (v: string) => (v ? new Date(`${v}T00:00:00`).toISOString() : '')
const dayEnd = (v: string) => (v ? new Date(`${v}T23:59:59.999`).toISOString() : '')
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' })
const field = 'rounded-xl bg-gray-50 px-3 py-2 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200'

function useToken() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  return () => token.current
}

// The visible rows as a CSV file (opens in Excel)
function downloadCsv(rows: AuditEntry[]) {
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`
  const csv = ['Time,Who,Action,On,Result,Details', ...rows.map((e) => [e.time, e.actor, label(e.action), e.target, e.result, e.detail ?? ''].map(esc).join(','))].join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }))
  a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}

function PageBtn({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button aria-label={label} title={label} disabled={disabled} onClick={onClick} className="rounded-full p-2 text-gray-700 hover:bg-gray-100 disabled:opacity-30 disabled:hover:bg-transparent">
      {children}
    </button>
  )
}

export default function AdminAuditPage() {
  const getToken = useToken()
  const [filter, setFilter] = useState<AuditQuery>({ area: 'all', result: 'all', q: '', from: lastWeek(), to: ymd(new Date()) })
  const [open, setOpen] = useState<AuditEntry | null>(null)
  const [page, setPage] = useState(1)
  const [exporting, setExporting] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => setPage(1), [filter]) // new filter → back to page 1
  useEffect(() => { box.current?.scrollTo({ top: 0 }) }, [page, filter]) // new page starts at its top
  const [typed, setTyped] = useState('')
  useEffect(() => {
    const t = window.setTimeout(() => setFilter((f) => ({ ...f, q: typed })), 400) // search after typing stops
    return () => window.clearTimeout(t)
  }, [typed])

  const dated = { ...filter, from: dayStart(filter.from), to: dayEnd(filter.to) }
  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ['admin', 'audit', filter, page],
    queryFn: () => adminApi.auditLog(getToken(), dated, page),
    placeholderData: keepPreviousData, // keep the current page on screen while the next one loads
  })
  const rows = data?.entries ?? []
  const total = data?.total ?? 0
  const size = data?.pageSize ?? 50
  const pages = Math.max(1, Math.ceil(total / size))
  const first = total ? (data?.start ?? 0) + 1 : 0
  const last = (data?.start ?? 0) + rows.length

  // CSV = every entry that matches the filters (not only this page)
  async function download() {
    setExporting(true)
    try {
      downloadCsv((await adminApi.auditLog(getToken(), dated, 'all')).entries)
    } finally {
      setExporting(false)
    }
  }

  return (
    <AppLayout>
      <article className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-6xl space-y-4">
          <div className="flex animate-fade-up flex-wrap items-center gap-3">
            <FileClock size={24} className="text-brand-800" />
            <h1 className="text-xl font-semibold">Audit log</h1>
            <button
              disabled={!total || exporting}
              className="ml-auto inline-flex items-center gap-2 rounded-full bg-brand-700 px-4 py-2 font-medium text-white shadow-sm hover:bg-brand-800 disabled:opacity-40"
              onClick={download}
              title="Download every entry that matches the filters"
            >
              <Download size={16} /> {exporting ? 'Preparing…' : 'Download CSV'}
            </button>
          </div>
          <p className="text-sm text-gray-500">Every admin action and automatic security action, newest first. Nothing here can be changed or deleted from the page.</p>

          {/* Filters */}
          <section className="animate-fade-up space-y-3 rounded-xl bg-white p-4 shadow-sm ring-1 ring-black/5">
            <div className="flex flex-wrap gap-2">
              {AREAS.map(([a, l]) => (
                <button
                  key={a}
                  className={`rounded-full px-3 py-1.5 text-sm ${filter.area === a ? 'bg-brand-100 font-medium text-brand-900' : 'text-gray-600 hover:bg-gray-100'}`}
                  onClick={() => setFilter({ ...filter, area: a })}
                >
                  {l}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex min-w-56 flex-1 items-center gap-2 rounded-xl bg-gray-50 px-3 ring-1 ring-gray-200 focus-within:bg-white focus-within:ring-2 focus-within:ring-brand-200">
                <Search size={16} className="text-gray-400" />
                <input className="min-w-0 flex-1 bg-transparent py-2 outline-none" placeholder="Search who, what or details" value={typed} onChange={(e) => setTyped(e.target.value)} />
              </div>
              <div className="flex items-center gap-1 rounded-full bg-gray-100 p-1 text-sm">
                <span className="px-2 text-gray-500">Result</span>
                {RESULTS.map(([r, l]) => (
                  <button
                    key={r}
                    className={`rounded-full px-3 py-1 ${filter.result === r ? 'bg-white font-medium text-brand-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'}`}
                    onClick={() => setFilter({ ...filter, result: r })}
                  >
                    {l}
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-1 text-sm text-gray-600">
                From <input type="date" className={field} value={filter.from} max={filter.to || undefined} onChange={(e) => setFilter({ ...filter, from: e.target.value })} />
              </label>
              <label className="flex items-center gap-1 text-sm text-gray-600">
                To <input type="date" className={field} value={filter.to} min={filter.from || undefined} onChange={(e) => setFilter({ ...filter, to: e.target.value })} />
              </label>
            </div>
          </section>

          {error && <p className="rounded-xl bg-red-50 p-3 text-red-800">{error instanceof Error ? error.message : String(error)}</p>}
          {isLoading && <div className="h-40 animate-pulse rounded-xl bg-white shadow-sm ring-1 ring-black/5" />}
          {!isLoading && !error && rows.length === 0 && (
            <div className="rounded-xl bg-white p-10 text-center text-gray-500 shadow-sm ring-1 ring-black/5">Nothing matches these filters.</div>
          )}

          {rows.length > 0 && (
            <section className="animate-fade-up overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-black/5">
              <p className="border-b border-gray-100 px-4 py-2.5 text-sm text-gray-500">
                Showing {first}–{last} of {total} {total === 1 ? 'entry' : 'entries'}
              </p>
              {/* Own scroll box: the page itself stays short, the header row stays visible */}
              <div ref={box} className={`max-h-[max(20rem,calc(100dvh_-_24rem))] overflow-auto transition-opacity ${isFetching ? 'opacity-60' : ''}`}>
              {/* Phone: one card per entry (the table would need sideways scrolling) */}
              <ul className="divide-y divide-gray-100 sm:hidden">
                {rows.map((e, i) => (
                  <li key={`m-${e.time}-${i}`}>
                    <button className="w-full px-4 py-3 text-left hover:bg-gray-50" onClick={() => setOpen(e)}>
                      <div className="flex items-start justify-between gap-3">
                        <span className={`flex min-w-0 items-center gap-1.5 text-sm font-medium ${e.result === 'failed' ? 'text-red-700' : 'text-gray-900'}`}>
                          {e.result === 'failed' && <XCircle size={14} className="shrink-0 text-red-600" />}
                          <span className="truncate">{label(e.action)}{e.result === 'failed' ? ' (failed)' : ''}</span>
                        </span>
                        <span className="shrink-0 text-xs text-gray-500">{when(e.time)}</span>
                      </div>
                      <div className="mt-0.5 truncate text-sm text-gray-600">
                        {e.actor}
                        {e.target ? ` → ${e.target}` : ''}
                      </div>
                      {e.detail && <div className="mt-0.5 line-clamp-2 break-words text-xs text-gray-500">{e.detail}</div>}
                    </button>
                  </li>
                ))}
              </ul>
              <table className="hidden w-full min-w-[72rem] text-sm sm:table">
                <thead className="sticky top-0 z-10 bg-gray-50 text-gray-500 shadow-[inset_0_-1px_0_var(--color-gray-200)]">
                  <tr>
                    <th className="px-4 py-2.5 text-center font-medium">Time</th>
                    <th className="px-4 py-2.5 text-center font-medium">User</th>
                    <th className="px-4 py-2.5 text-center font-medium">Action</th>
                    <th className="px-4 py-2.5 text-center font-medium">Target</th>
                    <th className="w-[28rem] px-4 py-2.5 text-center font-medium">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {rows.map((e, i) => (
                    <tr
                      key={`${e.time}-${i}`}
                      tabIndex={0}
                      className="cursor-pointer align-middle outline-none hover:bg-gray-50 focus-visible:bg-brand-50"
                      onClick={() => setOpen(e)}
                      onKeyDown={(k) => k.key === 'Enter' && setOpen(e)}
                      title="Click for detail"
                    >
                      <td className="whitespace-nowrap px-4 py-3 text-gray-600">{when(e.time)}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-center">{e.actor}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-center">
                        {e.result === 'failed' ? (
                          <span className="inline-flex items-center gap-1.5 text-left text-red-700">
                            <XCircle size={14} className="shrink-0 text-red-600" />
                            <span>
                              <span className="block">{label(e.action)}</span>
                              <span className="block text-xs text-red-600">failed</span>
                            </span>
                          </span>
                        ) : (
                          label(e.action)
                        )}
                      </td>
                      <td className="max-w-72 truncate whitespace-nowrap px-4 py-3 text-center">{e.target}</td>
                      <td className="px-4 py-3 text-gray-600">
                        <span className="line-clamp-2 break-words">{e.detail}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              {pages > 1 && (
                <div className="flex flex-wrap items-center justify-center gap-1 border-t border-gray-100 p-2.5 text-sm">
                  <PageBtn label="First page" disabled={page <= 1} onClick={() => setPage(1)}><ChevronsLeft size={16} /></PageBtn>
                  <PageBtn label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></PageBtn>
                  <span className="px-3 text-gray-600">
                    Page{' '}
                    <select className="mx-1 cursor-pointer rounded-lg bg-gray-50 px-2 py-1 ring-1 ring-gray-200" value={page} onChange={(e) => setPage(Number(e.target.value))}>
                      {Array.from({ length: pages }, (_, i) => (
                        <option key={i} value={i + 1}>{i + 1}</option>
                      ))}
                    </select>{' '}
                    of {pages}
                  </span>
                  <PageBtn label="Next page" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></PageBtn>
                  <PageBtn label="Last page" disabled={page >= pages} onClick={() => setPage(pages)}><ChevronsRight size={16} /></PageBtn>
                </div>
              )}
            </section>
          )}
        </div>
      </article>

      <Dialog open={!!open} title={open ? label(open.action) : ''} onClose={() => setOpen(null)}>
        {open && (
          <div className="space-y-3 text-sm">
            <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5">
              <dt className="text-gray-500">Time</dt>
              <dd>{when(open.time)}</dd>
              <dt className="text-gray-500">User</dt>
              <dd className="break-all">{open.actor}</dd>
              <dt className="text-gray-500">Target</dt>
              <dd className="break-all">{open.target}</dd>
              <dt className="text-gray-500">Result</dt>
              <dd className={`inline-flex items-center gap-1 ${open.result === 'failed' ? 'text-red-700' : 'text-green-700'}`}>
                {open.result === 'failed' ? <XCircle size={14} /> : <CheckCircle2 size={14} />}
                {open.result === 'failed' ? 'Failed' : 'Success'}
              </dd>
            </dl>
            {open.detail ? (
              <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-gray-50 p-3 text-gray-700 ring-1 ring-gray-200">{open.detail}</div>
            ) : (
              <p className="text-gray-500">No extra details.</p>
            )}
          </div>
        )}
      </Dialog>
    </AppLayout>
  )
}
