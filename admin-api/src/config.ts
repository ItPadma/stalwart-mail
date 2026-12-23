// All settings come from environment variables (set in infra/.env and docker-compose.yml)
function need(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`Missing environment variable ${name}`)
  return v
}

export const cfg = {
  port: Number(process.env.PORT ?? 3000),
  mailDomain: need('MAIL_DOMAIN'), // company.test
  // Keycloak: internal address for API calls, public issuer for checking login tokens
  keycloakUrl: need('KEYCLOAK_URL'), // http://keycloak:8080
  realm: process.env.KEYCLOAK_REALM ?? 'company',
  issuer: need('KEYCLOAK_ISSUER'), // https://auth.company.test/realms/company
  audience: process.env.ADMIN_API_AUDIENCE ?? 'mail-admin-api',
  kcClientId: process.env.KC_ADMIN_CLIENT_ID ?? 'mail-admin-api',
  kcClientSecret: need('KC_ADMIN_CLIENT_SECRET'),
  // Stalwart management API
  stalwartUrl: need('STALWART_URL'), // http://stalwart:8080
  stalwartApiKey: need('STALWART_API_KEY'),
  defaultQuotaGB: Number(process.env.DEFAULT_QUOTA_GB ?? 2),
  auditFile: process.env.AUDIT_FILE ?? '/data/audit.log',
  defaultSharedQuotaGB: Number(process.env.DEFAULT_SHARED_QUOTA_GB ?? 5),
  listsFile: process.env.LISTS_FILE ?? '/data/lists.json', // who may send to each team list
  mtaHookSecret: process.env.MTA_HOOK_SECRET ?? '', // Stalwart MTA Hook (group account senders); empty = off
  clamavHost: process.env.CLAMAV_HOST ?? 'clamav',
  clamavPort: Number(process.env.CLAMAV_PORT ?? 3310),
  quarantineDir: process.env.QUARANTINE_DIR ?? '/data/quarantine',
  quarantineDays: Number(process.env.QUARANTINE_DAYS ?? 30),
  backupDir: process.env.BACKUP_DIR ?? '/backup', // infra/backup on the server (settings.json, status.json)
  timeZone: process.env.OFFICE_TIME_ZONE ?? 'Asia/Jakarta', // used in export file names
  // Forgot password: the reset link points to the web app; codes and links come from this mailbox
  webUrl: process.env.PUBLIC_WEB_URL ?? `https://mail.${process.env.MAIL_DOMAIN ?? 'company.test'}`,
  systemSender: process.env.SYSTEM_SENDER ?? `noreply@${process.env.MAIL_DOMAIN ?? 'company.test'}`,
  // Laptop testing only: allow a @company.test address as recovery email (the laptop can't reach Gmail). Never on the live server.
  allowInternalRecovery: process.env.ALLOW_INTERNAL_RECOVERY === 'true',
  // App passwords: the server name shown in the setup info for phones / Outlook (IMAP + SMTP)
  mailHost: process.env.MAIL_HOST ?? `mail.${process.env.MAIL_DOMAIN ?? 'company.test'}`,
  // Archive (Admin › Archive): locations are folders typed on the Archive page (name + path), like backup locations.
  // admin-api runs in Docker, so a path must be inside one of the allowed parent folders, each mounted in
  // docker-compose at the SAME path (- /mnt:/mnt). archiveRoot (the built-in ./archive-locations) is always allowed.
  archiveRoot: process.env.ARCHIVE_ROOT ?? '/archive-locations',
  archiveAllowedPaths: [
    ...new Set([process.env.ARCHIVE_ROOT ?? '/archive-locations', ...(process.env.ARCHIVE_ALLOWED_PATHS ?? '/mnt').split(',').map((p) => p.trim().replace(/\/+$/, '')).filter(Boolean)]),
  ],
  // First-time default location (only used until locations are saved on the Archive page)
  archiveDefaultPath: process.env.ARCHIVE_DEFAULT_PATH ?? `${process.env.ARCHIVE_ROOT ?? '/archive-locations'}/local`,
  archiveDatabaseUrl: process.env.ARCHIVE_DATABASE_URL ?? '',
  // The office box (office PC) uses this to read its cleanup settings and send reports (Backups page)
  officeboxToken: process.env.OFFICEBOX_TOKEN ?? '',
  // Laptop testing only: archive mail older than N days instead of the years chosen on the page. Never on the live server.
  archiveAfterDays: Number(process.env.ARCHIVE_AFTER_DAYS ?? 0) || null,
  // Monitoring (Admin › Monitoring)
  telegramToken: process.env.TELEGRAM_BOT_TOKEN ?? '', // from @BotFather; empty = no Telegram messages
  monitorDisks: process.env.MONITOR_DISKS ?? 'Mail data=/data,Backups=/backup', // label=path inside this container
  postgresHost: process.env.POSTGRES_HOST ?? 'postgres',
  nginxHost: process.env.NGINX_HOST ?? 'nginx',
  // Jitsi Meet JWT (when JITSI_JWT_SECRET is set, logged-in staff automatically join as Host/Moderator)
  jitsiAppId: process.env.JITSI_APP_ID ?? 'office-email',
  jitsiJwtSecret: process.env.JITSI_JWT_SECRET ?? '',
}

// Who may do what (Keycloak realm roles)
export const ROLES = {
  superAdmin: 'mail-super-admin',
  admin: 'mail-admin',
  helpdesk: 'mail-helpdesk',
  monitoring: 'mail-monitoring',
  auditor: 'mail-auditor',
} as const
