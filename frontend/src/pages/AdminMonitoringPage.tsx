import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Activity, BellRing, CheckCircle2, Clock, Cpu, HardDrive, MemoryStick, Send, ShieldAlert, ShieldCheck, Trash2, User, Users, XCircle } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { useAuth } from 'react-oidc-context'
import { adminApi, type MonitorAlert, type MonitorPending, type MonitorSnapshot } from '../api/admin'
import AppLayout from '../components/AppLayout'
import Dialog from '../components/Dialog'
import { useConfirm } from '../hooks/useConfirm'
import { useNotice } from '../hooks/useNotice'
import { useRoles } from '../hooks/useRoles'

// Admin › Monitoring: how the server is doing right now, and who gets which Telegram alert.
// Super admin, admin and monitoring roles see it; only super admins change recipients and ticks.

const card = 'rounded-xl bg-white p-4 shadow-sm ring-1 ring-black/5'
const field = 'w-full rounded-xl bg-gray-50 px-3 py-2.5 outline-none ring-1 ring-gray-200 focus:bg-white focus:ring-2 focus:ring-brand-200'
const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`
const time = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

function useToken() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  return () => token.current
}

// Green below the limit, amber close to it, red over it
function Bar({ pct, limit }: { pct: number; limit: number }) {
  const color = pct >= limit ? 'bg-red-500' : pct >= limit - 10 ? 'bg-amber-500' : 'bg-green-500'
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-gray-100">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  )
}

function Tile({ icon, title, ok, children }: { icon: ReactNode; title: string; ok: boolean | null; children: ReactNode }) {
  return (
    <div className={card}>
      <div className="mb-2 flex items-center gap-2">
        <span className="text-gray-500">{icon}</span>
        <span className="flex-1 font-medium">{title}</span>
        {ok === null ? <span className="text-xs text-gray-400">unknown</span> : ok ? <CheckCircle2 size={18} className="text-green-600" /> : <XCircle size={18} className="text-red-600" />}
      </div>
      <div className="space-y-2 text-sm text-gray-700">{children}</div>
    </div>
  )
}

function StatusTiles({ s }: { s: MonitorSnapshot }) {
  const services = [...s.services, s.clamav]
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Tile icon={<HardDrive size={18} />} title="Disks" ok={s.disks.every((d) => d.usedPct < 85)}>
        {s.disks.map((d) => (
          <div key={d.path}>
            <div className="flex justify-between">
              <span>{d.label}</span>
              <span className="text-gray-500">
                {d.usedPct}% · {gb(d.used)} of {gb(d.total)}
              </span>
            </div>
            <Bar pct={d.usedPct} limit={85} />
          </div>
        ))}
        {!s.disks.length && <p className="text-gray-500">No disk found to watch.</p>}
      </Tile>
      <Tile icon={<MemoryStick size={18} />} title="Memory" ok={s.ram ? s.ram.usedPct < 90 : null}>
        {s.ram && (
          <>
            <div className="flex justify-between">
              <span>{s.ram.usedPct}% used</span>
              <span className="text-gray-500">
                {gb(s.ram.used)} of {gb(s.ram.total)}
              </span>
            </div>
            <Bar pct={s.ram.usedPct} limit={90} />
          </>
        )}
      </Tile>
      <Tile icon={<Cpu size={18} />} title="Processor" ok={s.cpu ? s.cpu.usedPct < 90 : null}>
        {s.cpu ? (
          <>
            <div>{s.cpu.usedPct}% busy</div>
            <Bar pct={s.cpu.usedPct} limit={90} />
          </>
        ) : (
          <p className="text-gray-500">Measured from the next check.</p>
        )}
      </Tile>
      <Tile icon={<Activity size={18} />} title="Services" ok={services.every((x) => x.ok)}>
        {services.map((x) => (
          <div key={x.name} className="flex items-center gap-2">
            <span className={`size-2 shrink-0 rounded-full ${x.ok ? 'bg-green-500' : 'bg-red-500'}`} />
            <span className="flex-1">{x.name}</span>
            {!x.ok && <span className="truncate text-xs text-red-700">{x.detail}</span>}
          </div>
        ))}
      </Tile>
      <Tile icon={<Send size={18} />} title="Mail queue" ok={s.queue.known ? (s.queue.oldestMinutes ?? 0) < 30 : null}>
        {s.queue.known ? (
          <p>
            {s.queue.waiting === 0 ? 'Nothing waiting to be delivered.' : `${s.queue.waiting} message${s.queue.waiting > 1 ? 's' : ''} waiting`}
            {s.queue.waiting > 0 && s.queue.oldestMinutes !== null ? `, the oldest for ${s.queue.oldestMinutes} min.` : ''}
          </p>
        ) : (
          <p className="text-amber-700">{s.queue.detail}</p>
        )}
      </Tile>
      <Tile icon={<ShieldAlert size={18} />} title="Quarantine" ok={s.quarantine.waiting <= 20}>
        <p>{s.quarantine.waiting === 0 ? 'No emails waiting.' : `${s.quarantine.waiting} email${s.quarantine.waiting > 1 ? 's' : ''} waiting in Admin › Quarantine.`}</p>
      </Tile>
    </div>
  )
}

function AlertState({ a }: { a: MonitorAlert }) {
  if (a.id === 'backup') return <span className="text-xs text-gray-500">Sent for every failed backup</span>
  if (a.state.status === 'problem')
    return (
      <span className="text-xs text-red-700" title={a.state.detail}>
        Problem since {a.state.since ? time(a.state.since) : '?'}
      </span>
    )
  if (a.state.status === 'pending') return <span className="text-xs text-amber-700">Watching: {a.state.detail.split('\n')[0]}</span>
  return <span className="text-xs text-green-700">OK</span>
}

export default function AdminMonitoringPage() {
  const roles = useRoles()
  const isSuper = roles.includes('mail-super-admin')
  const getToken = useToken()
  const qc = useQueryClient()
  const { notify, fail } = useNotice()
  const confirm = useConfirm()
  const { data, isLoading, error } = useQuery({ queryKey: ['admin', 'monitoring'], queryFn: () => adminApi.monitoring(getToken()), refetchInterval: 30_000 })
  const [busy, setBusy] = useState<string | null>(null)
  const [adding, setAdding] = useState<MonitorPending | null>(null)
  const [name, setName] = useState('')
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin', 'monitoring'] })

  async function act(key: string, run: () => Promise<unknown>, done?: string) {
    setBusy(key)
    try {
      await run()
      if (done) notify(done)
      await refresh()
    } catch (e) {
      fail(e)
    } finally {
      setBusy(null)
    }
  }

  const problems = data?.alerts.filter((a) => a.state.status === 'problem') ?? []

  return (
    <AppLayout>
      <article className="min-w-0 flex-1 overflow-y-auto bg-gray-50 p-4 md:p-6">
        <div className="mx-auto max-w-6xl space-y-4">
          <div className="flex animate-fade-up flex-wrap items-center gap-3">
            <Activity size={24} className="text-brand-800" />
            <h1 className="text-xl font-semibold">Monitoring</h1>
            {data?.snapshot && <span className="text-sm text-gray-500">Checked {time(data.snapshot.at)} · every minute</span>}
          </div>

          {error && <p className="rounded-xl bg-red-50 p-3 text-red-800">{error instanceof Error ? error.message : String(error)}</p>}
          {isLoading && <div className="h-40 animate-pulse rounded-xl bg-white shadow-sm ring-1 ring-black/5" />}

          {data && (
            <>
              {/* Overall line */}
              <div className={`${card} flex animate-fade-up items-center gap-3`}>
                {problems.length ? <XCircle size={22} className="shrink-0 text-red-600" /> : <ShieldCheck size={22} className="shrink-0 text-green-600" />}
                <div>
                  <div className="font-medium">{problems.length ? `${problems.length} problem${problems.length > 1 ? 's' : ''} right now` : 'Everything is running normally'}</div>
                  {problems.map((p) => (
                    <div key={p.id} className="text-sm text-red-700">
                      {p.name}: {p.state.detail.split('\n')[0]}
                    </div>
                  ))}
                </div>
              </div>

              {data.snapshot ? <StatusTiles s={data.snapshot} /> : <div className={`${card} text-gray-500`}>The first check runs within a minute after the admin service starts.</div>}

              {/* Alerts × recipients */}
              <section className={`${card} animate-fade-up`}>
                <div className="mb-1 flex items-center gap-2">
                  <BellRing size={18} className="text-gray-500" />
                  <h2 className="font-semibold">Telegram alerts</h2>
                </div>
                <p className="mb-3 text-sm text-gray-500">
                  Tick who gets each alert. A problem is sent right away, then a reminder every hour while it lasts, and a message when it's resolved.
                </p>
                {!data.telegram.enabled || data.telegram.error ? (
                  <p className="mb-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-800">{data.telegram.error ?? 'Telegram is not set up.'}</p>
                ) : null}
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[40rem] text-sm">
                    <thead className="text-gray-500">
                      <tr className="border-b border-gray-200">
                        <th className="px-3 py-2 text-left font-medium">Alert</th>
                        <th className="px-3 py-2 text-left font-medium">When</th>
                        <th className="px-3 py-2 text-left font-medium">Now</th>
                        {data.recipients.map((r) => (
                          <th key={r.id} className="px-3 py-2 text-center font-medium">
                            <span className="inline-flex items-center gap-1">
                              {r.kind === 'group' ? <Users size={14} /> : <User size={14} />}
                              {r.name}
                            </span>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {data.alerts.map((a) => (
                        <tr key={a.id}>
                          <td className="px-3 py-2.5 font-medium">{a.name}</td>
                          <td className="px-3 py-2.5 text-gray-600">{a.rule}</td>
                          <td className="px-3 py-2.5">
                            <AlertState a={a} />
                          </td>
                          {data.recipients.map((r) => {
                            const on = a.recipients.includes(r.id)
                            const key = `${a.id}:${r.id}`
                            return (
                              <td key={r.id} className="px-3 py-2.5 text-center">
                                <input
                                  type="checkbox"
                                  className="size-4 cursor-pointer accent-brand-700 disabled:cursor-not-allowed"
                                  aria-label={`${a.name} to ${r.name}`}
                                  checked={on}
                                  disabled={!isSuper || busy === key}
                                  onChange={() => act(key, () => adminApi.setAlertRecipient(getToken(), a.id, r.id, !on))}
                                />
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!data.recipients.length && <p className="mt-2 text-sm text-gray-500">Nobody receives alerts yet. Add someone below.</p>}
              </section>

              {/* Recipients (super admin) */}
              {isSuper && (
                <section className={`${card} animate-fade-up`}>
                  <h2 className="mb-1 font-semibold">Who receives alerts</h2>
                  <p className="mb-3 text-sm text-gray-500">
                    To add a person: they open {data.telegram.username ? <b>@{data.telegram.username}</b> : 'your bot'} in Telegram and send <b>/start</b>. To add a group: add the bot to the group
                    and send <b>/start</b> there. They then appear below under "Waiting to be added".
                  </p>

                  <div className="divide-y divide-gray-100 rounded-xl ring-1 ring-gray-200">
                    {data.recipients.map((r) => (
                      <div key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                        {r.kind === 'group' ? <Users size={18} className="text-gray-500" /> : <User size={18} className="text-gray-500" />}
                        <div className="flex-1">
                          <div className="font-medium">{r.name}</div>
                          <div className="text-xs text-gray-500">
                            {r.kind === 'group' ? 'Group' : 'Person'} · added {time(r.addedAt)}
                          </div>
                        </div>
                        <button
                          disabled={busy === `test:${r.id}`}
                          className="rounded-full px-3 py-1.5 text-sm text-brand-800 ring-1 ring-brand-200 hover:bg-brand-50"
                          onClick={() => act(`test:${r.id}`, () => adminApi.testRecipient(getToken(), r.id), `Test message sent to ${r.name}.`)}
                        >
                          Send test
                        </button>
                        <button
                          className="rounded-full p-2 text-gray-500 hover:bg-red-50 hover:text-red-700"
                          aria-label={`Remove ${r.name}`}
                          title={`Remove ${r.name}`}
                          onClick={async () => {
                            const ok = await confirm({ title: `Remove ${r.name}?`, message: `${r.name} will no longer receive any alert. They can be added again later.`, confirmText: 'Remove', danger: true })
                            if (ok) await act(`rm:${r.id}`, () => adminApi.removeRecipient(getToken(), r.id), `${r.name} removed.`)
                          }}
                        >
                          <Trash2 size={18} />
                        </button>
                      </div>
                    ))}
                    {!data.recipients.length && <p className="px-3 py-3 text-sm text-gray-500">Nobody yet.</p>}
                  </div>

                  {data.pending.length > 0 && (
                    <>
                      <h3 className="mb-2 mt-4 flex items-center gap-2 text-sm font-medium text-gray-700">
                        <Clock size={16} /> Waiting to be added
                      </h3>
                      <div className="divide-y divide-gray-100 rounded-xl ring-1 ring-amber-200">
                        {data.pending.map((p) => (
                          <div key={p.chatId} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                            {p.kind === 'group' ? <Users size={18} className="text-gray-500" /> : <User size={18} className="text-gray-500" />}
                            <div className="flex-1">
                              <div className="font-medium">{p.name}</div>
                              <div className="text-xs text-gray-500">
                                {p.kind === 'group' ? 'Group' : 'Person'} · asked {time(p.at)}
                              </div>
                            </div>
                            <button
                              className="rounded-full bg-brand-700 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-800"
                              onClick={() => {
                                setName(p.name)
                                setAdding(p)
                              }}
                            >
                              Add
                            </button>
                            <button className="rounded-full px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-100" onClick={() => act(`ig:${p.chatId}`, () => adminApi.ignorePending(getToken(), p.chatId))}>
                              Ignore
                            </button>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </article>

      <Dialog open={!!adding} title="Add to Telegram alerts" onClose={() => setAdding(null)}>
        {adding && (
          <div className="space-y-4">
            <label className="block">
              <span className="mb-1 block text-sm text-gray-600">Name shown in the alerts table</span>
              <input className={field} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus />
            </label>
            <p className="text-sm text-gray-500">They will receive every alert. Untick the ones they don't need afterwards.</p>
            <div className="flex justify-end gap-2">
              <button className="rounded-full px-4 py-2.5 text-gray-700 hover:bg-gray-100" onClick={() => setAdding(null)}>
                Cancel
              </button>
              <button
                disabled={!name.trim() || busy === 'add'}
                className="rounded-full bg-brand-800 px-5 py-2.5 font-medium text-white hover:bg-brand-900 disabled:opacity-40"
                onClick={async () => {
                  const p = adding
                  await act('add', () => adminApi.addRecipient(getToken(), p.chatId, name.trim()), `${name.trim()} added.`)
                  setAdding(null)
                }}
              >
                Add
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </AppLayout>
  )
}
