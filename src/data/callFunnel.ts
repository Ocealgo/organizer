import { RemoteContact, CallTarget, CallPeriod, callResultOf, isReached, callTargetPeriod } from '../types'

/**
 * The call funnel, worked out from the calls themselves: made, reached,
 * interested, ordered, and the call-backs still owed.
 *
 * Nothing is accumulated anywhere. A call is a record that is never edited,
 * so every figure here is a count over them, and the report and anything
 * after it cannot drift apart.
 */

/** Which calls a figure counts: all of them, only those to shops, only those to leads. */
export type CallKind = 'all' | 'shops' | 'leads'

export const CALL_KIND_LABEL: Record<CallKind, string> = { all: 'All calls', shops: 'Shops', leads: 'Leads' }

/** A call to a lead counts as a lead's, including the one where it ordered and became a shop. */
export const isLeadCall = (c: Pick<RemoteContact, 'leadId'>) => !!c.leadId

export function ofKind(c: RemoteContact, kind: CallKind): boolean {
  return kind === 'all' || (kind === 'leads') === isLeadCall(c)
}

/** The lead or shop a call was to: the same key the call-back tasks use. */
export const callKey = (c: Pick<RemoteContact, 'leadId' | 'partyId'>) =>
  c.leadId ? `lead_${c.leadId}` : `party_${c.partyId}`

export interface Funnel {
  calls: number
  reached: number
  interested: number
  ordered: number
}

export const emptyFunnel = (): Funnel => ({ calls: 0, reached: 0, interested: 0, ordered: 0 })

/** Add one call to a funnel. */
export function addCall(f: Funnel, c: RemoteContact): void {
  const r = callResultOf(c)
  f.calls++
  if (isReached(r)) f.reached++
  if (r === 'interested') f.interested++
  if (r === 'ordered') f.ordered++
}

/** Orders as a share of calls made, as a whole percent. Null with no calls. */
export const hitRate = (f: Funnel): number | null =>
  f.calls ? Math.round((f.ordered / f.calls) * 100) : null

export interface OwedCallBack {
  key: string
  /** Who made the call that asked for it. */
  uid: string
  name: string
  /** Who it is to: the lead's or the shop's name. */
  partyName: string
  date: string
  lead: boolean
}

/**
 * The call-backs still owed today, one per lead or shop, by the same rule as
 * the call-back tasks: an interested call sets one, no answer and busy leave
 * it owed, anything else settles it.
 *
 * Read from the calls rather than the tasks, so it also counts the ones that
 * made no task (a rep with no manager) and needs no access to anybody's board.
 * Give it enough history to reach back to the interested call: a call-back
 * set before the calls passed in cannot be seen.
 */
export function owedCallBacks(calls: RemoteContact[]): OwedCallBack[] {
  const open = new Map<string, OwedCallBack>()
  for (const c of [...calls].sort((a, b) => a.at - b.at)) {
    const key = callKey(c)
    const r = callResultOf(c)
    if (r === 'interested' && c.followUpDate) {
      open.set(key, { key, uid: c.uid, name: c.name, partyName: c.partyName, date: c.followUpDate, lead: isLeadCall(c) })
    } else if (r !== 'no_answer' && r !== 'busy') {
      open.delete(key)
    }
  }
  return [...open.values()]
}

// ── Targets by period ───────────────────────────────────────────────────────

const dayAdd = (d: string, n: number) => {
  const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n)
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}
/** Monday of the week `d` is in. */
export const weekStartOf = (d: string) => {
  const x = new Date(d + 'T00:00:00')
  return dayAdd(d, -(x.getDay() === 0 ? 6 : x.getDay() - 1))
}
export const monthEndOf = (month: string) => {
  const [y, m] = month.split('-').map(Number)
  return dayAdd(`${month}-01`, new Date(y, m, 0).getDate() - 1)
}

/** Calls and orders by one person between two days, inclusive. */
export function tally(calls: RemoteContact[], uid: string, from: string, to: string): { calls: number; ordered: number } {
  let n = 0, o = 0
  for (const c of calls) {
    if (c.uid !== uid || c.date < from || c.date > to) continue
    n++
    if (callResultOf(c) === 'ordered') o++
  }
  return { calls: n, ordered: o }
}

/** Did a period's tally meet the target? Only the parts that are set count. */
const met = (t: Pick<CallTarget, 'calls' | 'orders'>, x: { calls: number; ordered: number }) =>
  (t.calls <= 0 || x.calls >= t.calls) && (t.orders <= 0 || x.ordered >= t.orders)

