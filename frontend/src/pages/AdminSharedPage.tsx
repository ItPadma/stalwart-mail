import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Download, HardDrive, Inbox, Megaphone, MoreVertical, Pencil, Plus, Search, Trash2, UserMinus, UserPlus, UsersRound } from 'lucide-react'
import { useMemo, useRef, useState, type FormEvent } from 'react'
import { useAuth } from 'react-oidc-context'
import { adminApi, type SharedMailbox, type StaffMember, type TeamList } from '../api/admin'
import AppLayout from '../components/AppLayout'
import Avatar from '../components/Avatar'
import Dialog from '../components/Dialog'
import Menu, { type MenuItem } from '../components/Menu'
import Switch from '../components/Switch'
import { OWN_DOMAIN } from '../config'
import { useConfirm } from '../hooks/useConfirm'
import { useNotice } from '../hooks/useNotice'
import { useRoles } from '../hooks/useRoles'
import { MB, isValidAddress } from '../utils/format'

// Admin › Shared & group accounts
//  - Shared accounts (sales@): one inbox a team reads together; members reply as sales@
//  - Group accounts (all-staff@): one address that sends to many people; no shared inbox
const GB = 1024 * MB
const gb = (b: number) => (b / GB).toFixed(b >= 10 * GB ? 0 : 1)
const SIZE_CHOICES = [2, 5, 10, 20]
const tooSmall = (sizeGB: number, used: number) => used >= sizeGB * GB * 0.9
const field = 'w-full rounded-xl bg-gray-50 px-3 py-2.5 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200'
const card = 'animate-fade-up rounded-xl bg-white px-4 py-3 shadow-sm ring-1 ring-black/5'
const outlineBtn = 'inline-flex items-center gap-2 rounded-full px-4 py-2 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50 disabled:opacity-50'
const cardWithMenu = 'relative has-[[aria-expanded=true]]:z-20' // keeps the ⋮ menu above the next card
const fullName = (p: StaffMember) => `${p.firstName} ${p.lastName}`.trim() || p.username

function useToken() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  return () => token.current
}

