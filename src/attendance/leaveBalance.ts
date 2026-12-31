import type { LeaveCategory, LeaveHalf, LeaveRecord, LeaveType } from '../types'

/**
 * The leave policy, effective 1 January 2027, as arithmetic.
 *
 * A balance is worked out from the leave records every time and never stored:
 * credits follow from the calendar, use follows from the records, so there is
 * no monthly job to miss or run twice, and correcting an old record corrects
 * the balance.
 *
 * What a day costs in pay is the one thing that is stored. `lopDays` is fixed
 * when the leave is approved, so leave asked for later can never turn a day
 * already approved as paid into Loss of Pay.
 *
 * No Firebase in here. Reading and writing live in src/data/leave.ts.
 */

/**
 * The first month anybody is credited for. The sandbox and the e2e runs start
 * it earlier (.env.sandbox, .env.test), so there is a month to try it on; a
 * live build has neither file.
 */
export const POLICY_START: string = import.meta.env?.VITE_LEAVE_POLICY_START ?? '2027-01'
/** EL that may be taken into the next year. */
export const EL_CARRY_MAX = 12
/** EL + SL in one calendar month before an admin has to approve. */
export const MONTH_LIMIT = 4
/** EL in one unbroken run before an admin has to approve. */
export const BLOCK_LIMIT = 6
/** EL from this many days together needs notice, and is a planned break. */
export const PLANNED_FROM = 3
export const PLANNED_NOTICE_DAYS = 7
/** The longest single request, in calendar days. */
export const MAX_SPAN = 31

export const CATEGORY_LABEL: Record<LeaveCategory, string> = { EL: 'Earned leave', SL: 'Sick leave' }

// ── Dates, from the calendar date alone ──────────────────────────────────────

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}
const nextMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}
const isSunday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() === 0
const isOff = (date: string, holidays: ReadonlySet<string>) => isSunday(date) || holidays.has(date)
const laterOf = (a: string, b: string) => (a > b ? a : b)

// ── Reading a record ─────────────────────────────────────────────────────────

/**
 * EL or SL. Records from before types existed are read from their reason: Sick
 * is SL, anything else is EL. An absence the app marked is neither.
 */
export function categoryOf(l: Pick<LeaveRecord, 'category' | 'reason' | 'autoMarked'>): LeaveCategory | null {
  if (l.autoMarked) return null
  return l.category ?? (l.reason === 'Sick' ? 'SL' : 'EL')
}

/** What a leave was for, in words, for a list: its type, or the old reason. */
export function leaveLabel(l: Pick<LeaveRecord, 'category' | 'reason' | 'autoMarked'>): string {
  return l.category ? CATEGORY_LABEL[l.category] : l.reason ?? ''
}

export const amountOf = (l: { leaveType: LeaveType }) => (l.leaveType === 'half_day' ? 0.5 : 1)

const stands = (l: LeaveRecord) => l.status === 'active' || l.status === 'unmark_requested'
const waits = (l: LeaveRecord) => l.status === 'pending_approval'

/** The month somebody's credits begin: when they joined, or when the policy did. */
export function creditsFrom(u: { joinedOn?: string; createdAt?: unknown }): string {
  let joined = ''
  if (u.joinedOn) joined = u.joinedOn.slice(0, 7)
  else if (typeof u.createdAt === 'number') {
    const d = new Date(u.createdAt)
    joined = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  }
  return laterOf(POLICY_START, joined)
}

// ── The balance, month by month ──────────────────────────────────────────────

/** Paid days taken, by month. */
type Use = Map<string, number>

/**
 * What is left at the end of every month from `from` to `to`. One day is
 * credited on the 1st. In January SL starts again and EL keeps at most twelve.
 */
function balances(cat: LeaveCategory, from: string, to: string, use: Use): Map<string, number> {
  const out = new Map<string, number>()
  let left = 0
  for (let m = from; m <= to; m = nextMonth(m)) {
    if (m.endsWith('-01')) left = cat === 'EL' ? Math.min(EL_CARRY_MAX, left) : 0
    left += 1 - (use.get(m) ?? 0)
    out.set(m, left)
  }
  return out
}

const add = (use: Use, month: string, n: number): Use => new Map(use).set(month, (use.get(month) ?? 0) + n)

