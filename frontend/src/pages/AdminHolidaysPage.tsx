import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarHeart, ChevronLeft, ChevronRight, Copy, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from 'react-oidc-context'
import { adminApi, type HolidayItem } from '../api/admin'
import AppLayout from '../components/AppLayout'
import Switch from '../components/Switch'
import { openPicker } from '../components/calendar/EventEditor'
import { useConfirm } from '../hooks/useConfirm'
import { useNotice } from '../hooks/useNotice'
import { useRoles } from '../hooks/useRoles'

// Admin › Holidays: national holidays (red, everyone) and cuti bersama (lighter, labelled).
// Cuti bersama: the company ticks the ones it follows, for everyone or only some teams / people.
const base = 'rounded-xl bg-gray-50 px-3 py-2 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200'
const field = `w-full ${base}`
const dateField = `w-40 flex-none sm:w-44 ${base}`
const nameField = `min-w-0 flex-1 ${base}`
const card = 'rounded-xl bg-white p-4 shadow-sm ring-1 ring-black/5'
const newId = () => Math.random().toString(36).slice(2, 10)
const blank = (year: number, kind: HolidayItem['kind']): HolidayItem => ({ id: newId(), date: `${year}-01-01`, name: '', kind, follow: true, everyone: true, teams: [], people: [] })

