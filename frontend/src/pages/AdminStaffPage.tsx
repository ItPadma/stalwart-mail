import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Ban, Check, CheckCircle2, Copy, Download, Globe, HardDrive, KeyRound, LockOpen, LogOut, Mail, MoreVertical, RotateCcw, Search, ShieldCheck, Smartphone, UserPlus, Users } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { useAuth } from 'react-oidc-context'
import { adminApi, givableRoles, ROLE_LABEL, type AppPassword, type CreatedStaff, type StaffMember, type StaffRole } from '../api/admin'
import AppLayout from '../components/AppLayout'
import Avatar from '../components/Avatar'
import Dialog from '../components/Dialog'
import Menu, { type MenuItem } from '../components/Menu'
import { OWN_DOMAIN } from '../config'
import { useConfirm } from '../hooks/useConfirm'
import { useNotice } from '../hooks/useNotice'
import { useRoles } from '../hooks/useRoles'
import { MB } from '../utils/format'
import { DEFAULT_ZONE, zoneLabel, zoneList, zoneShort } from '../utils/calendarTime'

const GB = 1024 * MB
const gb = (bytes: number) => (bytes / GB).toFixed(bytes >= 10 * GB ? 0 : 1)
const QUOTA_CHOICES = [1, 2, 5, 10]
const FULL_AT = 0.9 // a new size must leave the mailbox below 90% full (same as the red bar)
const tooSmall = (sizeGB: number, usedBytes: number) => usedBytes >= sizeGB * GB * FULL_AT
const fullName = (p: StaffMember) => `${p.firstName} ${p.lastName}`.trim() || p.username

const STATUS = {
  active: { text: 'Active', style: 'bg-green-50 text-green-700' },
  disabled: { text: 'Suspended', style: 'bg-amber-50 text-amber-800' },
  left: { text: 'Deactivated', style: 'bg-gray-200 text-gray-700' },
} as const

// "Sari Dewi" -> "sari.dewi" (same rule as the backend)
const suggestUsername = (first: string, last: string) =>
  [first, last]
    .map((s) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ''))
    .filter(Boolean)
    .join('.')

type Pending =
  | { kind: 'disable' | 'enable' | 'leaver' | 'reset' | 'reactivate'; person: StaffMember }
  | { kind: 'quota'; person: StaffMember }
  | null

