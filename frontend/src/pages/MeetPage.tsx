import { Check, Copy, ExternalLink, KeyRound, LogIn, LogOut, Plus, RefreshCw, ShieldOff, Users, Video } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from 'react-oidc-context'
import { adminApi, type MeetRoom } from '../api/admin'
import AppLayout from '../components/AppLayout'
import { useConfirm } from '../hooks/useConfirm'
import { useNotice } from '../hooks/useNotice'
import { useRoles } from '../hooks/useRoles'
import { meetingUrlForRoom, openMeetingWithAuth, parseRoomInput } from '../utils/meet'

function formatDate(iso: string) {
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return iso
  }
}

export default function MeetPage() {
  const auth = useAuth()
  const token = auth.user?.access_token
  const roles = useRoles()
  const isSuperAdmin = roles.includes('mail-super-admin')
  const { notify, fail } = useNotice()
  const confirm = useConfirm()

  const [scope, setScope] = useState<'mine' | 'all'>('mine')
  const [rooms, setRooms] = useState<MeetRoom[]>([])
  const [loading, setLoading] = useState(true)
  const [newTitle, setNewTitle] = useState('')
  const [creating, setCreating] = useState(false)
  const [joinInput, setJoinInput] = useState('')
  const [joining, setJoining] = useState(false)
  const [copiedRoom, setCopiedRoom] = useState<string | null>(null)
  const [busyRoom, setBusyRoom] = useState<string | null>(null)

  const reload = useCallback(
    async (quiet = false) => {
      if (!token) return
      if (!quiet) setLoading(true)
      try {
        const res = await adminApi.listMeetRooms(token, scope)
        setRooms(res.rooms)
      } catch (e) {
        fail(e)
      } finally {
        if (!quiet) setLoading(false)
      }
    },
    [token, scope, fail],
  )

  useEffect(() => {
    if (!token) return
    let cancelled = false
    adminApi
      .listMeetRooms(token, scope)
      .then((res) => {
        if (!cancelled) setRooms(res.rooms)
      })
      .catch((e) => {
        if (!cancelled) fail(e)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [token, scope, fail])

  useEffect(() => {
    const onFocus = () => void reload(true)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [reload])

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    if (!token) return
    setCreating(true)
    try {
      const { room } = await adminApi.createMeetRoom(token, newTitle.trim() || undefined)
      setNewTitle('')
      await openMeetingWithAuth(meetingUrlForRoom(room.room), token, room.title)
    } catch (err) {
      fail(err)
    } finally {
      setCreating(false)
    }
  }

  async function handleJoinByCode(e: FormEvent) {
    e.preventDefault()
    if (!token) return
    const slug = parseRoomInput(joinInput)
    if (!slug) {
      fail(new Error('Enter a valid meeting link or room code (e.g. mtg-abc123).'))
      return
    }
    setJoining(true)
    try {
      const { room } = await adminApi.joinMeetRoom(token, slug)
      setJoinInput('')
      setRooms((prev) => [room, ...prev.filter((r) => r.room !== room.room)])
      await openMeetingWithAuth(meetingUrlForRoom(room.room), token, room.title)
    } catch (err) {
      fail(err)
    } finally {
      setJoining(false)
    }
  }

  async function handleJoinRoom(room: MeetRoom) {
    if (!token) return
    try {
      await openMeetingWithAuth(meetingUrlForRoom(room.room), token, room.title, true)
      void reload(true)
    } catch (err) {
      fail(err)
      void reload(true)
    }
  }

  async function handleCopy(slug: string) {
    try {
      await navigator.clipboard.writeText(meetingUrlForRoom(slug))
      setCopiedRoom(slug)
      notify('Meeting link copied')
      setTimeout(() => setCopiedRoom((cur) => (cur === slug ? null : cur)), 2000)
    } catch {
      fail(new Error('Could not copy link to clipboard'))
    }
  }

  async function handleCopyPasscode(passcode: string) {
    try {
      await navigator.clipboard.writeText(passcode)
      notify('Passcode copied')
    } catch {
      fail(new Error('Could not copy passcode to clipboard'))
    }
  }

  function endMessageFor(room: MeetRoom) {
    return room.participantCount > 1
      ? 'The meeting will be closed. All participants will be removed from the room.'
      : 'The meeting will be closed.'
  }

  async function handleEnd(room: MeetRoom) {
    if (!token) return
    const ok = await confirm({
      title: `End "${room.title}"?`,
      message: endMessageFor(room),
      confirmText: 'End meeting',
      danger: true,
    })
    if (!ok) return
    setBusyRoom(room.room)
    try {
      await adminApi.endMeetRoom(token, room.room)
      setRooms((prev) => prev.filter((r) => r.room !== room.room))
      notify('Meeting ended')
    } catch (err) {
      fail(err)
    } finally {
      setBusyRoom(null)
    }
  }

  async function handleLeave(room: MeetRoom) {
    if (!token) return
    const alone = room.participantCount <= 1
    const ok = await confirm({
      title: alone ? `End "${room.title}"?` : `Leave "${room.title}"?`,
      message: alone ? 'The meeting will be closed.' : 'The meeting will continue for other participants.',
      confirmText: alone ? 'End meeting' : 'Leave meeting',
      danger: alone,
    })
    if (!ok) return
    setBusyRoom(room.room)
    try {
      const res = await adminApi.leaveMeetRoom(token, room.room)
      if (res.ended || scope === 'mine') {
        setRooms((prev) => prev.filter((r) => r.room !== room.room))
      } else {
        void reload(true)
      }
      notify(res.ended ? 'Meeting ended' : 'Left meeting')
    } catch (err) {
      fail(err)
    } finally {
      setBusyRoom(null)
    }
  }

  return (
    <AppLayout>
      <div className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 sm:p-6">
        <div className="mx-auto max-w-4xl space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="flex items-center gap-2 text-xl font-semibold text-gray-900">
                <Video size={22} className="text-brand-800" />
                Meet
              </h1>
              <p className="mt-0.5 text-sm text-gray-500">
                Create a video meeting, join with a link or code, or reopen your recent rooms.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void reload()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
              Refresh
            </button>
          </div>

          {/* Create & Join cards */}
          <div className="grid gap-4 md:grid-cols-2">
            <form onSubmit={handleCreate} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <div className="text-sm font-semibold text-gray-900">New meeting</div>
              <p className="mt-0.5 text-xs text-gray-500">Start a room immediately as host (moderator).</p>
              <div className="mt-3 flex gap-2">
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  maxLength={120}
                  placeholder="Meeting title (optional)"
                  className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-700 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={creating}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-brand-800 px-4 py-2 text-sm font-medium text-white hover:bg-brand-900 disabled:opacity-50"
                >
                  <Plus size={16} />
                  {creating ? 'Starting…' : 'Create'}
                </button>
              </div>
            </form>

            <form onSubmit={handleJoinByCode} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <div className="text-sm font-semibold text-gray-900">Join a meeting</div>
              <p className="mt-0.5 text-xs text-gray-500">Paste a meeting link or room code (e.g. mtg-abc123).</p>
              <div className="mt-3 flex gap-2">
                <input
                  type="text"
                  value={joinInput}
                  onChange={(e) => setJoinInput(e.target.value)}
                  placeholder="Link or room code"
                  className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-700 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={joining || !joinInput.trim()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
                >
                  <LogIn size={16} />
                  {joining ? 'Joining…' : 'Join'}
                </button>
              </div>
            </form>
          </div>

          {/* Room list */}
          <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-4 py-3">
              <div className="flex items-center gap-2">
                {isSuperAdmin ? (
                  <div className="inline-flex rounded-lg bg-gray-100 p-0.5 text-sm">
                    <button
                      type="button"
                      onClick={() => setScope('mine')}
                      className={`rounded-md px-3 py-1 font-medium transition ${
                        scope === 'mine' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'
                      }`}
                    >
                      My meetings
                    </button>
                    <button
                      type="button"
                      onClick={() => setScope('all')}
                      className={`rounded-md px-3 py-1 font-medium transition ${
                        scope === 'all' ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'
                      }`}
                    >
                      All company meetings
                    </button>
                  </div>
                ) : (
                  <h2 className="text-sm font-semibold text-gray-900">Your meetings</h2>
                )}
                {!loading && (
                  <span className="text-xs text-gray-400">
                    {rooms.length} active
                  </span>
                )}
              </div>
            </div>

            {loading ? (
              <div className="p-8 text-center text-sm text-gray-500">Loading meetings…</div>
            ) : rooms.length === 0 ? (
              <div className="p-10 text-center">
                <Video size={32} className="mx-auto text-gray-300" />
                <p className="mt-2 text-sm font-medium text-gray-700">No meetings yet</p>
                <p className="mt-1 text-xs text-gray-500">
                  {scope === 'all'
                    ? 'No staff members have created or joined a meeting room yet.'
                    : 'Create a new meeting above or join one using a link or room code.'}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-gray-100">
                {rooms.map((r) => {
                  const busy = busyRoom === r.room
                  return (
                    <li key={r.room} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 hover:bg-gray-50/60">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium text-gray-900">{r.title}</span>
                          <span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                            Active
                          </span>
                          <code className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">{r.room}</code>
                          {r.passcode && (
                            <button
                              type="button"
                              onClick={() => void handleCopyPasscode(r.passcode!)}
                              title="Click to copy passcode"
                              className="inline-flex items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 font-mono text-xs font-medium text-brand-800 hover:bg-blue-100"
                            >
                              <KeyRound size={11} />
                              {r.passcode}
                            </button>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-gray-500">
                          <span>Host: {r.creatorName || r.creatorEmail}</span>
                          <span className="inline-flex items-center gap-1">
                            <Users size={12} /> {r.participantCount}
                          </span>
                          <span>Last active: {formatDate(r.lastJoinedAt)}</span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleJoinRoom(r)}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-brand-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-900 disabled:opacity-50"
                        >
                          <ExternalLink size={13} />
                          Join
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopy(r.room)}
                          title="Copy meeting link"
                          className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                        >
                          {copiedRoom === r.room ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
                          Copy
                        </button>
                        {r.canLeave && (
                          <button
                            type="button"
                            onClick={() => void handleLeave(r)}
                            disabled={busy}
                            title="Leave and remove from your list"
                            className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:border-red-200 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                          >
                            <LogOut size={13} />
                            Leave
                          </button>
                        )}
                        {r.canEnd && (
                          <button
                            type="button"
                            onClick={() => void handleEnd(r)}
                            disabled={busy}
                            title="End meeting and block future joins"
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                          >
                            <ShieldOff size={13} />
                            End
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </AppLayout>
  )
}