export const hasTarget = (t?: Pick<CallTarget, 'calls' | 'orders'> | null): t is CallTarget =>
  !!t && (t.calls > 0 || t.orders > 0)

/** Whether a day is one this person was expected to work. */
export type WorkingDay = (uid: string, date: string) => boolean

export interface PeriodProgress {
  period: CallPeriod
  /** The stretch counted: today, the week so far, the month so far. */
  from: string
  to: string
  /** "today", "this week", "this month", or the day/week named when not current. */
  span: string
  calls: number
  ordered: number
  target: CallTarget
  met: boolean
}

/**
 * Where a person stands on their call target on `asOf`: that day for a daily
 * target, Monday to `asOf` for a weekly one, the 1st to `asOf` for a monthly
 * one. The calls passed in must reach back to the Monday before the month.
 */
export function progressOn(t: CallTarget, calls: RemoteContact[], asOf: string, today: string): PeriodProgress {
  const period = callTargetPeriod(t)
  const from = period === 'day' ? asOf
    : period === 'week' ? weekStartOf(asOf)
    : `${asOf.slice(0, 7)}-01`
  const x = tally(calls, t.uid, from, asOf)
  const span = period === 'day' ? (asOf === today ? 'today' : 'that day')
    : period === 'week' ? (weekStartOf(asOf) === weekStartOf(today) ? 'this week' : 'that week')
    : (asOf.slice(0, 7) === today.slice(0, 7) ? 'this month' : 'that month')
  return { period, from, to: asOf, span, ...x, target: t, met: met(t, x) }
}

export interface MonthRecord {
  period: CallPeriod
  /** Days or weeks gone in the month that the target applied to. */
  of: number
  /** Of those, how many met it. */
  met: number
  /** The month so far, whatever the period. */
  calls: number
  ordered: number
}

/**
 * A month on a target, up to today: for a daily target, working days met;
 * for a weekly one, whole weeks met (a week counts once it has ended, and
 * belongs to the month its Monday is in); for a monthly one, the month so far.
 * A day off (Sunday, a holiday, full-day leave) is not a day missed, and
 * neither is today or this week while they are still under way.
 */
export function monthRecord(
  t: CallTarget, calls: RemoteContact[], month: string, today: string, working: WorkingDay,
): MonthRecord {
  const period = callTargetPeriod(t)
  const start = `${month}-01`
  const end = monthEndOf(month) < today ? monthEndOf(month) : today
  const upTo = dayAdd(today, -1)
  const so = tally(calls, t.uid, start, end)
  let of = 0, ok = 0
  if (period === 'day') {
    for (let d = start; d <= end && d <= upTo; d = dayAdd(d, 1)) {
      if (!working(t.uid, d)) continue
      of++
      if (met(t, tally(calls, t.uid, d, d))) ok++
    }
  } else if (period === 'week') {
    for (let m = weekStartOf(start) < start ? dayAdd(weekStartOf(start), 7) : start; m <= end; m = dayAdd(m, 7)) {
      const sun = dayAdd(m, 6)
      if (sun > upTo) break
      of++
      if (met(t, tally(calls, t.uid, m, sun))) ok++
    }
  } else {
    of = 1
    ok = met(t, so) ? 1 : 0
  }
  return { period, of, met: ok, ...so }
}

// ── Words for targets ───────────────────────────────────────────────────────

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const PER: Record<CallPeriod, string> = { day: 'a day', week: 'a week', month: 'a month' }

/** "10 calls and 1 order a day". */
export function targetText(t: CallTarget): string {
  const parts = [
    t.calls > 0 ? plural(t.calls, 'call', 'calls') : '',
    t.orders > 0 ? plural(t.orders, 'order', 'orders') : '',
  ].filter(Boolean)
  return `${parts.join(' and ')} ${PER[callTargetPeriod(t)]}`
}

/** "today 4 / 10 calls · 0 / 1 orders". */
export function progressText(p: PeriodProgress): string {
  return [
    p.span,
    [
      p.target.calls > 0 ? `${p.calls} / ${p.target.calls} calls` : '',
      p.target.orders > 0 ? `${p.ordered} / ${p.target.orders} orders` : '',
    ].filter(Boolean).join(' · '),
  ].join(' ')
}

/** "met on 12 of 18 working days" / "met 2 of 3 weeks"; empty for a monthly target or nothing gone yet. */
export function recordText(r: MonthRecord): string {
  if (r.period === 'month' || r.of === 0) return ''
  return r.period === 'day'
    ? `met on ${r.met} of ${plural(r.of, 'working day', 'working days')}`
    : `met ${r.met} of ${plural(r.of, 'week', 'weeks')}`
}
