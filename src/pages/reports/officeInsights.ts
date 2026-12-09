import type { DutySession, MonthlyPlan, Task } from '../../types'
import { isFinished, onTime, sourceOf, type TaskSource } from '../../data/tasks'
import { achievedFrom } from '../../data/plans'
import { localDateStr } from '../../utils/date'

/**
 * The Office work report's arithmetic, away from the screen.
 *
 * Nothing here is new data: tasks (with their Done and Closed stamps), the
 * day records office staff start and end, the work they logged, and their
 * monthly plans. Planned work is read by the day it was planned for, so "of
 * what was planned this week, how much got done" has one answer however late
 * it was finished. Closing speed is read by the day it was closed.
 */

const addDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return localDateStr(d) }
const mondayOf = (s: string) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return localDateStr(d) }
const daysBetween = (a: string, b: string) =>
  Math.round((new Date(b + 'T00:00:00').getTime() - new Date(a + 'T00:00:00').getTime()) / 86400000)

/**
 * The part of a range that has happened: up to today. A month still under way
 * is read up to today, so its future days neither count as planned work nor
 * drag the comparison down.
 */
export function soFar(r: { from: string; to: string }, today: string) {
  return { from: r.from, to: r.to > today ? (today < r.from ? r.from : today) : r.to }
}

/** The same number of days, ending the day before this range starts. */
export function previousRange(r: { from: string; to: string }) {
  const len = daysBetween(r.from, r.to) + 1
  return { from: addDays(r.from, -len), to: addDays(r.from, -1) }
}

/** Planned work: everything dated in the range except work logged after the fact. */
export const planned = (ts: Task[]) => ts.filter(x => !x.logged)

export interface OfficeHeadline {
  planned: number
  finished: number
  /** Whole percent of finished planned work that was done by its day; null with none finished. */
  onTimePct: number | null
  /** Planned before today and still not finished. */
  overdue: number
  reopened: number
  loggedMinutes: number
  daysPresent: number
  blockers: number
}

export function headline(tasks: Task[], days: DutySession[], today: string): OfficeHeadline {
  const p = planned(tasks)
  const fin = p.filter(isFinished)
  const ok = fin.filter(onTime).length
  return {
    planned: p.length,
    finished: fin.length,
    onTimePct: fin.length ? Math.round((ok / fin.length) * 100) : null,
    overdue: p.filter(x => !isFinished(x) && x.date < today).length,
    reopened: tasks.filter(x => (x.reopenCount ?? 0) > 0).length,
    loggedMinutes: tasks.reduce((n, x) => n + (x.logged ? x.minutes ?? 0 : 0), 0),
    daysPresent: new Set(days.map(d => `${d.uid}|${d.date}`)).size,
    blockers: days.filter(d => d.blockers?.trim()).length,
  }
}

/** Change in whole percent, or null when there is nothing to compare against. */
export const changePct = (now: number, before: number) =>
  before > 0 ? Math.round(((now - before) / before) * 100) : null

export interface Bucket { key: string; label: string; from: string; to: string }

/**
 * Days for a range of two weeks or less, Monday-weeks otherwise. A week at the
 * edge of the range is cut to it, so nothing outside the range is counted.
 */
export function bucketsOf(r: { from: string; to: string }): Bucket[] {
  const out: Bucket[] = []
  const short = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
  if (daysBetween(r.from, r.to) < 14) {
    for (let d = r.from; d <= r.to; d = addDays(d, 1)) {
      out.push({ key: d, label: new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' }), from: d, to: d })
    }
    return out
  }
  for (let w = mondayOf(r.from); w <= r.to; w = addDays(w, 7)) {
    const from = w < r.from ? r.from : w
    const end = addDays(w, 6)
    out.push({ key: w, label: short(from), from, to: end > r.to ? r.to : end })
  }
  return out
}

export interface OverTime {
  label: string
  /** Null for a bucket that has not started yet: the line stops at today. */
  planned: number | null
  finished: number | null
  /** Null where nothing was finished: a gap, not a zero. */
  onTimePct: number | null
  blockers: number | null
}

export function overTime(tasks: Task[], days: DutySession[], r: { from: string; to: string }, today: string): OverTime[] {
  const p = planned(tasks)
  return bucketsOf(r).map(b => {
    if (b.from > today) return { label: b.label, planned: null, finished: null, onTimePct: null, blockers: null }
    const to = b.to > today ? today : b.to
    const mine = p.filter(x => x.date >= b.from && x.date <= to)
    const fin = mine.filter(isFinished)
    return {
      label: b.label,
      planned: mine.length,
      finished: fin.length,
      onTimePct: fin.length ? Math.round((fin.filter(onTime).length / fin.length) * 100) : null,
      blockers: days.filter(d => d.date >= b.from && d.date <= to && d.blockers?.trim()).length,
    }
  })
}

export interface PersonRow {
  uid: string
  name: string
  planned: number
  finished: number
  onTimePct: number | null
  overdue: number
  reopens: number
  loggedMinutes: number
  daysPresent: number
  /** Plan lines achieved against the rows in the month, and the rows due by today. */
  plan: { done: number; total: number; dueByToday: number } | null
  sources: Record<TaskSource, number>
}

export function perPerson(
  people: { uid: string; name: string }[],
  tasks: Task[], days: DutySession[], today: string,
  plans: MonthlyPlan[], monthTasks: Task[],
): PersonRow[] {
  return people.map(u => {
    const mine = tasks.filter(x => x.assigneeUid === u.uid)
    const h = headline(mine, days.filter(d => d.uid === u.uid), today)
    const sources: Record<TaskSource, number> = { assigned: 0, self: 0, plan: 0, logged: 0 }
    mine.forEach(x => { sources[sourceOf(x)]++ })
    const pl = plans.find(p => p.uid === u.uid && (p.status === 'approved' || p.status === 'month_submitted' || p.status === 'closed'))
    const plan = pl ? {
      done: Object.values(pl.status === 'closed' ? pl.achieved ?? {} : achievedFrom(pl, monthTasks)).reduce((a, b) => a + b, 0),
      total: pl.rows.length,
      dueByToday: pl.rows.filter(r => r.date <= today).length,
    } : null
    return {
      uid: u.uid, name: u.name,
      planned: h.planned, finished: h.finished, onTimePct: h.onTimePct, overdue: h.overdue,
      reopens: mine.reduce((n, x) => n + (x.reopenCount ?? 0), 0),
      loggedMinutes: h.loggedMinutes, daysPresent: h.daysPresent, plan, sources,
    }
  })
}

export interface CloserRow { uid: string; name: string; closed: number; avgDays: number }

/** How long work sat Done before it was closed, per closer, for work closed in the range. */
export function closingSpeed(closed: Task[]): CloserRow[] {
  const by = new Map<string, { name: string; days: number[] }>()
  for (const x of closed) {
    if (!x.closedByUid || !x.closedAt || !x.completedAt) continue
    const e = by.get(x.closedByUid) ?? { name: x.closedByName ?? 'Someone', days: [] }
    e.days.push(Math.max(0, (x.closedAt - x.completedAt) / 86400000))
    by.set(x.closedByUid, e)
  }
  return [...by.entries()].map(([uid, e]) => ({
    uid, name: e.name, closed: e.days.length,
    avgDays: Math.round((e.days.reduce((a, b) => a + b, 0) / e.days.length) * 10) / 10,
  }))
}
