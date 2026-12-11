// Day / week view (hours) and month view.
import { useEffect, useRef } from 'react'
import { meIn, type CalAccount, type Holiday, type Occurrence } from '../../api/calendar'
import { addDays, addMinutes, dateKey, DAY_MS, fmtDayMonth, fmtDayName, fmtTime, minutesOfDay, sameDay, startOfDay, WORK_END, WORK_START } from '../../utils/calendarTime'
import { colourOf } from './rules'

const HOUR_PX = 48
const MIN_EVENT_PX = 20

type GridProps = {
  days: Date[] // wall dates (midnight)
  today: Date
  occs: Occurrence[]
  holidays: Holiday[]
  accounts: CalAccount[]
  onSlot: (start: Date, allDay: boolean) => void
  onOpen: (o: Occurrence) => void
  me: string // my email: invitations I declined are shown faded
}
// An invitation I declined (I can change my mind) or a meeting the organiser cancelled: still there, but faded and struck through
const declined = (o: Occurrence, me: string) => o.event.status === 'cancelled' || (o.account.personal && meIn(o.event, me)?.[1].participationStatus === 'declined')
const FADED = 'opacity-50 line-through'

function HolidayChip({ h }: { h: Holiday }) {
  return (
    <div
      className={`truncate rounded px-1.5 py-0.5 text-xs font-medium ${h.kind === 'national' ? 'bg-red-600 text-white' : 'bg-red-50 text-red-700 ring-1 ring-red-200'}`}
      title={h.kind === 'national' ? `National holiday: ${h.name}` : `Cuti bersama: ${h.name}`}
    >
      {h.kind === 'cuti' ? `Cuti bersama · ${h.name}` : h.name}
    </div>
  )
}

function Chip({ o, accounts, onOpen, showTime, me }: { o: Occurrence; accounts: CalAccount[]; onOpen: (o: Occurrence) => void; showTime?: boolean; me: string }) {
  const c = colourOf(accounts, o.account.id)
  return (
    <button
      className={`block w-full truncate rounded border-l-[3px] px-1.5 py-0.5 text-left text-xs ring-1 ${c.bg} ${c.text} ${c.ring} ${c.bar} hover:brightness-95 ${declined(o, me) ? FADED : ''}`}
      onClick={(ev) => {
        ev.stopPropagation()
        onOpen(o)
      }}
      title={`${o.event.status === 'cancelled' ? 'Cancelled: ' : ''}${o.event.title || '(no title)'}`}
    >
      {showTime && !o.allDay && <span className="mr-1 font-medium">{fmtTime(o.start)}</span>}
      {o.event.status === 'cancelled' ? 'Cancelled: ' : ''}
      {o.event.title || '(no title)'}
    </button>
  )
}

// Side-by-side columns for events that overlap
function layout(segs: { o: Occurrence; top: number; bottom: number }[]) {
  const sorted = [...segs].sort((a, b) => a.top - b.top || b.bottom - a.bottom)
  const out: { o: Occurrence; top: number; bottom: number; col: number; cols: number }[] = []
  let group: typeof out = []
  let groupEnd = -1
  const flush = () => {
    const cols = Math.max(1, ...group.map((g) => g.col + 1))
    group.forEach((g) => (g.cols = cols))
    out.push(...group)
    group = []
  }
  for (const s of sorted) {
    if (s.top >= groupEnd && group.length) flush()
    const used = new Set(group.filter((g) => g.bottom > s.top).map((g) => g.col))
    let col = 0
    while (used.has(col)) col++
    group.push({ ...s, col, cols: 1 })
    groupEnd = Math.max(groupEnd, s.bottom)
  }
  if (group.length) flush()
  return out
}