// Runs an admin action: busy flag, reload the lists, toast
function useAction(keys: string[][]) {
  const qc = useQueryClient()
  const { notify, fail } = useNotice()
  const [busy, setBusy] = useState(false)
  async function run(action: () => Promise<unknown>, message: string) {
    setBusy(true)
    try {
      await action()
      await Promise.all(keys.map((k) => qc.invalidateQueries({ queryKey: k })))
      notify(message)
      return true
    } catch (e) {
      fail(e)
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, run }
}

export default function AdminSharedPage() {
  const roles = useRoles()
  const isSuper = roles.includes('mail-super-admin')
  const canEdit = isSuper || roles.includes('mail-admin')
  const [tab, setTab] = useState<'shared' | 'group'>('shared')
  const [creating, setCreating] = useState(false)

  const tabClass = (t: string) =>
    `flex items-center justify-center gap-2 whitespace-nowrap rounded-full px-3 py-2 text-sm font-medium transition-colors sm:px-4 sm:text-base ${tab === t ? 'bg-brand-100 text-brand-900' : 'text-gray-600 hover:bg-gray-100'}`

  return (
    <AppLayout>
      <article className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-5xl animate-fade-up">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <UsersRound size={24} className="text-brand-800" />
            <h1 className="text-xl font-semibold">Shared &amp; group accounts</h1>
            {canEdit && (
              <button
                className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-brand-800 px-4 py-2.5 sm:ml-auto sm:w-auto font-medium text-white hover:bg-brand-900"
                onClick={() => setCreating(true)}
              >
                <Plus size={18} /> {tab === 'shared' ? 'New shared account' : 'New group account'}
              </button>
            )}
          </div>

          <div className="mb-4 grid grid-cols-2 gap-2 sm:flex">
            <button className={tabClass('shared')} onClick={() => setTab('shared')}>
              <Inbox size={16} /> Shared accounts
            </button>
            <button className={tabClass('group')} onClick={() => setTab('group')}>
              <Megaphone size={16} /> Group accounts
            </button>
          </div>

          <p className="mb-4 text-sm text-gray-500">
            {tab === 'shared'
              ? 'One inbox a team reads together (e.g. sales@). Members see it in their sidebar and reply as the shared address.'
              : 'One address that sends to many people (e.g. all-staff@). There is no shared inbox, and outside senders are blocked.'}
          </p>

          {tab === 'shared' ? <SharedAccounts canEdit={canEdit} isSuper={isSuper} /> : <GroupAccounts canEdit={canEdit} />}
        </div>
      </article>
      <CreateDialog kind={creating ? tab : null} onClose={() => setCreating(false)} />
    </AppLayout>
  )
}

// ================================================================ Shared accounts

function SharedAccounts({ canEdit, isSuper }: { canEdit: boolean; isSuper: boolean }) {
  const getToken = useToken()
  const confirm = useConfirm()
  const { notify, fail } = useNotice()
  const { run } = useAction([['admin', 'shared']])
  const { data = [], isLoading, error } = useQuery({ queryKey: ['admin', 'shared'], queryFn: () => adminApi.listShared(getToken()) })
  // Team calendar per shared account: on unless an admin switched it off
  const teamCal = useQuery({ queryKey: ['calendar', 'teams-off'], queryFn: () => adminApi.teamCalendarsOff(getToken()) })
  const calOn = (m: SharedMailbox) => !(teamCal.data?.off ?? []).includes(m.name.toLowerCase())
  const { run: runCal } = useAction([['calendar', 'teams-off']])
  async function switchCalendar(m: SharedMailbox, on: boolean) {
    const ok = await confirm({
      title: on ? `Team calendar on for ${m.email}?` : `Team calendar off for ${m.email}?`,
      message: on
        ? 'Members see the team calendar again, with every event in it.'
        : 'Members no longer see this team calendar in the Calendar page. Its events are kept (not deleted) and come back when you switch it on again.',
      confirmText: on ? 'Switch on' : 'Switch off',
    })
    if (ok) await runCal(() => adminApi.setTeamCalendar(getToken(), m.name, on), `Team calendar ${on ? 'on' : 'off'} for ${m.email}`)
  }
  const [members, setMembers] = useState<string | null>(null)
  const [sizing, setSizing] = useState<string | null>(null)
  const [editing, setEditing] = useState<SharedMailbox | null>(null)

  async function exportAccount(m: SharedMailbox) {
    const ok = await confirm({
      title: 'Export shared account?',
      message: `You get a .zip with every email of ${m.email}, including attachments. It contains company and personal data: keep it safe and delete it when done. This export is logged.`,
      confirmText: 'Export',
    })
    if (!ok) return
    try {
      const { url } = await adminApi.exportShared(getToken(), m.name)
      const a = document.createElement('a')
      a.href = url
      a.download = ''
      a.click()
      notify('Export started. Check your downloads.')
    } catch (e) {
      fail(e)
    }
  }

  async function remove(m: SharedMailbox) {
    const ok = await confirm({
      title: `Delete ${m.email}?`,
      message: `All ${gb(m.usedBytes)} GB of mail in it is deleted for good, and mail to this address will bounce. Members lose access. Export it first if the mail may be needed. This cannot be undone.`,
      confirmText: 'Delete for good',
      danger: true,
    })
    if (ok) await run(() => adminApi.deleteShared(getToken(), m.name), `${m.email} deleted`)
  }

  const menuFor = (m: SharedMailbox): MenuItem[] => [
    { label: 'Edit description', icon: <Pencil size={18} />, onClick: () => setEditing(m) },
    { label: 'Change size', icon: <HardDrive size={18} />, onClick: () => setSizing(m.name) },
    ...(isSuper
      ? [
          { label: 'Export mail', icon: <Download size={18} />, onClick: () => exportAccount(m) },
          { label: 'Delete', icon: <Trash2 size={18} />, danger: true, onClick: () => remove(m) },
        ]
      : []),
  ]

  return (
    <>
      <ErrorBox error={error} />
      <div className="space-y-2">
        {isLoading && <Skeleton />}
        {!isLoading && !error && data.length === 0 && <Empty text="No shared accounts yet." />}
        {data.map((m, i) => {
          const pct = m.quotaBytes ? Math.min(100, Math.round((m.usedBytes / m.quotaBytes) * 100)) : 0
          return (
            <div key={m.name} className={`${card} ${cardWithMenu} flex flex-wrap items-center gap-3`} style={{ animationDelay: `${i * 25}ms` }}>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-800">
                <Inbox size={20} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{m.email}</div>
                <div className="truncate text-gray-500">
                  {m.members.length} member(s){m.description ? ` · ${m.description}` : ''}
                </div>
              </div>
              {canEdit ? (
                <div className="sm:order-last">
                  <Menu trigger={<MoreVertical size={18} />} title="Actions" items={menuFor(m)} />
                </div>
              ) : null}
              <div className="order-last w-full sm:order-none sm:w-48">
                <div className="mb-1 flex justify-between text-xs text-gray-500">
                  <span>Storage</span>
                  <span>{m.quotaBytes ? `${gb(m.usedBytes)} / ${gb(m.quotaBytes)} GB` : `${gb(m.usedBytes)} GB`}</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-gray-100">
                  <div className={`h-full rounded-full ${pct >= 90 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-brand-600'}`} style={{ width: `${pct}%` }} />
                </div>
              </div>
              <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-2 sm:w-auto sm:flex-nowrap sm:gap-3">
                <label className="flex items-center gap-2 whitespace-nowrap py-1 text-sm text-gray-600" title="Members share a calendar in the Calendar page">
                  <Switch checked={calOn(m)} disabled={!canEdit || teamCal.isLoading} onChange={(on) => void switchCalendar(m, on)} label={`Team calendar for ${m.email}`} />
                  Team calendar
                </label>
                <button className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-sm text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50 sm:gap-2 sm:px-4 sm:py-2 sm:text-base" onClick={() => setMembers(m.name)}>
                  <UsersRound size={16} /> Members
                </button>
              </div>
            </div>
          )
        })}
      </div>
      <SharedMembersDialog account={data.find((m) => m.name === members) ?? null} canEdit={canEdit} onClose={() => setMembers(null)} />
      <SizeDialog account={data.find((m) => m.name === sizing) ?? null} onClose={() => setSizing(null)} />
      <EditDialog
        target={editing ? { title: editing.email, description: editing.description } : null}
        onClose={() => setEditing(null)}
        onSave={(d) => run(() => adminApi.editShared(getToken(), editing!.name, d), `${editing!.email} updated`)}
      />
    </>
  )
}

function SharedMembersDialog({ account, canEdit, onClose }: { account: SharedMailbox | null; canEdit: boolean; onClose: () => void }) {
  const getToken = useToken()
  const { busy, run } = useAction([['admin', 'shared']])
  const [adding, setAdding] = useState(false)
  const close = () => {
    onClose()
    window.setTimeout(() => setAdding(false), 250)
  }

  return (
    <Dialog open={!!account} title={account ? (adding ? 'Add members' : `Members of ${account.email}`) : ''} onClose={close}>
      {account &&
        (adding ? (
          <AddPeople
            backLabel="Back to members"
            onBack={() => setAdding(false)}
            exclude={account.members.map((m) => m.email)}
            busy={busy}
            onAdd={(p) => run(() => adminApi.addMember(getToken(), account.name, p.id), `${p.email} added to ${account.email}`)}
          />
        ) : (
          <PeopleList
            people={account.members.map((m) => ({ key: m.id, name: m.name, email: m.email }))}
            emptyText="No members yet."
            canEdit={canEdit}
            busy={busy}
            addLabel="Add members"
            onAdd={() => setAdding(true)}
            removeTitle="Remove member?"
            removeText={(email) => `${email} will no longer see ${account.email}.`}
            onRemove={(p) => run(() => adminApi.removeMember(getToken(), account.name, p.key), `${p.email} removed`)}
            note="New members see the shared account after their next sign-in (within a few minutes)."
          />
        ))}
    </Dialog>
  )
}

function SizeDialog({ account, onClose }: { account: SharedMailbox | null; onClose: () => void }) {
  const getToken = useToken()
  const confirm = useConfirm()
  const { busy, run } = useAction([['admin', 'shared']])
  const current = account?.quotaBytes ? Math.round(account.quotaBytes / GB) : 5
  const [size, setSize] = useState(current)
  const [last, setLast] = useState<string | null>(null)
  if (account && account.name !== last) {
    setLast(account.name)
    setSize(current)
  }
  const used = account?.usedBytes ?? 0

  return (
    <Dialog open={!!account} title="Shared account size" onClose={onClose}>
      {account && (
        <div className="space-y-4">
          <p className="text-gray-700">
            {account.email} uses {gb(used)} GB. Shared accounts usually need more room than a personal mailbox, because the whole team's mail is in it.
          </p>
          <div className="grid grid-cols-4 gap-2">
            {SIZE_CHOICES.map((n) => (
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
          {SIZE_CHOICES.some((n) => tooSmall(n, used)) && (
            <p className="rounded-xl bg-gray-50 p-3 text-gray-600">Sizes that would leave it 90% full or more aren't available.</p>
          )}
          <div className="flex justify-end gap-2">
            <button disabled={busy} className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={onClose}>
              Cancel
            </button>
            <button
              disabled={busy || size === current || tooSmall(size, used)}
              className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-50"
              onClick={async () => {
                const name = account.name
                const email = account.email
                onClose()
                const ok = await confirm({
                  title: 'Change size?',
                  message: `${email} goes from ${current} GB to ${size} GB. It uses ${gb(used)} GB now.`,
                  confirmText: 'Change size',
                })
                if (ok) await run(() => adminApi.setSharedQuota(getToken(), name, size), `${email}: size ${size} GB`)
              }}
            >
              Save
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

// ================================================================ Group accounts

function GroupAccounts({ canEdit }: { canEdit: boolean }) {
  const getToken = useToken()
  const confirm = useConfirm()
  const { run } = useAction([['admin', 'lists']])
  const { data = [], isLoading, error } = useQuery({ queryKey: ['admin', 'lists'], queryFn: () => adminApi.listLists(getToken()) })
  const [open, setOpen] = useState<string | null>(null)
  const [editing, setEditing] = useState<TeamList | null>(null)

  const menuFor = (l: TeamList): MenuItem[] => [
    { label: 'Edit description', icon: <Pencil size={18} />, onClick: () => setEditing(l) },
    {
      label: 'Delete',
      icon: <Trash2 size={18} />,
      danger: true,
      onClick: async () => {
        const ok = await confirm({
          title: `Delete ${l.email}?`,
          message: `Mail to this address will bounce. Its ${l.recipients.length} member(s) keep their own mailboxes; no mail is lost.`,
          confirmText: 'Delete',
          danger: true,
        })
        if (ok) await run(() => adminApi.deleteList(getToken(), l.id), `${l.email} deleted`)
      },
    },
  ]

  return (
    <>
      <ErrorBox error={error} />
      <div className="space-y-2">
        {isLoading && <Skeleton />}
        {!isLoading && !error && data.length === 0 && <Empty text="No group accounts yet." />}
        {data.map((l, i) => (
          <div key={l.id} className={`${card} ${cardWithMenu} flex flex-wrap items-center gap-3`} style={{ animationDelay: `${i * 25}ms` }}>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-50 text-amber-800">
              <Megaphone size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{l.email}</div>
              <div className="truncate text-gray-500">
                {l.recipients.length} member(s) · can send: {l.everyone ? 'everyone in the company' : `admins${l.senders.length ? ` + ${l.senders.length} more` : ' only'}`}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button className={outlineBtn} onClick={() => setOpen(l.id)}>
                <UsersRound size={16} /> Manage
              </button>
              {canEdit ? <Menu trigger={<MoreVertical size={18} />} title="Actions" items={menuFor(l)} /> : null}
            </div>
          </div>
        ))}
      </div>
      <GroupDialog list={data.find((l) => l.id === open) ?? null} canEdit={canEdit} onClose={() => setOpen(null)} />
      <EditDialog
        target={editing ? { title: editing.email, description: editing.description } : null}
        onClose={() => setEditing(null)}
        onSave={(d) => run(() => adminApi.editList(getToken(), editing!.id, d), `${editing!.email} updated`)}
      />
    </>
  )
}

type View = 'members' | 'addMembers' | 'senders' | 'addSenders'

function GroupDialog({ list, canEdit, onClose }: { list: TeamList | null; canEdit: boolean; onClose: () => void }) {
  const getToken = useToken()
  const confirm = useConfirm()
  const { busy, run } = useAction([['admin', 'lists']])
  const [view, setView] = useState<View>('members')
  const close = () => {
    onClose()
    window.setTimeout(() => setView('members'), 250)
  }

  const titles: Record<View, string> = {
    members: list ? `Members of ${list.email}` : '',
    addMembers: 'Add members',
    senders: 'Who can send',
    addSenders: 'Allow people to send',
  }
  const setMembers = (emails: string[], msg: string) => run(() => adminApi.setRecipients(getToken(), list!.id, emails), msg)
  const setSenders = (emails: string[], msg: string) => run(() => adminApi.setSenders(getToken(), list!.id, emails), msg)

  const tabs = list && (view === 'members' || view === 'senders') && (
    <div className="mb-3 flex gap-2">
      {(['members', 'senders'] as const).map((v) => (
        <button
          key={v}
          className={`rounded-full px-3 py-1.5 text-sm font-medium ${view === v ? 'bg-brand-100 text-brand-900' : 'text-gray-600 hover:bg-gray-100'}`}
          onClick={() => setView(v)}
        >
          {v === 'members' ? `Members (${list.recipients.length})` : list.everyone ? 'Who can send (everyone)' : `Who can send (${list.senders.length})`}
        </button>
      ))}
    </div>
  )

  return (
    <Dialog open={!!list} title={titles[view]} onClose={close}>
      {list && (
        <>
          {tabs}
          {view === 'members' && (
            <PeopleList
              people={list.recipients.map((e) => ({ key: e, name: e, email: e }))}
              emptyText="No members yet."
              canEdit={canEdit}
              busy={busy}
              addLabel="Add members"
              onAdd={() => setView('addMembers')}
              removeTitle="Remove member?"
              removeText={(email) => `${email} will no longer receive mail sent to ${list.email}.`}
              onRemove={(p) => setMembers(list.recipients.filter((e) => e !== p.email), `${p.email} removed`)}
            />
          )}
          {view === 'senders' && (
            <div className="space-y-3">
              <label className={`flex items-start gap-3 rounded-xl p-3 ring-1 ${list.everyone ? 'bg-brand-50 ring-brand-200' : 'bg-white ring-gray-200'} ${canEdit ? 'cursor-pointer' : ''}`}>
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 shrink-0 accent-brand-800"
                  checked={list.everyone}
                  disabled={!canEdit || busy}
                  onChange={(e) =>
                    run(
                      () => adminApi.setEveryone(getToken(), list.id, e.target.checked),
                      e.target.checked ? `Everyone in the company can send to ${list.email}` : `Only admins and listed people can send to ${list.email}`,
                    )
                  }
                />
                <span>
                  <span className="block font-medium">Everyone in the company can send</span>
                  <span className="block text-sm text-gray-600">Outside senders are always blocked. Untick to allow only admins and the people below.</span>
                </span>
              </label>
              {!list.everyone && (
                <PeopleList
                  people={list.senders.map((e) => ({ key: e, name: e, email: e }))}
                  emptyText="Only admins can send."
                  canEdit={canEdit}
                  busy={busy}
                  addLabel="Add senders"
                  onAdd={() => setView('addSenders')}
                  removeTitle="Remove sender?"
                  removeText={(email) => `${email} will no longer be allowed to send to ${list.email}.`}
                  onRemove={(p) => setSenders(list.senders.filter((e) => e !== p.email), `${p.email} can no longer send`)}
                  note="Admins and super admins can always send, so they aren't listed here."
                />
              )}
              <p className="text-xs text-gray-500">Enforced once the server rule from the final setup is in place. Until then, anyone can still send.</p>
            </div>
          )}
          {view === 'addMembers' && (
            <AddPeople
              backLabel="Back to members"
              onBack={() => setView('members')}
              exclude={list.recipients}
              busy={busy}
              onAdd={(p) => setMembers([...list.recipients, p.email.toLowerCase()], `${p.email} added`)}
              allowTyped
              onAddTyped={(email) => setMembers([...list.recipients, email], `${email} added`)}
              onAddAll={async (emails) => {
                const ok = await confirm({
                  title: 'Add all active staff?',
                  message: `${emails.length} active staff member(s) will be added to ${list.email}.`,
                  confirmText: 'Add all',
                })
                if (ok) await setMembers([...list.recipients, ...emails], `${emails.length} people added`)
              }}
            />
          )}
          {view === 'addSenders' && (
            <AddPeople
              backLabel="Back to who can send"
              onBack={() => setView('senders')}
              exclude={list.senders}
              hideAdmins
              busy={busy}
              onAdd={(p) => setSenders([...list.senders, p.email.toLowerCase()], `${p.email} can now send`)}
            />
          )}
        </>
      )}
    </Dialog>
  )
}

// ================================================================ Shared parts

type Person = { key: string; name: string; email: string }

// List view: people with a remove button, and one button to switch to "add" view
function PeopleList(p: {
  people: Person[]
  emptyText: string
  canEdit: boolean
  busy: boolean
  addLabel: string
  onAdd: () => void
  removeTitle: string
  removeText: (email: string) => string
  onRemove: (person: Person) => Promise<unknown>
  note?: string
}) {
  const confirm = useConfirm()
  return (
    <div className="space-y-3">
      {p.canEdit && (
        <button className={`${outlineBtn} w-full justify-center`} onClick={p.onAdd}>
          <UserPlus size={16} /> {p.addLabel}
        </button>
      )}
      {p.note && <p className="rounded-xl bg-gray-50 p-3 text-sm text-gray-600">{p.note}</p>}
      <ul className="space-y-1">
        {p.people.length === 0 && <li className="py-6 text-center text-gray-500">{p.emptyText}</li>}
        {p.people.map((person) => (
          <li key={person.key} className="flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-gray-50">
            <Avatar name={person.name || person.email} size="sm" />
            <div className="min-w-0 flex-1">
              <div className="truncate">{person.name}</div>
              {person.name !== person.email && <div className="truncate text-xs text-gray-500">{person.email}</div>}
            </div>
            {p.canEdit && (
              <button
                disabled={p.busy}
                className="rounded-full p-2 text-gray-500 hover:bg-red-50 hover:text-red-700"
                title="Remove"
                onClick={async () => {
                  const ok = await confirm({ title: p.removeTitle, message: p.removeText(person.email), confirmText: 'Remove', danger: true })
                  if (ok) await p.onRemove(person)
                }}
              >
                <UserMinus size={18} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

// Add view: search active staff and add with one click (optionally: any address, or everyone)
function AddPeople(p: {
  backLabel: string
  onBack: () => void
  exclude: string[]
  hideAdmins?: boolean // admins can always send, so they are not listed
  busy: boolean
  onAdd: (person: StaffMember) => Promise<unknown>
  allowTyped?: boolean
  onAddTyped?: (email: string) => Promise<unknown>
  onAddAll?: (emails: string[]) => Promise<unknown>
}) {
  const getToken = useToken()
  const { fail } = useNotice()
  const [q, setQ] = useState('')
  const [typed, setTyped] = useState('')
  const { data: staff = [], isLoading } = useQuery({ queryKey: ['admin', 'staff', ''], queryFn: () => adminApi.listStaff(getToken()) })
  const skip = useMemo(() => new Set(p.exclude.map((e) => e.toLowerCase())), [p.exclude])
  const available = staff.filter((s) => s.status === 'active' && !skip.has(s.email.toLowerCase()) && !(p.hideAdmins && s.isAdmin))
  const t = q.trim().toLowerCase()
  const shown = t ? available.filter((s) => `${fullName(s)} ${s.username} ${s.email}`.toLowerCase().includes(t)) : available

  return (
    <div className="space-y-3">
      <button className="inline-flex items-center gap-1 text-sm font-medium text-brand-800 hover:underline" onClick={p.onBack}>
        <ArrowLeft size={16} /> {p.backLabel}
      </button>
      <div className="flex items-center gap-2 rounded-xl bg-gray-50 px-3 ring-1 ring-gray-200 focus-within:bg-white focus-within:ring-2 focus-within:ring-brand-200">
        <Search size={16} className="text-gray-400" />
        <input autoFocus className="min-w-0 flex-1 bg-transparent py-2.5 outline-none" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {p.onAddAll && available.length > 0 && !t && (
        <button disabled={p.busy} className="text-sm font-medium text-brand-800 hover:underline" onClick={() => p.onAddAll!(available.map((s) => s.email.toLowerCase()))}>
          + Add all active staff ({available.length})
        </button>
      )}
      <ul className="max-h-72 space-y-1 overflow-y-auto">
        {isLoading && <li className="py-4 text-center text-gray-500">Loading…</li>}
        {!isLoading && shown.length === 0 && <li className="py-4 text-center text-gray-500">{t ? 'Nobody found.' : 'Everyone is already added.'}</li>}
        {shown.slice(0, 50).map((s) => (
          <li key={s.id} className="flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-gray-50">
            <Avatar name={fullName(s)} size="sm" />
            <div className="min-w-0 flex-1">
              <div className="truncate">{fullName(s)}</div>
              <div className="truncate text-xs text-gray-500">{s.email}</div>
            </div>
            <button disabled={p.busy} className="rounded-full px-3 py-1.5 text-sm font-medium text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50 disabled:opacity-50" onClick={() => p.onAdd(s)}>
              Add
            </button>
          </li>
        ))}
      </ul>
      {p.allowTyped && p.onAddTyped && (
        <form
          className="flex gap-2 border-t border-gray-100 pt-3"
          onSubmit={async (e: FormEvent) => {
            e.preventDefault()
            const email = typed.trim().toLowerCase()
            if (!isValidAddress(email)) return fail(new Error('Not a valid email address'))
            if (skip.has(email)) return fail(new Error(`${email} is already a member`))
            await p.onAddTyped!(email)
            setTyped('')
          }}
        >
          <input className={field} placeholder="Or type any address, e.g. partner@other.com" value={typed} onChange={(e) => setTyped(e.target.value)} />
          <button disabled={p.busy} className="shrink-0 rounded-full px-4 text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50">
            Add
          </button>
        </form>
      )}
    </div>
  )
}

// Edit the description of a shared or group account
function EditDialog({ target, onClose, onSave }: { target: { title: string; description: string } | null; onClose: () => void; onSave: (d: string) => Promise<unknown> }) {
  const [text, setText] = useState('')
  const [last, setLast] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (target && target.title !== last) {
    setLast(target.title)
    setText(target.description)
  }
  if (!target && last !== null) setLast(null)
  return (
    <Dialog open={!!target} title={target ? `Edit ${target.title}` : ''} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={async (e: FormEvent) => {
          e.preventDefault()
          setBusy(true)
          await onSave(text.trim())
          setBusy(false)
          onClose()
        }}
      >
        <label className="block">
          <span className="mb-1 block text-sm text-gray-600">Description</span>
          <input autoFocus className={field} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Sales team" />
        </label>
        <p className="text-xs text-gray-500">The address itself can't be changed, because people and outside contacts already use it. Create a new one instead.</p>
        <button disabled={busy} className="w-full rounded-full bg-brand-800 px-4 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-50">
          {busy ? 'Saving…' : 'Save'}
        </button>
      </form>
    </Dialog>
  )
}

function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null
  return <p className="mb-4 rounded-xl bg-red-50 p-3 text-red-800">{error instanceof Error ? error.message : String(error)}</p>
}
function Skeleton() {
  return <div className="h-20 animate-pulse rounded-xl bg-white shadow-sm ring-1 ring-black/5" />
}
function Empty({ text }: { text: string }) {
  return <div className="rounded-xl bg-white p-8 text-center text-gray-500 shadow-sm ring-1 ring-black/5">{text}</div>
}

// New shared account / new group account
function CreateDialog({ kind, onClose }: { kind: 'shared' | 'group' | null; onClose: () => void }) {
  const getToken = useToken()
  const qc = useQueryClient()
  const { notify } = useNotice()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const isGroup = kind === 'group'

  function close() {
    onClose()
    window.setTimeout(() => {
      setName('')
      setDescription('')
      setError('')
    }, 250)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const n = name.trim().toLowerCase()
      const res = isGroup ? await adminApi.createList(getToken(), n, description.trim()) : await adminApi.createShared(getToken(), n, description.trim())
      await qc.invalidateQueries({ queryKey: ['admin', isGroup ? 'lists' : 'shared'] })
      notify(`${res.email} created. Now add members.`)
      close()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!kind} title={isGroup ? 'New group account' : 'New shared account'} onClose={close}>
      <form className="space-y-3" onSubmit={submit}>
        <label className="block">
          <span className="mb-1 block text-sm text-gray-600">Address</span>
          <div className="flex items-center rounded-xl bg-gray-50 ring-1 ring-gray-200 focus-within:bg-white focus-within:ring-2 focus-within:ring-brand-200">
            <input
              autoFocus
              required
              className="min-w-0 flex-1 bg-transparent px-3 py-2.5 outline-none"
              placeholder={isGroup ? 'e.g. all-staff' : 'e.g. sales'}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <span className="pr-3 text-gray-500">@{OWN_DOMAIN}</span>
          </div>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm text-gray-600">Description (optional)</span>
          <input className={field} placeholder={isGroup ? 'e.g. Everyone in the company' : 'e.g. Sales team'} value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        {error && <p className="rounded-xl bg-red-50 p-3 text-red-800">{error}</p>}
        <button disabled={busy} className="w-full rounded-full bg-brand-800 px-4 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-50">
          {busy ? 'Creating…' : 'Create'}
        </button>
      </form>
    </Dialog>
  )
}
