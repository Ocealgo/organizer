import { useEffect, useState } from 'react'
import { collection, doc, query, where, writeBatch, getDoc } from 'firebase/firestore'
import { db } from '../firebase'
import { onSnapshot } from './live'
import { isAdminRole } from '../auth/permissions'
import type { AppUser, TaskPriority, TaskRepeat, TaskSeries } from '../types'
import { createTask, viewersFor, checklistFrom } from './tasks'

/**
 * Repeating tasks. A series is the pattern; each day it comes round, a
 * scheduled function (functions/taskJobs.js, just after midnight) makes that
 * day's task with the id `${seriesId}_${date}`, so it can never be made twice.
 * The first one is made here, if the series starts today.
 *
 * `occursOn` is mirrored in functions/taskJobs.js: change both together.
 */

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const WEEKDAYS_SHORT = WEEKDAY

/** Day of the week of a YYYY-MM-DD, 0 = Sunday. Local calendar, no time zone involved. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

function lastDayOfMonth(date: string): number {
  const [y, m] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** Does this repeat come round on `date`? */
export function occursOn(r: TaskRepeat, date: string): boolean {
  const wd = weekdayOf(date)
  if (r.every === 'workday') return wd !== 0
  if (r.every === 'week') return r.weekdays.includes(wd)
  const day = Number(date.slice(8, 10))
  return day === Math.min(r.monthDay, lastDayOfMonth(date))
}

/** "Every working day", "Every Mon and Thu", "Monthly on the 5th". */
export function repeatLabel(r: TaskRepeat): string {
  if (r.every === 'workday') return 'Every working day (Mon–Sat)'
  if (r.every === 'week') {
    const days = [...r.weekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
    if (days.length === 1) return `Every ${WEEKDAY_LONG[days[0]]}`
    return `Every ${days.slice(0, -1).map(d => WEEKDAY[d]).join(', ')} and ${WEEKDAY[days[days.length - 1]]}`
  }
  const n = r.monthDay
  const suffix = n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'
  return `Monthly on the ${n}${suffix}${n >= 29 ? ' (or the last day)' : ''}`
}

const addDays = (date: string, n: number) => {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** The first day on or after `from` that the repeat comes round, within a year. */
export function firstOccurrence(r: TaskRepeat, from: string): string | null {
  for (let i = 0; i < 366; i++) {
    const d = addDays(from, i)
    if (occursOn(r, d)) return d
  }
  return null
}

/**
 * Start a repeating task. If it comes round today (or on its start day, when
 * that is today), today's task is made at once with the fixed id the nightly
 * run would use.
 */
export async function createSeries(by: AppUser, assignee: AppUser, f: {
  title: string; notes?: string; priority: TaskPriority; checklist?: string[]; estimateMins?: number
  labels?: string[]
  repeat: TaskRepeat; startDate: string; endDate?: string; targetOffset?: number
}, today: string): Promise<{ seriesId: string; firstTaskId: string | null; firstDay: string | null }> {
  const ref = doc(collection(db, 'task_series'))
  const now = Date.now()
  const lines = checklistFrom(f.checklist ?? []).map(i => i.text)
  const series: Omit<TaskSeries, 'id'> = {
    title: f.title.trim(), priority: f.priority, repeat: f.repeat, startDate: f.startDate,
    ...(f.notes?.trim() ? { notes: f.notes.trim() } : {}),
    ...(lines.length ? { checklist: lines } : {}),
    ...(f.estimateMins && f.estimateMins > 0 ? { estimateMins: Math.round(f.estimateMins) } : {}),
    ...(f.labels?.length ? { labels: [...new Set(f.labels)].slice(0, 3) } : {}),
    ...(f.endDate ? { endDate: f.endDate } : {}),
    ...(f.targetOffset && f.targetOffset > 0 ? { targetOffset: Math.round(f.targetOffset) } : {}),
    assigneeUid: assignee.uid, assigneeName: assignee.name,
    reporterUid: by.uid, reporterName: by.name,
    viewerUids: viewersFor(assignee, by.uid),
    active: true, createdAt: now,
  }
  const batch = writeBatch(db)
  batch.set(ref, series)
  await batch.commit()

  const firstDay = firstOccurrence(f.repeat, f.startDate > today ? f.startDate : today)
  if (firstDay !== today || (f.endDate && today > f.endDate)) return { seriesId: ref.id, firstTaskId: null, firstDay }
  const id = `${ref.id}_${today}`
  // The nightly run may already have made it, if this ran just after midnight.
  if ((await getDoc(doc(db, 'tasks', id)).catch(() => null))?.exists()) return { seriesId: ref.id, firstTaskId: id, firstDay }
  await createTask(by, assignee, {
    id, seriesId: ref.id, title: f.title, notes: f.notes, priority: f.priority, date: today,
    targetDate: f.targetOffset ? addDays(today, f.targetOffset) : undefined,
    checklist: lines, estimateMins: f.estimateMins, labels: f.labels,
  })
  return { seriesId: ref.id, firstTaskId: id, firstDay }
}

/** Stop it repeating. Tasks already made stay as they are. */
export async function stopSeries(by: AppUser, s: TaskSeries) {
  const batch = writeBatch(db)
  batch.update(doc(db, 'task_series', s.id!), { active: false, stoppedByName: by.name, updatedAt: Date.now() })
  await batch.commit()
}

export function useSeries(id: string | undefined) {
  const [series, setSeries] = useState<TaskSeries | null>(null)
  useEffect(() => {
    if (!id) { setSeries(null); return }
    return onSnapshot(doc(db, 'task_series', id), snap =>
      setSeries(snap.exists() ? ({ id: snap.id, ...snap.data() } as TaskSeries) : null))
  }, [id])
  return series
}

/** Repeating tasks this viewer is on (admins: all), still running. */
export function useActiveSeries(viewer: AppUser | null | undefined) {
  const [list, setList] = useState<TaskSeries[]>([])
  const admin = isAdminRole(viewer)
  useEffect(() => {
    if (!viewer) return
    const base = collection(db, 'task_series')
    const q = admin
      ? query(base, where('active', '==', true))
      : query(base, where('viewerUids', 'array-contains', viewer.uid), where('active', '==', true))
    return onSnapshot(q, snap => setList(snap.docs.map(d => ({ id: d.id, ...d.data() } as TaskSeries))))
  }, [viewer?.uid, admin])
  return list
}
