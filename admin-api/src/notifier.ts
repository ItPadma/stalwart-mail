import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cfg, ROLES } from './config.js'
import { kc } from './keycloak.js'
import { readSettings, readStatus, type BackupRun } from './routes/backups.js'
import { alertBackupFailed, alertBackupWarning } from './monitor.js'
import { accountForAddress, importToInbox } from './stalwart.js'

// Backup notifications, delivered straight into every super admin's Inbox (no SMTP, so never in Spam).
//   alert  -> right away, for every failed backup
//   report -> one daily report at 07:00 (office time): all backups of the last 24 hours, OK or not
// Both can be switched off in Admin › Backups.

const STATE = () => join('/data', 'backup-notify.json')
type State = { seen: string[]; lastReport: string | null }
const REPORT_HOUR = 7

async function readState(): Promise<State> {
  try {
    const s = JSON.parse(await readFile(STATE(), 'utf8'))
    return { seen: s.seen ?? [], lastReport: s.lastReport ?? s.lastSummary ?? null }
  } catch {
    return { seen: [], lastReport: null }
  }
}

const officeNow = () => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: cfg.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  )
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) }
}

const size = (b?: number) => (b === undefined ? '-' : b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${(b / 1024 ** 2).toFixed(1)} MB`)
const planName = (p: string) => (p === 'nightly' ? 'daily' : p === 'scheduled' ? 'periodic' : p)
// "weekly + daily + periodic" when plans set for the same time ran as one backup
const type = (r: BackupRun) => (r.reason === 'manual' ? `manual (${r.kind})` : (r.covers?.length ? r.covers : [r.reason]).map(planName).join(' + '))
const runLine = (r: BackupRun) =>
  `${r.startedAt.replace('T', ' ')}  ${r.ok ? 'OK    ' : 'FAILED'}  ${type(r)}  ` +
  (r.results ?? []).map((x) => `${x.name}: ${x.ok ? `OK +${size(x.bytesAdded)}` : `FAILED (${x.error ?? ''})`}`).join(' | ') +
  (r.results?.length ? '' : r.error ?? '')

async function send(subject: string, body: string) {
  const client = await kc()
  const supers = await client.roles.findUsersWithRole({ name: ROLES.superAdmin, max: 100 })
  const date = new Date()
  for (const u of supers) {
    const to = u.email ?? `${u.username}@${cfg.mailDomain}`
    const account = await accountForAddress(to)
    if (!account) continue
    const raw = [
      `From: Mail system <noreply@${cfg.mailDomain}>`,
      `To: <${to}>`,
      `Subject: ${subject}`,
      `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
      `Message-ID: <${randomUUID()}@${cfg.mailDomain}>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      body,
      '',
      '-- ',
      'Sent automatically by the mail system. Change these notifications in Admin › Backups.',
      '',
    ].join('\r\n')
    await importToInbox(account, Buffer.from(raw, 'utf8'), date.toISOString())
  }
}

export async function checkBackups() {
  const settings = await readSettings()
  if (!settings) return // timer not installed yet
  const history = (await readStatus()).history ?? []
  const state = await readState()
  const seen = new Set(state.seen)

  // Alert: every failed backup, right away
  for (const r of history.filter((h) => !h.ok && !seen.has(h.id)).reverse()) {
    // Telegram: to whoever is ticked for "Backup failed" in Admin › Monitoring (independent of the email switch)
    await alertBackupFailed(
      `${type(r)} on ${r.startedAt.replace('T', ' ')}\n` +
        (r.results?.length ? r.results.filter((x) => !x.ok).map((x) => `${x.name}: ${x.error ?? 'failed'}`).join('\n') : (r.error ?? 'unknown reason')),
    ).catch((e) => console.error('telegram backup alert:', e))
    if (settings.notify.alert) {
      await send(
        `Backup FAILED (${type(r)})`,
        [
          `A backup failed on ${r.startedAt.replace('T', ' ')}.`,
          '',
          ...(r.results?.length ? r.results.map((x) => `${x.name} (${x.path}): ${x.ok ? 'OK' : `FAILED: ${x.error ?? 'unknown'}`}`) : [`Reason: ${r.error ?? 'unknown'}`]),
          '',
          'The next attempt runs automatically in 30 minutes. Details: Admin › Backups › Backup history.',
        ].join('\n'),
      )
    }
    seen.add(r.id)
  }
  // A backup that worked, but the archive (partly) wasn't included: alert too (the archive may be the only copy of old mail)
  for (const r of history.filter((h) => h.ok && !seen.has(h.id) && h.results?.some((x) => x.archiveWarning)).reverse()) {
    await alertBackupWarning(
      `${type(r)} on ${r.startedAt.replace('T', ' ')}: the mail backup is OK, but the archive was not (fully) included\n` +
        r.results!.filter((x) => x.archiveWarning).map((x) => `${x.name}: ${x.archiveWarning}`).join('\n'),
    ).catch((e) => console.error('telegram archive backup alert:', e))
    seen.add(r.id)
  }
  for (const r of history) seen.add(r.id)

  // Daily report at 07:00 office time: everything of the last 24 hours
  const now = officeNow()
  if (now.hour >= REPORT_HOUR && state.lastReport !== now.date) {
    if (settings.notify.report) {
      const dayAgo = Date.now() - 24 * 3600_000
      const recent = history.filter((h) => new Date(h.startedAt).getTime() >= dayAgo)
      const failed = recent.filter((r) => !r.ok).length
      const subject = recent.length === 0 ? 'Backup report: NO backups ran in the last 24 hours' : failed ? `Backup report: ${failed} of ${recent.length} FAILED` : `Backup report: all ${recent.length} backups OK`
      const sizes = settings.locations.map((l) => {
        const last = history.flatMap((h) => h.results ?? []).find((x) => x.locationId === l.id && x.repoSize !== undefined)
        return `${l.name} (${l.path})${l.enabled ? '' : ' [switched off]'}: ${last ? `${size(last.repoSize)}, ${last.snapshotCount ?? '?'} backups saved` : 'size measured after the next daily backup'}`
      })
      await send(
        subject,
        [
          recent.length === 0
            ? 'No backup ran in the last 24 hours. Check that the server and its backup timer are running (systemctl status office-mail-backup.timer).'
            : `Backups in the last 24 hours: ${recent.length - failed} OK, ${failed} failed.`,
          '',
          'Locations:',
          ...sizes,
          '',
          ...recent.map(runLine),
        ].join('\n'),
      )
    }
    state.lastReport = now.date
  }

  await writeFile(STATE(), JSON.stringify({ seen: [...seen].slice(-300), lastReport: state.lastReport }, null, 2))
}
