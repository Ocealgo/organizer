import type { DutySession, Holiday, LeaveRecord, LopLine, PayFigures, Salary } from '../types'
// With the extension, because the unit tests load this straight into Node.
import { datesOfMonth, dayOf } from './attendance.ts'
import { POLICY_START, amountOf, categoryOf, creditsFrom, lopOfLeave } from './leaveBalance.ts'

/**
 * Loss of Pay for a month: the days somebody is not paid for, and why.
 *
 * Read from the same days the register shows, so the pay list and the register
 * cannot disagree about who worked. Three things cost pay: leave beyond the
 * balance, an absence the app marked, and a day off nobody approved.
 *
 * A working day with nothing recorded on it is not a deduction. The app does
 * not know what happened, so it is listed to be checked.
 *
 * No Firebase in here. Reading and writing live in src/data/pay.ts.
 */

export interface MonthPay {
  lop: number
  lines: LopLine[]
  /** Paid earned and sick leave taken, in days. */
  EL: number
  SL: number
  /** Past working days, or halves of one, with nothing recorded. */
  check: string[]
  /** Requests and appeals nobody has answered. The month is not final until they are. */
  open: number
  /** Not a day worked and not a day of paid leave in the whole month. */
  nothing: boolean
}

export interface PayPerson { uid: string; joinedOn?: string; createdAt?: unknown }

export interface PayContext {
  today: string
  sessions: DutySession[]
  /** Everybody's, or only this person's. */
  leaves: LeaveRecord[]
  holidays: Holiday[]
  /** Whether a day without a punch-in means anything for them: see sweepCovers in src/data/pay.ts. */
  punchesIn: boolean
}

const stands = (l: LeaveRecord) => l.status === 'active' || l.status === 'unmark_requested'

/** One person's Loss of Pay over a run of days: a month, or one day of it. */
export function payOf(person: PayPerson, dates: string[], ctx: PayContext): MonthPay {
  const { today, holidays, punchesIn } = ctx
  const out: MonthPay = { lop: 0, lines: [], EL: 0, SL: 0, check: [], open: 0, nothing: false }
  const mine = ctx.leaves.filter(l => l.uid === person.uid)
  const sessions = ctx.sessions.filter(s => s.uid === person.uid)
  const holidayOn = new Map(holidays.map(h => [h.date, h.name]))
  const cost = lopOfLeave(creditsFrom(person), mine, new Set(holidayOn.keys()))
  // Before the account was made there is nothing to look for.
  const known = person.joinedOn
    ?? (typeof person.createdAt === 'number' ? new Date(person.createdAt).toLocaleDateString('en-CA') : '')

  let due = 0, worked = false
  for (const date of dates) {
    if (date.slice(0, 7) < POLICY_START || (person.joinedOn && date < person.joinedOn)) continue
    const d = dayOf(person.uid, date, today, sessions, mine, holidayOn)
    if (d.session || d.correction) worked = true
    if (d.dayOff) continue
    due++
    const on = mine.filter(l => l.date === date)
    if (on.some(l => l.status === 'pending_approval' || l.status === 'unmark_requested')) out.open++
    if (date > today) continue

    // Worked: a full day of leave under it was not taken, a half day was.
    const taken = on.filter(l => stands(l) && (!d.session || l.leaveType === 'half_day'))
    if (taken.length) {
      let left = 1
      for (const l of taken) {
        const cat = categoryOf(l)
        const unpaid = Math.min(left, cat ? cost.get(l) ?? 0 : amountOf(l))
        const paid = cat ? Math.min(left - unpaid, amountOf(l) - unpaid) : 0
        left -= unpaid + paid
        if (cat) out[cat] += paid
        if (unpaid) out.lines.push({
          date, days: unpaid, leaveId: l.id,
          why: cat === 'EL' ? 'Earned leave beyond the balance' : cat === 'SL' ? 'Sick leave beyond the balance'
            : l.status === 'unmark_requested' ? 'No punch-in, appeal waiting' : 'No punch-in',
        })
      }
      // Half a day was leave. The other half should have been worked.
      if (left && !d.session && !d.correction && punchesIn && date < today) out.check.push(date)
      continue
    }
    if (d.session || d.correction || date === today || date < known) continue
    const asked = on.find(l => l.status === 'pending_approval')
      ?? on.find(l => l.status === 'rejected')
    if (!asked) { if (punchesIn) out.check.push(date) }
    // Without punch-ins, a request turned down may well have been worked.
    else if (!punchesIn) out.check.push(date)
    else out.lines.push({
      date, days: 1, leaveId: asked.id,
      why: asked.status === 'rejected' ? 'Leave was not approved' : 'Leave request not answered',
    })
  }
  out.lop = out.lines.reduce((n, l) => n + l.days, 0)
  out.nothing = due > 0 && !worked && out.lop === due
  return out
}

