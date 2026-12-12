import { CalendarDays, ChevronLeft, ChevronRight, Globe, Plus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { type Occurrence } from '../api/calendar'
import AppLayout from '../components/AppLayout'
import Dialog from '../components/Dialog'
import EventDetails from '../components/calendar/EventDetails'
import EventEditor, { type EditorStart } from '../components/calendar/EventEditor'
import { MonthGrid, TimeGrid } from '../components/calendar/Grids'
import { colourOf } from '../components/calendar/rules'
import { useCalendarAccounts, useHolidays, useMe, useMyZone, useOccurrences, useToken } from '../hooks/useCalendar'
import { useNotice } from '../hooks/useNotice'
import {
  addDays,
  addMinutes,
  addMonths,
  dateKey,
  deviceZone,
  fmtDayLong,
  fmtDayMonth,
  fmtMonthYear,
  fromWall,
  isZone,
  nowWall,
  parseLocal,
  startOfDay,
  startOfMonth,
  startOfWeek,
  zoneLabel,
  zoneList,
  zoneShort,
} from '../utils/calendarTime'

type View = 'day' | 'week' | 'month'
const HIDDEN_KEY = 'calendar.hidden'
const ZONE_ASKED_KEY = 'calendar.zone-asked'
const VIEW_ZONE_KEY = 'calendar.view-zone' // this tab only: look at times in another zone, the account setting stays
const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v)
    } catch {
      /* private mode: just not remembered */
    }
  },
}

