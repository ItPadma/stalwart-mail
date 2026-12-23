// Calls to our own admin backend (admin-api). The backend checks roles and talks to Keycloak/Stalwart.
import { API_BASE } from '../config'

export type StaffMember = {
  id: string
  username: string
  email: string
  firstName: string
  lastName: string
  enabled: boolean
  status: 'active' | 'disabled' | 'left'
  isAdmin?: boolean // admin or super admin
  level?: number // 0 staff, 1 helpdesk/monitoring/auditor, 2 admin, 3 super admin
  role?: StaffRole
  createdAt: number | null
  mailbox: { id: string; quotaBytes: number | null; usedBytes: number } | null
  locked?: boolean // too many wrong passwords: sign-in blocked for a while
  recoveryEmail?: string | null // personal address for "Forgot password"
  timeZone?: string // calendar time zone (WIB when not set)
}

// One role per person (Keycloak realm role; staff = none)
export type StaffRole = 'staff' | 'helpdesk' | 'monitoring' | 'auditor' | 'admin' | 'super-admin'
export const ROLE_LABEL: Record<StaffRole, string> = { staff: 'Staff', helpdesk: 'Helpdesk', monitoring: 'Monitoring', auditor: 'Auditor', admin: 'Admin', 'super-admin': 'Super admin' }
export const ROLE_LEVEL: Record<StaffRole, number> = { staff: 0, helpdesk: 1, monitoring: 1, auditor: 1, admin: 2, 'super-admin': 3 }
// Roles someone at `myLevel` may give (below their level; a super admin also super admin)
export const givableRoles = (myLevel: number) => (Object.keys(ROLE_LEVEL) as StaffRole[]).filter((r) => ROLE_LEVEL[r] < myLevel || (myLevel === 3 && r === 'super-admin'))
export type NewStaff = { firstName: string; lastName: string; username?: string; quotaGB: number; role?: StaffRole; timeZone?: string }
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
  archive?: { snapshot: string; bytesAdded: number; folders: string[] } // archive folders, with the Daily backup
  archiveWarning?: string // archive (partly) not included; the mail backup still counts
  setProblem?: 'missing' | 'different' // its backup set is gone or replaced: nothing was backed up there
}
export type BackupRun = {
  id: string
  reason: 'scheduled' | 'nightly' | 'weekly' | 'monthly' | 'yearly' | 'manual' | 'archive' // nightly = the Daily backup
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
export type BackupKeep = { interval: number; daily: number; weekly: number; monthly: number; yearly: number; archive: number; manual: number } // archive: archive backups; manual: Back up now
export type BackupLocation = {
  id: string
  isDefault?: boolean
  name: string
  type?: 'folder' | 'office' // office = the office PC (add-only REST server); path is then its address
  path: string
  cleanupAt?: string // office box: when it cleans up itself (night time)
  loginSet?: number // office box: its login set in .env (OFFICEBOX_<n>_USER / _PASSWORD / _TOKEN)
  enabled: boolean
  use: { quick: boolean; nightly: boolean; weekly: boolean; monthly: boolean; yearly: boolean; manual: boolean; archive?: boolean } // archive: with the Daily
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
    archiveAt: string // the archive backup: once a day, never stops mail
  }
  locations: BackupLocation[]
  notify: { report: boolean; alert: boolean }
  composeProject?: string
}
// Admins get only the schedule; super admins get everything
// found: its backup set is there; setProblem: a set it had before is gone (disk not mounted?)
export type LocationCheck = { path: string; ok: boolean; error?: string; found?: boolean; setProblem?: 'missing' | 'different' }
export type BackupInfo = {
  settings: (Partial<BackupSettings> & Pick<BackupSettings, 'schedule'>) | null
  status: { running?: BackupRun | null; history: BackupRun[] }
  runRequested: boolean
  checks?: { checkedAt: string; locations: Record<string, LocationCheck> } | null
  officeReports?: Record<string, OfficeReport> | null // the office box's own cleanup results
  officeboxSets?: Record<string, OfficeSet> | null // the office box logins found in .env (names only, no secrets)
}
export type OfficeSet = { user: string; password: boolean; token: boolean }
export type OfficeReport = { ok: boolean; at: string; error?: string; kept?: number; removed?: number; repoSize?: number; snapshotCount?: number }
export type AuditEntry = { time: string; actor: string; action: string; target: string; result: 'ok' | 'failed'; detail?: string }
export type AuditQuery = { area: string; result: string; q: string; from: string; to: string }
export type MonitorService = { name: string; ok: boolean; detail: string }
export type MonitorSnapshot = {
  at: string
  disks: { label: string; path: string; usedPct: number; used: number; total: number }[]
  ram: { usedPct: number; used: number; total: number } | null
  cpu: { usedPct: number } | null
  services: MonitorService[]
  clamav: MonitorService
  queue: { known: boolean; waiting: number; oldestMinutes: number | null; detail: string }
  quarantine: { waiting: number }
}
export type MonitorAlert = {
  id: string
  name: string
  rule: string
  forMinutes: number
  state: { status: 'ok' | 'pending' | 'problem'; since: string | null; lastSent: string | null; detail: string }
  recipients: string[]
}
export type MonitorRecipient = { id: string; name: string; kind: 'person' | 'group'; addedAt: string }
export type MonitorPending = { chatId: number; name: string; kind: 'person' | 'group'; at: string }
export type MonitorInfo = {
  snapshot: MonitorSnapshot | null
  alerts: MonitorAlert[]
  recipients: MonitorRecipient[]
  pending: MonitorPending[]
  telegram: { enabled: boolean; username: string | null; error?: string }
}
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
// Admin › Holidays
export type HolidayItem = { id: string; date: string; name: string; kind: 'national' | 'cuti'; follow: boolean; everyone: boolean; teams: string[]; people: string[]; moves?: boolean }
export type TeamList = { id: string; name: string; email: string; description: string; recipients: string[]; everyone: boolean; senders: string[] }