export default function AdminStaffPage() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  const roles = useRoles()
  const isSuper = roles.includes('mail-super-admin')
  const isAdmin = isSuper || roles.includes('mail-admin')
  // Staff (0) -> Helpdesk, Monitoring, Auditor (1) -> Admin (2) -> Super admin (3): you manage only people below you;
  // a super admin may also manage another super admin. The server checks the same rule.
  const myLevel = isSuper ? 3 : isAdmin ? 2 : roles.some((r) => ['mail-helpdesk', 'mail-monitoring', 'mail-auditor'].includes(r)) ? 1 : 0
  const canManage = (p: StaffMember) => myLevel > (p.level ?? 0) || (myLevel === 3 && p.level === 3)
  const myEmail = String(auth.user?.profile.email ?? '').toLowerCase()
  const qc = useQueryClient()
  const { notify, fail } = useNotice()
  const confirm = useConfirm()

  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)
  const [pending, setPending] = useState<Pending>(null)
  const [busy, setBusy] = useState(false)
  const [password, setPassword] = useState<CreatedStaff | null>(null)
  const [recovery, setRecovery] = useState<{ person: StaffMember; email: string } | null>(null)
  const [apps, setApps] = useState<StaffMember | null>(null)
  const [roleFor, setRoleFor] = useState<StaffMember | null>(null)
  const [zoneFor, setZoneFor] = useState<{ person: StaffMember; zone: string } | null>(null)

  const { data: staff = [], isLoading, error } = useQuery({
    queryKey: ['admin', 'staff', query],
    queryFn: () => adminApi.listStaff(token.current, query),
  })
  const reload = () => qc.invalidateQueries({ queryKey: ['admin', 'staff'] })

  async function run(action: () => Promise<unknown>, message: string) {
    setBusy(true)
    try {
      await action()
      reload()
      notify(message)
      setPending(null)
      return true
    } catch (e) {
      fail(e)
      return false
    } finally {
      setBusy(false)
    }
  }

  // Super admin only: download a deactivated person's mailbox (.zip of .eml files)
  async function exportMailbox(p: StaffMember) {
    const ok = await confirm({
      title: 'Export mailbox?',
      message: (
        <>
          You get a .zip with every email of {p.email}, including attachments. It contains personal data: give it only to the right person, keep it off shared
          drives, and delete it when done. This export is logged.
        </>
      ),
      confirmText: 'Export',
    })
    if (!ok) return
    try {
      const { url } = await adminApi.exportLink(token.current, p.id)
      const a = document.createElement('a')
      a.href = url
      a.download = ''
      a.click()
      notify('Export started. Check your downloads; big mailboxes take a while.')
    } catch (e) {
      fail(e)
    }
  }

  function menuFor(p: StaffMember): MenuItem[] {
    const items: MenuItem[] = []
    if (p.locked)
      items.push({
        label: 'Unlock sign-in',
        icon: <LockOpen size={18} />,
        onClick: async () => {
          const ok = await confirm({
            title: `Unlock ${fullName(p)}?`,
            message: 'Their sign-in was blocked after too many wrong passwords. Unlocking lets them try again right away.',
            confirmText: 'Unlock',
          })
          if (ok) await run(() => adminApi.unlockStaff(token.current, p.id), `${fullName(p)} can sign in again`)
        },
      })
    if (p.status !== 'left') items.push({ label: 'Reset password', icon: <KeyRound size={18} />, onClick: () => setPending({ kind: 'reset', person: p }) })
    if (p.status !== 'left' && givableRoles(myLevel).length) items.push({ label: 'Change role', icon: <ShieldCheck size={18} />, onClick: () => setRoleFor(p) })
    if (p.status !== 'left' && p.mailbox) items.push({ label: 'App passwords', icon: <Smartphone size={18} />, onClick: () => setApps(p) })
    if (isAdmin && p.status !== 'left') items.push({ label: 'Recovery email', icon: <Mail size={18} />, onClick: () => setRecovery({ person: p, email: p.recoveryEmail ?? '' }) })
    if (isAdmin && p.status !== 'left') items.push({ label: 'Time zone', icon: <Globe size={18} />, onClick: () => setZoneFor({ person: p, zone: p.timeZone ?? DEFAULT_ZONE }) })
    if (isAdmin && p.mailbox && p.status === 'active') items.push({ label: 'Change mailbox size', icon: <HardDrive size={18} />, onClick: () => setPending({ kind: 'quota', person: p }) })
    if (isAdmin && p.status === 'active') items.push({ label: 'Suspend', icon: <Ban size={18} />, onClick: () => setPending({ kind: 'disable', person: p }) })
    if (isAdmin && p.status === 'disabled') items.push({ label: 'Unsuspend', icon: <CheckCircle2 size={18} />, onClick: () => setPending({ kind: 'enable', person: p }) })
    if (isAdmin && p.status === 'left') items.push({ label: 'Reactivate', icon: <RotateCcw size={18} />, onClick: () => setPending({ kind: 'reactivate', person: p }) })
    if (isSuper && p.status === 'left' && p.mailbox) items.push({ label: 'Export mailbox', icon: <Download size={18} />, onClick: () => exportMailbox(p) })
    if (isAdmin && p.status !== 'left') items.push({ label: 'Deactivate', icon: <LogOut size={18} />, danger: true, onClick: () => setPending({ kind: 'leaver', person: p }) })
    return items
  }

  return (
    <AppLayout>
      <article className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-5xl animate-fade-up">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <Users size={24} className="text-brand-800" />
            <h1 className="text-xl font-semibold">Staff</h1>
            <span className="text-gray-500">{staff.length} people</span>
            {isAdmin && (
              <button
                className="ml-auto inline-flex items-center gap-2 rounded-full bg-brand-800 px-4 py-2.5 font-medium text-white hover:bg-brand-900"
                onClick={() => setAdding(true)}
              >
                <UserPlus size={18} /> Add staff
              </button>
            )}
          </div>

          <form
            className="mb-4 flex items-center gap-2 rounded-xl bg-white px-3 py-2 shadow-sm ring-1 ring-black/5"
            onSubmit={(e) => {
              e.preventDefault()
              setQuery(search.trim())
            }}
          >
            <Search size={16} className="text-gray-400" />
            <input className="min-w-0 flex-1 outline-none" placeholder="Search name or username, then Enter" value={search} onChange={(e) => setSearch(e.target.value)} />
          </form>

          {error && <p className="mb-4 rounded-xl bg-red-50 p-3 text-red-800">{error instanceof Error ? error.message : String(error)}</p>}

          <div className="space-y-2">
            {isLoading && Array.from({ length: 5 }).map((_, i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-white shadow-sm ring-1 ring-black/5" />)}
            {staff.map((p, i) => {
              const quota = p.mailbox?.quotaBytes ?? null
              const used = p.mailbox?.usedBytes ?? 0
              const pct = quota ? Math.min(100, Math.round((used / quota) * 100)) : 0
              const isMe = p.email.toLowerCase() === myEmail
              const items = isMe || !canManage(p) ? [] : menuFor(p)
              return (
                <div
                  key={p.id}
                  className={`relative flex animate-fade-up flex-wrap items-center gap-3 rounded-xl px-4 py-3 shadow-sm ring-1 ring-black/5 has-[[aria-expanded=true]]:z-20 ${p.status === 'left' ? 'bg-gray-50' : 'bg-white'}`}
                  style={{ animationDelay: `${Math.min(i, 12) * 25}ms` }}
                >
                  <Avatar name={fullName(p)} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">
                      {fullName(p)} {isMe && <span className="text-xs font-normal text-gray-400">(you)</span>}
                      {p.role && p.role !== 'staff' && (
                        <span className="ml-2 rounded-full bg-brand-50 px-2 py-0.5 align-middle text-xs font-medium text-brand-800">{ROLE_LABEL[p.role]}</span>
                      )}
                    </div>
                    <div className="truncate text-gray-500">{p.email}</div>
                    {p.status !== 'left' && (
                      <div className="truncate text-xs text-gray-400" title="Personal address for Forgot password">
                        {p.recoveryEmail ? `Recovery: ${p.recoveryEmail}` : 'No recovery email'}
                        {p.timeZone && p.timeZone !== DEFAULT_ZONE ? ` · Time zone ${zoneShort(p.timeZone)}` : ''}
                      </div>
                    )}
                  </div>
                  <div className="order-last w-full sm:order-none sm:w-56">
                    {p.mailbox ? (
                      <>
                        <div className="mb-1 flex justify-between text-xs text-gray-500">
                          <span>{p.status === 'left' ? 'Archived mailbox' : 'Mailbox'}</span>
                          <span>{quota ? `${gb(used)} / ${gb(quota)} GB` : `${gb(used)} GB, no limit`}</span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-gray-100">
                          <div className={`h-full rounded-full ${pct >= 90 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-brand-600'}`} style={{ width: `${pct}%` }} />
                        </div>
                      </>
                    ) : (
                      <span className="text-xs text-amber-700">No mailbox yet</span>
                    )}
                  </div>
                  {p.locked && (
                    <span className="rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-700" title="Too many wrong passwords. Unlocks by itself, or use Unlock sign-in.">
                      Locked
                    </span>
                  )}
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS[p.status].style}`}>{STATUS[p.status].text}</span>
                  {items.length > 0 ? <Menu trigger={<MoreVertical size={18} />} title="Actions" items={items} /> : <span className="w-10" />}
                </div>
              )
            })}
          </div>
        </div>
      </article>

      {/* Recovery email (admins): personal address that receives "Forgot password" links */}
      <Dialog open={!!recovery} title="Recovery email" onClose={() => setRecovery(null)}>
        {recovery && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              const email = recovery.email.trim()
              void run(() => adminApi.setStaffRecoveryEmail(token.current, recovery.person.id, email || null), email ? 'Recovery email saved' : 'Recovery email removed').then((ok) => ok && setRecovery(null))
            }}
          >
            <p className="text-sm text-gray-600">
              A personal address of {fullName(recovery.person)} (for example Gmail). "Forgot password" sends the reset link there. Staff can also set it themselves in Account &amp; security.
            </p>
            <input
              type="email"
              className="w-full rounded-xl bg-gray-50 px-3 py-2.5 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200"
              placeholder="name@gmail.com"
              value={recovery.email}
              onChange={(e) => setRecovery({ ...recovery, email: e.target.value })}
              autoFocus
            />
            <div className="flex justify-end gap-2">
              {recovery.person.recoveryEmail && (
                <button type="button" disabled={busy} className="mr-auto rounded-full px-4 py-2.5 text-red-700 hover:bg-red-50" onClick={() => setRecovery({ ...recovery, email: '' })}>
                  Clear
                </button>
              )}
              <button type="button" className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={() => setRecovery(null)}>
                Cancel
              </button>
              <button disabled={busy} className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-40">
                Save
              </button>
            </div>
          </form>
        )}
      </Dialog>

      {/* Calendar time zone */}
      <Dialog open={!!zoneFor} title="Time zone" onClose={() => setZoneFor(null)}>
        {zoneFor && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              void run(() => adminApi.setStaffTimeZone(token.current, zoneFor.person.id, zoneFor.zone), `${fullName(zoneFor.person)}: time zone ${zoneShort(zoneFor.zone)}`).then((ok) => ok && setZoneFor(null))
            }}
          >
            <p className="text-sm text-gray-600">The calendar of {fullName(zoneFor.person)} shows times in this zone. They can change it themselves in the calendar too.</p>
            <select className="w-full rounded-xl bg-gray-50 px-3 py-2.5 ring-1 ring-gray-200" value={zoneFor.zone} onChange={(e) => setZoneFor({ ...zoneFor, zone: e.target.value })}>
              {zoneList().map((z) => (
                <option key={z} value={z}>
                  {zoneLabel(z)}
                </option>
              ))}
            </select>
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={() => setZoneFor(null)}>
                Cancel
              </button>
              <button disabled={busy} className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-40">
                Save
              </button>
            </div>
          </form>
        )}
      </Dialog>

      {/* App passwords (helpdesk and up): see them, remove all for a lost phone */}
      <AppPasswordsDialog person={apps} onClose={() => setApps(null)} getToken={() => token.current} />

      <AddStaffDialog open={adding} onClose={() => setAdding(false)} getToken={() => token.current} myLevel={myLevel} />
      <RoleDialog person={roleFor} myLevel={myLevel} onClose={() => setRoleFor(null)} getToken={() => token.current} />

      {/* Confirm: suspend / unsuspend / deactivate / reactivate / reset */}
      <Dialog
        open={!!pending && pending.kind !== 'quota'}
        title={
          pending?.kind === 'reset'
            ? 'Reset password?'
            : pending?.kind === 'disable'
              ? 'Suspend?'
              : pending?.kind === 'enable'
                ? 'Unsuspend?'
                : pending?.kind === 'reactivate'
                  ? 'Reactivate?'
                  : 'Deactivate?'
        }
        onClose={() => !busy && setPending(null)}
      >
        {pending && pending.kind !== 'quota' && (
          <ConfirmBody
            pending={pending}
            busy={busy}
            getToken={() => token.current}
            onCancel={() => setPending(null)}
            onConfirm={() => {
              const p = pending.person
              if (pending.kind === 'reset')
                return run(async () => setPassword(await adminApi.resetPassword(token.current, p.id)), `New temporary password for ${p.email}`)
              if (pending.kind === 'disable') return run(() => adminApi.disable(token.current, p.id), `${p.email} suspended`)
              if (pending.kind === 'enable') return run(() => adminApi.enable(token.current, p.id), `${p.email} can sign in again`)
              if (pending.kind === 'reactivate')
                return run(async () => setPassword(await adminApi.reactivate(token.current, p.id)), `${p.email} reactivated`)
              return run(() => adminApi.leaver(token.current, p.id), `${p.email} deactivated`)
            }}
          />
        )}
      </Dialog>

      {/* Mailbox size */}
      <QuotaDialog
        person={pending?.kind === 'quota' ? pending.person : null}
        busy={busy}
        onClose={() => !busy && setPending(null)}
        onSave={async (p, size) => {
          const from = p.mailbox?.quotaBytes ? `${gb(p.mailbox.quotaBytes)} GB` : 'no limit'
          setPending(null)
          const ok = await confirm({
            title: 'Change mailbox size?',
            message: `${p.email} goes from ${from} to ${size} GB. They use ${gb(p.mailbox?.usedBytes ?? 0)} GB now.`,
            confirmText: 'Change size',
          })
          if (ok) await run(() => adminApi.setQuota(token.current, p.id, size), `${p.email}: mailbox size ${size} GB`)
        }}
      />

      {/* One-time password after reset */}
      <Dialog open={!!password} title="New temporary password" onClose={() => setPassword(null)}>
        {password && <PasswordBox result={password} onDone={() => setPassword(null)} />}
      </Dialog>
    </AppLayout>
  )
}

function ConfirmBody({ pending, busy, getToken, onCancel, onConfirm }: { pending: Exclude<Pending, null>; busy: boolean; getToken: () => string; onCancel: () => void; onConfirm: () => void }) {
  const p = pending.person
  const [confirmed, setConfirmed] = useState(false)
  // Before Deactivate: meetings this person organises can no longer be changed or cancelled afterwards
  const meetings = useQuery({ queryKey: ['admin', 'staff', 'meetings', p.id], queryFn: () => adminApi.organisedMeetings(getToken(), p.id), enabled: pending.kind === 'leaver' })
  const danger = pending.kind === 'leaver' || pending.kind === 'disable'
  const text = {
    reset: `${p.email} gets a new temporary password (shown once) and is signed out everywhere. They must change it at the next sign-in.`,
    disable: `${p.email} can't sign in and is signed out everywhere. Mail still arrives. Their app passwords (phones, Outlook) are removed too. Use this for a temporary block; you can unsuspend later.`,
    enable: `${p.email} can sign in again.`,
    leaver: `${p.email} can't sign in. The mailbox is kept as an archive, but new mail to this address is rejected. Their app passwords (phones, Outlook) are removed, and they will be removed from all shared mailboxes and team groups (an admin can re-add them if they are ever reactivated). Use this when someone leaves the company. A super admin can export the archive.`,
    reactivate: `${p.email} can sign in again with a new temporary password. Old mail is all there, but mail sent while deactivated was rejected and is not in the mailbox.`,
    quota: '',
  }[pending.kind]
  const label = { reset: 'Reset password', disable: 'Suspend', enable: 'Unsuspend', leaver: 'Deactivate', reactivate: 'Reactivate', quota: '' }[pending.kind]

  return (
    <div className="space-y-4">
      <p className="text-gray-700">{text}</p>
      {pending.kind === 'leaver' && meetings.isLoading && <div className="h-10 animate-pulse rounded-xl bg-gray-100" />}
      {pending.kind === 'leaver' && !!meetings.data?.count && (
        <div className="flex gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div>
            <b>
              {p.email} organises {meetings.data.count} upcoming meeting{meetings.data.count === 1 ? '' : 's'}.
            </b>{' '}
            After deactivating, nobody can change or cancel them and guests get no updates. Ask them (or a colleague) to cancel and re-send them first.
            <ul className="mt-1 list-disc pl-5">
              {meetings.data.items.map((m, i) => (
                <li key={i}>
                  {m.title} · {m.start.slice(0, 10)} {m.start.slice(11, 16)}
                  {m.repeats ? ' (repeats)' : ''}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {pending.kind === 'leaver' && (
        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm text-gray-800">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          <span>I understand {p.email} will lose sign-in access and be removed from all shared mailboxes and team groups.</span>
        </label>
      )}
      <div className="flex justify-end gap-2">
        <button disabled={busy} className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onCancel}>
          Cancel
        </button>
        <button
          disabled={busy || (pending.kind === 'leaver' && !confirmed)}
          className={`rounded-full px-5 py-2.5 font-medium text-white disabled:opacity-50 ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-brand-800 hover:bg-brand-900'}`}
          onClick={onConfirm}
        >
          {busy ? 'Working…' : label}
        </button>
      </div>
    </div>
  )
}

function QuotaDialog({ person, busy, onClose, onSave }: { person: StaffMember | null; busy: boolean; onClose: () => void; onSave: (p: StaffMember, gb: number) => void }) {
  const current = person?.mailbox?.quotaBytes ? Math.round(person.mailbox.quotaBytes / GB) : 2
  const [size, setSize] = useState(current)
  const [lastPerson, setLastPerson] = useState<string | null>(null)
  if (person && person.id !== lastPerson) {
    setLastPerson(person.id)
    setSize(current)
  }
  const used = person?.mailbox?.usedBytes ?? 0

  return (
    <Dialog open={!!person} title="Mailbox size" onClose={onClose}>
      {person && (
        <div className="space-y-4">
          <p className="text-gray-700">
            {person.email} uses {gb(used)} GB.
          </p>
          <div className="grid grid-cols-4 gap-2">
            {QUOTA_CHOICES.map((n) => (
              <button
                key={n}
                disabled={tooSmall(n, used)}
                onClick={() => setSize(n)}
                className={`rounded-xl px-3 py-3 font-medium ring-1 transition disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-400 disabled:line-through disabled:ring-gray-100 ${size === n ? 'bg-brand-50 text-brand-900 ring-brand-300' : 'bg-white ring-gray-200 hover:bg-gray-50'}`}
              >
                {n} GB
              </button>
            ))}
          </div>
          {QUOTA_CHOICES.some((n) => tooSmall(n, used)) && (
            <p className="rounded-xl bg-gray-50 p-3 text-gray-600">Sizes that would leave the mailbox 90% full or more aren't available.</p>
          )}
          <div className="flex justify-end gap-2">
            <button disabled={busy} className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onClose}>
              Cancel
            </button>
            <button
              disabled={busy || size === current || tooSmall(size, used)}
              className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-50"
              onClick={() => onSave(person, size)}
            >
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

function PasswordBox({ result, onDone }: { result: CreatedStaff; onDone: () => void }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="space-y-3">
      <p>
        Give this <b>temporary password</b> to <b>{result.email}</b>. They must change it at the next sign-in. It is shown only once.
      </p>
      <div className="flex items-center gap-2 rounded-xl bg-gray-50 px-3 py-3 font-mono text-base ring-1 ring-gray-200">
        <span className="flex-1 select-all">{result.temporaryPassword}</span>
        <button className="rounded-full p-1.5 hover:bg-gray-200" title="Copy" onClick={() => navigator.clipboard.writeText(result.temporaryPassword).then(() => setCopied(true))}>
          {copied ? <Check size={18} className="text-green-600" /> : <Copy size={18} />}
        </button>
      </div>
      <button className="w-full rounded-full bg-brand-800 px-4 py-2.5 font-medium text-white hover:bg-brand-900" onClick={onDone}>
        Done
      </button>
    </div>
  )
}

function AddStaffDialog({ open, onClose, getToken, myLevel }: { open: boolean; onClose: () => void; getToken: () => string; myLevel: number }) {
  const qc = useQueryClient()
  const { notify } = useNotice()
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [username, setUsername] = useState('')
  const [quotaGB, setQuotaGB] = useState(2)
  const [role, setRole] = useState<StaffRole>('staff')
  const [timeZone, setTimeZone] = useState(DEFAULT_ZONE)
  const [superOk, setSuperOk] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<CreatedStaff | null>(null)
  const suggested = suggestUsername(firstName, lastName)

  function close() {
    onClose()
    window.setTimeout(() => {
      setFirstName('')
      setLastName('')
      setUsername('')
      setQuotaGB(2)
      setRole('staff')
      setTimeZone(DEFAULT_ZONE)
      setSuperOk(false)
      setError('')
      setCreated(null)
    }, 250)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const result = await adminApi.createStaff(getToken(), { firstName, lastName, username: username.trim() || undefined, quotaGB, role, timeZone })
      setCreated(result)
      qc.invalidateQueries({ queryKey: ['admin', 'staff'] })
      notify(`${result.email} created`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const field = 'w-full rounded-xl bg-gray-50 px-3 py-2.5 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200'

  return (
    <Dialog open={open} title={created ? 'Staff created' : 'Add staff'} onClose={close}>
      {created ? (
        <PasswordBox result={created} onDone={close} />
      ) : (
        <form className="space-y-3" onSubmit={submit}>
          <div className="grid grid-cols-2 gap-2">
            <input className={field} placeholder="First name" value={firstName} onChange={(e) => setFirstName(e.target.value)} required />
            <input className={field} placeholder="Last name" value={lastName} onChange={(e) => setLastName(e.target.value)} />
          </div>
          <div>
            <div className="flex items-center rounded-xl bg-gray-50 ring-1 ring-gray-200 focus-within:bg-white focus-within:ring-2 focus-within:ring-brand-200">
              <input className="min-w-0 flex-1 bg-transparent px-3 py-2.5 outline-none" placeholder={suggested || 'username'} value={username} onChange={(e) => setUsername(e.target.value)} />
              <span className="pr-3 text-gray-500">@{OWN_DOMAIN}</span>
            </div>
            <p className="mt-1 text-xs text-gray-500">Leave empty to use {suggested ? <b>{suggested}</b> : 'firstname.lastname'}.</p>
          </div>
          <label className="flex items-center justify-between gap-3">
            <span className="text-gray-700">Mailbox size</span>
            <select className="rounded-xl bg-gray-50 px-3 py-2 ring-1 ring-gray-200" value={quotaGB} onChange={(e) => setQuotaGB(Number(e.target.value))}>
              {QUOTA_CHOICES.map((n) => (
                <option key={n} value={n}>
                  {n} GB
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center justify-between gap-3">
            <span className="text-gray-700">Role</span>
            <select
              className="rounded-xl bg-gray-50 px-3 py-2 ring-1 ring-gray-200"
              value={role}
              onChange={(e) => {
                setRole(e.target.value as StaffRole)
                setSuperOk(false)
              }}
            >
              {givableRoles(myLevel).map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABEL[r]}
                </option>
              ))}
            </select>
          </label>
          {role === 'super-admin' && <SuperAdminWarning checked={superOk} onChange={setSuperOk} />}
          <label className="flex items-center justify-between gap-3">
            <span className="text-gray-700">Time zone</span>
            <select className="max-w-56 rounded-xl bg-gray-50 px-3 py-2 ring-1 ring-gray-200" value={timeZone} onChange={(e) => setTimeZone(e.target.value)}>
              {zoneList().map((z) => (
                <option key={z} value={z}>
                  {zoneLabel(z)}
                </option>
              ))}
            </select>
          </label>
          {error && <p className="rounded-xl bg-red-50 p-3 text-red-800">{error}</p>}
          <button disabled={busy || (role === 'super-admin' && !superOk)} className="w-full rounded-full bg-brand-800 px-4 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-50">
            {busy ? 'Creating…' : 'Create staff'}
          </button>
        </form>
      )}
    </Dialog>
  )
}


function AppPasswordsDialog({ person, onClose, getToken }: { person: StaffMember | null; onClose: () => void; getToken: () => string }) {
  const qc = useQueryClient()
  const { notify, fail } = useNotice()
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const { data, isLoading, error } = useQuery({
    queryKey: ['admin', 'staff', 'app-passwords', person?.id],
    queryFn: () => adminApi.staffAppPasswords(getToken(), person!.id),
    enabled: !!person,
  })
  const list: AppPassword[] = data?.list ?? []

  async function removeOne(p: AppPassword) {
    if (!person) return
    const ok = await confirm({
      title: `Remove "${p.description}"?`,
      message: 'The device using this app password stops getting mail right away. Their other devices keep working.',
      confirmText: 'Remove',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      await adminApi.removeStaffAppPassword(getToken(), person.id, p.id)
      await qc.invalidateQueries({ queryKey: ['admin', 'staff', 'app-passwords', person.id] })
      notify('App password removed')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  async function removeAll() {
    if (!person) return
    const ok = await confirm({
      title: `Remove all app passwords of ${fullName(person)}?`,
      message: 'Every phone and Outlook using them stops getting mail right away. Signing in on the web still works. They can make new ones in Account & security.',
      confirmText: 'Remove all',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      const r = await adminApi.removeStaffAppPasswords(getToken(), person.id)
      await qc.invalidateQueries({ queryKey: ['admin', 'staff', 'app-passwords', person.id] })
      notify(`${r.removed} app password${r.removed === 1 ? '' : 's'} removed`)
      onClose()
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!person} title="App passwords" onClose={() => !busy && onClose()}>
      {person && (
        <div className="space-y-4">
          <p className="text-sm text-gray-600">Phones and mail apps of {person.email}. Remove one device, or Remove all when a phone is lost or stolen.</p>
          {error ? (
            <p className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error instanceof Error ? error.message : String(error)}</p>
          ) : isLoading ? (
            <div className="h-12 animate-pulse rounded-xl bg-gray-100" />
          ) : list.length === 0 ? (
            <p className="rounded-xl bg-gray-50 p-3 text-gray-600">No app passwords.</p>
          ) : (
            <ul className="divide-y divide-gray-100 rounded-xl ring-1 ring-gray-100">
              {list.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{p.description}</div>
                    {p.createdAt && <div className="text-xs text-gray-500">Created {new Date(p.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</div>}
                  </div>
                  <button disabled={busy} className="rounded-full px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-40" onClick={() => removeOne(p)}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex justify-end gap-2">
            <button disabled={busy} className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onClose}>
              Close
            </button>
            <button disabled={busy || list.length === 0} className="rounded-full bg-red-600 px-5 py-2.5 font-medium text-white hover:bg-red-700 disabled:opacity-40" onClick={removeAll}>
              {busy ? 'Removing…' : 'Remove all'}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}


function SuperAdminWarning({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer gap-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">
      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-amber-700" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>A super admin can do everything, including managing other super admins, exporting mailboxes and changing archive and backup settings. I understand.</span>
    </label>
  )
}

// Change role: one role per person; only roles below your own level (a super admin may also give super admin)
function RoleDialog({ person, myLevel, onClose, getToken }: { person: StaffMember | null; myLevel: number; onClose: () => void; getToken: () => string }) {
  const qc = useQueryClient()
  const { notify, fail } = useNotice()
  const current: StaffRole = person?.role ?? 'staff'
  const [role, setRole] = useState<StaffRole>(current)
  const [superOk, setSuperOk] = useState(false)
  const [busy, setBusy] = useState(false)
  const [forId, setForId] = useState<string | null>(null)
  if ((person?.id ?? null) !== forId) {
    // opened for someone else: start from their current role
    setForId(person?.id ?? null)
    setRole(current)
    setSuperOk(false)
  }

  async function save() {
    if (!person) return
    setBusy(true)
    try {
      await adminApi.setStaffRole(getToken(), person.id, role)
      await qc.invalidateQueries({ queryKey: ['admin', 'staff'] })
      notify(`${fullName(person)} is now ${ROLE_LABEL[role]}. They were signed out and get the new role at the next sign-in.`)
      onClose()
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!person} title="Change role" onClose={() => !busy && onClose()}>
      {person && (
        <div className="space-y-4">
          <p className="text-sm text-gray-600">
            {fullName(person)} · now <b>{ROLE_LABEL[current]}</b>
          </p>
          <div className="space-y-2">
            {givableRoles(myLevel).map((r) => (
              <label key={r} className={`flex cursor-pointer items-center gap-3 rounded-xl p-3 ring-1 ${role === r ? 'bg-brand-50 ring-brand-300' : 'ring-gray-200 hover:bg-gray-50'}`}>
                <input
                  type="radio"
                  name="role"
                  className="accent-brand-700"
                  checked={role === r}
                  onChange={() => {
                    setRole(r)
                    setSuperOk(false)
                  }}
                />
                <span className="flex-1 font-medium">{ROLE_LABEL[r]}</span>
                {r === current && <span className="text-xs text-gray-500">current</span>}
              </label>
            ))}
          </div>
          {role === 'super-admin' && role !== current && <SuperAdminWarning checked={superOk} onChange={setSuperOk} />}
          <p className="text-xs text-gray-500">They are signed out, and get the new role when they sign in again.</p>
          <div className="flex justify-end gap-2">
            <button disabled={busy} className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onClose}>
              Cancel
            </button>
            <button
              disabled={busy || role === current || (role === 'super-admin' && !superOk)}
              className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-40"
              onClick={save}
            >
              {busy ? 'Saving…' : 'Save role'}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