export default function CalendarPage() {
  const getToken = useToken()
  const me = useMe()
  const { zone: accountZone } = useMyZone()
  const navigate = useNavigate()
  // The calendar shows (and new or edited times are typed in) the view zone: the account zone unless picked here
  const [viewZone, setViewZone] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(VIEW_ZONE_KEY)
    } catch {
      return null
    }
  })
  const zone = viewZone && isZone(viewZone) ? viewZone : accountZone
  const viewOnly = zone !== accountZone
  function pickView(z: string) {
    const v = z === accountZone ? null : z
    setViewZone(v)
    try {
      if (v) sessionStorage.setItem(VIEW_ZONE_KEY, v)
      else sessionStorage.removeItem(VIEW_ZONE_KEY)
    } catch {
      /* private mode: the pick lasts until reload */
    }
  }
  const { notify, fail } = useNotice()
  const { session, accounts, calendars, error } = useCalendarAccounts()
  const [params, setParams] = useSearchParams()
  const narrow = typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches
  const view = (params.get('view') as View) || (narrow ? 'day' : 'week')
  const today = nowWall(zone)
  const anchor = params.get('date') ? startOfDay(parseLocal(params.get('date')!)) : startOfDay(today)
  const go = (v: View, d: Date) => setParams({ view: v, date: dateKey(d) }, { replace: true })

  const [hidden, setHidden] = useState<string[]>(() => JSON.parse(store.get(HIDDEN_KEY) ?? '[]'))
  const toggle = (id: string) => {
    const next = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id]
    setHidden(next)
    store.set(HIDDEN_KEY, JSON.stringify(next))
  }
  const shown = accounts.filter((a) => !hidden.includes(a.id))

  // What is on screen
  const { days, rangeStart, rangeEnd, title } = useMemo(() => {
    if (view === 'day') return { days: [anchor], rangeStart: anchor, rangeEnd: addDays(anchor, 1), title: fmtDayLong(anchor) }
    if (view === 'week') {
      const s = startOfWeek(anchor)
      const list = Array.from({ length: 7 }, (_, i) => addDays(s, i))
      const e = list[6]
      return { days: list, rangeStart: s, rangeEnd: addDays(s, 7), title: s.getUTCMonth() === e.getUTCMonth() ? fmtMonthYear(s) : `${fmtDayMonth(s)} – ${fmtDayMonth(e)} ${e.getUTCFullYear()}` }
    }
    const s = startOfWeek(startOfMonth(anchor))
    return { days: Array.from({ length: 42 }, (_, i) => addDays(s, i)), rangeStart: s, rangeEnd: addDays(s, 42), title: fmtMonthYear(anchor) }
  }, [view, anchor.getTime()]) // eslint-disable-line react-hooks/exhaustive-deps

  const fromUtc = fromWall(rangeStart, zone)
  const toUtc = fromWall(rangeEnd, zone)
  const { list, isLoading, ready, error: eventsError } = useOccurrences(shown, fromUtc, toUtc, zone)
  const holidays = useHolidays(dateKey(rangeStart), dateKey(addDays(rangeEnd, -1)))
  const problem = error ?? eventsError

  const [open, setOpen] = useState<Occurrence | null>(null)
  // Link from our invitation emails: /calendar?event=<uid>&date=YYYY-MM-DD opens that meeting
  const wanted = params.get('event')
  useEffect(() => {
    if (!wanted || !ready) return
    const hit = list.find((o) => o.event.uid === wanted)
    if (hit) setOpen(hit)
    else notify('This meeting is not in your calendar any more.')
    setParams({ view, date: params.get('date') ?? dateKey(today) }, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, ready, list])
  const [editor, setEditor] = useState<EditorStart | null>(null)
  const [zoneDialog, setZoneDialog] = useState(false)

  const step = (dir: number) => go(view, view === 'day' ? addDays(anchor, dir) : view === 'week' ? addDays(anchor, 7 * dir) : addMonths(startOfMonth(anchor), dir))
  const personal = accounts.find((a) => a.personal)
  const newEvent = (start: Date, allDay: boolean) =>
    personal && setEditor({ mode: 'new', accountId: personal.id, start, end: allDay ? addDays(start, 1) : addMinutes(start, 60), allDay })

  // Device in another time zone than the account: remind once per pair; the change itself is made in Account & security
  const device = deviceZone()
  const [askZone, setAskZone] = useState(false)
  useEffect(() => setAskZone(device !== accountZone && store.get(ZONE_ASKED_KEY) !== `${accountZone}>${device}`), [device, accountZone])

  return (
    <AppLayout>
      <article className="flex min-w-0 flex-1 flex-col bg-white">
        {/* Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-gray-200 px-3 py-2">
          <CalendarDays size={22} className="hidden text-brand-800 sm:block" />
          <button className="rounded-full px-3 py-1.5 font-medium ring-1 ring-gray-200 hover:bg-gray-50" onClick={() => go(view, startOfDay(today))}>
            Today
          </button>
          <button className="rounded-full p-1.5 hover:bg-gray-100" aria-label="Previous" onClick={() => step(-1)}>
            <ChevronLeft size={20} />
          </button>
          <button className="rounded-full p-1.5 hover:bg-gray-100" aria-label="Next" onClick={() => step(1)}>
            <ChevronRight size={20} />
          </button>
          <h1 className="min-w-0 truncate text-base font-semibold sm:text-lg">{title}</h1>
          <div className="ml-auto flex items-center gap-2">
            <button
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs ${viewOnly ? 'bg-amber-100 font-medium text-amber-900' : 'text-gray-600 ring-1 ring-gray-200 hover:bg-gray-100'}`}
              onClick={() => setZoneDialog(true)}
              title="Show times in another time zone"
            >
              <Globe size={14} /> {zoneShort(zone)}
            </button>
            <div className="flex rounded-full bg-gray-100 p-0.5 text-sm">
              {(['day', 'week', 'month'] as View[]).map((v) => (
                <button key={v} className={`rounded-full px-3 py-1 capitalize ${view === v ? 'bg-white font-medium shadow-sm' : 'text-gray-600'}`} onClick={() => go(v, anchor)}>
                  {v}
                </button>
              ))}
            </div>
            <button
              className="inline-flex items-center gap-1.5 rounded-full bg-brand-800 px-3 py-2 font-medium text-white hover:bg-brand-900 sm:px-4"
              onClick={() => newEvent(addMinutes(startOfDay(view === 'day' ? anchor : today), Math.min(23, today.getUTCHours() + 1) * 60), false)}
            >
              <Plus size={18} /> <span className="hidden sm:inline">New event</span>
            </button>
          </div>
        </div>

        {viewOnly && (
          <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 bg-amber-50 px-4 py-1.5 text-sm text-amber-900">
            <span className="flex-1">
              Showing times in <b>{zoneShort(zone)}</b>. Your account time zone is still <b>{zoneShort(accountZone)}</b>.
            </span>
            <button className="rounded-full px-3 py-1 font-medium hover:bg-amber-100" onClick={() => pickView(accountZone)}>
              Back to {zoneShort(accountZone)}
            </button>
          </div>
        )}
        {askZone && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 bg-amber-50 px-4 py-2 text-sm text-amber-900">
            <Globe size={16} />
            <span className="min-w-0 flex-1">
              Your device is on <b>{zoneShort(device)}</b>, but your account is on <b>{zoneShort(accountZone)}</b>. Change your time zone?
            </span>
            <div className="flex gap-2">
              <button
                className="rounded-full px-3 py-1.5 hover:bg-amber-100"
                onClick={() => {
                  store.set(ZONE_ASKED_KEY, `${accountZone}>${device}`)
                  setAskZone(false)
                }}
              >
                Not now
              </button>
              <button className="rounded-full bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-700" onClick={() => navigate('/settings/security#time-zone')}>
                Open settings
              </button>
            </div>
          </div>
        )}
        {session && accounts.length === 0 && (
          <p className="m-3 rounded-xl bg-amber-50 p-3 text-amber-900">
            The calendar is not available for this account ({session.username}). Ask the administrator to give it calendar access in the mail server.
          </p>
        )}
        {problem && <p className="m-3 rounded-xl bg-red-50 p-3 text-red-800">{problem instanceof Error ? problem.message : String(problem)}</p>}

        {/* Calendars on/off */}
        {accounts.length > 1 && (
          <div className="flex shrink-0 flex-wrap gap-1.5 border-b border-gray-100 px-3 py-1.5">
            {accounts.map((a) => {
              const c = colourOf(accounts, a.id)
              const on = !hidden.includes(a.id)
              return (
                <button key={a.id} onClick={() => toggle(a.id)} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ring-1 ${on ? 'ring-gray-200' : 'text-gray-400 ring-gray-100'}`} title={a.email}>
                  <span className={`h-2.5 w-2.5 rounded-full ${on ? c.dot : 'bg-gray-300'}`} />
                  {a.personal ? 'My calendar' : a.label}
                </button>
              )
            })}
          </div>
        )}

        <div className={`relative flex min-h-0 flex-1 flex-col ${isLoading ? 'opacity-70' : ''}`}>
          {view === 'month' ? (
            <MonthGrid
              days={days}
              today={today}
              month={anchor.getUTCMonth()}
              occs={list}
              holidays={holidays}
              accounts={accounts}
              onSlot={newEvent}
              onOpen={setOpen}
              onDay={(d) => go('day', d)}
              me={me.email}
            />
          ) : (
            <TimeGrid days={days} today={today} occs={list} holidays={holidays} accounts={accounts} onSlot={newEvent} onOpen={setOpen} me={me.email} />
          )}
        </div>
      </article>

      <EventDetails
        occ={open}
        all={list}
        accounts={accounts}
        session={session}
        me={me}
        zone={zone}
        getToken={getToken}
        onClose={() => setOpen(null)}
        onEdit={(o) => {
          setOpen(null)
          setEditor({ mode: 'edit', occ: o })
        }}
        onDone={notify}
        onError={fail}
      />
      <EventEditor start={editor} accounts={accounts} calendars={calendars} session={session} me={me} zone={zone} getToken={getToken} onClose={() => setEditor(null)} onDone={notify} onError={() => {}} />

      <Dialog open={zoneDialog} title="Show times in" onClose={() => setZoneDialog(false)}>
        <div className="space-y-3">
          <p className="text-sm text-gray-600">
            Only changes how this calendar shows times, and the clock you type in when you create or edit an event. Your account time zone stays <b>{zoneShort(accountZone)}</b>: change it in
            Account &amp; security.
          </p>
          <select
            className="w-full rounded-xl bg-gray-50 px-3 py-2.5 ring-1 ring-gray-200"
            value={zone}
            onChange={(e) => {
              pickView(e.target.value)
              setZoneDialog(false)
            }}
          >
            {zoneList().map((z) => (
              <option key={z} value={z}>
                {zoneLabel(z)}
                {z === accountZone ? ' · my account' : ''}
              </option>
            ))}
          </select>
          {viewOnly && (
            <button
              className="w-full rounded-full px-4 py-2.5 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50"
              onClick={() => {
                pickView(accountZone)
                setZoneDialog(false)
              }}
            >
              Back to my time zone ({zoneShort(accountZone)})
            </button>
          )}
        </div>
      </Dialog>
    </AppLayout>
  )
}