/**
 * How much of `want` can be paid in `month`.
 *
 * Counted on the leave date, not today: three days in March can be booked in
 * January. And never at the cost of leave already booked further ahead, which
 * is why every later month has to come out at nothing or better too.
 */
function payable(cat: LeaveCategory, from: string, use: Use, month: string, want: number): number {
  if (month < from) return 0
  const last = [...use.keys()].reduce(laterOf, month)
  const before = balances(cat, from, last, use)
  for (let n = want; n > 0; n -= 0.5) {
    const after = balances(cat, from, last, add(use, month, n))
    // A month already below zero is not this request's doing.
    if ([...after].every(([m, left]) => m < month || left >= Math.min(0, before.get(m)!))
      && after.get(month)! >= 0) return n
  }
  return 0
}

/**
 * The paid days in use, and the pay each standing record costs.
 *
 * A record approved before balances existed has no `lopDays`; it is given its
 * place in date order, after the ones already settled.
 */
function settle(cat: LeaveCategory, from: string, leaves: LeaveRecord[], holidays: ReadonlySet<string>) {
  const mine = leaves
    .filter(l => stands(l) && categoryOf(l) === cat && l.date.slice(0, 7) >= POLICY_START && !isOff(l.date, holidays))
    .sort((a, b) => a.date.localeCompare(b.date))
  let use: Use = new Map()
  const lop = new Map<LeaveRecord, number>()
  for (const l of mine.filter(x => x.lopDays !== undefined)) {
    lop.set(l, l.lopDays!)
    use = add(use, l.date.slice(0, 7), amountOf(l) - l.lopDays!)
  }
  for (const l of mine.filter(x => x.lopDays === undefined)) {
    const month = l.date.slice(0, 7)
    const paid = payable(cat, from, use, month, amountOf(l))
    lop.set(l, amountOf(l) - paid)
    if (paid) use = add(use, month, paid)
  }
  return { use, lop }
}

/** What each standing record of somebody's leave costs in pay, in days. Automatic absences are not in it. */
export function lopOfLeave(from: string, leaves: LeaveRecord[], holidays: ReadonlySet<string>): Map<LeaveRecord, number> {
  return new Map((['EL', 'SL'] as LeaveCategory[]).flatMap(cat => [...settle(cat, from, leaves, holidays).lop]))
}

export interface Balance {
  /** Can be taken now, without touching leave already booked ahead. */
  available: number
  /** Credited this year so far, not counting what was carried in. */
  credited: number
  /** EL brought in from last year. */
  carried: number
  /** Paid days this year up to today, and after it. */
  used: number
  booked: number
  /** Unpaid days this year, on this type. */
  lop: number
  /** Asked for and not answered. */
  waiting: number
}

/** Somebody's balance of one type, as it stands on `today`. Nothing before the policy starts. */
export function balanceOf(
  cat: LeaveCategory, from: string, leaves: LeaveRecord[], holidays: ReadonlySet<string>, today: string,
): Balance {
  const month = today.slice(0, 7), year = today.slice(0, 4)
  const empty: Balance = { available: 0, credited: 0, carried: 0, used: 0, booked: 0, lop: 0, waiting: 0 }
  if (month < POLICY_START) return empty
  const { use, lop } = settle(cat, from, leaves, holidays)
  const out = { ...empty }
  for (const [l, unpaid] of lop) {
    if (!l.date.startsWith(year)) continue
    const paid = amountOf(l) - unpaid
    if (l.date <= today) out.used += paid
    else out.booked += paid
    out.lop += unpaid
  }
  out.waiting = leaves
    .filter(l => waits(l) && categoryOf(l) === cat && l.date.startsWith(year) && !isOff(l.date, holidays))
    .reduce((n, l) => n + amountOf(l), 0)
  for (let m = laterOf(from, `${year}-01`); m <= month; m = nextMonth(m)) out.credited++
  const before = `${Number(year) - 1}-12`
  if (cat === 'EL' && from <= before)
    out.carried = Math.max(0, Math.min(EL_CARRY_MAX, balances(cat, from, before, use).get(before)!))
  out.available = payable(cat, from, use, month, EL_CARRY_MAX * 2)
  return out
}

// ── A request against the balance ────────────────────────────────────────────

export interface RequestForm {
  category: LeaveCategory
  from: string
  to: string
  /** Half of one day. Only when `from` and `to` are the same day. */
  half?: LeaveHalf
}

