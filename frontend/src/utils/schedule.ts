// Archive vs backups: which backups start within 1 hour of the archive time, and which one goes first.
// The two never run together (the later one waits); these lines only tell people what will happen.
export type BackupTimes = { intervalHours: number; nightlyAt: string; weeklyAt: string; monthlyAt: string; yearlyAt: string; archiveAt?: string }

const min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

function backupStarts(s: BackupTimes) {
  const list: { name: string; at: string }[] = [
    { name: 'Daily', at: s.nightlyAt },
    { name: 'Weekly', at: s.weeklyAt },
    { name: 'Monthly', at: s.monthlyAt },
    { name: 'Yearly', at: s.yearlyAt },
    ...(s.archiveAt ? [{ name: 'Archive', at: s.archiveAt }] : []),
  ]
  for (let h = 0; h < 24; h += s.intervalHours) list.push({ name: 'Periodic', at: hhmm(h * 60) })
  // one line per time: "Daily + Weekly"
  const byTime = new Map<string, string[]>()
  for (const b of list) byTime.set(b.at, [...(byTime.get(b.at) ?? []), b.name])
  return [...byTime].map(([at, names]) => ({ at, name: names.join(' + ') }))
}

export function overlapLines(archiveAt: string, s: BackupTimes | null): string[] {
  if (!s) return []
  const a = min(archiveAt)
  return backupStarts(s)
    .map((b) => ({ ...b, d: ((min(b.at) - a + 1440 + 720) % 1440) - 720 })) // minutes from the archive time, -720 … 719
    .filter((b) => Math.abs(b.d) < 60)
    .sort((x, y) => x.d - y.d)
    .map((b) =>
      b.d <= 0
        ? `The ${b.name} backup (${b.at}) and the automatic archive (${archiveAt}) overlap. The backup runs first, then the archive.`
        : `The ${b.name} backup (${b.at}) and the automatic archive (${archiveAt}) overlap. The archive starts first and pauses while the backup runs.`,
    )
}