// ---------------------------------------------------------------- Admin › Archive
export type ArchiveSettings = { active: boolean; location: string; runAt: string; ageYears: number; retentionYears: number } // location = id
export type ArchiveLocation = { id: string; name: string; path: string; status: 'ok' | 'missing' | 'readonly'; detail?: string; freeBytes: number | null; totalBytes: number | null }
export type ArchiveRun = {
  id: string
  by: string
  startedAt: string
  endedAt?: string
  status: 'running' | 'waiting' | 'done' | 'stopped' | 'failed'
  note?: string
  archived: number
  failed: number
  bytes: number
  deleted: number
  lastError?: string
}
export type ArchiveCopy = {
  id: string
  from: string
  to: string
  by: string
  phase: 'checking' | 'question' | 'copying' | 'waiting' | 'done' | 'failed' | 'cancelled'
  startedAt: string
  endedAt?: string
  total: number
  checked: number
  identical: number
  conflicts: number
  toCopy: number
  copied: number
  replaced: number
  kept: number
  skipped: number
  failed: number
  choice?: 'replace' | 'keep' | 'skip'
  error?: string
}
export type ArchiveInfo = {
  settings: ArchiveSettings
  choices: { times: string[]; ages: number[]; retentions: number[] }
  locations: ArchiveLocation[]
  allowedPaths: string[]
  running: boolean
  stopping: boolean // Stop was pressed, finishing the current email
  current: ArchiveRun | null
  history: ArchiveRun[]
  copy: ArchiveCopy | null // in progress
  copyHistory: ArchiveCopy[] // last 10, newest first
  totals: { count: number; bytes: number; oldest: string | null; newest: string | null }
  mailboxes: string[]
  dbError: string | null
  testDays: number | null
  backupSchedule: { intervalHours: number; nightlyAt: string; weeklyAt: string; monthlyAt: string; yearlyAt: string } | null
}
export type ArchivedEmail = {
  id: number
  mailbox: string
  folder: string
  from: string
  to: string
  subject: string
  receivedAt: string
  archivedAt: string
  size: number
  hasAttachment: boolean
  restoredAt: string | null
  restoredBy: string | null
}
export type ArchiveSearch = { q?: string; mailbox?: string; from?: string; to?: string; page?: number; limit?: number }