export interface PlannedDay { date: string; amount: number; lop: number }

export interface LeavePlan {
  days: PlannedDay[]
  total: number
  paid: number
  lop: number
  /** Why only an admin may approve it. Empty: the manager may. */
  needsAdmin: string[]
}

export const daysWord = (n: number) => {
  const whole = Math.floor(n), half = n - whole >= 0.5
  return `${whole || !half ? whole : ''}${half ? '½' : ''} day${n > 1 || n === 0 ? 's' : ''}`
}

/** EL taken in one unbroken run around these days. A Sunday or a holiday does not break it. */
function runAround(days: { date: string; amount: number }[], others: Map<string, number>, holidays: ReadonlySet<string>): number {
  let total = days.reduce((n, d) => n + d.amount, 0)
  for (const step of [-1, 1]) {
    let at = step < 0 ? days[0].date : days[days.length - 1].date
    for (;;) {
      at = addDays(at, step)
      if (isOff(at, holidays)) continue
      const more = others.get(at)
      if (!more) break
      total += more
    }
  }
  return total
}

/**
 * What these days cost, and who may approve them, given somebody's other leave.
 *
 * Used twice: for the person asking, against everything they have standing or
 * waiting, and again at approval against what stands by then. The second one
 * is what gets written.
 */
export function planDays(
  category: LeaveCategory, days: { date: string; leaveType: LeaveType }[],
  from: string, others: LeaveRecord[], holidays: ReadonlySet<string>,
): LeavePlan {
  const wanted = days.map(d => ({ date: d.date, amount: amountOf(d) })).sort((a, b) => a.date.localeCompare(b.date))
  const out: LeavePlan = { days: [], total: 0, paid: 0, lop: 0, needsAdmin: [] }
  if (!wanted.length) return out
  // Waiting leave is treated as if it were already approved, by whoever passes it in.
  const counted = others.map(l => (waits(l) ? { ...l, status: 'active' as const } : l)).filter(stands)
  let { use } = settle(category, from, counted, holidays)
  for (const d of wanted) {
    const month = d.date.slice(0, 7)
    // Before the policy there was no balance to run out of. A holiday costs nothing.
    const free = month < POLICY_START || isOff(d.date, holidays)
    const paid = free ? d.amount : payable(category, from, use, month, d.amount)
    if (!free && paid) use = add(use, month, paid)
    out.days.push({ date: d.date, amount: d.amount, lop: d.amount - paid })
    out.total += d.amount
    out.paid += paid
    out.lop += d.amount - paid
  }

  // The limits. Half days and Loss of Pay count: the limit is on time away.
  const inPolicy = wanted.filter(d => d.date.slice(0, 7) >= POLICY_START)
  if (!inPolicy.length) return out
  const elsewhere = counted.filter(l => categoryOf(l) && !isOff(l.date, holidays))
  const earned = new Map<string, number>()
  for (const l of elsewhere) if (categoryOf(l) === 'EL') earned.set(l.date, amountOf(l))
  const run = category === 'EL' ? runAround(wanted, earned, holidays) : 0
  if (run > BLOCK_LIMIT) out.needsAdmin.push(`${daysWord(run)} of earned leave together. More than ${BLOCK_LIMIT} needs an admin.`)
  // A planned break is the exception to the monthly limit, this one or one already booked.
  const planned = (l: LeaveRecord) => categoryOf(l) === 'EL'
    && runAround([{ date: l.date, amount: amountOf(l) }],
      new Map([...earned].filter(([date]) => date !== l.date)), holidays) >= PLANNED_FROM
  if (!(category === 'EL' && run >= PLANNED_FROM)) {
    for (const month of new Set(inPolicy.map(d => d.date.slice(0, 7)))) {
      const n = inPolicy.filter(d => d.date.startsWith(month)).reduce((s, d) => s + d.amount, 0)
        + elsewhere.filter(l => l.date.startsWith(month) && !planned(l)).reduce((s, l) => s + amountOf(l), 0)
      if (n > MONTH_LIMIT) {
        const name = new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long' })
        out.needsAdmin.push(`${daysWord(n)} of leave in ${name}. More than ${MONTH_LIMIT} needs an admin.`)
      }
    }
  }
  return out
}

