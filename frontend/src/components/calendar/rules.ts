// Who may do what with an event, and colours. Same rules as the agreed calendar design:
//  - Personal event / meeting in my calendar: only me (meetings: I'm the organiser, guests only answer)
//  - Team event (team calendar): any member; someone who didn't add it ticks "I understand…" first
//  - Team meeting (team calendar, organised as the team, e.g. sales@): any member, same checkbox rule
//  - Invitation I received: I can't change it, only Accept / Maybe / Decline
import { addedBy, isMeeting, meIn, organizerOf, type CalAccount, type Occurrence } from '../../api/calendar'

const PALETTE = [
  { bg: 'bg-brand-200', text: 'text-brand-900', ring: 'ring-brand-400', dot: 'bg-brand-700', bar: 'border-brand-800' },
  { bg: 'bg-emerald-200', text: 'text-emerald-900', ring: 'ring-emerald-400', dot: 'bg-emerald-600', bar: 'border-emerald-600' },
  { bg: 'bg-amber-200', text: 'text-amber-900', ring: 'ring-amber-400', dot: 'bg-amber-500', bar: 'border-amber-600' },
  { bg: 'bg-violet-200', text: 'text-violet-900', ring: 'ring-violet-400', dot: 'bg-violet-600', bar: 'border-violet-600' },
  { bg: 'bg-rose-200', text: 'text-rose-900', ring: 'ring-rose-400', dot: 'bg-rose-500', bar: 'border-rose-600' },
  { bg: 'bg-cyan-200', text: 'text-cyan-900', ring: 'ring-cyan-400', dot: 'bg-cyan-600', bar: 'border-cyan-600' },
  { bg: 'bg-lime-200', text: 'text-lime-900', ring: 'ring-lime-400', dot: 'bg-lime-600', bar: 'border-lime-600' },
]
export type Colour = (typeof PALETTE)[number]
export function colourOf(accounts: CalAccount[], accountId: string): Colour {
  const i = Math.max(0, accounts.findIndex((a) => a.id === accountId))
  return PALETTE[i % PALETTE.length]
}

export type Access = {
  kind: 'personal' | 'meeting' | 'invited' | 'team' | 'team-meeting' | 'view'
  canEdit: boolean
  needsCheck: boolean // a team member changing something another member added
  creator: { email: string; name: string } | null
}

export function accessOf(o: Occurrence, me: string): Access {
  const e = o.event
  const meeting = isMeeting(e)
  const org = organizerOf(e)
  const creator = addedBy(e).email ? addedBy(e) : null
  if (o.account.personal) {
    if (meeting && org && org.email !== me && meIn(e, me)) return { kind: 'invited', canEdit: false, needsCheck: false, creator }
    if (meeting && org && org.email !== me) return { kind: 'view', canEdit: false, needsCheck: false, creator }
    return { kind: meeting ? 'meeting' : 'personal', canEdit: true, needsCheck: false, creator }
  }
  const team = o.account.email.toLowerCase()
  if (meeting && org && org.email !== team && org.email !== me) return { kind: 'view', canEdit: false, needsCheck: false, creator }
  const needsCheck = !!creator && creator.email.toLowerCase() !== me
  return { kind: meeting ? 'team-meeting' : 'team', canEdit: true, needsCheck, creator }
}

export const STATUS_TEXT: Record<string, string> = { accepted: 'Accepted', declined: 'Declined', tentative: 'Maybe', 'needs-action': 'No answer yet', delegated: 'Delegated' }
