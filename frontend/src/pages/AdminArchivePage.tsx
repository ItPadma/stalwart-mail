import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Archive, CheckCircle2, Copy, Download, FolderOpen, FolderPlus, Loader2, Paperclip, Pencil, Play, RotateCcw, Search, Square, Trash2, XCircle } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { useAuth } from 'react-oidc-context'
import { adminApi, type ArchiveCopy, type ArchiveInfo, type ArchiveLocation, type ArchiveSettings, type ArchivedEmail } from '../api/admin'
import AppLayout from '../components/AppLayout'
import Dialog from '../components/Dialog'
import Switch from '../components/Switch'
import { useConfirm } from '../hooks/useConfirm'
import { useNotice } from '../hooks/useNotice'
import { useRoles } from '../hooks/useRoles'
import { overlapLines } from '../utils/schedule'
import { ReviewDialog, type Review } from './AdminBackupsPage'

// Admin › Archive: mail older than the chosen age, moved out of the mailboxes every night.
// Admin + super admin: search, open, download, restore (all logged). Super admin: settings, Run now, locations + copy.
const card = 'rounded-xl bg-white p-5 shadow-sm ring-1 ring-black/5'
const field = 'w-full rounded-xl bg-gray-50 px-3 py-2.5 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200'
const primary = 'inline-flex items-center justify-center gap-2 rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-40'
const outline = 'inline-flex items-center justify-center gap-2 rounded-full px-4 py-2 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50 disabled:opacity-40'
const GB = 1024 ** 3
const bytes = (n: number) => (n >= GB ? `${(n / GB).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`)
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const dateTime = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const years = (n: number) => `${n} year${n === 1 ? '' : 's'}`
const keepText = (n: number) => (n ? `older than ${years(n)}` : 'never')

function useToken() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  return () => token.current
}

function download(url: string, name?: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = name ?? ''
  a.click()
}