export default function AdminHolidaysPage() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  const roles = useRoles()
  const canEdit = roles.includes('mail-super-admin') || roles.includes('mail-admin')
  const qc = useQueryClient()
  const { notify, fail } = useNotice()
  const confirm = useConfirm()
  const [year, setYear] = useState(new Date().getFullYear() + (new Date().getMonth() >= 9 ? 1 : 0))
  const { data, isLoading, error } = useQuery({ queryKey: ['admin', 'holidays', year], queryFn: () => adminApi.holidays(token.current, year) })
  const teams = useQuery({ queryKey: ['admin', 'shared'], queryFn: () => adminApi.listShared(token.current), enabled: canEdit })
  const staff = useQuery({ queryKey: ['admin', 'staff', ''], queryFn: () => adminApi.listStaff(token.current), enabled: canEdit })
  const [draft, setDraft] = useState<HolidayItem[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => setDraft(data?.items ?? []), [data])
  const changed = JSON.stringify(draft) !== JSON.stringify(data?.items ?? [])

  const national = draft.filter((h) => h.kind === 'national').sort((a, b) => a.date.localeCompare(b.date))
  const cuti = draft.filter((h) => h.kind === 'cuti').sort((a, b) => a.date.localeCompare(b.date))
  const set = (id: string, patch: Partial<HolidayItem>) => setDraft((d) => d.map((h) => (h.id === id ? { ...h, ...patch } : h)))
  const remove = (id: string) => setDraft((d) => d.filter((h) => h.id !== id))
  const problems = draft.filter((h) => !h.name.trim() || !h.date.startsWith(`${year}-`))

  async function moveYear(dir: number) {
    if (changed && !(await confirm({ title: 'Leave without saving?', message: `Your changes to ${year} are not saved.`, confirmText: 'Leave', danger: true }))) return
    setYear(year + dir)
  }

  async function save() {
    setBusy(true)
    try {
      await adminApi.saveHolidays(token.current, year, draft.map((h) => ({ ...h, name: h.name.trim() })))
      await qc.invalidateQueries({ queryKey: ['admin', 'holidays', year] })
      await qc.invalidateQueries({ queryKey: ['calendar', 'holidays'] })
      notify(`Holidays ${year} saved`)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  // Copy from last year: who each cuti bersama applies to (same name); for an empty year, the whole list as a start
  async function copyLastYear() {
    try {
      const last = await adminApi.holidays(token.current, year - 1)
      if (!last.items.length) return notify(`${year - 1} has no holidays to copy`)
      if (!draft.length) {
        const ok = await confirm({
          title: `Start from the ${year - 1} list?`,
          message: `The ${last.items.length} holidays of ${year - 1} are copied with the same day and month in ${year}. Many holidays (Islamic, Chinese, Hindu and Buddhist ones) move every year: check every date against the SKB before saving.`,
          confirmText: 'Copy',
        })
        if (ok) setDraft(last.items.map((h) => ({ ...h, id: newId(), date: `${year}${h.date.slice(4)}` })))
        return
      }
      let n = 0
      setDraft((d) =>
        d.map((h) => {
          const m = h.kind === 'cuti' ? last.items.find((x) => x.kind === 'cuti' && x.name.trim().toLowerCase() === h.name.trim().toLowerCase()) : undefined
          if (!m) return h
          n++
          return { ...h, follow: m.follow, everyone: m.everyone, teams: m.teams, people: m.people }
        }),
      )
      notify(n ? `Copied the choices of ${n} cuti bersama from ${year - 1}` : `No cuti bersama with the same name in ${year - 1}`)
    } catch (e) {
      fail(e)
    }
  }

  return (
    <AppLayout>
      <article className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-4xl animate-fade-up space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <CalendarHeart size={24} className="text-brand-800" />
            <h1 className="text-xl font-semibold">Holidays</h1>
            <div className="flex items-center gap-1 rounded-full bg-white px-1 py-0.5 shadow-sm ring-1 ring-black/5">
              <button className="rounded-full p-1.5 hover:bg-gray-100" aria-label="Previous year" onClick={() => moveYear(-1)}>
                <ChevronLeft size={18} />
              </button>
              <span className="w-12 text-center font-semibold">{year}</span>
              <button className="rounded-full p-1.5 hover:bg-gray-100" aria-label="Next year" onClick={() => moveYear(1)}>
                <ChevronRight size={18} />
              </button>
            </div>
            {canEdit && (
              <div className="ml-auto flex gap-2">
                <button className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50" onClick={copyLastYear}>
                  <Copy size={16} /> Copy from {year - 1}
                </button>
                <button disabled={!changed || busy || problems.length > 0} className="rounded-full bg-brand-800 px-5 py-2 font-medium text-white hover:bg-brand-900 disabled:opacity-40" onClick={save}>
                  {busy ? 'Saving…' : 'Save'}
                </button>
              </div>
            )}
          </div>
          <p className="text-sm text-gray-600">
            Enter the holidays from the SKB 3 Menteri for {year}. Idul Fitri and Idul Adha can be moved later by a decision of the Minister of Religious Affairs: update the dates
            here when that happens. Everyone sees national holidays; cuti bersama only show when ticked, for the people chosen.
          </p>
          {error && <p className="rounded-xl bg-red-50 p-3 text-red-800">{error instanceof Error ? error.message : String(error)}</p>}
          {problems.length > 0 && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">Every holiday needs a name and a date in {year}.</p>}
          {isLoading && <div className="h-40 animate-pulse rounded-xl bg-white" />}

          {!isLoading && (
            <>
              <section className={card}>
                <div className="mb-3 flex items-center gap-2">
                  <span className="h-3 w-3 rounded-sm bg-red-600" />
                  <h2 className="font-semibold">National holidays</h2>
                  <span className="text-sm text-gray-500">{national.length}</span>
                  {canEdit && (
                    <button className="ml-auto inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm text-brand-800 hover:bg-brand-50" onClick={() => setDraft((d) => [...d, blank(year, 'national')])}>
                      <Plus size={16} /> Add
                    </button>
                  )}
                </div>
                {national.length === 0 && <p className="text-sm text-gray-500">None yet.</p>}
                <div className="space-y-2">
                  {national.map((h) => (
                    <div key={h.id} className="flex items-center gap-2">
                      <input type="date" min={`${year}-01-01`} max={`${year}-12-31`} onClick={openPicker} disabled={!canEdit} className={dateField} value={h.date} onChange={(e) => set(h.id, { date: e.target.value })} />
                      <input disabled={!canEdit} className={nameField} placeholder="e.g. Tahun Baru 2027 Masehi" value={h.name} onChange={(e) => set(h.id, { name: e.target.value })} />
                      {canEdit && (
                        <button className="rounded-full p-2 text-gray-500 hover:bg-red-50 hover:text-red-700" aria-label="Remove" onClick={() => remove(h.id)}>
                          <Trash2 size={16} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </section>

              <section className={card}>
                <div className="mb-3 flex items-center gap-2">
                  <span className="h-3 w-3 rounded-sm bg-red-100 ring-1 ring-red-300" />
                  <h2 className="font-semibold">Cuti bersama</h2>
                  <span className="text-sm text-gray-500">{cuti.length}</span>
                  {canEdit && (
                    <button className="ml-auto inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm text-brand-800 hover:bg-brand-50" onClick={() => setDraft((d) => [...d, blank(year, 'cuti')])}>
                      <Plus size={16} /> Add
                    </button>
                  )}
                </div>
                {cuti.length === 0 && <p className="text-sm text-gray-500">None yet.</p>}
                <div className="space-y-3">
                  {cuti.map((h) => (
                    <div key={h.id} className={`space-y-2 rounded-xl p-3 ring-1 ${h.follow ? 'ring-gray-200' : 'bg-gray-50 ring-gray-100'}`}>
                      <div className="flex items-center gap-2">
                        <input type="date" min={`${year}-01-01`} max={`${year}-12-31`} onClick={openPicker} disabled={!canEdit} className={dateField} value={h.date} onChange={(e) => set(h.id, { date: e.target.value })} />
                        <input disabled={!canEdit} className={nameField} placeholder="e.g. Cuti bersama Idul Fitri 1448 H" value={h.name} onChange={(e) => set(h.id, { name: e.target.value })} />
                        {canEdit && (
                          <button className="rounded-full p-2 text-gray-500 hover:bg-red-50 hover:text-red-700" aria-label="Remove" onClick={() => remove(h.id)}>
                            <Trash2 size={16} />
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-sm">
                        <label className="flex items-center gap-2">
                          <Switch checked={h.follow} disabled={!canEdit} onChange={(v) => set(h.id, { follow: v })} label="Company follows it" />
                          <span className={h.follow ? 'text-gray-800' : 'text-gray-500'}>{h.follow ? 'Company follows it (shown)' : 'Not followed (hidden)'}</span>
                        </label>
                        {h.follow && (
                          <select disabled={!canEdit} className="rounded-xl bg-gray-50 px-3 py-1.5 ring-1 ring-gray-200" value={h.everyone ? 'all' : 'some'} onChange={(e) => set(h.id, { everyone: e.target.value === 'all' })}>
                            <option value="all">For everyone</option>
                            <option value="some">Only some teams / people</option>
                          </select>
                        )}
                      </div>
                      {h.follow && !h.everyone && (
                        <Targets
                          item={h}
                          canEdit={canEdit}
                          teams={(teams.data ?? []).map((t) => t.name.toLowerCase())}
                          people={(staff.data ?? []).filter((p) => p.status !== 'left').map((p) => ({ email: p.email.toLowerCase(), name: `${p.firstName} ${p.lastName}`.trim() || p.username }))}
                          onChange={(patch) => set(h.id, patch)}
                        />
                      )}
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </article>
    </AppLayout>
  )
}

// Teams (shared accounts) and people a cuti bersama applies to
function Targets({ item, canEdit, teams, people, onChange }: { item: HolidayItem; canEdit: boolean; teams: string[]; people: { email: string; name: string }[]; onChange: (p: Partial<HolidayItem>) => void }) {
  const [q, setQ] = useState('')
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return []
    return people.filter((p) => !item.people.includes(p.email) && (p.email.includes(s) || p.name.toLowerCase().includes(s))).slice(0, 6)
  }, [q, people, item.people])
  const nameOf = (email: string) => people.find((p) => p.email === email)?.name ?? email
  return (
    <div className="space-y-2 rounded-xl bg-gray-50 p-3 text-sm">
      <div>
        <div className="mb-1 text-xs text-gray-500">Teams</div>
        <div className="flex flex-wrap gap-1.5">
          {teams.length === 0 && <span className="text-xs text-gray-400">No shared accounts.</span>}
          {teams.map((t) => {
            const on = item.teams.includes(t)
            return (
              <button
                key={t}
                disabled={!canEdit}
                className={`rounded-full px-2.5 py-1 text-xs ring-1 ${on ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white ring-gray-200 hover:bg-gray-100'}`}
                onClick={() => onChange({ teams: on ? item.teams.filter((x) => x !== t) : [...item.teams, t] })}
              >
                {t}
              </button>
            )
          })}
        </div>
      </div>
      <div>
        <div className="mb-1 text-xs text-gray-500">People</div>
        <div className="flex flex-wrap gap-1.5">
          {item.people.map((e) => (
            <span key={e} className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs ring-1 ring-gray-200" title={e}>
              {nameOf(e)}
              {canEdit && (
                <button aria-label={`Remove ${e}`} onClick={() => onChange({ people: item.people.filter((x) => x !== e) })}>
                  <X size={12} />
                </button>
              )}
            </span>
          ))}
        </div>
        {canEdit && (
          <div className="relative mt-1.5">
            <input className={field} placeholder="Type a name to add someone" value={q} onChange={(e) => setQ(e.target.value)} />
            {matches.length > 0 && (
              <div className="absolute z-10 mt-1 w-full overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-black/10">
                {matches.map((p) => (
                  <button
                    key={p.email}
                    className="block w-full px-3 py-2 text-left hover:bg-gray-50"
                    onClick={() => {
                      onChange({ people: [...item.people, p.email] })
                      setQ('')
                    }}
                  >
                    {p.name} <span className="text-gray-400">{p.email}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {item.teams.length === 0 && item.people.length === 0 && <p className="text-xs text-amber-700">Nobody chosen yet: nobody sees this day.</p>}
    </div>
  )
}