async function request<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  let r: Response
  try {
    r = await fetch(`${API_BASE}/admin-api${path}`, {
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
      r = await fetch(`${API_BASE}/admin-api/mail/scan`, {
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
  monitoring: (token: string) => request<MonitorInfo>(token, '/monitoring'),
  addRecipient: (token: string, chatId: number, name: string) => request<{ ok: true }>(token, '/monitoring/recipients', { method: 'POST', body: JSON.stringify({ chatId, name }) }),
  ignorePending: (token: string, chatId: number) => request<{ ok: true }>(token, `/monitoring/pending/${chatId}`, { method: 'DELETE' }),
  removeRecipient: (token: string, id: string) => request<{ ok: true }>(token, `/monitoring/recipients/${id}`, { method: 'DELETE' }),
  setAlertRecipient: (token: string, alertId: string, recipientId: string, on: boolean) =>
    request<{ ok: true }>(token, `/monitoring/alerts/${alertId}/${recipientId}`, { method: 'PUT', body: JSON.stringify({ on }) }),
  testRecipient: (token: string, id: string) => request<{ ok: true }>(token, `/monitoring/recipients/${id}/test`, { method: 'POST' }),
  listStaff: (token: string, search = '') => request<StaffMember[]>(token, `/staff${search ? `?search=${encodeURIComponent(search)}` : ''}`),
  createStaff: (token: string, input: NewStaff) => request<CreatedStaff>(token, '/staff', { method: 'POST', body: JSON.stringify(input) }),
  setStaffRole: (token: string, id: string, role: StaffRole) => request<{ role: StaffRole }>(token, `/staff/${id}/role`, { method: 'PUT', body: JSON.stringify({ role }) }),
  unlockStaff: (token: string, id: string) => request<{ ok: true }>(token, `/staff/${id}/unlock`, { method: 'POST' }),
  setStaffRecoveryEmail: (token: string, id: string, email: string | null) =>
    request<{ ok: true }>(token, `/staff/${id}/recovery-email`, { method: 'PUT', body: JSON.stringify({ email }) }),
  myAppPasswords: (token: string) => request<MyAppPasswords>(token, '/account/app-passwords'),
  createAppPassword: (token: string, name: string) =>
    request<{ id: string; name: string; secret: string }>(token, '/account/app-passwords', { method: 'POST', body: JSON.stringify({ name }) }),
  deleteAppPassword: (token: string, id: string) => request<{ ok: true }>(token, `/account/app-passwords/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  staffAppPasswords: (token: string, id: string) => request<{ list: AppPassword[] }>(token, `/staff/${id}/app-passwords`),
  removeStaffAppPassword: (token: string, id: string, appId: string) =>
    request<{ ok: true }>(token, `/staff/${id}/app-passwords/${encodeURIComponent(appId)}`, { method: 'DELETE' }),
  removeStaffAppPasswords: (token: string, id: string) => request<{ removed: number }>(token, `/staff/${id}/app-passwords`, { method: 'DELETE' }),
  mySecurity: (token: string) => request<{ recoveryEmail: string | null }>(token, '/account/security'),
  sendRecoveryCode: (token: string, email: string) => request<{ ok: true; sentTo: string }>(token, '/account/recovery-email', { method: 'POST', body: JSON.stringify({ email }) }),
  verifyRecoveryCode: (token: string, code: string) =>
    request<{ ok: true; recoveryEmail: string }>(token, '/account/recovery-email/verify', { method: 'POST', body: JSON.stringify({ code }) }),
  removeRecoveryEmail: (token: string) => request<{ ok: true }>(token, '/account/recovery-email', { method: 'DELETE' }),
  resetPassword: (token: string, id: string) => request<CreatedStaff>(token, `/staff/${id}/reset-password`, { method: 'POST' }),
  disable: (token: string, id: string) => request<{ ok: true }>(token, `/staff/${id}/disable`, { method: 'POST' }),
  enable: (token: string, id: string) => request<{ ok: true }>(token, `/staff/${id}/enable`, { method: 'POST' }),
  leaver: (token: string, id: string) => request<{ ok: true }>(token, `/staff/${id}/leaver`, { method: 'POST' }),
  reactivate: (token: string, id: string) => request<CreatedStaff>(token, `/staff/${id}/reactivate`, { method: 'POST' }),
  archiveInfo: (token: string) => request<ArchiveInfo>(token, '/archive'),
  saveArchiveSettings: (token: string, settings: ArchiveSettings) => request<{ ok: true }>(token, '/archive/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  runArchive: (token: string) => request<ArchiveRun>(token, '/archive/run', { method: 'POST' }),
  stopArchive: (token: string) => request<{ ok: true }>(token, '/archive/stop', { method: 'POST' }),
  searchArchive: (token: string, p: ArchiveSearch) => {
    const qs = new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]))
    return request<{ total: number; page: number; limit: number; list: ArchivedEmail[] }>(token, `/archive/search?${qs}`)
  },
  archivedEmail: (token: string, id: number) => request<ArchivedEmail & { text: string; attachments: string[] }>(token, `/archive/emails/${id}`),
  archivedEml: async (token: string, id: number) => {
    const r = await fetch(`${API_BASE}/admin-api/archive/emails/${id}/eml`, { headers: { Authorization: `Bearer ${token}` } })
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `Download failed: ${r.status}`)
    return r.blob()
  },
  restoreArchived: (token: string, ids: number[]) =>
    request<{ restored: number; failed: number; errors: string[] }>(token, '/archive/restore', { method: 'POST', body: JSON.stringify({ ids }) }),
  archiveExport: (token: string, body: { ids?: number[]; q?: string; mailbox?: string; from?: string; to?: string }) =>
    request<{ url: string }>(token, '/archive/export', { method: 'POST', body: JSON.stringify(body) }),
  startArchiveCopy: (token: string, from: string, to: string) => request<ArchiveCopy>(token, '/archive/copy', { method: 'POST', body: JSON.stringify({ from, to }) }),
  answerArchiveCopy: (token: string, choice: 'replace' | 'keep' | 'skip' | 'cancel') =>
    request<{ ok: true }>(token, '/archive/copy/answer', { method: 'POST', body: JSON.stringify({ choice }) }),
  addArchiveLocation: (token: string, name: string, path: string) =>
    request<ArchiveLocation>(token, '/archive/locations', { method: 'POST', body: JSON.stringify({ name, path }) }),
  editArchiveLocation: (token: string, id: string, name: string, path: string) =>
    request<{ id: string; name: string; path: string }>(token, `/archive/locations/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ name, path }) }),
  removeArchiveLocation: (token: string, id: string) => request<{ ok: true }>(token, `/archive/locations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  cancelArchiveCopy: (token: string) => request<{ ok: true }>(token, '/archive/copy/cancel', { method: 'POST' }),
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
  // Calendar
  setStaffTimeZone: (token: string, id: string, timeZone: string) =>
    request<{ ok: true }>(token, `/staff/${id}/time-zone`, { method: 'PUT', body: JSON.stringify({ timeZone }) }),
  organisedMeetings: (token: string, id: string) =>
    request<{ count: number; items: { title: string; start: string; repeats: boolean }[]; error?: string }>(token, `/staff/${id}/organised-meetings`),
  holidays: (token: string, year: number) => request<{ year: string; items: HolidayItem[]; years: string[] }>(token, `/calendar/admin/holidays?year=${year}`),
  saveHolidays: (token: string, year: number, items: HolidayItem[]) =>
    request<{ ok: true }>(token, `/calendar/admin/holidays/${year}`, { method: 'PUT', body: JSON.stringify({ items }) }),
  teamCalendarsOff: (token: string) => request<{ off: string[] }>(token, '/calendar/teams'),
  setTeamCalendar: (token: string, name: string, enabled: boolean) =>
    request<{ ok: true }>(token, `/calendar/admin/teams/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify({ enabled }) }),
  saveTerms: (token: string, doc: { title: string; content: string }) =>
    request<TermsDoc>(token, '/terms', { method: 'PUT', body: JSON.stringify(doc) }),
  meetToken: (token: string, room: string, title?: string) =>
    request<{ jwt: string | null; name: string; email: string }>(token, '/meet/token', { method: 'POST', body: JSON.stringify({ room, ...(title ? { title } : {}) }) }),
  listMeetRooms: (token: string, scope: 'mine' | 'all' = 'mine') =>
    request<{ rooms: MeetRoom[] }>(token, `/meet/rooms?scope=${scope}`),
  createMeetRoom: (token: string, title?: string) =>
    request<{ room: MeetRoom }>(token, '/meet/rooms', { method: 'POST', body: JSON.stringify(title ? { title } : {}) }),
  joinMeetRoom: (token: string, room: string) =>
    request<{ room: MeetRoom }>(token, `/meet/rooms/${encodeURIComponent(room)}/join`, { method: 'POST' }),
  endMeetRoom: (token: string, room: string) =>
    request<{ room: MeetRoom }>(token, `/meet/rooms/${encodeURIComponent(room)}/end`, { method: 'POST' }),
  leaveMeetRoom: (token: string, room: string) =>
    request<{ ok: true; ended?: boolean }>(token, `/meet/rooms/${encodeURIComponent(room)}/leave`, { method: 'POST' }),
  deleteMeetRoom: (token: string, room: string) =>
    request<{ ok: true; mode: 'deleted' | 'hidden' }>(token, `/meet/rooms/${encodeURIComponent(room)}`, { method: 'DELETE' }),
  saveMeetBranding: (token: string, body: { enabled: boolean; opacity: number; position: WatermarkPosition; sizePx: number; limits: MeetLimits }) =>
    request<MeetBranding>(token, '/meet/branding', { method: 'PUT', body: JSON.stringify(body) }),
  uploadMeetWatermark: async (token: string, file: File): Promise<MeetBranding> => {
    const r = await fetch(`${API_BASE}/admin-api/meet/branding/image`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
    const body = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(body.error ?? `Upload failed (${r.status})`)
    return body as MeetBranding
  },
  deleteMeetWatermark: (token: string) => request<MeetBranding>(token, '/meet/branding/image', { method: 'DELETE' }),
}


// App passwords (phones, Outlook): Stalwart makes the secret, shown once
export type AppPassword = { id: string; description: string; createdAt?: string | null; expiresAt?: string | null }
export type MyAppPasswords = {
  list: AppPassword[]
  max: number
  setup: { username: string; server: string; imap: { port: number; security: string }; smtp: { port: number; security: string } }
}

// Forgot password: these work without signing in
async function publicRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let r: Response
  try {
    r = await fetch(`${API_BASE}/admin-api/public${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } })
  } catch {
    throw new Error("Can't reach the server. Check your connection and try again.")
  }
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(body.error ?? `Server: ${r.status} ${r.statusText}`)
  return body as T
}
export type WatermarkPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
export type MeetResolution = 360 | 480 | 720 | 1080
export type MeetLimits = {
  limitVideoStreams: boolean
  channelLastN: number
  autoMuteAudio: boolean
  startAudioMuted: number
  autoMuteVideo: boolean
  startVideoMuted: number
  resolution: MeetResolution
  enableSimulcast: boolean
  enablePrejoin: boolean
  requireApproval: boolean
  requirePasscode: boolean
  retryDelaySec: number
  reconnectTimeoutSec: number
}
export type MeetBranding = { enabled: boolean; opacity: number; position: WatermarkPosition; sizePx: number; hasCustomImage: boolean; limits: MeetLimits; updatedAt: string | null }
export type MeetRoom = {
  room: string
  title: string
  passcode: string | null
  creatorEmail: string
  creatorName: string
  status: 'active' | 'ended'
  createdAt: string
  lastJoinedAt: string
  endedAt: string | null
  endedBy: string | null
  participantCount: number
  isCreator: boolean
  isLastModerator: boolean
  canEnd: boolean
  canLeave: boolean
  canDelete: boolean
}
export type TermsDoc = { title: string; content: string; updatedAt: string | null }
export type ForgotResult = { status: 'accepted' } | { status: 'sent'; sentTo: string } | { status: 'no-recovery' | 'not-found' | 'disabled' }
export const publicApi = {
  forgot: (login: string) => publicRequest<ForgotResult>('/forgot', { method: 'POST', body: JSON.stringify({ login }) }),
  checkReset: (token: string) => publicRequest<{ valid: boolean }>(`/reset/${encodeURIComponent(token)}`),
  reset: (token: string, password: string) => publicRequest<{ ok: true; username: string }>('/reset', { method: 'POST', body: JSON.stringify({ token, password }) }),
  terms: () => publicRequest<TermsDoc>('/terms'),
  meetBranding: () => publicRequest<MeetBranding>('/meet-branding'),
}
