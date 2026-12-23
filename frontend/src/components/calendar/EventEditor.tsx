// New / edit event. Times are typed in the viewer's time zone and saved with that zone.
import { useQueryClient } from '@tanstack/react-query'
import { Check, Copy, Video, X } from 'lucide-react'
import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { calendarApi, createEvent, guestsOf, locationOf, mailOf, P, updateEvent, type Alert, type CalAccount, type CalEvent, type Calendar, type Occurrence, type Participant } from '../../api/calendar'
import type { Session } from '../../api/jmap'
import { addDays, addMinutes, addMonths, dateKey, DAY_MS, fromWall, fmtRange, fmtTime, localString, parseDuration, parseLocal, timeKey, toDuration, toWall, zoneShort } from '../../utils/calendarTime'
import { isValidAddress } from '../../utils/format'
import { extractMeetingUrl, newMeetingUrl } from '../../utils/meet'
import Dialog from '../Dialog'
import Switch from '../Switch'
import { accessOf } from './rules'

export type EditorStart =
  | { mode: 'new'; accountId: string; start: Date; end: Date; allDay: boolean }
  | { mode: 'edit'; occ: Occurrence }

type Repeat = 'none' | 'daily' | 'weekly' | 'monthly'
const REMINDER = '-PT15M' // 15 minutes before
const REMINDER_ALL_DAY = 'PT7H' // all-day events: 07:00 that day
const field = 'w-full rounded-xl bg-gray-50 px-3 py-2.5 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200'
const small = 'rounded-xl bg-gray-50 px-3 py-2 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200'
const withDate = (d: string, t: string) => parseLocal(`${d}T${t || '00:00'}:00`)
// Tap anywhere on a date / time field (not only the icon) to open the picker
export const openPicker = (e: { currentTarget: HTMLInputElement }) => {
  try {
    e.currentTarget.showPicker?.()
  } catch {
    /* older browsers: typing still works */
  }
}
const REPEAT_TEXT: Record<Repeat, string> = { none: 'Does not repeat', daily: 'Every day', weekly: 'Every week', monthly: 'Every month' }

type Props = {
  start: EditorStart | null
  accounts: CalAccount[]
  calendars: Record<string, Calendar[]>
  session: Session | undefined
  me: { email: string; name: string }
  zone: string
  getToken: () => string
  onClose: () => void
  onDone: (message: string) => void
  onError: (e: unknown) => void
}

export default function EventEditor(props: Props) {
  return (
    <Dialog open={!!props.start} title={props.start?.mode === 'edit' ? 'Edit event' : 'New event'} onClose={props.onClose}>
      {props.start && <Form key={props.start.mode === 'edit' ? props.start.occ.key : `${props.start.start.getTime()}`} {...props} start={props.start} />}
    </Dialog>
  )
}

