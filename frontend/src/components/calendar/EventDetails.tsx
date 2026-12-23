// Click on an event: details, answer an invitation, edit, delete.
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Bell, CalendarDays, Check, Clock, Copy, Mail, MapPin, Repeat, Users, Video, X, XCircle } from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { calendarApi, destroyEvent, guestsOf, locationOf, mailOf, meIn, organizerOf, P, updateEvent, type CalAccount, type Occurrence } from '../../api/calendar'
import type { Session } from '../../api/jmap'
import { fmtRange, zoneShort } from '../../utils/calendarTime'
import { extractMeetingUrl, openMeetingWithAuth } from '../../utils/meet'
import Dialog from '../Dialog'
import { accessOf, colourOf, STATUS_TEXT } from './rules'

type Props = {
  occ: Occurrence | null
  all: Occurrence[] // what is loaded now, to warn about clashes
  accounts: CalAccount[]
  session: Session | undefined
  me: { email: string; name: string }
  zone: string
  getToken: () => string
  onClose: () => void
  onEdit: (o: Occurrence) => void
  onDone: (message: string) => void
  onError: (e: unknown) => void
}

const linkify = (text: string) =>
  text.split(/(https?:\/\/[^\s]+)/g).map((part, i) =>
    /^https?:\/\//.test(part) ? (
      <a key={i} href={part} target="_blank" rel="noreferrer noopener" className="break-all text-brand-800 underline">
        {part}
      </a>
    ) : (
      part
    ),
  )

export default function EventDetails(props: Props) {
  const { occ, onClose } = props
  return (
    <Dialog open={!!occ} title={occ?.event.title || '(no title)'} onClose={onClose}>
      {occ && <Body key={occ.key} {...props} occ={occ} />}
    </Dialog>
  )
}

