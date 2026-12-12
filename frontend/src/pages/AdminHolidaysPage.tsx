import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CalendarHeart, ChevronDown, ChevronLeft, ChevronRight, Copy, Plus, Trash2, X } from 'lucide-react'
import { createPortal } from 'react-dom'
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
const missing = 'ring-2 ring-red-300 bg-red-50' // required field left empty
const card = 'rounded-xl bg-white p-4 shadow-sm ring-1 ring-black/5'
const newId = () => Math.random().toString(36).slice(2, 10)
const blank = (year: number, kind: HolidayItem['kind']): HolidayItem => ({ id: newId(), date: `${year}-01-01`, name: '', kind, follow: true, everyone: true, teams: [], people: [], moves: false })

// "Moves every year" suggestion from the name (the admin's tick is what counts). Allows a letter or two off,
// ignores spaces, dashes and capitals: "Idul Fitr", "Iedul-Fitri" and "IDULFITRI" all match.
const MOVING = ['idulfitri', 'iedulfitri', 'lebaran', 'iduladha', 'iduladha', 'iedualadha', 'imlek', 'nyepi', 'waisak', 'waisyak', 'isramikraj', 'isramiraj', 'maulid', 'muharram', 'tahunbaruislam', 'hijriah', 'wafatisa', 'wafatyesus', 'jumatagung', 'paskah', 'kenaikan']
function distance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}
function guessMoves(name: string) {
  const n = name.toLowerCase().replace(/[^a-z]/g, '')
  return MOVING.some((k) => {
    const allowed = k.length >= 8 ? 2 : k.length >= 5 ? 1 : 0
    for (let len = k.length - allowed; len <= k.length + allowed; len++)
      for (let i = 0; i + len <= n.length; i++) if (distance(n.slice(i, i + len), k) <= allowed) return true
    return false
  })
}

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
  const people = useMemo(
    () => (staff.data ?? []).filter((p) => p.status !== 'left').map((p) => ({ email: p.email.toLowerCase(), name: `${p.firstName} ${p.lastName}`.trim() || p.username })),
    [staff.data],
  )
  const [draft, setDraft] = useState<HolidayItem[]>([])
  const [busy, setBusy] = useState(false)
  const [ticked, setTicked] = useState<string[]>([]) // holidays whose 'Moves every year' the admin set by hand
  const [plan, setPlan] = useState<CopyPlan | null>(null)
  const rename = (id: string, name: string) => set(id, ticked.includes(id) ? { name } : { name, moves: guessMoves(name) })
  const tick = (id: string, moves: boolean) => {
    setTicked((t) => [...t, id])
    set(id, { moves })
  }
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
      await adminApi.saveHolidays(token.current, year, draft.map((h) => ({ ...h, name: h.name.trim(), moves: !!h.moves })))
      await qc.invalidateQueries({ queryKey: ['admin', 'holidays', year] })
      await qc.invalidateQueries({ queryKey: ['calendar', 'holidays'] })
      notify(`Holidays ${year} saved`)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  // Copy from last year: add every holiday whose name is not in this year yet (same day and month,
  // same settings); keep the ones already there. A pop-up shows what happens and what to check first.
  async function copyLastYear() {
    try {
      const last = await adminApi.holidays(token.current, year - 1)
      if (!last.items.length) return notify(`${year - 1} has no holidays to copy`)
      const key = (n: string) => n.trim().toLowerCase()
      const here = new Set(draft.map((h) => key(h.name)))
      const kept = last.items.filter((h) => here.has(key(h.name)))
      const add: (HolidayItem & { from: string })[] = last.items
        .filter((h) => !here.has(key(h.name)))
        .map((h) => {
          let date = `${year}${h.date.slice(4)}`
          if (h.date.slice(5) === '02-29' && !(year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0))) date = `${year}-02-28`
          return { ...h, id: newId(), date, from: h.date, moves: h.moves ?? guessMoves(h.name) }
        })
      if (!add.length) return notify(`Everything from ${year - 1} is already in ${year}`)
      const checks: string[] = []
      for (const h of add) {
        if (h.name.includes(String(year - 1))) checks.push(`"${h.name}": the name still says ${year - 1}. Rename it after copying.`)
        if (h.from.slice(5) === '02-29' && h.date.slice(5) !== '02-29') checks.push(`"${h.name}": 29 Feb does not exist in ${year}, moved to 28 Feb.`)
        const same = [...draft, ...add].filter((x) => x.id !== h.id && x.date === h.date)
        if (same.length) checks.push(`"${h.name}" (${showDate(h.date)}): same date as ${same.map((x) => `"${x.name}"`).join(', ')}. A duplicate?`)
        if (h.moves) checks.push(`"${h.name}" (${showDate(h.date)}): moves every year. Check the date against the SKB.`)
      }
      setPlan({ add, kept, checks })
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
              // phone: a full-width row of two equal buttons under the title; wider screens: on the right
              <div className="grid w-full grid-cols-2 gap-2 sm:ml-auto sm:flex sm:w-auto">
                <button className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 py-2.5 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50" onClick={copyLastYear}>
                  <Copy size={16} /> Copy from {year - 1}
                </button>
                <button
                  disabled={!changed || busy || problems.length > 0}
                  title={problems.length ? 'Every holiday needs a name' : undefined}
                  className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-40"
                  onClick={save}
                >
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
                <div className="space-y-3">
                  {national.map((h) => (
                    // phone: date + bin, then name, then the tick; wider screens: one line
                    <div key={h.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-xl p-3 ring-1 ring-gray-200 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
                      <input type="date" min={`${year}-01-01`} max={`${year}-12-31`} onClick={openPicker} disabled={!canEdit} className={dateField} value={h.date} onChange={(e) => set(h.id, { date: e.target.value })} />
                      <input
                        required
                        disabled={!canEdit}
                        className={`col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto ${nameField} ${h.name.trim() ? '' : missing}`}
                        placeholder="Name (required), e.g. Tahun Baru 2027 Masehi"
                        value={h.name}
                        onChange={(e) => rename(h.id, e.target.value)}
                      />
                      <MovesTick className="col-span-2 row-start-3 sm:col-span-1 sm:row-start-auto" checked={!!h.moves} disabled={!canEdit} onChange={(v) => tick(h.id, v)} />
                      {canEdit ? (
                        <button className="col-start-2 row-start-1 justify-self-end rounded-full p-2 text-gray-500 hover:bg-red-50 hover:text-red-700 sm:col-start-auto sm:row-start-auto" aria-label="Remove" onClick={() => remove(h.id)}>
                          <Trash2 size={16} />
                        </button>
                      ) : (
                        <span className="col-start-2 row-start-1 sm:col-start-auto sm:row-start-auto" />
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
                    <CutiRow
                      key={h.id}
                      item={h}
                      year={year}
                      canEdit={canEdit}
                      teams={(teams.data ?? []).map((t) => t.name.toLowerCase())}
                      people={people}
                      onChange={(patch) => set(h.id, patch)}
                      onRename={(name) => rename(h.id, name)}
                      onTick={(v) => tick(h.id, v)}
                      onRemove={() => remove(h.id)}
                    />
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </article>
      {plan && (
        <CopyPopup
          plan={plan}
          from={year - 1}
          to={year}
          onCancel={() => setPlan(null)}
          onCopy={() => {
            setDraft((d) => [...d, ...plan.add.map(({ from: _from, ...h }) => (void _from, h))])
            setTicked((t) => [...t, ...plan.add.map((h) => h.id)])
            notify(`Copied ${plan.add.length} holiday${plan.add.length === 1 ? '' : 's'} from ${year - 1}. Check the dates, then Save.`)
            setPlan(null)
          }}
        />
      )}
    </AppLayout>
  )
}

type Person = { email: string; name: string }

// One cuti bersama: date, name, Enabled switch; who it is for under "Additional settings" (closed by default)
function CutiRow({ item: h, year, canEdit, teams, people, onChange, onRename, onTick, onRemove }: { item: HolidayItem; year: number; canEdit: boolean; teams: string[]; people: Person[]; onChange: (p: Partial<HolidayItem>) => void; onRename: (name: string) => void; onTick: (v: boolean) => void; onRemove: () => void }) {
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState<'teams' | 'people' | null>(null)
  const nameOf = (email: string) => people.find((p) => p.email === email)?.name ?? email
  const summary = h.everyone ? 'Everyone' : [h.teams.length && `${h.teams.length} team${h.teams.length === 1 ? '' : 's'}`, h.people.length && `${h.people.length} ${h.people.length === 1 ? 'person' : 'people'}`].filter(Boolean).join(', ') || 'Nobody chosen yet'
  const chosen = [...h.teams, ...h.people.map(nameOf)]
  return (
    <div className={`rounded-xl p-3 ring-1 ${h.follow ? 'ring-gray-200' : 'bg-gray-50 ring-gray-100'}`}>
      {/* phone: date + bin, then name, then the switch; wider screens: one line */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
        <input type="date" min={`${year}-01-01`} max={`${year}-12-31`} onClick={openPicker} disabled={!canEdit} className={dateField} value={h.date} onChange={(e) => onChange({ date: e.target.value })} />
        <input
          required
          disabled={!canEdit}
          className={`col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto ${nameField} ${h.name.trim() ? '' : missing}`}
          placeholder="Name (required), e.g. Cuti bersama Idul Fitri 1448 H"
          value={h.name}
          onChange={(e) => onRename(e.target.value)}
        />
        <label className="col-span-2 row-start-3 flex items-center gap-2 py-2 text-sm sm:col-span-1 sm:row-start-auto sm:py-0">
          <Switch checked={h.follow} disabled={!canEdit} onChange={(v) => onChange({ follow: v })} label="Enabled" />
          <span className={h.follow ? 'text-gray-800' : 'text-gray-500'}>{h.follow ? 'Enabled' : 'Disabled'}</span>
        </label>
        {canEdit ? (
          <button className="col-start-2 row-start-1 justify-self-end rounded-full p-2 text-gray-500 hover:bg-red-50 hover:text-red-700 sm:col-start-auto sm:row-start-auto" aria-label="Remove" onClick={onRemove}>
            <Trash2 size={16} />
          </button>
        ) : (
          <span className="col-start-2 row-start-1 sm:col-start-auto sm:row-start-auto" />
        )}
      </div>

      <MovesTick className="mt-1" checked={!!h.moves} disabled={!canEdit} onChange={onTick} />
      {h.follow && (
        <div className="mt-2 border-t border-gray-100 pt-2">
          <button className="flex w-full items-center gap-1.5 py-1.5 text-left text-sm text-gray-600" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            <span className="font-medium text-gray-800">Additional settings</span>
            <span className={`truncate ${!h.everyone && !chosen.length ? 'text-amber-700' : 'text-gray-500'}`}>· For: {summary}</span>
          </button>
          {open && (
            <div className="mt-2 space-y-3 rounded-xl bg-gray-50 p-3 text-sm">
              <div className="flex flex-col gap-2 sm:flex-row sm:gap-5">
                {([true, false] as const).map((all) => (
                  <label key={String(all)} className="flex cursor-pointer items-center gap-2">
                    <input type="radio" className="h-4 w-4 accent-brand-800" disabled={!canEdit} checked={h.everyone === all} onChange={() => onChange({ everyone: all })} />
                    {all ? 'Everyone' : 'Selected teams / people'}
                  </label>
                ))}
              </div>
              {!h.everyone && (
                <>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button disabled={!canEdit} className="rounded-full bg-white px-4 py-2 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50 disabled:opacity-50" onClick={() => setPicking('teams')}>
                      Choose teams ({h.teams.length})
                    </button>
                    <button disabled={!canEdit} className="rounded-full bg-white px-4 py-2 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50 disabled:opacity-50" onClick={() => setPicking('people')}>
                      Choose people ({h.people.length})
                    </button>
                  </div>
                  <p className={`text-xs ${chosen.length ? 'text-gray-600' : 'text-amber-700'}`}>
                    {chosen.length ? `${chosen.slice(0, 4).join(', ')}${chosen.length > 4 ? ` +${chosen.length - 4} more` : ''}` : 'Nobody chosen yet: nobody sees this day.'}
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {picking && (
        <Picker
          title={picking === 'teams' ? 'Choose teams' : 'Choose people'}
          options={picking === 'teams' ? teams.map((t) => ({ id: t, label: t, sub: '' })) : people.map((p) => ({ id: p.email, label: p.name, sub: p.email }))}
          selected={picking === 'teams' ? h.teams : h.people}
          onDone={(ids) => {
            onChange(picking === 'teams' ? { teams: ids } : { people: ids })
            setPicking(null)
          }}
          onCancel={() => setPicking(null)}
        />
      )}
    </div>
  )
}

// Pop-up list with search and checkboxes (fills most of a phone screen; search stays on top)
function Picker({ title, options, selected, onDone, onCancel }: { title: string; options: { id: string; label: string; sub: string }[]; selected: string[]; onDone: (ids: string[]) => void; onCancel: () => void }) {
  const [q, setQ] = useState('')
  const [pick, setPick] = useState<string[]>(selected)
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return s ? options.filter((o) => o.label.toLowerCase().includes(s) || o.sub.toLowerCase().includes(s)) : options
  }, [q, options])
  const toggle = (id: string) => setPick((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]))
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" role="dialog" aria-modal="true" onClick={onCancel}>
      <div className="flex h-[85dvh] w-full flex-col rounded-t-2xl bg-white shadow-xl sm:h-auto sm:max-h-[80vh] sm:max-w-md sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="space-y-3 border-b border-gray-100 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-semibold">{title}</h3>
            <button className="rounded-full p-1.5 hover:bg-gray-100" aria-label="Close" onClick={onCancel}>
              <X size={18} />
            </button>
          </div>
          <input autoFocus className={field} placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="flex items-center gap-3 text-sm">
            <span className="text-gray-500">{pick.length} chosen</span>
            <button className="ml-auto text-brand-800 hover:underline" onClick={() => setPick([...new Set([...pick, ...shown.map((o) => o.id)])])}>
              Select all{q.trim() ? ' shown' : ''}
            </button>
            <button className="text-gray-600 hover:underline" onClick={() => setPick(q.trim() ? pick.filter((id) => !shown.some((o) => o.id === id)) : [])}>
              Clear{q.trim() ? ' shown' : ''}
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {shown.length === 0 && <p className="p-3 text-sm text-gray-500">Nothing found.</p>}
          {shown.map((o) => (
            <label key={o.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 hover:bg-gray-50">
              <input type="checkbox" className="h-4 w-4 accent-brand-800" checked={pick.includes(o.id)} onChange={() => toggle(o.id)} />
              <span className="min-w-0">
                <span className="block truncate">{o.label}</span>
                {o.sub && <span className="block truncate text-xs text-gray-500">{o.sub}</span>}
              </span>
            </label>
          ))}
        </div>
        <div className="flex justify-end gap-2 border-t border-gray-100 p-4">
          <button className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onCancel}>
            Cancel
          </button>
          <button className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900" onClick={() => onDone(pick)}>
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

const showDate = (iso: string) => iso.split('-').reverse().join('/')
type CopyPlan = { add: (HolidayItem & { from: string })[]; kept: HolidayItem[]; checks: string[] }

function MovesTick({ checked, disabled, onChange, className = '' }: { checked: boolean; disabled: boolean; onChange: (v: boolean) => void; className?: string }) {
  return (
    <label className={`flex min-h-10 w-fit cursor-pointer items-center gap-2 whitespace-nowrap py-2 pr-3 text-sm text-gray-600 ${className}`} title="The date changes every year (e.g. Idul Fitri, Imlek). Copying to the next year asks you to check it.">
      <input type="checkbox" className="h-5 w-5 accent-brand-800" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      Moves every year
    </label>
  )
}

// What "Copy from last year" will do: a short summary, details on request; Cancel / Copy always visible
function CopyPopup({ plan, from, to, onCancel, onCopy }: { plan: CopyPlan; from: number; to: number; onCancel: () => void; onCopy: () => void }) {
  const [details, setDetails] = useState(false)
  const nat = plan.add.filter((h) => h.kind === 'national').length
  const cuti = plan.add.length - nat
  const kindText = (h: HolidayItem) => (h.kind === 'national' ? 'national' : 'cuti bersama')
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" role="dialog" aria-modal="true" onClick={onCancel}>
      <div className="flex max-h-[85dvh] w-full flex-col rounded-t-2xl bg-white shadow-xl sm:max-h-[80vh] sm:max-w-lg sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="space-y-2 p-5 pb-3">
          <h3 className="text-lg font-semibold">Copy from {from}?</h3>
          <ul className="list-disc space-y-1 pl-5 text-gray-700">
            <li>
              Adds {[nat && `${nat} national holiday${nat === 1 ? '' : 's'}`, cuti && `${cuti} cuti bersama`].filter(Boolean).join(' and ')}
            </li>
            {plan.kept.length > 0 && <li>{plan.kept.length} already in {to} {plan.kept.length === 1 ? 'is' : 'are'} kept as {plan.kept.length === 1 ? 'it is' : 'they are'}</li>}
          </ul>
          {plan.checks.length > 0 && (
            <p className="flex items-center gap-1.5 text-amber-800">
              <AlertTriangle size={16} /> {plan.checks.length} thing{plan.checks.length === 1 ? '' : 's'} to check
            </p>
          )}
          <button className="flex items-center gap-1 text-sm font-medium text-brand-800 hover:underline" onClick={() => setDetails(!details)}>
            {details ? <ChevronDown size={16} /> : <ChevronRight size={16} />} {details ? 'Hide details' : 'Show details'}
          </button>
        </div>
        {details && (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto border-t border-gray-100 px-5 py-3 text-sm">
            <div>
              <div className="mb-1 text-xs font-medium uppercase text-gray-500">Will be added ({plan.add.length})</div>
              {plan.add.map((h) => (
                <div key={h.id} className="flex flex-wrap gap-x-2 py-0.5">
                  <span className="text-gray-500">
                    {showDate(h.from)} → {showDate(h.date)}
                  </span>
                  <span className="font-medium">{h.name}</span>
                  <span className="text-gray-400">({kindText(h)})</span>
                </div>
              ))}
            </div>
            {plan.kept.length > 0 && (
              <div>
                <div className="mb-1 text-xs font-medium uppercase text-gray-500">Already in {to}, kept ({plan.kept.length})</div>
                <p className="text-gray-700">{plan.kept.map((h) => h.name).join(' · ')}</p>
              </div>
            )}
            {plan.checks.length > 0 && (
              <div>
                <div className="mb-1 text-xs font-medium uppercase text-amber-800">To check ({plan.checks.length})</div>
                {plan.checks.map((c, i) => (
                  <p key={i} className="flex gap-1.5 py-0.5 text-amber-900">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0" /> {c}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2 border-t border-gray-100 p-4">
          <button className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onCancel}>
            Cancel
          </button>
          <button className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900" onClick={onCopy}>
            Copy
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