function Form({ start, accounts, calendars, session, me, zone, getToken, onClose, onDone, onError }: Props & { start: EditorStart }) {
  const qc = useQueryClient()
  const editing = start.mode === 'edit' ? start.occ : null
  const ev = editing?.event
  const access = editing ? accessOf(editing, me.email) : null

  // First values: a new event from the clicked slot, or the event (its first date, for a series)
  const init = (() => {
    if (!ev) return { s: start.mode === 'new' ? start.start : new Date(), e: start.mode === 'new' ? start.end : new Date(), allDay: start.mode === 'new' && start.allDay }
    const allDay = !!ev.showWithoutTime
    const sUtc = fromWall(parseLocal(ev.start), allDay ? zone : (ev.timeZone ?? zone))
    const dur = parseDuration(ev.duration) || (allDay ? DAY_MS : 3_600_000)
    return { s: toWall(sUtc, zone), e: toWall(sUtc + dur, zone), allDay }
  })()
  const rule = ev?.recurrenceRules?.[0]
  const [accountId, setAccountId] = useState(editing?.account.id ?? (start.mode === 'new' ? start.accountId : accounts[0]?.id))
  const [title, setTitle] = useState(ev?.title ?? '')
  const [allDay, setAllDay] = useState(init.allDay)
  const [sDate, setSDate] = useState(dateKey(init.s))
  const [sTime, setSTime] = useState(timeKey(init.s))
  const [eDate, setEDate] = useState(dateKey(init.allDay ? addDays(init.e, -1) : init.e))
  const [eTime, setETime] = useState(timeKey(init.e))
  const [repeat, setRepeat] = useState<Repeat>((rule?.frequency as Repeat) ?? 'none')
  const [endMode, setEndMode] = useState<'until' | 'count'>(rule?.count ? 'count' : 'until')
  const [until, setUntil] = useState(ev?.[P.lastDate] ? String(ev[P.lastDate]) : rule?.until ? rule.until.slice(0, 10) : dateKey(addDays(init.s, 90)))
  const [count, setCount] = useState(rule?.count ?? 10)
  const [location, setLocation] = useState(ev ? locationOf(ev) : '')
  const [copiedLink, setCopiedLink] = useState(false)
  const meetLink = extractMeetingUrl(location)
  const [description, setDescription] = useState(ev?.description ?? '')
  const [guests, setGuests] = useState<string[]>(ev ? guestsOf(ev).map(([, p]) => (p.email ?? p.calendarAddress?.replace(/^mailto:/i, '') ?? '').toLowerCase()).filter(Boolean) : [])
  const [guestText, setGuestText] = useState('')
  const alerts = Object.values(ev?.alerts ?? {})
  const [popup, setPopup] = useState(ev ? alerts.some((a) => a.action === 'display') : true)
  const [mail, setMail] = useState(ev ? alerts.some((a) => a.action === 'email') : true)
  const [understood, setUnderstood] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [cut, setCut] = useState<string | null>(null)

  const account = accounts.find((a) => a.id === accountId)
  const organiser = account?.personal ? me.email : (account?.email ?? me.email)
  const s = allDay ? withDate(sDate, '00:00') : withDate(sDate, sTime)
  const e = allDay ? addDays(withDate(eDate, '00:00'), 1) : withDate(eDate, eTime)
  // Repeat must be longer than the event: only offer what fits, switch up when the event gets longer
  const length = e.getTime() - s.getTime()
  const allowed: Repeat[] = ['none', ...(length <= DAY_MS ? (['daily'] as Repeat[]) : []), ...(length <= 7 * DAY_MS ? (['weekly'] as Repeat[]) : []), ...(length <= 28 * DAY_MS ? (['monthly'] as Repeat[]) : [])]
  useEffect(() => {
    if (isNaN(length) || allowed.includes(repeat)) return
    const order: Repeat[] = ['daily', 'weekly', 'monthly']
    setRepeat(order.slice(order.indexOf(repeat) + 1).find((r) => allowed.includes(r)) ?? 'none')
  }, [length]) // eslint-disable-line react-hooks/exhaustive-deps
  const timeError = !sDate || !eDate || isNaN(s.getTime()) || isNaN(e.getTime()) ? 'Pick a start and end.' : e <= s ? 'The end must be after the start.' : ''

  function addGuests(text: string) {
    const found = text.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean)
    const bad = found.filter((x) => !isValidAddress(x))
    const good = found.filter((x) => isValidAddress(x) && x !== organiser && !guests.includes(x))
    if (good.length) setGuests([...guests, ...good])
    setGuestText(bad.join(' '))
    setError(bad.length ? `Not an email address: ${bad.join(', ')}` : '')
  }
  const onGuestKey = (k: KeyboardEvent<HTMLInputElement>) => {
    if (['Enter', ',', ';', ' '].includes(k.key) && guestText.trim()) {
      k.preventDefault()
      addGuests(guestText)
    }
  }

  // "Last date": the whole event must end by the end of that day. Finds the last repeat that fits
  // (saved as the limit) and the first one that would run past it (shown in a warning).
  function lastFit() {
    const limit = addDays(withDate(until, '00:00'), 1) // end of the last date
    const len = e.getTime() - s.getTime()
    let fit: Date | null = null
    let dropped: Date | null = null
    for (let i = 0; i < 3000; i++) {
      const st = repeat === 'daily' ? addDays(s, i) : repeat === 'weekly' ? addDays(s, 7 * i) : addMonths(s, i)
      if (st >= limit) break
      if (st.getTime() + len <= limit.getTime()) fit = st
      else {
        dropped = st
        break
      }
    }
    return { fit, dropped, len }
  }
  // Warning text, e.g. "This event repeats every week from Friday to Saturday, starting Friday, 11 Dec 2026. …"
  const F = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...o, timeZone: 'UTC' })
  const dayName = (d: Date) => F({ weekday: 'long' }).format(d)
  const longDate = (d: Date) => F({ weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' }).format(d)
  const ord = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`
  function cutText(dropped: Date, len: number) {
    const endOf = (st: Date) => new Date(st.getTime() + len - (allDay ? DAY_MS : 0)) // all-day: the last day itself
    const end = endOf(s)
    const pattern =
      repeat === 'weekly' ? `every week from ${dayName(s)} to ${dayName(end)}`
      : repeat === 'monthly' ? `every month from the ${ord(s.getUTCDate())} to the ${ord(end.getUTCDate())}`
      : `every day from ${fmtTime(s)} to ${fmtTime(end)}`
    const last = withDate(until, '00:00')
    return `This event repeats ${pattern}, starting ${longDate(s)}. But the last date is ${longDate(last)}, so the event on ${longDate(dropped)} – ${longDate(endOf(dropped))} will be skipped. Continue?`
  }

  function build(): Omit<CalEvent, 'id'> {
    const calId = calendars[accountId!]?.find((c) => c.isDefault)?.id ?? calendars[accountId!]?.[0]?.id ?? (ev ? Object.keys(ev.calendarIds)[0] : undefined)
    if (!calId) throw new Error('This calendar is not ready yet. Close and try again in a moment.')
    const days = Math.max(1, Math.round((e.getTime() - s.getTime()) / DAY_MS))
    const old = Object.values(ev?.participants ?? {})
    const status = (email: string) => old.find((p) => (p.email ?? '').toLowerCase() === email)?.participationStatus
    const participants: Record<string, Participant> | null = guests.length
      ? Object.fromEntries([
          ['org', { '@type': 'Participant', name: account?.personal ? me.name : (account?.label ?? organiser), email: organiser, calendarAddress: `mailto:${organiser}`, roles: { owner: true }, participationStatus: 'accepted', expectReply: false }],
          ...guests.map((g, i) => [`g${i + 1}`, { '@type': 'Participant', email: g, calendarAddress: `mailto:${g}`, roles: { attendee: true }, participationStatus: status(g) ?? 'needs-action', expectReply: true }]),
        ])
      : null
    const alertsOut: Record<string, Alert> = {}
    const offset = allDay ? REMINDER_ALL_DAY : REMINDER
    if (popup) alertsOut.popup = { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset, relativeTo: 'start' } }
    if (mail) alertsOut.mail = { '@type': 'Alert', action: 'email', trigger: { '@type': 'OffsetTrigger', offset, relativeTo: 'start' } }
    return {
      '@type': 'Event',
      calendarIds: { [calId]: true },
      title: title.trim(),
      description: description.trim(),
      locations: location.trim() ? { l1: { '@type': 'Location', name: location.trim() } as { name: string } } : null,
      showWithoutTime: allDay,
      start: allDay ? `${dateKey(s)}T00:00:00` : localString(s),
      timeZone: allDay ? null : zone,
      duration: allDay ? `P${days}D` : toDuration(e.getTime() - s.getTime()),
      recurrenceRules: repeat === 'none' ? null : [{ '@type': 'RecurrenceRule', frequency: repeat, ...(endMode === 'count' ? { count: Math.max(1, Math.min(500, count)) } : { until: localString(lastFit().fit ?? s) }) }],
      alerts: Object.keys(alertsOut).length ? alertsOut : null,
      participants,
      organizerCalendarAddress: participants ? `mailto:${organiser}` : null,
      [P.lastDate]: repeat !== 'none' && endMode === 'until' ? until : null,
    }
  }

  async function save(f?: FormEvent, confirmed = false) {
    f?.preventDefault()
    if (guestText.trim()) addGuests(guestText)
    if (!title.trim()) return setError('Give the event a title.')
    if (timeError) return setError(timeError)
    if (repeat !== 'none' && endMode === 'until' && until < sDate) return setError('The repeat end date is before the start.')
    if (!session) return setError('Still loading, try again in a moment.')
    if (repeat !== 'none' && endMode === 'until') {
      const { fit, dropped, len } = lastFit()
      if (!fit) return setError('The event does not fit before the last date. Pick a later last date.')
      if (dropped && !confirmed) return setCut(cutText(dropped, len))
    }
    setCut(null)
    setBusy(true)
    setError('')
    try {
      const body = build()
      const now = new Date().toISOString()
      if (!editing) {
        const clean = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null)) as Omit<CalEvent, 'id'>
        // ours, so our own invitation emails can find each guest's copy (randomUUID needs https; fallback otherwise)
        const uid = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
        await createEvent(getToken(), session, accountId!, { ...clean, uid, [P.addedBy]: me.email, [P.addedByName]: me.name, [P.changedAt]: now }, guests.length > 0)
        if (guests.length) await calendarApi.notifyInvite(getToken(), { uid, invited: guests }).catch(() => {})
        onDone(guests.length ? `Saved. Invitations sent to ${guests.length} guest${guests.length === 1 ? '' : 's'}.` : 'Event saved')
      } else {
        const { calendarIds: _calendarIds, '@type': _type, ...patch } = body
        void _calendarIds
        void _type
        const wasMeeting = guestsOf(editing.event).length > 0
        await updateEvent(getToken(), session, editing.account.id, editing.event.id, { ...patch, [P.changedBy]: me.email, [P.changedByName]: me.name, [P.changedAt]: now }, wasMeeting || guests.length > 0)
        // Our own emails: new guests are invited, removed ones get a cancellation, the others hear about a real change
        const uid = editing.event.uid
        if (uid && (wasMeeting || guests.length)) {
          const before = guestsOf(editing.event).map(([, p]) => mailOf(p)).filter(Boolean)
          // what guests care about: title, time, place, repeat (not the description or reminders)
          const sig = (x: Partial<CalEvent>) =>
            JSON.stringify([
              x.title ?? '',
              String(x.start ?? '').slice(0, 16),
              parseDuration(x.duration),
              x.showWithoutTime ? null : (x.timeZone ?? null),
              !!x.showWithoutTime,
              locationOf(x as CalEvent),
              (x.recurrenceRules ?? []).map((r) => [r.frequency, r.interval ?? 1, r.count ?? null, r.until?.slice(0, 10) ?? null]),
            ])
          const changed = sig(patch) !== sig(editing.event)
          await calendarApi
            .notifyInvite(getToken(), {
              uid,
              invited: guests.filter((g) => !before.includes(g)),
              cancelled: before.filter((g) => !guests.includes(g)),
              updated: changed ? guests.filter((g) => before.includes(g)) : [],
            })
            .catch(() => {})
        }
        if (access?.needsCheck && access.creator) {
          await calendarApi
            .notifyChange(getToken(), { team: editing.account.email, to: access.creator.email, title: title.trim() || '(no title)', action: 'changed', when: fmtRange(s, e, allDay) + (allDay ? '' : ` (${zoneShort(zone)})`) })
            .catch(() => {})
        }
        onDone(wasMeeting || guests.length ? 'Saved. Guests get the update by email.' : 'Event saved')
      }
      await qc.invalidateQueries({ queryKey: ['calendar', 'events'] })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      onError(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="-mx-1 min-w-0 space-y-3 overflow-x-hidden px-1 py-1" onSubmit={save}>
      <input className={field} placeholder="Title" value={title} onChange={(x) => setTitle(x.target.value)} autoFocus maxLength={200} />

      <label className="block">
        <span className="mb-1 block text-xs text-gray-500">Calendar</span>
        <select className={`${field} disabled:text-gray-500`} value={accountId} disabled={!!editing} onChange={(x) => setAccountId(x.target.value)}>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.personal ? 'My calendar' : `${a.label} (team: ${a.email})`}
            </option>
          ))}
        </select>
        {editing && <span className="mt-1 block text-xs text-gray-400">An event can't move to another calendar. Delete it and add it again there.</span>}
      </label>

      <div className="flex items-center justify-between rounded-xl px-1">
        <span className="text-gray-700">All day</span>
        <Switch checked={allDay} onChange={setAllDay} label="All day" />
      </div>
      <div className={`grid min-w-0 gap-2 ${allDay ? 'grid-cols-2' : 'grid-cols-[minmax(0,1fr)_6.5rem]'}`}>
        <label className="block min-w-0">
          <span className="mb-1 block text-xs text-gray-500">Start date</span>
          <input type="date" onClick={openPicker} className={`${small} w-full min-w-0`} value={sDate} onChange={(x) => {
            const shift = withDate(x.target.value, '00:00').getTime() - withDate(sDate, '00:00').getTime()
            setSDate(x.target.value)
            if (!isNaN(shift) && eDate) setEDate(dateKey(new Date(withDate(eDate, '00:00').getTime() + shift)))
          }} />
        </label>
        {!allDay && (
          <label className="block min-w-0">
            <span className="mb-1 block text-xs text-gray-500">Start time ({zoneShort(zone)})</span>
            <input type="time" onClick={openPicker} className={`${small} w-full min-w-0`} value={sTime} onChange={(x) => {
              const before = withDate(sDate, sTime), after = withDate(sDate, x.target.value)
              setSTime(x.target.value)
              if (!isNaN(after.getTime()) && !isNaN(before.getTime())) {
                const end = addMinutes(withDate(eDate, eTime), (after.getTime() - before.getTime()) / 60_000)
                setEDate(dateKey(end))
                setETime(timeKey(end))
              }
            }} />
          </label>
        )}
        <label className="block min-w-0">
          <span className="mb-1 block text-xs text-gray-500">End date</span>
          <input type="date" onClick={openPicker} className={`${small} w-full min-w-0`} value={eDate} onChange={(x) => setEDate(x.target.value)} />
        </label>
        {!allDay && (
          <label className="block min-w-0">
            <span className="mb-1 block text-xs text-gray-500">End time ({zoneShort(zone)})</span>
            <input type="time" onClick={openPicker} className={`${small} w-full min-w-0`} value={eTime} onChange={(x) => setETime(x.target.value)} />
          </label>
        )}
      </div>

      <label className="block">
        <span className="mb-1 block text-xs text-gray-500">Repeat</span>
        <select className={`${small} w-full min-w-0`} value={repeat} onChange={(x) => setRepeat(x.target.value as Repeat)}>
          {allowed.map((r) => (
            <option key={r} value={r}>
              {REPEAT_TEXT[r]}
            </option>
          ))}
        </select>
      </label>
      {repeat !== 'none' && (
        <div className="space-y-2">
          <span className="block text-xs text-gray-500">Stop repeating</span>
          <div className="flex rounded-full bg-gray-100 p-0.5 text-sm">
            {(['until', 'count'] as const).map((m) => (
              <button key={m} type="button" onClick={() => setEndMode(m)} className={`flex-1 rounded-full px-3 py-1.5 ${endMode === m ? 'bg-white font-medium shadow-sm' : 'text-gray-600'}`}>
                {m === 'until' ? 'On a date' : 'After … times'}
              </button>
            ))}
          </div>
          {endMode === 'until' ? (
            <label className="block">
              <span className="mb-1 block text-xs text-gray-500">Last date</span>
              <input type="date" onClick={openPicker} className={`${small} w-full min-w-0`} value={until} onChange={(x) => setUntil(x.target.value)} />
            </label>
          ) : (
            <label className="block">
              <span className="mb-1 block text-xs text-gray-500">Number of times</span>
              <input type="number" min={1} max={500} className={`${small} w-28`} value={count} onChange={(x) => setCount(Number(x.target.value) || 1)} />
            </label>
          )}
        </div>
      )}
      {editing?.event.recurrenceRules?.length ? <p className="rounded-xl bg-amber-50 p-2.5 text-xs text-amber-900">This is a repeating event: changes apply to every time it happens.</p> : null}

      <div className="space-y-1.5">
        <input className={field} placeholder="Location or video call link (optional)" value={location} onChange={(x) => setLocation(x.target.value)} maxLength={300} />
        {meetLink ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-1 font-medium text-brand-800">
              <Video size={14} /> Video meeting ready
            </span>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-gray-600 hover:bg-gray-100"
              onClick={() => {
                void navigator.clipboard?.writeText(meetLink)
                setCopiedLink(true)
                setTimeout(() => setCopiedLink(false), 1800)
              }}
            >
              {copiedLink ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
              {copiedLink ? 'Copied' : 'Copy link'}
            </button>
            <button
              type="button"
              className="rounded-full px-2.5 py-1 text-gray-500 hover:bg-gray-100 hover:text-red-600"
              onClick={() => setLocation((cur) => cur.replace(meetLink, '').trim())}
            >
              Remove
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-3 py-1.5 text-xs font-medium text-brand-800 hover:bg-brand-100"
            onClick={() => setLocation((cur) => (cur.trim() ? `${cur.trim()} · ${newMeetingUrl()}` : newMeetingUrl()))}
          >
            <Video size={14} /> Add video meeting (Jitsi)
          </button>
        )}
      </div>
      <textarea className={`${field} min-h-20`} placeholder="Description (optional)" value={description} onChange={(x) => setDescription(x.target.value)} maxLength={5000} />

      <div>
        <span className="mb-1 block text-xs text-gray-500">Guests (optional)</span>
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-gray-50 px-2 py-2 ring-1 ring-gray-200 focus-within:bg-white focus-within:ring-2 focus-within:ring-brand-200">
          {guests.map((g) => (
            <span key={g} className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-xs ring-1 ring-gray-200">
              {g}
              <button type="button" aria-label={`Remove ${g}`} onClick={() => setGuests(guests.filter((x) => x !== g))}>
                <X size={12} />
              </button>
            </span>
          ))}
          <input
            className="min-w-40 flex-1 bg-transparent px-1 outline-none"
            placeholder={guests.length ? '' : 'name@company or outside address'}
            value={guestText}
            onChange={(x) => setGuestText(x.target.value)}
            onKeyDown={onGuestKey}
            onBlur={() => guestText.trim() && addGuests(guestText)}
          />
        </div>
        {guests.length > 0 && (
          <p className="mt-1 text-xs text-gray-500">
            Invitations are sent by email from <b>{organiser}</b>{account?.personal ? '' : ', so any member of this team can change the meeting'}.
          </p>
        )}
      </div>

      <div className="space-y-2 rounded-xl p-1">
        <div className="flex items-center justify-between">
          <span className="text-gray-700">Pop-up reminder, {allDay ? '07:00 that day' : '15 min before'}</span>
          <Switch checked={popup} onChange={setPopup} label="Pop-up reminder" />
        </div>
        <div className="flex items-center justify-between">
          <span className="text-gray-700">Email reminder, {allDay ? '07:00 that day' : '15 min before'}</span>
          <Switch checked={mail} onChange={setMail} label="Email reminder" />
        </div>
      </div>

      {access?.needsCheck && access.creator && (
        <label className="flex cursor-pointer gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-amber-700" checked={understood} onChange={(x) => setUnderstood(x.target.checked)} />
          <span>I understand this event was added by <b>{access.creator.name || access.creator.email}</b>. They get an email about my change.</span>
        </label>
      )}

      {(error || timeError) && <p className="rounded-xl bg-red-50 p-3 text-red-800">{error || timeError}</p>}
      {cut && 
        createPortal(
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4" role="alertdialog" aria-modal="true">
          <div className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-5 shadow-xl">
            <h3 className="text-lg font-semibold">Last event will be skipped</h3>
            <p className="text-gray-700">{cut}</p>
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={() => setCut(null)}>
                Cancel
              </button>
              <button type="button" className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900" onClick={() => void save(undefined, true)}>
                Continue
              </button>
            </div>
          </div>
        </div>,
          document.body,
        )}
      <div className="flex justify-end gap-2">
        <button type="button" className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onClose}>
          Cancel
        </button>
        <button disabled={busy || !!timeError || (!!access?.needsCheck && !understood)} className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-40">
          {busy ? 'Saving…' : guests.length && !editing ? 'Save and send' : 'Save'}
        </button>
      </div>
    </form>
  )
}
