import express, { type NextFunction, type Request, type Response } from 'express'
import { authenticate } from './auth.js'
import { cfg } from './config.js'
import { downloadExport } from './routes/export.js'
import { canSend, mtaHook } from './routes/mtahook.js'
import { heldTypes, quarantine, scanUpload } from './routes/quarantine.js'
import { cleanup } from './quarantine.js'
import { checkBackups } from './notifier.js'
import { backups } from './routes/backups.js'
import { auditLog } from './routes/audit.js'
import { monitoring } from './routes/monitoring.js'
import { startMonitor } from './monitor.js'
import { shared } from './routes/shared.js'
import { staff } from './routes/staff.js'
import { password } from './routes/password.js'
import { adminTerms, publicTerms } from './routes/terms.js'
import { adminMeet, publicMeet } from './routes/meet.js'
import { account } from './routes/account.js'
import { archive, downloadArchiveExport } from './routes/archive.js'
import { officebox } from './routes/officebox.js'
import { calendar } from './routes/calendar.js'
import { startArchiveScheduler } from './archive/engine.js'
import { startCalendarReminders } from './calendar/reminders.js'
import { startCalendarSetup } from './calendar/invites.js'

const app = express()
app.disable('x-powered-by')
// Stalwart sends whole emails to the scan hook (up to the email size limit), so that route gets a big limit.
// It is registered first, before the small default parser below.
app.post('/admin-api/mta-hook', express.json({ limit: '700mb' }), mtaHook)
app.use(express.json({ limit: '100kb' }))

// Health check (no login needed)
app.get('/admin-api/health', (_req, res) => res.json({ ok: true }))

// Mailbox export download: protected by a one-time link instead of a login token (see routes/export.ts)
app.get('/admin-api/export/:token', downloadExport)
app.get('/admin-api/archive-export/:token', downloadArchiveExport) // Admin › Archive .zip, same one-time link idea

// (/admin-api/mta-hook above: Stalwart asks here about senders and scans; protected by MTA_HOOK_SECRET)

// Forgot password, Terms & Meet branding: no login needed
app.use('/admin-api/public', password)
app.use('/admin-api/public', publicTerms)
app.use('/admin-api/public', publicMeet)
app.use('/admin-api/officebox', officebox) // the office PC's cleanup (OFFICEBOX_TOKEN, no Keycloak)

// Everything else needs a valid admin login
const api = express.Router()
api.use(authenticate)
api.get('/me', (_req, res) => res.json(res.locals.admin))
api.use('/account', account) // any signed-in person: their own recovery email
api.post('/mail/can-send', canSend) // any signed-in staff member: only answers allowed / not allowed
api.post('/mail/scan', express.raw({ type: '*/*', limit: '40mb' }), scanUpload) // attach in Compose: virus check first
api.get('/mail/held-types', heldTypes)
api.use('/staff', staff)
api.use('/shared', shared)
api.use('/quarantine', quarantine)
api.use('/backups', backups)
api.use('/audit', auditLog)
api.use('/monitoring', monitoring)
api.use('/archive', archive)
api.use('/calendar', calendar) // any signed-in person (holidays, team switches); admin parts check roles
api.use('/terms', adminTerms) // Super Admin: edit Terms & Agreement live
api.use('/meet', adminMeet) // Jitsi Host JWT (all staff) + watermark branding (Super Admin)
app.use('/admin-api', api)

// Errors: log full details server-side, send a generic message to clients
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err)
  res.status(500).json({ error: 'Something went wrong. Please try again or contact an administrator.' })
})

// Quarantine: delete items older than 30 days, every hour
setInterval(() => void cleanup(), 3600_000)
void cleanup()

// Backup notifications: check the server's backup status every minute
setInterval(() => void checkBackups().catch((e) => console.error('backup notify:', e)), 60_000)

// Monitoring: checks every minute, Telegram alerts (Admin › Monitoring)
startMonitor()

// Archive: nightly run at "Archive runs at" (Admin › Archive), never together with a backup
void startArchiveScheduler().catch((e) => console.error('archive scheduler:', e))

// Calendar email reminders (our own design; Stalwart's are off)
startCalendarReminders()
// Calendar: mail rule that drops Stalwart's staff-to-staff calendar emails, and "Calendar" instead of "Stalwart Calendar"
startCalendarSetup()

app.listen(cfg.port, () => console.log(`admin-api listening on :${cfg.port}`))
