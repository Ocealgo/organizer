// With the extension, because the unit tests load this straight into Node.
import { groupLeaves, leaveLabel, lengthOf } from './leaveBalance.ts'
import type { LeaveAuditEntry, LeaveClaim, LeaveDecision, LeaveHalf, LeavePart, LeaveRecord } from '../types'

/**
 * Appeals against an automatic absence: what the person claims, and what a
 * decision on it makes of the day.
 *
 * The approver approves the hours worked, not the whole day, and the hours are
 * the ones in the claim. When they get round to it must never change the
 * result: approved at 11:00 or at 15:00, the same claim gives the same day.
 *
 * No Firebase in here, so all of it can be tested as plain functions. Reading
 * and writing live in src/data/appeals.ts.
 */

/** When a half day ends and the afternoon starts, unless Settings say otherwise. */
export const DEFAULT_MIDDAY = '13:00'

/** A local wall-clock time on a date, as epoch ms. */
export const atTime = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00`).getTime()

export const clockOf = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })

export const PART_LABEL: Record<LeavePart, string> = {
  whole: 'Whole day', morning: 'Morning', afternoon: 'Afternoon',
}

/** The part of the day the sweep marked. A half day is always the morning. */
export const markedPart = (l: Pick<LeaveRecord, 'leaveType'>): LeavePart =>
  l.leaveType === 'half_day' ? 'morning' : 'whole'

/** Whether the hours reach the part they are said to be. No finish is still working. */
function hoursProblem(part: LeavePart, startAt: number, endAt: number | undefined, middayAt: number): string | null {
  const noon = clockOf(middayAt)
  if (part !== 'afternoon' && startAt >= middayAt) return `The morning ends at ${noon}, so the start has to be before that.`
  if (part !== 'morning' && endAt !== undefined && endAt <= middayAt)
    return `The afternoon starts at ${noon}, so the finish has to be after that.`
  return null
}

// ── Making the claim ─────────────────────────────────────────────────────────

export interface ClaimForm {
  part: LeavePart | null
  /** "HH:MM", as a time field gives it. */
  start: string
  end: string
  stillWorking: boolean
  reason: string
}

/**
 * The form as a claim, or the first thing wrong with it.
 *
 * Only the morning marked: the part is not asked. Working on past midday, or
 * still working, makes it a claim for the whole day.
 */
export function buildClaim(
  leave: Pick<LeaveRecord, 'leaveType' | 'date'>, form: ClaimForm,
  { now, today, midday }: { now: number; today: string; midday: string },
): { claim: LeaveClaim } | { error: string } {
  if (!form.reason.trim()) return { error: 'Say what happened — your manager decides on this.' }
  const halfMarked = markedPart(leave) === 'morning'
  if (!halfMarked && !form.part) return { error: 'Say which part of the day you worked.' }
  if (!form.start) return { error: 'Say when you started.' }

  const open = form.stillWorking && leave.date === today && form.part !== 'morning'
  if (!open && !form.end) return { error: 'Say when you finished.' }

  const startAt = atTime(leave.date, form.start)
  const endAt = open ? undefined : atTime(leave.date, form.end)
  if (startAt > now) return { error: 'The start time has not happened yet.' }
  if (endAt !== undefined && endAt > now) return { error: 'The finish time has not happened yet.' }
  if (endAt !== undefined && endAt <= startAt) return { error: 'The finish has to be after the start.' }

  const middayAt = atTime(leave.date, midday)
  const part: LeavePart = halfMarked
    ? (endAt === undefined || endAt > middayAt ? 'whole' : 'morning')
    : form.part!
  const problem = hoursProblem(part, startAt, endAt, middayAt)
  if (problem) return { error: problem }
  return { claim: { part, startAt, ...(endAt !== undefined ? { endAt } : {}) } }
}

/** A claim in words. Always "claimed": the times are the person's, not the app's. */
export function claimText(c: Pick<LeaveClaim, 'startAt' | 'endAt'>): string {
  return c.endAt !== undefined
    ? `claimed ${clockOf(c.startAt)}–${clockOf(c.endAt)}`
    : `claimed from ${clockOf(c.startAt)}, still working`
}

// ── Deciding it ──────────────────────────────────────────────────────────────

/** An open claim answered on a later day has no finish, and needs one unless only the morning is approved. */
export const needsFinish = (l: Pick<LeaveRecord, 'claim' | 'date'>, part: LeavePart, today: string) =>
  !!l.claim && l.claim.endAt === undefined && part !== 'morning' && l.date !== today

/** The person's own day already on that date, if there is one. */
export interface OwnDay { startAt: number; endAt?: number }

export interface Outcome {
  /** What changes on the leave record, besides the audit entry. */
  leave: {
    status: 'removed' | 'active'
    leaveType?: 'half_day'
    leaveHalf?: LeaveHalf
  }
  part: LeavePart
  startAt: number
  endAt?: number
  /** The duty day to create: managers and office staff with none that date. */
  session: { startAt: number; endAt?: number; status: 'active' | 'closed' } | null
}

/** Roles whose day can be written for them. A field rep's needs a meter reading. */
export const startsWithoutMeter = (role: string | undefined) => role === 'sales_manager' || role === 'staff'

/** What approving `part` of a claim makes of the day, or why it cannot be yet. */
export function decideClaim({ leave, part, finish, role, ownDay, now, today, midday }: {
  leave: Pick<LeaveRecord, 'leaveType' | 'date' | 'claim'>
  part: LeavePart
  /** "HH:MM" from the approver, when needsFinish. */
  finish?: string
  role: string | undefined
  ownDay: OwnDay | null
  now: number
  today: string
  midday: string
}): Outcome | { error: string } {
  const { claim, date } = leave
  if (!claim) return { error: 'There is no claim on this appeal.' }
  if (claim.part !== 'whole' && claim.part !== part)
    return { error: `Only the ${claim.part} was claimed.` }

  const middayAt = atTime(date, midday)
  let end = claim.endAt
  if (needsFinish(leave, part, today)) {
    if (!finish) return { error: 'Add the time they finished first.' }
    end = atTime(date, finish)
    if (end > now) return { error: 'The finish time has not happened yet.' }
    if (end <= claim.startAt) return { error: 'The finish has to be after the start.' }
    const problem = hoursProblem(part, claim.startAt, end, middayAt)
    if (problem) return { error: problem }
  }

  // Half of a whole-day claim is that claim up to midday, or from it. The
  // morning ends at midday however early it is approved, so approving at 11:00
  // and at 15:00 record the same hours.
  let startAt = claim.startAt
  if (claim.part === 'whole' && part === 'morning') end = Math.min(end ?? middayAt, middayAt)
  if (claim.part === 'whole' && part === 'afternoon') startAt = Math.max(startAt, middayAt)
  if (startAt > now) return { error: `The afternoon has not started yet. It starts at ${clockOf(middayAt)}.` }
  if (end !== undefined && end <= startAt) return { error: `None of the claimed hours are in the ${part}.` }

  // Only the morning was marked, and they were at work in the afternoon: with
  // the morning approved there is nothing left of the day to be leave.
  const afternoonWorked = !!ownDay && (ownDay.endAt === undefined || ownDay.endAt > middayAt)
  const wholeDay = part === 'whole'
    || (part === 'morning' && markedPart(leave) === 'morning' && afternoonWorked)

  return {
    leave: wholeDay
      ? { status: 'removed' }
      : { status: 'active', leaveType: 'half_day', leaveHalf: part === 'morning' ? 'afternoon' : 'morning' },
    part,
    startAt,
    ...(end !== undefined ? { endAt: end } : {}),
    session: startsWithoutMeter(role) && !ownDay
      ? { startAt, ...(end !== undefined ? { endAt: end, status: 'closed' as const } : { status: 'active' as const }) }
      : null,
  }
}

// ── Reading what was decided ─────────────────────────────────────────────────

const lastAudit = (l: LeaveRecord, action: LeaveAuditEntry['action']) =>
  (l.auditLog ?? []).filter(a => a.action === action).slice(-1)[0]

/** Cancelled because the day was declared a holiday: nobody's decision about the person. */
const cancelledByHoliday = (l: LeaveRecord) =>
  (l.auditLog ?? []).some(a => a.action === 'holiday_declared')

/** An appeal that was approved, in full or in part. */
export interface Correction extends Pick<LeaveDecision, 'startAt' | 'endAt'> {
  part: LeavePart
  byName: string
  at: number
}

/**
 * The approved appeal on an automatic absence, or null.
 *
 * Appeals approved before claims existed count too: they took the whole
 * absence off, and say nothing about hours.
 */
export function correctionOf(l: LeaveRecord): Correction | null {
  if (!l.autoMarked || cancelledByHoliday(l)) return null
  if (l.status === 'active' && !l.leaveHalf) return null
  if (l.status !== 'active' && l.status !== 'removed') return null
  const d = l.decision
  if (d && d.part !== 'none') return { ...d, part: d.part }
  const old = l.status === 'removed' ? lastAudit(l, 'unmark_approved') : undefined
  return old ? { part: 'whole', byName: old.byName, at: old.at } : null
}

export interface Answer {
  key: string
  leave: LeaveRecord
  /** The last day, when the answer covered a request of several days. */
  to?: string
  /** How long it was, in words. */
  length: string
  kind: 'request' | 'appeal'
  approved: boolean
  result: string
  byName: string
  at: number
  /** Only on the latest appeal's answer: the record keeps one claim, not every one made. */
  claim?: LeaveClaim
  reason?: string
  /** The hours approved, when they are not simply the hours claimed. */
  decision?: LeaveDecision
}

const ANSWERS: LeaveAuditEntry['action'][] = ['leave_approved', 'leave_rejected', 'unmark_approved', 'unmark_rejected']

/** Every answer given to these requests and appeals, newest first. */
export function answersOf(leaves: LeaveRecord[]): Answer[] {
  const out: Answer[] = []
  // One answer to a request of several days is one line, not one a day.
  for (const g of groupLeaves(leaves.filter(l => !cancelledByHoliday(l)))) {
    const l = g.first
    const log = l.auditLog ?? []
    const lastAppeal = l.status === 'unmark_requested' ? undefined
      : log.filter(a => a.action === 'unmark_approved' || a.action === 'unmark_rejected').slice(-1)[0]
    const days = l.leaveType === 'half_day' ? 'half day' : 'full day'
    log.forEach((a, i) => {
      if (!ANSWERS.includes(a.action)) return
      const appeal = a.action === 'unmark_approved' || a.action === 'unmark_rejected'
      const approved = a.action === 'leave_approved' || a.action === 'unmark_approved'
      const latest = a === lastAppeal
      out.push({
        key: `${l.id}_${i}`, leave: l, length: lengthOf(g), ...(g.leaves.length > 1 ? { to: g.to } : {}), kind: appeal ? 'appeal' : 'request', approved,
        result: !appeal ? (approved ? 'Leave approved' : 'Leave rejected')
          : !approved ? (l.autoMarked ? `Rejected — the ${days} stays` : `Kept — the ${days} of leave stays`)
          : latest && l.autoMarked && l.leaveHalf ? `${PART_LABEL[l.leaveHalf === 'afternoon' ? 'morning' : 'afternoon']} approved — the ${l.leaveHalf} is leave`
          : l.autoMarked ? 'Approved — present for the day'
          : 'Leave cancelled',
        byName: a.byName, at: a.at,
        ...(appeal
          ? latest ? { claim: l.claim, reason: l.unmarkReason, decision: l.decision } : {}
          : { reason: (approved ? '' : l.rejectReason) || [leaveLabel(l), l.note].filter(Boolean).join(' · ') }),
      })
    })
  }
  return out.sort((a, b) => b.at - a.at)
}