export const monthPay = (person: PayPerson, month: string, ctx: PayContext) => payOf(person, datesOfMonth(month), ctx)

// ── The salary ───────────────────────────────────────────────────────────────

/** The salary that applies in a month, or null when none was set by then. */
export function salaryIn(s: Pick<Salary, 'steps'> | undefined, month: string): number | null {
  const step = (s?.steps ?? []).filter(x => x.from <= month).sort((a, b) => a.from.localeCompare(b.from)).pop()
  return step?.monthly ?? null
}

/** A step put in, in place of any other from the same month. */
export const withStep = (steps: Salary['steps'], step: Salary['steps'][number]) =>
  [...steps.filter(x => x.from !== step.from), step].sort((a, b) => a.from.localeCompare(b.from))

/** One day's pay is the monthly salary over this many days, whatever the month. */
export const PAY_DAYS = 30

/**
 * The month in rupees.
 *
 * One day's pay is the monthly salary ÷ 30, in every month, so a day costs the
 * same in February as in January. A whole month is the whole salary. The month
 * somebody joins is their days in it at that rate, never more than the salary.
 * The deduction is rounded once, at the end, so many days never add up many
 * roundings. Sundays and holidays are paid, except in a month with no work and
 * no paid leave at all, which has no salary.
 */
export function figuresOf(monthly: number, month: string, pay: Pick<MonthPay, 'lop' | 'nothing'>, joinedOn?: string): PayFigures {
  const daysInMonth = datesOfMonth(month).length
  const employedDays = !joinedOn || joinedOn < month ? daysInMonth
    : joinedOn.startsWith(month) ? daysInMonth - Number(joinedOn.slice(8)) + 1 : 0
  const base = employedDays === daysInMonth ? monthly : Math.min(monthly, Math.round(monthly * employedDays / PAY_DAYS))
  const deduction = pay.nothing ? base : Math.min(base, Math.round(monthly * pay.lop / PAY_DAYS))
  return { monthly, daysInMonth, employedDays, base, lop: pay.lop, deduction, net: base - deduction, nothing: pay.nothing }
}

/** The missed-start sweep's settings, as far as who it looks at (config/settings, `attendance`). */
export interface SweepSettings { enabled?: boolean; roles?: string[]; rolesVersion?: number; exemptUids?: string[] }

/**
 * Whether the sweep marks this person when they do not start their day. Mirrors
 * functions/attendance.js: a list saved before Office staff were offered
 * (no rolesVersion 2) still covers them; nobody let off.
 */
export function sweepCovers(cfg: SweepSettings, who: { uid?: string; role?: string }): boolean {
  const saved = Array.isArray(cfg.roles) && cfg.roles.length ? cfg.roles : null
  const roles = saved ? (cfg.rolesVersion === 2 ? saved : [...saved, 'staff']) : ['offline_sales', 'sales_manager', 'staff']
  return cfg.enabled !== false && !!who.role && roles.includes(who.role)
    && !(Array.isArray(cfg.exemptUids) && !!who.uid && cfg.exemptUids.includes(who.uid))
}
