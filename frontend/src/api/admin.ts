// Calls to our own admin backend (admin-api). The backend checks roles and talks to Keycloak/Stalwart.
export type StaffMember = {
  id: string
  username: string
  email: string
  firstName: string
  lastName: string
  enabled: boolean
  status: 'active' | 'disabled' | 'left'
  isAdmin?: boolean // admin or super admin
  createdAt: number | null
  mailbox: { id: string; quotaBytes: number | null; usedBytes: number } | null
}

export type NewStaff = { firstName: string; lastName: string; username?: string; quotaGB: number }
export type CreatedStaff = { username: string; email: string; temporaryPassword: string }

export type QuarantineReason = { type: 'virus' | 'fileType' | 'encrypted' | 'unscannable'; detail: string }
export type Held = {
  id: string
  at: string
  direction: 'incoming' | 'outgoing'
  from: string
  mailFrom: string
  to: string[]
  sender?: string
  subject: string
  size: number
  attachments: string[]
  reasons: QuarantineReason[]
  releasable: boolean
}
export type LocationResult = {
  locationId: string
  name: string
  path: string
  ok: boolean
  error?: string
  snapshot?: string
  bytesAdded?: number
  repoSize?: number
  snapshotCount?: number
  keptAs?: string[] // what the Saved backups limit keeps it as: latest | daily | weekly | monthly | yearly
  removed?: boolean // deleted by the Saved backups limit
}
export type BackupRun = {
  id: string
  reason: 'scheduled' | 'nightly' | 'weekly' | 'monthly' | 'yearly' | 'manual' // nightly = the Daily backup
  covers?: string[] // plans set for the same time that this one backup counts for
  kind: 'quick' | 'full'
  requestedBy: string
  intervalHours?: number
  startedAt: string
  endedAt?: string
  ok: boolean
  error?: string
  results?: LocationResult[]
  log?: string[]
}
export type BackupKeep = { interval: number; daily: number; weekly: number; monthly: number; yearly: number }
export type BackupLocation = {
  id: string
  isDefault?: boolean
  name: string
  path: string
  enabled: boolean
  use: { quick: boolean; nightly: boolean; weekly: boolean; monthly: boolean; yearly: boolean; manual: boolean }
  keep: BackupKeep
}
export type BackupSettings = {
  // nightlyAt / nightlyPause = the Daily backup; weekly / monthly / yearly = their own runs (day, time, pause)
  schedule: {
    intervalHours: number
    nightlyAt: string
    nightlyPause: boolean
    weeklyDay: number // 1 = Monday ... 7 = Sunday
    weeklyAt: string
    weeklyPause: boolean
    monthlyDay: 'first' | 'last'
    monthlyAt: string
    monthlyPause: boolean
    yearlyDay: 'jan1' | 'dec31'
    yearlyAt: string
    yearlyPause: boolean
  }
  locations: BackupLocation[]
  notify: { report: boolean; alert: boolean }
  composeProject?: string
}
// Admins get only the schedule; super admins get everything
export type LocationCheck = { path: string; ok: boolean; error?: string }
export type BackupInfo = {
  settings: (Partial<BackupSettings> & Pick<BackupSettings, 'schedule'>) | null
  status: { running?: BackupRun | null; history: BackupRun[] }
  runRequested: boolean
  checks?: { checkedAt: string; locations: Record<string, LocationCheck> } | null
}
export type AuditEntry = { time: string; actor: string; action: string; target: string; result: 'ok' | 'failed'; detail?: string }
export type AuditQuery = { area: string; result: string; q: string; from: string; to: string }
export type ScanResult = { result: 'clean' | 'held' | 'virus'; message?: string }

export type Member = { id: string; username: string; email: string; name: string }
export type SharedMailbox = {
  name: string
  email: string
  description: string
  quotaBytes: number | null
  usedBytes: number
  linked: boolean
  members: Member[]
}
export type TeamList = { id: string; name: string; email: string; description: string; recipients: string[]; everyone: boolean; senders: string[] }