function Body({ occ, all, accounts, session, me, zone, getToken, onClose, onEdit, onDone, onError }: Props & { occ: Occurrence }) {
  const qc = useQueryClient()
  const e = occ.event
  const access = accessOf(occ, me.email)
  const org = organizerOf(e)
  const guests = guestsOf(e)
  const mine = meIn(e, me.email)
  const c = colourOf(accounts, occ.account.id)
  const [deleting, setDeleting] = useState(false)
  const [allGuests, setAllGuests] = useState(false)
  const myStatus = mine?.[1].participationStatus ?? 'needs-action'
  // The organiser cancelled it: my copy stays (faded) until I remove it; nothing to answer any more
  const cancelled = e.status === 'cancelled'
  // Removing an invitation I haven't answered: decline first, so the organiser knows
  const declineFirst = !cancelled && access.kind === 'invited' && (myStatus === 'needs-action' || myStatus === 'tentative')
  // My answer, also as our own short email to the organiser
  const tellOrganiser = (answer: 'accepted' | 'declined' | 'tentative') =>
    e.uid && org ? calendarApi.notifyInvite(getToken(), { uid: e.uid, replyTo: org.email, answer }).catch(() => {}) : Promise.resolve()
  const [understood, setUnderstood] = useState(false)
  const [busy, setBusy] = useState(false)
  const [copiedLink, setCopiedLink] = useState(false)
  const loc = locationOf(e)
  const meetUrl = extractMeetingUrl(loc)
  const alerts = Object.values(e.alerts ?? {})
  const clashes = access.kind === 'invited' ? all.filter((o) => o.key !== occ.key && o.event.status !== 'cancelled' && !o.allDay && !occ.allDay && o.startUtc < occ.endUtc && o.endUtc > occ.startUtc) : []
  const series = !!e.recurrenceRules?.length

  async function act(run: () => Promise<void>, message: string) {
    if (!session) return
    setBusy(true)
    try {
      await run()
      await qc.invalidateQueries({ queryKey: ['calendar', 'events'] })
      onDone(message)
      onClose()
    } catch (err) {
      onError(err)
    } finally {
      setBusy(false)
    }
  }

  const answer = (status: 'accepted' | 'tentative' | 'declined') =>
    act(
      async () => {
        await updateEvent(getToken(), session!, occ.account.id, e.id, { [`participants/${mine![0]}/participationStatus`]: status }, true)
        await tellOrganiser(status)
      },
      status === 'accepted' ? 'Accepted. The organiser gets your answer.' : status === 'declined' ? 'Declined. The organiser gets your answer.' : 'Answered Maybe.',
    )

  const remove = () =>
    act(async () => {
      if (declineFirst && mine) {
        await updateEvent(getToken(), session!, occ.account.id, e.id, { [`participants/${mine[0]}/participationStatus`]: 'declined' }, true)
        await tellOrganiser('declined')
      }
      // Meetings I (or my team) organise: guests get a cancellation. An invitation I remove: just gone from my calendar.
      const send = !cancelled && guests.length > 0 && access.kind !== 'invited' && access.kind !== 'view'
      await destroyEvent(getToken(), session!, occ.account.id, e.id, send)
      if (send && e.uid) await calendarApi.notifyInvite(getToken(), { uid: e.uid, cancelled: guests.map(([, p]) => mailOf(p)).filter(Boolean) }).catch(() => {})
      if (access.needsCheck && access.creator) {
        await calendarApi
          .notifyChange(getToken(), { team: occ.account.email, to: access.creator.email, title: e.title || '(no title)', action: 'deleted', when: fmtRange(occ.start, occ.end, occ.allDay) + (occ.allDay ? '' : ` (${zoneShort(zone)})`) })
          .catch(() => {})
      }
    }, cancelled ? 'Removed from your calendar' : declineFirst ? 'Declined and removed. The organiser gets your answer.' : guests.length && access.kind !== 'invited' ? 'Deleted. Guests get a cancellation email.' : access.kind === 'invited' ? 'Removed from your calendar' : 'Event deleted')

  return (
    <div className="space-y-4">
      {/* All guests, in their own pop-up */}
      {allGuests && 
        createPortal(
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" onClick={() => setAllGuests(false)}>
          <div className="flex max-h-[80vh] w-full max-w-sm flex-col rounded-2xl bg-white shadow-xl" onClick={(x) => x.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
              <h3 className="text-lg font-semibold">Guests ({guests.length})</h3>
              <button className="rounded-full p-1.5 hover:bg-gray-100" aria-label="Close" onClick={() => setAllGuests(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 text-sm">
              {org && (
                <div>
                  <div className="mb-1 text-xs uppercase text-gray-500">Organiser</div>
                  <div className="font-medium">{org.name || org.email}</div>
                </div>
              )}
              {(['accepted', 'tentative', 'needs-action', 'declined'] as const).map((st) => {
                const list = guests.filter(([, p]) => (p.participationStatus ?? 'needs-action') === st)
                if (!list.length) return null
                return (
                  <div key={st}>
                    <div className="mb-1 text-xs uppercase text-gray-500">
                      {STATUS_TEXT[st]} ({list.length})
                    </div>
                    {list.map(([id, p]) => (
                      <div key={id} className="truncate py-0.5">
                        {p.name || p.email || p.calendarAddress?.replace(/^mailto:/i, '')}
                      </div>
                    ))}
                  </div>
                )
              })}
            </div>
          </div>
        </div>,
          document.body,
        )}
      <div className="space-y-2 text-sm text-gray-700">
        <div className="flex gap-2">
          <Clock size={16} className="mt-0.5 shrink-0 text-gray-400" />
          <span>
            {fmtRange(occ.start, occ.end, occ.allDay)}
            {!occ.allDay && <span className="text-gray-400"> ({zoneShort(zone)})</span>}
          </span>
        </div>
        {series && (
          <div className="flex gap-2">
            <Repeat size={16} className="mt-0.5 shrink-0 text-gray-400" />
            <span>Repeats {e.recurrenceRules![0].frequency === 'daily' ? 'every day' : e.recurrenceRules![0].frequency === 'weekly' ? 'every week' : 'every month'}</span>
          </div>
        )}
        <div className="flex items-center gap-2">
          <CalendarDays size={16} className="shrink-0 text-gray-400" />
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${c.dot}`} />
          <span>{occ.account.personal ? 'My calendar' : `${occ.account.label} (team)`}</span>
        </div>
        {meetUrl && !cancelled && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void openMeetingWithAuth(meetUrl, getToken(), e.title || undefined).catch(onError)}
              className="inline-flex items-center gap-2 rounded-full bg-brand-800 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-brand-900"
            >
              <Video size={16} /> Join video call
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50"
              onClick={() => {
                void navigator.clipboard?.writeText(meetUrl)
                setCopiedLink(true)
                setTimeout(() => setCopiedLink(false), 1800)
              }}
            >
              {copiedLink ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
              {copiedLink ? 'Copied' : 'Copy link'}
            </button>
          </div>
        )}
        {loc && (
          <div className="flex gap-2">
            <MapPin size={16} className="mt-0.5 shrink-0 text-gray-400" />
            <span className="min-w-0">{linkify(loc)}</span>
          </div>
        )}
        {alerts.length > 0 && (
          <div className="flex gap-2">
            <Bell size={16} className="mt-0.5 shrink-0 text-gray-400" />
            <span>{[alerts.some((a) => a.action === 'display') && 'Pop-up', alerts.some((a) => a.action === 'email') && 'Email'].filter(Boolean).join(' and ')} reminder, {occ.allDay ? '07:00 that day' : '15 min before'}</span>
          </div>
        )}
        {(org || guests.length > 0) && (
          <div className="flex gap-2">
            <Users size={16} className="mt-0.5 shrink-0 text-gray-400" />
            <div className="min-w-0 space-y-0.5">
              {org && (
                <div>
                  <b>{org.name || org.email}</b> <span className="text-gray-400">organiser</span>
                </div>
              )}
              {guests.length > 0 && (
                <div className="pb-1 pt-0.5 text-gray-500">
                  {guests.length} guest{guests.length === 1 ? '' : 's'}:{' '}
                  {(['accepted', 'tentative', 'declined', 'needs-action'] as const)
                    .map((st) => [st, guests.filter(([, p]) => (p.participationStatus ?? 'needs-action') === st).length] as const)
                    .filter(([, n]) => n)
                    .map(([st, n]) => `${n} ${STATUS_TEXT[st].toLowerCase()}`)
                    .join(' · ')}
                </div>
              )}
              {guests.slice(0, 3).map(([id, p]) => (
                <div key={id} className="truncate">
                  {p.name || p.email || p.calendarAddress?.replace(/^mailto:/i, '')} <span className="text-gray-400">· {STATUS_TEXT[p.participationStatus ?? 'needs-action']}</span>
                </div>
              ))}
              {guests.length > 3 && (
                <button className="text-sm font-medium text-brand-800 hover:underline" onClick={() => setAllGuests(true)}>
                  Show all {guests.length} guests
                </button>
              )}
            </div>
          </div>
        )}
        {e.description && <p className="whitespace-pre-wrap rounded-xl bg-gray-50 p-3">{linkify(e.description)}</p>}
        {!occ.account.personal && access.creator && (
          <p className="text-xs text-gray-500">
            Added by {access.creator.name || access.creator.email}
            {e[P.changedBy] && String(e[P.changedBy]).toLowerCase() !== access.creator.email.toLowerCase() ? ` · last changed by ${String(e[P.changedByName] ?? e[P.changedBy])}` : ''}
          </p>
        )}
      </div>

      {cancelled && (
        <div className="flex gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-900">
          <XCircle size={18} className="mt-0.5 shrink-0" />
          <span>
            <b>{org?.name || org?.email || 'The organiser'}</b> cancelled this meeting. It stays here, faded, until you remove it.
          </span>
        </div>
      )}
      {access.kind === 'invited' && mine && !cancelled && (
        <div className="space-y-2 rounded-xl bg-brand-50 p-3">
          <div className="flex items-center gap-2 text-sm text-brand-900">
            <Mail size={16} /> Invitation from {org?.name || org?.email}. Your answer: <b>{STATUS_TEXT[mine[1].participationStatus ?? 'needs-action']}</b>
          </div>
          {clashes.length > 0 && (
            <div className="flex gap-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <span>You already have {clashes.map((x) => `"${x.event.title || '(no title)'}"`).join(', ')} at this time.</span>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {(['accepted', 'tentative', 'declined'] as const).map((s) => (
              <button
                key={s}
                disabled={busy}
                onClick={() => answer(s)}
                className={`rounded-full px-4 py-2 text-sm font-medium ring-1 disabled:opacity-40 ${mine[1].participationStatus === s ? 'bg-brand-800 text-white ring-brand-800' : 'bg-white text-brand-800 ring-brand-200 hover:bg-brand-50'}`}
              >
                {s === 'accepted' ? 'Accept' : s === 'tentative' ? 'Maybe' : 'Decline'}
              </button>
            ))}
          </div>
        </div>
      )}
      {access.kind === 'view' && <p className="rounded-xl bg-gray-50 p-3 text-sm text-gray-600">Only the organiser can change this meeting.</p>}

      {deleting ? (
        <div className="space-y-3 rounded-xl bg-red-50 p-3">
          {cancelled ? (
            <p className="text-sm text-red-900">Remove this cancelled meeting from your calendar?</p>
          ) : access.kind === 'invited' ? (
            <>
              <p className="text-sm text-red-900">
                {declineFirst
                  ? `You haven't ${myStatus === 'tentative' ? 'said yes or no' : 'answered'} yet. Decline and remove? The organiser gets your decline, and the meeting is removed from your calendar.`
                  : myStatus === 'accepted'
                    ? 'You accepted this meeting. Remove it? The organiser is not told and still sees you as Accepted. To let them know, Decline instead.'
                    : 'Remove this meeting from your calendar?'}
              </p>
              {myStatus !== 'declined' && (
                <label className="flex cursor-pointer gap-3 text-sm text-red-900">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-red-700" checked={understood} onChange={(x) => setUnderstood(x.target.checked)} />
                  <span>I understand</span>
                </label>
              )}
            </>
          ) : (
            <p className="text-sm text-red-900">
              Delete {series ? <b>every time this event happens</b> : 'this event'}?
              {guests.length > 0 ? ' Guests get a cancellation email.' : ''}
            </p>
          )}
          {access.needsCheck && access.creator && (
            <label className="flex cursor-pointer gap-3 text-sm text-red-900">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-red-700" checked={understood} onChange={(x) => setUnderstood(x.target.checked)} />
              <span>I understand this event was added by <b>{access.creator.name || access.creator.email}</b>. They get an email that I deleted it.</span>
            </label>
          )}
          <div className="flex justify-end gap-2">
            <button className="rounded-full px-4 py-2 text-gray-700 hover:bg-white" onClick={() => setDeleting(false)}>
              Cancel
            </button>
            <button
              disabled={busy || (!cancelled && access.needsCheck && !understood) || (!cancelled && access.kind === 'invited' && myStatus !== 'declined' && !understood)}
              className="rounded-full bg-red-600 px-5 py-2 font-medium text-white hover:bg-red-700 disabled:opacity-40"
              onClick={remove}
            >
              {busy ? 'Working…' : cancelled || access.kind === 'invited' ? (declineFirst ? 'Decline and remove' : 'Remove') : 'Delete'}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex justify-end gap-2">
          {(access.canEdit || access.kind === 'invited' || cancelled) && (
            <button className="mr-auto rounded-full px-4 py-2.5 text-red-700 hover:bg-red-50" onClick={() => setDeleting(true)}>
              {access.kind === 'invited' || cancelled ? 'Remove' : 'Delete'}
            </button>
          )}
          <button className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onClose}>
            Close
          </button>
          {access.canEdit && !cancelled && (
            <button className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900" onClick={() => onEdit(occ)}>
              Edit
            </button>
          )}
        </div>
      )}
    </div>
  )
}