/** The working days in a run of dates: Sundays and holidays are never leave. */
export function workingDays(from: string, to: string, holidays: ReadonlySet<string>): string[] {
  const out: string[] = []
  for (let d = from, i = 0; d <= to && i <= MAX_SPAN; d = addDays(d, 1), i++) if (!isOff(d, holidays)) out.push(d)
  return out
}

/**
 * Sick leave is for being ill now. Any day of it later than tomorrow is a plan,
 * an operation or a treatment, and has to say so. The rules ask the same of
 * each day (leaveRequestOk).
 */
export const needsReason = (form: Pick<RequestForm, 'category' | 'to'>, today: string) =>
  form.category === 'SL' && form.to > addDays(today, 1)

/** A request as the person fills it in: what it would cost, or the first thing wrong with it. */
export function planRequest(
  form: RequestForm, creditMonth: string, leaves: LeaveRecord[], holidays: ReadonlyMap<string, string>,
  { today, now, cutoff }: { today: string; now: string; cutoff: string },
): { plan: LeavePlan } | { error: string } {
  const { category, from, to, half } = form
  if (!from || !to) return { error: 'Pick the dates.' }
  if (to < from) return { error: 'The last day has to be on or after the first.' }
  if (from < today) return { error: 'Leave cannot be applied for a date that has passed.' }
  if (addDays(from, MAX_SPAN) <= to) return { error: `One request can cover ${MAX_SPAN} days at most.` }
  if (half && from !== to) return { error: 'A half day is for one date.' }

  const off = new Set(holidays.keys())
  const dates = workingDays(from, to, off)
  if (!dates.length) {
    if (from !== to) return { error: 'Those days are all days off already.' }
    return { error: holidays.has(from) ? `That day is a holiday — ${holidays.get(from)}. No leave is needed.` : 'Sunday is already a day off.' }
  }
  const taken = leaves.filter(l => l.status !== 'removed' && l.status !== 'rejected')
  const clash = dates.find(d => taken.some(l => l.date === d))
  if (clash) return {
    error: from === to ? 'You already have leave recorded for this date.'
      : `You already have leave recorded on ${new Date(`${clash}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}.`,
  }
  if (dates[0] === today && now >= cutoff)
    return { error: `Leave for today has to be sent before ${cutoff}. Speak to your manager.` }

  const plan = planDays(category, dates.map(date => ({ date, leaveType: half ? 'half_day' as const : 'full_day' as const })),
    creditMonth, taken, off)
  if (category === 'EL' && dates[0].slice(0, 7) >= POLICY_START && dates[0] < addDays(today, PLANNED_NOTICE_DAYS)) {
    const earned = new Map(taken.filter(l => categoryOf(l) === 'EL').map(l => [l.date, amountOf(l)]))
    if (runAround(plan.days, earned, off) >= PLANNED_FROM)
      return { error: `${PLANNED_FROM} or more days of earned leave together need ${PLANNED_NOTICE_DAYS} days' notice.` }
  }
  return { plan }
}

// ── One request, several records ─────────────────────────────────────────────

export interface LeaveGroup {
  key: string
  /** In date order, all with the same status. */
  leaves: LeaveRecord[]
  first: LeaveRecord
  from: string
  to: string
  total: number
}

/**
 * Leave as it was asked for. Each day is its own record; the days of one
 * request share `requestId`. Days that have since gone different ways are
 * listed apart, so an answer is never given to a day that already has one.
 */
export function groupLeaves(leaves: LeaveRecord[]): LeaveGroup[] {
  const by = new Map<string, LeaveRecord[]>()
  for (const l of leaves) {
    const key = l.requestId ? `${l.uid}|${l.requestId}|${l.status}` : l.id ?? `${l.uid}|${l.date}`
    by.set(key, [...(by.get(key) ?? []), l])
  }
  return [...by].map(([key, ls]) => {
    const sorted = [...ls].sort((a, b) => a.date.localeCompare(b.date))
    return {
      key, leaves: sorted, first: sorted[0], from: sorted[0].date, to: sorted[sorted.length - 1].date,
      total: sorted.reduce((n, l) => n + amountOf(l), 0),
    }
  })
}

/** "Full day", "Half day · morning", "3 days". */
export function lengthOf(g: LeaveGroup): string {
  if (g.leaves.length > 1) return daysWord(g.total)
  if (g.first.leaveType === 'full_day') return 'Full day'
  return g.first.leaveHalf ? `Half day · ${g.first.leaveHalf}` : 'Half day'
}
