import type { Task } from '../types'
import { localDateStr } from '../utils/date.ts'

/**
 * The day a task counts as done.
 *
 * `completedAt` is always the moment it was marked Done. When it was really
 * finished on an earlier day, whoever marks it says so, and that day is kept
 * beside it as `doneOn`. Everything that asks "when was it done", and so "was
 * it on time", asks here; the moment it was entered stays readable.
 *
 * On its own, with no Firebase, so node's test runner can load it.
 */

/** The day it must be finished by: its target date when it has one, else its day. */
export const dueOf = (t: Pick<Task, 'date' | 'targetDate'>) => t.targetDate || t.date

/** The day it was marked Done on, YYYY-MM-DD (local), or null. */
export const enteredDay = (t: Pick<Task, 'completedAt'>) =>
  t.completedAt ? localDateStr(new Date(t.completedAt)) : null

/** The day it was done, YYYY-MM-DD (local), or null: the day they gave, else the day it was marked. */
export const doneDay = (t: Pick<Task, 'completedAt' | 'doneOn'>) =>
  t.completedAt ? t.doneOn || enteredDay(t) : null

/** Marked Done later than the day it was done. */
export const enteredLater = (t: Pick<Task, 'completedAt' | 'doneOn'>) => !!t.completedAt && !!t.doneOn

/** Finished on or before its due day (target date, or its planned day). */
export const onTime = (t: Pick<Task, 'completedAt' | 'doneOn' | 'date' | 'targetDate'>) => {
  const d = doneDay(t)
  return !!d && d <= dueOf(t)
}

/**
 * The earliest day it may be said to have been done: its planned day, or the
 * day it was made if that is earlier. Mirrored in firestore.rules (doneOnOk).
 */
export const earliestDone = (t: Pick<Task, 'date' | 'createdAt'>) => {
  const made = localDateStr(new Date(t.createdAt))
  return t.date < made ? t.date : made
}

/** What to keep as `doneOn` for the day picked, or null for today, which needs none. */
export const doneOnFor = (picked: string | undefined, now: number) =>
  picked && picked < localDateStr(new Date(now)) ? picked : null

/** Whether a day can be picked: between the earliest and today. A cleared or half-typed date cannot. */
export const mayBeDoneOn = (t: Pick<Task, 'date' | 'createdAt'>, day: string, today: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= earliestDone(t) && day <= today
