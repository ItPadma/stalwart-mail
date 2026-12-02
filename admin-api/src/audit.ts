import { appendFile } from 'node:fs/promises'
import { cfg } from './config.js'
import type { Admin } from './auth.js'

// One line per action: who, what, on whom, result. Read later by the auditor role.
export async function audit(admin: Admin, action: string, target: string, result: 'ok' | 'failed', detail?: string) {
  const line = JSON.stringify({ time: new Date().toISOString(), actor: admin.email, action, target, result, detail })
  try {
    await appendFile(cfg.auditFile, line + '\n')
  } catch (e) {
    console.error('AUDIT WRITE FAILED', line, e) // never lose it silently
  }
}
