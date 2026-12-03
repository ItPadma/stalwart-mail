import express, { type NextFunction, type Request, type Response } from 'express'
import { authenticate } from './auth.js'
import { cfg } from './config.js'
import { downloadExport } from './routes/export.js'
import { canSend, mtaHook } from './routes/mtahook.js'
import { shared } from './routes/shared.js'
import { staff } from './routes/staff.js'

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '100kb' }))

// Health check (no login needed)
app.get('/admin-api/health', (_req, res) => res.json({ ok: true }))

// Mailbox export download: protected by a one-time link instead of a login token (see routes/export.ts)
app.get('/admin-api/export/:token', downloadExport)

// Stalwart asks here who may send to a group account (protected by MTA_HOOK_SECRET, see routes/mtahook.ts)
app.post('/admin-api/mta-hook', mtaHook)

// Everything else needs a valid admin login
const api = express.Router()
api.use(authenticate)
api.get('/me', (_req, res) => res.json(res.locals.admin))
api.post('/mail/can-send', canSend) // any signed-in staff member: only answers allowed / not allowed
api.use('/staff', staff)
api.use('/shared', shared)
app.use('/admin-api', api)

// Errors: log the details, send a short message
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err)
  res.status(500).json({ error: err instanceof Error ? err.message : 'Unexpected error' })
})

app.listen(cfg.port, () => console.log(`admin-api listening on :${cfg.port}`))