export function TimeGrid({ days, today, occs, holidays, accounts, onSlot, onOpen, me }: GridProps) {
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    scroller.current?.scrollTo({ top: WORK_START * HOUR_PX - 8 })
  }, [days.length])
  const timed = occs.filter((o) => !o.allDay)
  const allDay = occs.filter((o) => o.allDay)
  const nowMin = minutesOfDay(today)
  const cols = `3.5rem repeat(${days.length}, minmax(0, 1fr))`
  // Week view on a phone: each day keeps a readable width and the grid scrolls sideways
  const minWidth = days.length > 1 ? 56 + days.length * 96 : undefined

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-auto">
    <div className="flex min-h-0 flex-1 flex-col" style={{ minWidth }}>
      {/* Day names + all-day row */}
      <div className="grid shrink-0 overflow-y-hidden border-b border-gray-300 bg-white" style={{ gridTemplateColumns: cols, scrollbarGutter: 'stable' }}>
        <div />
        {days.map((d) => {
          const isToday = sameDay(d, today)
          return (
            <div key={dateKey(d)} className="border-l border-gray-300 px-1 py-1.5 text-center">
              <div className="text-xs uppercase text-gray-500">{fmtDayName(d)}</div>
              <div className={`mx-auto mt-0.5 flex h-8 w-8 items-center justify-center rounded-full text-base ${isToday ? 'bg-brand-800 font-semibold text-white' : 'text-gray-800'}`}>{d.getUTCDate()}</div>
            </div>
          )
        })}
        <div className="border-t border-gray-300 py-2 pr-1 text-right text-[10px] text-gray-500">all day</div>
        {days.map((d) => {
          const key = dateKey(d)
          const dayEnd = addDays(d, 1)
          return (
            <div key={key} className="min-h-9 space-y-1 border-l border-t border-gray-300 px-1 py-1.5" onClick={() => onSlot(d, true)}>
              {holidays.filter((h) => h.date === key).map((h) => <HolidayChip key={h.name} h={h} />)}
              {allDay.filter((o) => o.start < dayEnd && o.end > d).map((o) => <Chip key={o.key} o={o} accounts={accounts} onOpen={onOpen} me={me} />)}
            </div>
          )
        })}
      </div>

      {/* Hours */}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" style={{ scrollbarGutter: 'stable' }}>
        <div className="relative grid" style={{ gridTemplateColumns: cols, height: 24 * HOUR_PX }}>
          <div className="relative">
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} className="absolute right-1 -translate-y-1/2 text-[11px] text-gray-600" style={{ top: h * HOUR_PX }}>
                {h ? `${String(h).padStart(2, '0')}:00` : ''}
              </div>
            ))}
          </div>
          {days.map((d) => {
            const dayStart = d.getTime()
            const segs = timed
              .filter((o) => o.start.getTime() < dayStart + DAY_MS && o.end.getTime() > dayStart)
              .map((o) => {
                const top = Math.max(0, (o.start.getTime() - dayStart) / 60_000)
                const bottom = Math.min(1440, Math.max(top + 15, (o.end.getTime() - dayStart) / 60_000))
                return { o, top, bottom }
              })
            const isToday = sameDay(d, today)
            return (
              <div
                key={dateKey(d)}
                className="relative border-l border-gray-300"
                onClick={(ev) => {
                  const rect = (ev.currentTarget as HTMLDivElement).getBoundingClientRect()
                  const mins = Math.floor(((ev.clientY - rect.top) / HOUR_PX) * 2) * 30
                  onSlot(addMinutes(startOfDay(d), Math.max(0, Math.min(1410, mins))), false)
                }}
              >
                {/* outside working hours: light grey */}
                <div className="pointer-events-none absolute inset-x-0 top-0 bg-gray-100" style={{ height: WORK_START * HOUR_PX }} />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gray-100" style={{ top: WORK_END * HOUR_PX }} />
                {Array.from({ length: 24 }, (_, h) => (
                  <div key={h}>
                    <div className="pointer-events-none absolute inset-x-0 border-t border-gray-300" style={{ top: h * HOUR_PX }} />
                    <div className="pointer-events-none absolute inset-x-0 border-t border-dashed border-gray-200" style={{ top: h * HOUR_PX + HOUR_PX / 2 }} />
                  </div>
                ))}
                {layout(segs).map(({ o, top, bottom, col, cols: n }) => {
                  const c = colourOf(accounts, o.account.id)
                  const height = Math.max(MIN_EVENT_PX, ((bottom - top) / 60) * HOUR_PX - 2)
                  return (
                    <button
                      key={o.key + dateKey(d)}
                      className={`absolute overflow-hidden rounded-md border-l-[3px] px-1.5 py-0.5 text-left text-xs shadow-sm ring-1 ${c.bg} ${c.text} ${c.ring} ${c.bar} hover:z-10 hover:brightness-95 ${declined(o, me) ? FADED : ''}`}
                      style={{ top: (top / 60) * HOUR_PX + 1, height, left: `calc(${(col / n) * 100}% + 2px)`, width: `calc(${100 / n}% - 4px)` }}
                      onClick={(ev) => {
                        ev.stopPropagation()
                        onOpen(o)
                      }}
                      title={`${o.event.status === 'cancelled' ? 'Cancelled: ' : ''}${o.event.title || '(no title)'}`}
                    >
                      <div className="truncate font-medium">
                        {o.event.status === 'cancelled' ? 'Cancelled: ' : ''}
                        {o.event.title || '(no title)'}
                      </div>
                      {height > 30 && (
                        <div className="truncate opacity-80">
                          {fmtTime(o.start)} – {fmtTime(o.end)}
                        </div>
                      )}
                    </button>
                  )
                })}
                {isToday && (
                  <div className="pointer-events-none absolute inset-x-0 z-20 flex items-center" style={{ top: (nowMin / 60) * HOUR_PX }}>
                    <div className="-ml-1 h-2 w-2 rounded-full bg-red-500" />
                    <div className="h-px flex-1 bg-red-500" />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
    </div>
  )
}

export function MonthGrid({ days, today, month, occs, holidays, accounts, onSlot, onOpen, onDay, me }: GridProps & { month: number; onDay: (d: Date) => void }) {
  const MAX = 3
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid shrink-0 grid-cols-7 border-b border-gray-300 bg-white">
        {days.slice(0, 7).map((d) => (
          <div key={dateKey(d)} className="py-1.5 text-center text-xs uppercase text-gray-500">
            {fmtDayName(d)}
          </div>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6 overflow-y-auto">
        {days.map((d) => {
          const key = dateKey(d)
          const end = addDays(d, 1)
          const items = occs.filter((o) => o.start < end && (o.end > d || (o.start >= d && o.start < end)))
          const hs = holidays.filter((h) => h.date === key)
          const isToday = sameDay(d, today)
          const shown = Math.max(0, MAX - hs.length)
          return (
            <div
              key={key}
              className={`min-h-24 space-y-0.5 border-b border-l border-gray-300 p-1 ${d.getUTCMonth() === month ? 'bg-white' : 'bg-gray-100'}`}
              onClick={() => onSlot(addMinutes(d, 9 * 60), false)}
            >
              <button
                className={`mb-0.5 flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs hover:underline ${isToday ? 'bg-brand-800 font-semibold text-white' : d.getUTCMonth() === month ? 'text-gray-800 hover:bg-brand-100' : 'text-gray-400 hover:bg-brand-100'}`}
                onClick={(ev) => {
                  ev.stopPropagation()
                  onDay(d)
                }}
                title={`Open ${fmtDayMonth(d)} in day view`}
              >
                {d.getUTCDate()}
              </button>
              {hs.map((h) => <HolidayChip key={h.name} h={h} />)}
              {items.slice(0, shown).map((o) => <Chip key={o.key} o={o} accounts={accounts} onOpen={onOpen} showTime me={me} />)}
              {items.length > shown && (
                <button
                  className="w-full rounded px-1.5 text-left text-xs text-gray-600 hover:bg-gray-100"
                  onClick={(ev) => {
                    ev.stopPropagation()
                    onDay(d)
                  }}
                >
                  +{items.length - shown} more
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
