// Pop-up reminders, on every page while the mail app is open (email reminders come from the server).
// Checks once a minute; a reminder shows once per event time (remembered on this device).
import { Bell, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import type { Occurrence } from '../../api/calendar'
import { useCalendarAccounts, useMyZone, useOccurrences } from '../../hooks/useCalendar'
import { dateKey, fmtTime, parseDuration } from '../../utils/calendarTime'

const SHOWN_KEY = 'calendar.reminded'
const LATE_MS = 10 * 60_000 // a reminder missed by more than 10 minutes (laptop asleep) is skipped
const HOUR = 3_600_000

function remembered(): string[] {
  try {
    return JSON.parse(localStorage.getItem(SHOWN_KEY) ?? '[]')
  } catch {
    return []
  }
}
function remember(ids: string[]) {
  try {
    localStorage.setItem(SHOWN_KEY, JSON.stringify(ids.slice(-300)))
  } catch {
    /* not remembered */
  }
}

export default function Reminders() {
  const navigate = useNavigate()
  const { zone } = useMyZone()
  const { accounts } = useCalendarAccounts()
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(t)
  }, [])
  const from = Math.floor(now / HOUR) * HOUR - HOUR
  const { list } = useOccurrences(accounts, from, from + 26 * HOUR, zone)
  const [open, setOpen] = useState<{ id: string; o: Occurrence }[]>([])

  const due = useMemo(() => {
    const out: { id: string; o: Occurrence }[] = []
    for (const o of list) {
      if (o.event.status === 'cancelled') continue
      for (const a of Object.values(o.event.alerts ?? {})) {
        if (a.action !== 'display') continue
        const base = a.trigger?.relativeTo === 'end' ? o.endUtc : o.startUtc
        const at = base + parseDuration(a.trigger?.offset)
        if (at <= now && now - at < LATE_MS) out.push({ id: `${o.key}@${o.startUtc}`, o })
      }
    }
    return out
  }, [list, now])

  useEffect(() => {
    const seen = remembered()
    const fresh = due.filter((d) => !seen.includes(d.id))
    if (!fresh.length) return
    remember([...seen, ...fresh.map((d) => d.id)])
    setOpen((cur) => [...cur, ...fresh])
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      for (const { o } of fresh) {
        try {
          new Notification(o.event.title || 'Event', { body: o.allDay ? 'Today' : `${fmtTime(o.start)} – ${fmtTime(o.end)}`, tag: o.key })
        } catch {
          /* some browsers only allow this from a service worker */
        }
      }
    }
  }, [due])

  if (!open.length) return null
  const canAsk = typeof Notification !== 'undefined' && Notification.permission === 'default'
  return (
    <div className="fixed bottom-4 right-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {open.map(({ id, o }) => (
        <div key={id} className="animate-fade-up rounded-2xl bg-white p-4 shadow-xl ring-1 ring-black/10">
          <div className="flex items-start gap-3">
            <Bell size={18} className="mt-0.5 shrink-0 text-brand-800" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{o.event.title || '(no title)'}</div>
              <div className="text-sm text-gray-600">{o.allDay ? 'Today' : `Starts at ${fmtTime(o.start)}`}{o.account.personal ? '' : ` · ${o.account.label}`}</div>
            </div>
            <button className="rounded-full p-1 hover:bg-gray-100" aria-label="Dismiss" onClick={() => setOpen((cur) => cur.filter((x) => x.id !== id))}>
              <X size={16} />
            </button>
          </div>
          <div className="mt-3 flex items-center justify-end gap-2 text-sm">
            {canAsk && (
              <button className="mr-auto text-xs text-brand-800 hover:underline" onClick={() => void Notification.requestPermission()}>
                Also show on my desktop
              </button>
            )}
            <button
              className="rounded-full px-3 py-1.5 font-medium text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50"
              onClick={() => {
                setOpen((cur) => cur.filter((x) => x.id !== id))
                navigate(`/calendar?view=day&date=${dateKey(o.start)}`)
              }}
            >
              Open
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