export default function AdminArchivePage() {
  const roles = useRoles()
  const isSuper = roles.includes('mail-super-admin')
  const getToken = useToken()
  const qc = useQueryClient()
  const { notify, fail } = useNotice()
  const confirm = useConfirm()
  const { data, isLoading, error } = useQuery({
    queryKey: ['admin', 'archive'],
    queryFn: () => adminApi.archiveInfo(getToken()),
    refetchInterval: (q: { state: { data?: ArchiveInfo } }) => (q.state.data?.running || q.state.data?.copy ? 3_000 : 10_000), // quicker while something runs
  })
  const [review, setReview] = useState<Review | null>(null)
  const [busy, setBusy] = useState(false)
  const reload = () => qc.invalidateQueries({ queryKey: ['admin', 'archive'] })

  async function act(action: () => Promise<unknown>, message: string) {
    setBusy(true)
    try {
      await action()
      await reload()
      notify(message)
      return true
    } catch (e) {
      fail(e)
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <AppLayout>
      <article className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-5xl animate-fade-up space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <Archive size={24} className="text-brand-800" />
            <h1 className="text-xl font-semibold">Archive</h1>
            {data && (
              <span className="text-gray-500">
                {data.totals.count.toLocaleString()} emails · {bytes(data.totals.bytes)}
                {data.totals.oldest && ` · ${day(data.totals.oldest)} – ${day(data.totals.newest!)}`}
              </span>
            )}
          </div>

          {error && <p className="rounded-xl bg-red-50 p-3 text-red-800">{error instanceof Error ? error.message : String(error)}</p>}
          {isLoading && <div className="h-32 animate-pulse rounded-xl bg-white shadow-sm ring-1 ring-black/5" />}

          {data && (
            <>
              {data.dbError && <p className="rounded-xl bg-red-50 p-3 text-red-800">{data.dbError}</p>}
              {data.testDays && (
                <p className="flex gap-2 rounded-xl bg-amber-50 p-3 text-amber-900">
                  <AlertTriangle size={18} className="mt-0.5 shrink-0" />
                  <span>
                    Testing: mail older than <b>{data.testDays} day(s)</b> is archived (ARCHIVE_AFTER_DAYS in .env). Remove it before going live.
                  </span>
                </p>
              )}
              <StatusCard
                data={data}
                isSuper={isSuper}
                busy={busy}
                onRun={async () => {
                  if (
                    !data.settings.active &&
                    !(await confirm({ title: 'Run the archive now?', message: 'The automatic archive is not active. Run the archive once now?', confirmText: 'Run now' }))
                  )
                    return
                  await act(() => adminApi.runArchive(getToken()), 'Archive started')
                }}
                onStop={() => act(() => adminApi.stopArchive(getToken()), 'Stopping the archive…')} />
              <SearchCard data={data} getToken={getToken} />
              {isSuper && <SettingsCard data={data} busy={busy} onSave={(next, changes) => setReview({ title: 'Change the archive settings?', changes, check: 'I understand.', confirmText: 'Save settings', run: () => act(() => adminApi.saveArchiveSettings(getToken(), next), 'Archive settings saved') })} />}
              {isSuper && (
                <LocationsCard
                  data={data}
                  busy={busy}
                  onAdd={(name, path) => act(() => adminApi.addArchiveLocation(getToken(), name, path), `Location "${name}" added`)}
                  onEdit={(id, name, path) => act(() => adminApi.editArchiveLocation(getToken(), id, name, path), `Location "${name}" saved`)}
                  onRemove={async (l) => {
                    if (await confirm({ title: `Remove location "${l.name}"?`, message: 'It is taken off the list. The folder is left in place. Only a location without archived mail can be removed.', confirmText: 'Remove', danger: true }))
                      await act(() => adminApi.removeArchiveLocation(getToken(), l.id), `Location "${l.name}" removed`)
                  }}
                  onCopy={(from, to) => act(() => adminApi.startArchiveCopy(getToken(), from, to), 'Checking before copying…')}
                />
              )}
              {isSuper && (
                <CopyHistoryCard
                  data={data}
                  busy={busy}
                  onAnswer={(choice) => act(() => adminApi.answerArchiveCopy(getToken(), choice), choice === 'cancel' ? 'Copy cancelled' : 'Copy started')}
                  onCancel={async () => {
                    if (await confirm({ title: 'Cancel the copy?', message: 'Files already copied stay where they are. Nothing is deleted.', confirmText: 'Cancel copy', danger: true }))
                      await act(() => adminApi.cancelArchiveCopy(getToken()), 'Copy cancelled')
                  }}
                />
              )}
            </>
          )}
        </div>
      </article>
      <ReviewDialog review={review} busy={busy} onClose={() => setReview(null)} />
    </AppLayout>
  )
}

// ---------------------------------------------------------------- status + history
const STATUS: Record<string, { text: string; style: string }> = {
  running: { text: 'Running', style: 'bg-brand-50 text-brand-800' },
  waiting: { text: 'Waiting', style: 'bg-amber-50 text-amber-800' },
  done: { text: 'Done', style: 'bg-green-50 text-green-700' },
  stopped: { text: 'Stopped', style: 'bg-gray-100 text-gray-700' },
  failed: { text: 'Problem', style: 'bg-red-50 text-red-700' },
}

function StatusCard({ data, isSuper, busy, onRun, onStop }: { data: ArchiveInfo; isSuper: boolean; busy: boolean; onRun: () => void; onStop: () => void }) {
  const run = data.current ?? data.history[0] ?? null
  const s = data.settings
  const locName = data.locations.find((l) => l.id === s.location)?.name ?? s.location
  return (
    <section className={card}>
      <div className="mb-3">
        <div className="flex items-center gap-3">
          <h2 className="font-semibold">Status</h2>
          {isSuper && (
            <div className="ml-auto flex gap-2">
              {data.running ? (
                <button className={outline} disabled={busy || data.stopping} onClick={onStop}>
                  {data.stopping ? <Loader2 size={16} className="animate-spin" /> : <Square size={16} />} {data.stopping ? 'Stopping…' : 'Stop'}
                </button>
              ) : (
                <button className={outline} disabled={busy || !!data.dbError} onClick={onRun}>
                  <Play size={16} /> Run now
                </button>
              )}
            </div>
          )}
        </div>
        <p className="mt-1 text-sm text-gray-500">
          {s.active ? `Every night at ${s.runAt} until 04:30` : 'Automatic archive: Not active'} · mail older than {data.testDays ? `${data.testDays} day(s)` : years(s.ageYears)} · location "{locName}"
        </p>
      </div>
      {!run ? (
        <p className="text-gray-500">No archive run yet.</p>
      ) : (
        <div className="space-y-2">
          {/* Full width: what and when on the left, the result badge on the right */}
          <div className="rounded-xl bg-gray-50 px-3 py-2.5 text-sm ring-1 ring-gray-100">
            <div className="flex items-center justify-between gap-3">
              <span className="font-medium text-gray-900">{data.current ? 'Running now' : 'Last run'}</span>
              <span className="flex items-center gap-2">
                {(run.status === 'running' || run.status === 'waiting') && <Loader2 size={16} className="animate-spin text-brand-700" />}
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS[run.status].style}`}>{STATUS[run.status].text}</span>
              </span>
            </div>
            <div className="mt-0.5 text-gray-600">
              {data.current ? 'Started' : ''} {dateTime(run.startedAt)} · {run.archived.toLocaleString()} archived ({bytes(run.bytes)})
              {run.failed > 0 && ` · ${run.failed} failed`}
              {run.deleted > 0 && ` · ${run.deleted} removed by the keep rule`}
            </div>
          </div>
          {run.note && <p className="text-sm text-gray-600">{run.note}</p>}
          {run.lastError && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{run.lastError}</p>}
        </div>
      )}
      {data.history.length > 1 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-brand-800">Earlier runs</summary>
          <ul className="mt-2 divide-y divide-gray-100">
            {data.history.slice(data.current ? 0 : 1).map((r) => (
              <li key={r.id} className="py-1.5 text-gray-600">
                <div className="flex items-center justify-between gap-3">
                  <span>{dateTime(r.startedAt)}</span>
                  <span className={`rounded-full px-2 text-xs leading-5 ${STATUS[r.status].style}`}>{STATUS[r.status].text}</span>
                </div>
                <div className="text-xs text-gray-500">
                  {r.archived.toLocaleString()} archived{r.failed ? `, ${r.failed} failed` : ''}
                  {r.by !== 'schedule' ? ` · by ${r.by}` : ''}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

// ---------------------------------------------------------------- search + results
type Query = { q: string; mailbox: string; from: string; to: string }
const EMPTY: Query = { q: '', mailbox: '', from: '', to: '' }
const toIso = (d: string, end: boolean) => (d ? new Date(`${d}T${end ? '23:59:59.999' : '00:00:00'}`).toISOString() : undefined)

function SearchCard({ data, getToken }: { data: ArchiveInfo; getToken: () => string }) {
  const { notify, fail } = useNotice()
  const confirm = useConfirm()
  const qc = useQueryClient()
  const [draft, setDraft] = useState<Query>(EMPTY)
  const [query, setQuery] = useState<Query>(EMPTY)
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [open, setOpen] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const limit = 50
  const params = { q: query.q, mailbox: query.mailbox, from: toIso(query.from, false), to: toIso(query.to, true) }
  const { data: result, isFetching, error } = useQuery({
    queryKey: ['admin', 'archive', 'search', query, page],
    queryFn: () => adminApi.searchArchive(getToken(), { ...params, page, limit }),
    enabled: !data.dbError,
  })
  const list = result?.list ?? []
  const total = result?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / limit))
  const allTicked = list.length > 0 && list.every((m) => selected.has(m.id))

  function submit(e: FormEvent) {
    e.preventDefault()
    setQuery(draft)
    setPage(1)
    setSelected(new Set())
  }
  async function zip(body: Parameters<typeof adminApi.archiveExport>[1], what: string) {
    try {
      download((await adminApi.archiveExport(getToken(), body)).url)
      notify(`Download of ${what} started`)
    } catch (e) {
      fail(e)
    }
  }
  async function restore(ids: number[]) {
    const ok = await confirm({
      title: `Restore ${ids.length} email${ids.length === 1 ? '' : 's'}?`,
      message: 'Each email goes back into the folder it came from (or a "Restored" folder if that folder is gone). The archive copy stays. Restored mail is not archived again.',
      confirmText: 'Restore',
    })
    if (!ok) return
    setBusy(true)
    try {
      const r = await adminApi.restoreArchived(getToken(), ids)
      await qc.invalidateQueries({ queryKey: ['admin', 'archive', 'search'] })
      if (r.failed) fail(new Error(`${r.restored} restored, ${r.failed} failed: ${r.errors.join('; ')}`))
      else notify(`${r.restored} email${r.restored === 1 ? '' : 's'} restored`)
      setSelected(new Set())
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={card}>
      <h2 className="mb-3 font-semibold">Search the archive</h2>
      <form onSubmit={submit} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_auto_auto_auto]">
        <div className="relative">
          <Search size={16} className="absolute left-3 top-3.5 text-gray-400" />
          <input className={`${field} pl-9`} placeholder="From, to or subject" value={draft.q} onChange={(e) => setDraft({ ...draft, q: e.target.value })} />
        </div>
        <select className={`${field} cursor-pointer`} value={draft.mailbox} onChange={(e) => setDraft({ ...draft, mailbox: e.target.value })} aria-label="Mailbox">
          <option value="">All mailboxes</option>
          {data.mailboxes.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <input type="date" className={field} value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} aria-label="Received from" title="Received from" />
        <input type="date" className={field} value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} aria-label="Received until" title="Received until" />
        <button className={primary}>Search</button>
      </form>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="text-sm text-gray-600">
          {isFetching ? 'Searching…' : total ? `Showing ${(page - 1) * limit + 1}–${Math.min(page * limit, total)} of ${total.toLocaleString()}` : 'No emails found'}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          {selected.size > 0 && (
            <>
              <button className={outline} disabled={busy} onClick={() => zip({ ids: [...selected] }, `${selected.size} emails`)}>
                <Download size={16} /> Download {selected.size} (.zip)
              </button>
              <button className={outline} disabled={busy} onClick={() => restore([...selected])}>
                <RotateCcw size={16} /> Restore {selected.size}
              </button>
            </>
          )}
          {total > 0 && (
            <button className={outline} onClick={() => zip(params, `all ${total.toLocaleString()} results`)}>
              <Download size={16} /> Download all results (.zip)
            </button>
          )}
        </div>
      </div>

      {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error instanceof Error ? error.message : String(error)}</p>}

      {list.length > 0 && (
        <div className="mt-3 max-h-[max(20rem,calc(100dvh_-_26rem))] overflow-auto rounded-xl ring-1 ring-gray-100">
          <table className="w-full min-w-[46rem] text-sm">
            <thead className="sticky top-0 bg-gray-50 text-gray-600">
              <tr>
                <th className="w-10 px-3 py-2">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-brand-700"
                    checked={allTicked}
                    onChange={() => setSelected(allTicked ? new Set() : new Set(list.map((m) => m.id)))}
                    aria-label="Tick all on this page"
                  />
                </th>
                <th className="px-3 py-2 text-center font-medium">Received</th>
                <th className="px-3 py-2 text-center font-medium">Mailbox</th>
                <th className="px-3 py-2 text-center font-medium">From</th>
                <th className="px-3 py-2 text-center font-medium">Subject</th>
                <th className="px-3 py-2 text-center font-medium">Size</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {list.map((m) => (
                <tr key={m.id} className="cursor-pointer hover:bg-brand-50/40" onClick={() => setOpen(m.id)}>
                  <td className="px-3 py-2 text-center" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-brand-700"
                      checked={selected.has(m.id)}
                      onChange={() => {
                        const next = new Set(selected)
                        if (next.has(m.id)) next.delete(m.id)
                        else next.add(m.id)
                        setSelected(next)
                      }}
                      aria-label="Tick"
                    />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-center text-gray-600">{day(m.receivedAt)}</td>
                  <td className="px-3 py-2 text-center">
                    <div>{m.mailbox}</div>
                    <div className="text-xs text-gray-400">{m.folder}</div>
                  </td>
                  <td className="max-w-[14rem] truncate px-3 py-2" title={m.from}>
                    {m.from || '(unknown)'}
                  </td>
                  <td className="max-w-[20rem] px-3 py-2">
                    <div className="flex items-center gap-1.5">
                      {m.hasAttachment && <Paperclip size={14} className="shrink-0 text-gray-400" />}
                      <span className="truncate">{m.subject}</span>
                      {m.restoredAt && <span className="shrink-0 rounded-full bg-green-50 px-2 text-xs text-green-700">Restored</span>}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-center text-gray-600">{bytes(m.size)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && (
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2 text-sm">
          <button className={outline} disabled={page === 1} onClick={() => setPage(1)}>
            First
          </button>
          <button className={outline} disabled={page === 1} onClick={() => setPage(page - 1)}>
            Prev
          </button>
          <select className="rounded-full px-3 py-2 ring-1 ring-gray-200" value={page} onChange={(e) => setPage(Number(e.target.value))} aria-label="Page">
            {Array.from({ length: pages }, (_, i) => (
              <option key={i} value={i + 1}>
                Page {i + 1} of {pages}
              </option>
            ))}
          </select>
          <button className={outline} disabled={page === pages} onClick={() => setPage(page + 1)}>
            Next
          </button>
          <button className={outline} disabled={page === pages} onClick={() => setPage(pages)}>
            Last
          </button>
        </div>
      )}

      <EmailDialog id={open} getToken={getToken} onClose={() => setOpen(null)} onRestore={(id) => restore([id])} />
    </section>
  )
}

function EmailDialog({ id, getToken, onClose, onRestore }: { id: number | null; getToken: () => string; onClose: () => void; onRestore: (id: number) => void }) {
  const { notify, fail } = useNotice()
  const { data, isLoading, error } = useQuery({ queryKey: ['admin', 'archive', 'email', id], queryFn: () => adminApi.archivedEmail(getToken(), id!), enabled: id !== null, staleTime: 60_000 })
  async function eml(m: ArchivedEmail) {
    try {
      const url = URL.createObjectURL(await adminApi.archivedEml(getToken(), m.id))
      download(url, `${m.subject.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 80) || 'email'}.eml`)
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      notify('Downloaded')
    } catch (e) {
      fail(e)
    }
  }
  return (
    <Dialog open={id !== null} title={data?.subject ?? 'Archived email'} onClose={onClose}>
      {isLoading && <div className="h-40 animate-pulse rounded-xl bg-gray-100" />}
      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error instanceof Error ? error.message : String(error)}</p>}
      {data && (
        <div className="space-y-3 text-sm">
          <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1">
            <dt className="text-gray-500">From</dt>
            <dd className="break-words">{data.from || '(unknown)'}</dd>
            <dt className="text-gray-500">To</dt>
            <dd className="break-words">{data.to || '(unknown)'}</dd>
            <dt className="text-gray-500">Received</dt>
            <dd>{dateTime(data.receivedAt)}</dd>
            <dt className="text-gray-500">Mailbox</dt>
            <dd>
              {data.mailbox} › {data.folder}
            </dd>
            {data.restoredAt && (
              <>
                <dt className="text-gray-500">Restored</dt>
                <dd>
                  {dateTime(data.restoredAt)} by {data.restoredBy}
                </dd>
              </>
            )}
          </dl>
          {data.attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {data.attachments.map((a, i) => (
                <span key={i} className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-0.5 text-xs">
                  <Paperclip size={12} /> {a}
                </span>
              ))}
            </div>
          )}
          <pre className="max-h-[45dvh] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-gray-50 p-3 font-sans text-gray-800 ring-1 ring-gray-100">{data.text}</pre>
          <div className="flex flex-wrap justify-end gap-2">
            <button className={outline} onClick={() => eml(data)}>
              <Download size={16} /> Download .eml
            </button>
            <button
              className={primary}
              onClick={() => {
                onClose()
                onRestore(data.id)
              }}
            >
              <RotateCcw size={16} /> Restore
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

// ---------------------------------------------------------------- settings (super admin)
function SettingsCard({ data, busy, onSave }: { data: ArchiveInfo; busy: boolean; onSave: (next: ArchiveSettings, changes: string[]) => void }) {
  const [draft, setDraft] = useState<ArchiveSettings>(data.settings)
  const [base, setBase] = useState(JSON.stringify(data.settings))
  if (JSON.stringify(data.settings) !== base) {
    // saved elsewhere / reloaded: start from the new values
    setBase(JSON.stringify(data.settings))
    setDraft(data.settings)
  }
  const a = data.settings
  const off = !draft.active
  const changed = JSON.stringify(draft) !== JSON.stringify(a)
  const overlaps = draft.active ? overlapLines(draft.runAt, data.backupSchedule) : []
  const badKeep = draft.retentionYears > 0 && draft.retentionYears <= draft.ageYears
  const name = (id: string) => data.locations.find((l) => l.id === id)?.name ?? id
  const usable = data.locations.filter((l) => l.status === 'ok' || l.id === a.location)

  function save() {
    if (!draft.active) return onSave(draft, ["You're going to deactivate the automatic archive for email, proceed?"])
    const c: string[] = []
    if (!a.active) c.push("You're going to activate the automatic archive for email, proceed?")
    if (draft.location !== a.location) c.push(`New archive runs go to "${name(draft.location)}". Mail already archived stays in "${name(a.location)}" and can still be opened.`)
    if (draft.runAt !== a.runAt) c.push(`The archive runs every night at ${draft.runAt} instead of ${a.runAt} (until 04:30).`)
    c.push(...overlaps)
    if (draft.ageYears < a.ageYears) c.push(`Mail older than ${years(draft.ageYears)} (instead of ${years(a.ageYears)}) leaves the mailboxes at the next run: that can be a lot of mail.`)
    if (draft.ageYears > a.ageYears) c.push(`Mail stays in the mailboxes for ${years(draft.ageYears)} instead of ${years(a.ageYears)}. Mail already archived stays in the archive.`)
    if (draft.retentionYears !== a.retentionYears)
      c.push(
        draft.retentionYears && (!a.retentionYears || draft.retentionYears < a.retentionYears)
          ? `Archived mail older than ${years(draft.retentionYears)} is DELETED for good at the next run. This can't be undone.`
          : `Archived mail is deleted ${keepText(draft.retentionYears)} (was ${keepText(a.retentionYears)}).`,
      )
    onSave(draft, c)
  }

  return (
    <section className={card}>
      <div className="mb-3 flex items-center gap-3">
        <h2 className="font-semibold">Settings</h2>
        <div className="ml-auto flex items-center gap-2">
          <span className={`text-sm font-medium ${draft.active ? 'text-green-700' : 'text-gray-500'}`}>{draft.active ? 'Active' : 'Not active'}</span>
          {/* Off: the other fields go back to the saved values and are locked */}
          <Switch checked={draft.active} onChange={(on) => setDraft(on ? { ...draft, active: true } : { ...a, active: false })} label="Automatic archive" />
        </div>
      </div>
      <fieldset disabled={off} className={`grid gap-4 sm:grid-cols-2 ${off ? 'opacity-50' : ''}`}>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-gray-700">Archive location</span>
          <select className={`${field} cursor-pointer disabled:cursor-not-allowed`} value={draft.location} onChange={(e) => setDraft({ ...draft, location: e.target.value })}>
            {usable.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
                {l.status !== 'ok' ? ' (not available)' : ''}
              </option>
            ))}
          </select>
        </label>
        <div>
          <span className="mb-1 block text-sm font-medium text-gray-700">Archive runs at</span>
          <select className={`${field} w-28 cursor-pointer disabled:cursor-not-allowed`} value={draft.runAt} onChange={(e) => setDraft({ ...draft, runAt: e.target.value })}>
            {data.choices.times.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          {overlaps.map((o) => (
            <span key={o} className="mt-1 flex gap-1.5 text-xs text-amber-800">
              <AlertTriangle size={14} className="shrink-0" /> {o}
            </span>
          ))}
        </div>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-gray-700">Archive mail older than</span>
          <select className={`${field} cursor-pointer disabled:cursor-not-allowed`} value={draft.ageYears} onChange={(e) => setDraft({ ...draft, ageYears: Number(e.target.value) })}>
            {data.choices.ages.map((n) => (
              <option key={n} value={n}>
                {years(n)}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium text-gray-700">Delete archived mail</span>
          <select className={`${field} cursor-pointer disabled:cursor-not-allowed`} value={draft.retentionYears} onChange={(e) => setDraft({ ...draft, retentionYears: Number(e.target.value) })}>
            {data.choices.retentions.map((n) => (
              <option key={n} value={n}>
                {n ? `Older than ${years(n)}` : 'Never'}
              </option>
            ))}
          </select>
          <span className={`mt-1 block text-xs ${badKeep ? 'text-red-700' : 'text-amber-800'}`}>
            {badKeep ? 'Must be longer than the archive age.' : 'Deleting archived mail is permanent, proceed with caution!'}
          </span>
        </label>
      </fieldset>
      <div className="mt-4 flex justify-end gap-2">
        {changed && (
          <button className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={() => setDraft(a)}>
            Undo
          </button>
        )}
        <button className={primary} disabled={!changed || badKeep || busy} onClick={save}>
          Save settings
        </button>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- locations + copy (super admin)
type LocForm = { id?: string; name: string; path: string }

function LocationsCard({
  data,
  busy,
  onAdd,
  onEdit,
  onRemove,
  onCopy,
}: {
  data: ArchiveInfo
  busy: boolean
  onAdd: (name: string, path: string) => Promise<boolean>
  onEdit: (id: string, name: string, path: string) => Promise<boolean>
  onRemove: (l: ArchiveLocation) => void
  onCopy: (from: string, to: string) => Promise<boolean>
}) {
  const [copyFrom, setCopyFrom] = useState<ArchiveLocation | null>(null)
  const [target, setTarget] = useState('')
  const [form, setForm] = useState<LocForm | null>(null)
  const activeJob = !!data.copy
  const targets = data.locations.filter((l) => l.status === 'ok' && l.id !== copyFrom?.id)
  const pathOk = !!form && data.allowedPaths.some((p) => form.path.trim().startsWith(`${p}/`) && form.path.trim().length > p.length + 1)

  return (
    <section className={card}>
      <div className="mb-3 flex items-center gap-3">
        <h2 className="font-semibold">Locations</h2>
        <button className={`${outline} ml-auto`} disabled={busy} onClick={() => setForm({ name: '', path: '' })}>
          <FolderPlus size={16} /> Add location
        </button>
      </div>
      <ul className="divide-y divide-gray-100 rounded-xl ring-1 ring-gray-100">
        {data.locations.map((l) => (
          <li key={l.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:gap-3">
            {/* Phone: name, path and status stacked, the buttons on their own line; wider screens: one line */}
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <FolderOpen size={18} className="mt-0.5 shrink-0 text-gray-400" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 font-medium">
                  {l.name}
                  {l.id === data.settings.location && <span className="whitespace-nowrap rounded-full bg-brand-50 px-2 text-xs font-medium leading-5 text-brand-800">In use</span>}
                </div>
                <div className="break-all text-xs text-gray-500 sm:truncate">{l.path}</div>
                {l.status === 'ok' ? (
                  <span className="mt-0.5 inline-flex items-center gap-1 text-sm text-green-700">
                    <CheckCircle2 size={15} /> OK{l.freeBytes !== null && ` · ${bytes(l.freeBytes)} free`}
                  </span>
                ) : (
                  <span className="mt-0.5 inline-flex items-center gap-1 text-sm text-red-700" title={l.detail}>
                    <XCircle size={15} /> {l.status === 'missing' ? 'Not reachable' : 'Read-only'}
                  </span>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center justify-end gap-1">
              <button
                className={outline}
                disabled={busy || activeJob || l.status === 'missing' || data.locations.length < 2}
                onClick={() => {
                  setCopyFrom(l)
                  setTarget('')
                }}
              >
                <Copy size={16} /> Copy to…
              </button>
              <button className="rounded-full p-2 text-gray-600 hover:bg-gray-100 disabled:opacity-40" title="Edit" disabled={busy || activeJob} onClick={() => setForm({ id: l.id, name: l.name, path: l.path })}>
                <Pencil size={17} />
              </button>
              {l.id !== data.settings.location && (
                <button className="rounded-full p-2 text-red-700 hover:bg-red-50 disabled:opacity-40" title="Remove" disabled={busy || activeJob} onClick={() => onRemove(l)}>
                  <Trash2 size={18} />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {/* Add / edit: name + folder path (like backup locations) */}
      <Dialog open={!!form} title={form?.id ? 'Edit location' : 'Add location'} onClose={() => setForm(null)}>
        {form && (
          <form
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault()
              const ok = form.id ? await onEdit(form.id, form.name.trim(), form.path.trim()) : await onAdd(form.name.trim(), form.path.trim())
              if (ok) setForm(null)
            }}
          >
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-gray-700">Name</span>
              <input className={field} placeholder="e.g. Office box" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus maxLength={60} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-gray-700">Folder path</span>
              <input className={`${field} font-mono text-sm`} placeholder={`e.g. ${data.allowedPaths.find((p) => p !== '/archive-locations') ?? '/mnt'}/office-box/mail-archive`} value={form.path} onChange={(e) => setForm({ ...form, path: e.target.value })} maxLength={300} />
              <span className={`mt-1 block text-xs ${form.path && !pathOk ? 'text-red-700' : 'text-gray-500'}`}>Inside: {data.allowedPaths.join(', ')}</span>
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={() => setForm(null)}>
                Cancel
              </button>
              <button className={primary} disabled={!form.name.trim() || !pathOk || busy}>
                {form.id ? 'Save' : 'Add'}
              </button>
            </div>
          </form>
        )}
      </Dialog>

      {/* Pick the target */}
      <Dialog open={!!copyFrom} title={`Copy "${copyFrom?.name}" to…`} onClose={() => setCopyFrom(null)}>
        {copyFrom && (
          <div className="space-y-4">
            {targets.length === 0 ? (
              <p className="rounded-xl bg-gray-50 p-3 text-gray-600">No other location is available right now.</p>
            ) : (
              <div className="space-y-2">
                {targets.map((l) => (
                  <label key={l.id} className={`flex cursor-pointer items-center gap-3 rounded-xl p-3 ring-1 ${target === l.id ? 'bg-brand-50 ring-brand-300' : 'ring-gray-200 hover:bg-gray-50'}`}>
                    <input type="radio" name="target" className="accent-brand-700" checked={target === l.id} onChange={() => setTarget(l.id)} />
                    <span className="flex-1">
                      <span className="block font-medium">{l.name}</span>
                      <span className="block text-xs text-gray-500">{l.path}</span>
                    </span>
                    {l.freeBytes !== null && <span className="text-xs text-gray-500">{bytes(l.freeBytes)} free</span>}
                  </label>
                ))}
              </div>
            )}
            <p className="text-sm text-gray-600">First a quick check. If some files already exist there with different content, you choose what to do. Nothing is deleted from "{copyFrom.name}".</p>
            <div className="flex justify-end gap-2">
              <button className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={() => setCopyFrom(null)}>
                Cancel
              </button>
              <button
                className={primary}
                disabled={!target || busy}
                onClick={async () => {
                  if (await onCopy(copyFrom.id, target)) setCopyFrom(null)
                }}
              >
                Start
              </button>
            </div>
          </div>
        )}
      </Dialog>

    </section>
  )
}

// ---------------------------------------------------------------- copy history (super admin)
const COPY_PHASE: Record<string, { text: string; style: string }> = {
  done: { text: 'Done', style: 'bg-green-50 text-green-700' },
  failed: { text: 'Problem', style: 'bg-red-50 text-red-700' },
  cancelled: { text: 'Cancelled', style: 'bg-gray-100 text-gray-700' },
}
const copySummary = (j: ArchiveCopy) =>
  [
    `${j.copied.toLocaleString()} copied`,
    j.replaced && `${j.replaced} replaced`,
    j.kept && `${j.kept} kept both`,
    j.skipped && `${j.skipped} skipped`,
    `${j.identical.toLocaleString()} already there`,
    j.failed && `${j.failed} failed`,
  ]
    .filter(Boolean)
    .join(' · ')

function CopyHistoryCard({ data, busy, onAnswer, onCancel }: { data: ArchiveInfo; busy: boolean; onAnswer: (choice: 'replace' | 'keep' | 'skip' | 'cancel') => Promise<boolean>; onCancel: () => void }) {
  const [choice, setChoice] = useState<'replace' | 'keep' | 'skip'>('skip')
  const [openId, setOpenId] = useState<string | null>(null)
  const job = data.copy

  return (
    <section className={card}>
      <h2 className="mb-3 font-semibold">Copy history</h2>

      {job && (
        <div className="mb-3 rounded-xl bg-brand-50/50 p-3 text-sm ring-1 ring-brand-100">
          <div className="flex flex-wrap items-center gap-2">
            <Loader2 size={16} className="animate-spin text-brand-700" />
            <b>
              {job.from} → {job.to}
            </b>
            <span className="text-gray-600">
              {
                {
                  checking: `Checking… ${job.checked.toLocaleString()} of ${job.total.toLocaleString()}`,
                  question: 'Waiting for your answer',
                  copying: `Copying… ${(job.copied + job.replaced + job.kept + job.skipped + job.failed).toLocaleString()} of ${(job.toCopy + job.conflicts).toLocaleString()}`,
                  waiting: 'Paused while a backup or the archive runs',
                }[job.phase as 'checking' | 'question' | 'copying' | 'waiting']
              }
            </span>
            <button className="ml-auto rounded-full px-3 py-1 text-red-700 hover:bg-red-50" onClick={onCancel}>
              Cancel
            </button>
          </div>
          {job.phase === 'copying' && job.toCopy + job.conflicts > 0 && (
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white">
              <div
                className="h-full rounded-full bg-brand-700 transition-all"
                style={{ width: `${Math.round(((job.copied + job.replaced + job.kept + job.skipped + job.failed) / (job.toCopy + job.conflicts)) * 100)}%` }}
              />
            </div>
          )}
        </div>
      )}

      {data.copyHistory.length === 0 ? (
        !job && <p className="text-gray-500">No copies yet.</p>
      ) : (
        <ul className="divide-y divide-gray-100 rounded-xl text-sm ring-1 ring-gray-100">
          {data.copyHistory.map((j) => (
            <li key={j.id}>
              <button className="w-full px-3 py-2.5 text-left hover:bg-gray-50" onClick={() => setOpenId(openId === j.id ? null : j.id)}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {j.from} → {j.to}
                  </span>
                  <span className={`rounded-full px-2 text-xs leading-5 ${(COPY_PHASE[j.phase] ?? COPY_PHASE.done).style}`}>{(COPY_PHASE[j.phase] ?? COPY_PHASE.done).text}</span>
                </div>
                <div className="mt-0.5 text-gray-600">{copySummary(j)}</div>
                <div className="mt-0.5 text-xs text-gray-400">
                  {dateTime(j.endedAt ?? j.startedAt)} · {j.by}
                </div>
              </button>
              {openId === j.id && (
                <div className="space-y-1 bg-gray-50 px-3 py-2 text-xs text-gray-600">
                  <div>
                    Started {dateTime(j.startedAt)}
                    {j.endedAt && ` · finished ${dateTime(j.endedAt)}`}
                    {j.choice && ` · duplicates: ${{ replace: 'replaced', keep: 'kept both', skip: 'skipped' }[j.choice]}`}
                  </div>
                  {j.error && <div className="text-red-700">{j.error}</div>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {/* Duplicates: once, for all of them (File Explorer style) */}
      <Dialog open={job?.phase === 'question'} title="Some files already exist" onClose={() => {}}>
        {job?.phase === 'question' && (
          <div className="space-y-4">
            <p className="text-gray-700">
              <b>{job.conflicts.toLocaleString()}</b> file{job.conflicts === 1 ? '' : 's'} already exist in "{job.to}" with different content. {job.toCopy.toLocaleString()} new files will be copied, and{' '}
              {job.identical.toLocaleString()} identical ones are skipped.
            </p>
            <div className="space-y-2">
              {(
                [
                  ['replace', 'Replace them', `The copies from "${job.from}" overwrite the ones in "${job.to}".`],
                  ['keep', 'Keep both', 'The copy gets a new name, e.g. "… (2)". Nothing is overwritten.'],
                  ['skip', 'Skip them', `The files in "${job.to}" stay as they are.`],
                ] as const
              ).map(([value, label, hint]) => (
                <label key={value} className={`flex cursor-pointer gap-3 rounded-xl p-3 ring-1 ${choice === value ? 'bg-brand-50 ring-brand-300' : 'ring-gray-200 hover:bg-gray-50'}`}>
                  <input type="radio" name="choice" className="mt-1 accent-brand-700" checked={choice === value} onChange={() => setChoice(value)} />
                  <span>
                    <span className="block font-medium">{label}</span>
                    <span className="block text-sm text-gray-600">{hint}</span>
                  </span>
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button className="rounded-full px-4 py-2.5 text-red-700 hover:bg-red-50" disabled={busy} onClick={() => onAnswer('cancel')}>
                Cancel copy
              </button>
              <button className={primary} disabled={busy} onClick={() => onAnswer(choice)}>
                Continue
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </section>
  )
}
