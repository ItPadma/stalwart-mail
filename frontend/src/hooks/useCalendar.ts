import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useRef } from 'react'
import { useAuth } from 'react-oidc-context'
import { getSession } from '../api/jmap'
import { calendarAccounts, calendarApi, listCalendars, occurrences, queryEvents, teamName, type CalAccount, type Occurrence } from '../api/calendar'
import { DEFAULT_ZONE, isZone } from '../utils/calendarTime'

// Calendar data for the screens: accounts, calendars, events in a range, holidays, my time zone.

export function useToken() {
  const auth = useAuth()
  const token = useRef('')
  token.current = auth.user?.access_token ?? ''
  return () => token.current
}

export function useMe() {
  const auth = useAuth()
  const email = String(auth.user?.profile.email ?? '').toLowerCase()
  const name = String(auth.user?.profile.name ?? email)
  return { email, name }
}

// My time zone (setting on the server; WIB until set)
export function useMyZone() {
  const getToken = useToken()
  const q = useQuery({ queryKey: ['account', 'settings'], queryFn: () => calendarApi.settings(getToken()), staleTime: 300_000, retry: 1 })
  const zone = q.data?.timeZone && isZone(q.data.timeZone) ? q.data.timeZone : DEFAULT_ZONE
  return { zone, loaded: q.isSuccess || q.isError }
}

// Personal + team calendars (team calendars an admin switched off are left out)
export function useCalendarAccounts() {
  const getToken = useToken()
  const session = useQuery({ queryKey: ['session'], queryFn: () => getSession(getToken()), staleTime: 300_000, refetchInterval: 300_000 })
  const off = useQuery({ queryKey: ['calendar', 'teams-off'], queryFn: () => calendarApi.teamsOff(getToken()), staleTime: 300_000, retry: 1 })
  const accounts = useMemo(() => {
    if (!session.data) return [] as CalAccount[]
    const hidden = new Set(off.data?.off ?? [])
    return calendarAccounts(session.data).filter((a) => a.personal || !hidden.has(teamName(a)))
  }, [session.data, off.data])
  const calendars = useQuery({
    queryKey: ['calendar', 'calendars', accounts.map((a) => a.id).join(',')],
    queryFn: () => listCalendars(getToken(), session.data!, accounts),
    enabled: !!session.data && accounts.length > 0,
    staleTime: 300_000,
  })
  return { session: session.data, accounts, calendars: calendars.data ?? {}, error: session.error ?? calendars.error }
}

// Occurrences in [fromUtc, toUtc) for the shown accounts, in the viewer's zone
export function useOccurrences(accounts: CalAccount[], fromUtc: number, toUtc: number, zone: string) {
  const getToken = useToken()
  const qc = useQueryClient()
  const session = qc.getQueryData<Awaited<ReturnType<typeof getSession>>>(['session'])
  const q = useQuery({
    queryKey: ['calendar', 'events', accounts.map((a) => a.id).join(','), fromUtc, toUtc],
    queryFn: () => queryEvents(getToken(), session!, accounts, fromUtc, toUtc),
    enabled: !!session && accounts.length > 0,
    refetchInterval: 60_000,
    placeholderData: (prev) => prev,
  })
  const list = useMemo(() => {
    const out: Occurrence[] = []
    for (const { account, events } of q.data ?? []) for (const e of events) out.push(...occurrences(e, account, fromUtc, toUtc, zone))
    return out.sort((a, b) => a.startUtc - b.startUtc || Number(b.allDay) - Number(a.allDay))
  }, [q.data, fromUtc, toUtc, zone])
  return { list, isLoading: q.isLoading, ready: !!q.data && !q.isPlaceholderData, error: q.error, reload: () => qc.invalidateQueries({ queryKey: ['calendar', 'events'] }) }
}

export function useHolidays(from: string, to: string) {
  const getToken = useToken()
  const q = useQuery({ queryKey: ['calendar', 'holidays', from, to], queryFn: () => calendarApi.holidays(getToken(), from, to), staleTime: 600_000, retry: 1 })
  return q.data ?? []
}