async function request<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  let r: Response
  try {
    r = await fetch(`/admin-api${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init?.headers },
    })
  } catch {
    throw new Error("Can't reach the admin service. Check your connection and try again.")
  }
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(body.error ?? `Admin service: ${r.status} ${r.statusText}`)
  return body as T
}

export const adminApi = {
  // Before Send: recipients (group accounts) this person isn't allowed to send to
  canSend: (token: string, recipients: string[]) =>
    request<{ blocked: { address: string; reason: string }[] }>(token, '/mail/can-send', { method: 'POST', body: JSON.stringify({ recipients }) }),
  // Attach in Compose: scan the file before it is accepted
  scanFile: async (token: string, file: File): Promise<ScanResult> => {
    let r: Response
    try {
      r = await fetch('/admin-api/mail/scan', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
        body: file,
      })
    } catch {
      throw new Error("Can't reach the virus scanner. Check your connection and try again.")
    }
    const body = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(body.error ?? `Virus scanner: ${r.status} ${r.statusText}`)
    return body as ScanResult
  },
  heldTypes: (token: string) => request<{ extensions: string[] }>(token, '/mail/held-types'),
  listQuarantine: (token: string) => request<Held[]>(token, '/quarantine'),
  quarantineCount: (token: string) => request<{ count: number }>(token, '/quarantine/count'),
  previewHeld: (token: string, id: string) => request<{ text: string }>(token, `/quarantine/${id}/preview`),
  releaseHeld: (token: string, id: string) =>
    request<{ ok: true }>(token, `/quarantine/${id}/release`, { method: 'POST', body: JSON.stringify({ understood: true }) }),
  deleteHeld: (token: string, id: string) => request<{ ok: true }>(token, `/quarantine/${id}`, { method: 'DELETE' }),
  backupInfo: (token: string) => request<BackupInfo>(token, '/backups'),
  saveBackupSettings: (token: string, settings: BackupSettings) =>
    request<{ ok: true; savedAt: string }>(token, '/backups/settings', { method: 'PUT', body: JSON.stringify({ settings, understood: true }) }),
  saveBackupNotify: (token: string, notify: BackupSettings['notify']) =>
    request<{ ok: true }>(token, '/backups/notify', { method: 'PUT', body: JSON.stringify(notify) }),
  runBackup: (token: string, kind: 'quick' | 'full') =>
    request<{ ok: true }>(token, '/backups/run', { method: 'POST', body: JSON.stringify({ kind, understood: kind === 'full' }) }),
  auditLog: (token: string, f: AuditQuery, page: number | 'all') => {
    const qs = new URLSearchParams({ area: f.area, result: f.result, q: f.q, from: f.from, to: f.to, ...(page === 'all' ? { all: '1' } : { page: String(page), limit: '50' }) })
    return request<{ entries: AuditEntry[]; total: number; start: number; pageSize: number; more: boolean }>(token, `/audit?${qs}`)
  },
  listStaff: (token: string, search = '') => request<StaffMember[]>(token, `/staff${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  createStaff: (token: string, input: NewStaff) => request<CreatedStaff>(token, '/staff', { method: 'POST', body: JSON.stringify(input) }),
  resetPassword: (token: string, id: string) => request<CreatedStaff>(token, `/staff/${id}/reset-password`, { method: 'POST' }),
  disable: (token: string, id: string) => request<{ ok: true }>(token, `/staff/${id}/disable`, { method: 'POST' }),
  enable: (token: string, id: string) => request<{ ok: true }>(token, `/staff/${id}/enable`, { method: 'POST' }),
  leaver: (token: string, id: string) => request<{ ok: true }>(token, `/staff/${id}/leaver`, { method: 'POST' }),
  reactivate: (token: string, id: string) => request<CreatedStaff>(token, `/staff/${id}/reactivate`, { method: 'POST' }),
  exportLink: (token: string, id: string) => request<{ url: string }>(token, `/staff/${id}/export`, { method: 'POST' }),
  listShared: (token: string) => request<SharedMailbox[]>(token, '/shared/mailboxes'),
  createShared: (token: string, name: string, description: string) =>
    request<{ email: string }>(token, '/shared/mailboxes', { method: 'POST', body: JSON.stringify({ name, description }) }),
  addMember: (token: string, name: string, userId: string) =>
    request<{ ok: true }>(token, `/shared/mailboxes/${encodeURIComponent(name)}/members`, { method: 'POST', body: JSON.stringify({ userId }) }),
  removeMember: (token: string, name: string, userId: string) =>
    request<{ ok: true }>(token, `/shared/mailboxes/${encodeURIComponent(name)}/members/${userId}`, { method: 'DELETE' }),
  setSharedQuota: (token: string, name: string, quotaGB: number) =>
    request<{ ok: true }>(token, `/shared/mailboxes/${encodeURIComponent(name)}/quota`, { method: 'PATCH', body: JSON.stringify({ quotaGB }) }),
  editShared: (token: string, name: string, description: string) =>
    request<{ ok: true }>(token, `/shared/mailboxes/${encodeURIComponent(name)}`, { method: 'PATCH', body: JSON.stringify({ description }) }),
  exportShared: (token: string, name: string) => request<{ url: string }>(token, `/shared/mailboxes/${encodeURIComponent(name)}/export`, { method: 'POST' }),
  deleteShared: (token: string, name: string) => request<{ ok: true }>(token, `/shared/mailboxes/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  setEveryone: (token: string, id: string, everyone: boolean) =>
    request<{ ok: true }>(token, `/shared/lists/${id}/everyone`, { method: 'PUT', body: JSON.stringify({ everyone }) }),
  editList: (token: string, id: string, description: string) =>
    request<{ ok: true }>(token, `/shared/lists/${id}`, { method: 'PATCH', body: JSON.stringify({ description }) }),
  deleteList: (token: string, id: string) => request<{ ok: true }>(token, `/shared/lists/${id}`, { method: 'DELETE' }),
  listLists: (token: string) => request<TeamList[]>(token, '/shared/lists'),
  createList: (token: string, name: string, description: string) =>
    request<{ email: string }>(token, '/shared/lists', { method: 'POST', body: JSON.stringify({ name, description }) }),
  setRecipients: (token: string, id: string, emails: string[]) =>
    request<{ ok: true }>(token, `/shared/lists/${id}/recipients`, { method: 'PUT', body: JSON.stringify({ emails }) }),
  setSenders: (token: string, id: string, emails: string[]) =>
    request<{ ok: true }>(token, `/shared/lists/${id}/senders`, { method: 'PUT', body: JSON.stringify({ emails }) }),
  setQuota: (token: string, id: string, quotaGB: number) =>
    request<{ ok: true }>(token, `/staff/${id}/quota`, { method: 'PATCH', body: JSON.stringify({ quotaGB }) }),
}
