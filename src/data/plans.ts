import { useEffect, useState } from 'react'
import * as XLSX from 'xlsx'
import { collection, doc, getDoc, setDoc, updateDoc, writeBatch, deleteField, query, where } from 'firebase/firestore'
import { db } from '../firebase'
import { onSnapshot } from './live'
import { addSignOffAlert } from './team'
import { viewersFor, isFinished } from './tasks'
import { monthlyPlanId } from '../types'
import type { AppUser, MonthlyPlan, PlanLine, PlanRow, Task, TaskPriority } from '../types'

/**
 * Monthly plans: an Office worker's month, made of the tasks they mean to do.
 * Approving one creates those tasks; "achieved" is counted from them.
 */

export const PLAN_STATUS_LABEL: Record<MonthlyPlan['status'], string> = {
  draft: 'Draft', submitted: 'Waiting for approval', returned: 'Sent back',
  approved: 'Approved', month_submitted: 'Month submitted', closed: 'Closed',
}

const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item'

/** The line a row counts toward: its duty, or a line of its own. */
export const lineKeyOf = (r: PlanRow) => r.duty?.trim() ? slug(r.duty) : `one-${r.key}`

/** Rows sharing a duty make one line, its target the number of rows. */
export function linesFrom(rows: PlanRow[]): PlanLine[] {
  const m = new Map<string, PlanLine>()
  for (const r of rows) {
    const key = lineKeyOf(r)
    const cur = m.get(key)
    if (cur) cur.target++
    else m.set(key, { key, title: r.duty?.trim() || r.title, target: 1 })
  }
  return [...m.values()]
}

export const planTaskId = (planId: string, rowKey: string) => `plan_${planId}_${rowKey}`

/** Finished counts per line, from the plan's tasks: Done and Closed both count. */
export function achievedFrom(plan: MonthlyPlan, tasks: Task[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const t of tasks) {
    if (t.planId !== plan.id || !isFinished(t) || !t.planLineKey) continue
    out[t.planLineKey] = (out[t.planLineKey] ?? 0) + 1
  }
  return out
}

export function usePlan(uid: string | undefined, month: string) {
  const [plan, setPlan] = useState<MonthlyPlan | null>(null)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (!uid) return
    setLoaded(false)
    return onSnapshot(doc(db, 'monthly_plans', monthlyPlanId(uid, month)), snap => {
      setPlan(snap.exists() ? ({ id: snap.id, ...snap.data() } as MonthlyPlan) : null)
      setLoaded(true)
    })
  }, [uid, month])
  return { plan, loaded }
}

function history(batch: ReturnType<typeof writeBatch>, planId: string, by: AppUser, action: string, note?: string) {
  batch.set(doc(collection(db, 'monthly_plans', planId, 'history')),
    { action, by: by.uid, byName: by.name, at: Date.now(), ...(note ? { note } : {}) })
}

function alertTo(batch: ReturnType<typeof writeBatch>, toUid: string, type: string, message: string, planId: string) {
  batch.set(doc(collection(db, 'alerts')), {
    type, message, relatedId: planId, toUid, url: '/?go=plan', read: false, createdAt: Date.now(),
  })
}

const monthName = (m: string) =>
  new Date(m + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })

/** Save the worker's rows as a draft, creating the month if it is new. */
export async function saveDraft(me: AppUser, month: string, rows: PlanRow[]) {
  const id = monthlyPlanId(me.uid, month)
  const ref = doc(db, 'monthly_plans', id)
  const lines = linesFrom(rows)
  const existing = await getDoc(ref)
  if (!existing.exists()) {
    await setDoc(ref, {
      uid: me.uid, name: me.name, month, managerId: me.managerId ?? null,
      status: 'draft', rows, lines, createdAt: Date.now(),
    })
  } else {
    await updateDoc(ref, { rows, lines, status: 'draft', managerId: me.managerId ?? null, updatedAt: Date.now() })
  }
}

export async function submitPlan(me: AppUser, plan: MonthlyPlan) {
  const batch = writeBatch(db)
  batch.update(doc(db, 'monthly_plans', plan.id!), { status: 'submitted', submittedAt: Date.now(), updatedAt: Date.now() })
  history(batch, plan.id!, me, 'submitted')
  await batch.commit()
  await addSignOffAlert(me, {
    type: 'plan_submitted',
    message: `${me.name} asked for approval of their ${monthName(plan.month)} plan · ${plan.rows.length} tasks`,
    relatedId: plan.id!, url: `/?go=plans&plan=${plan.id}`,
  })
}

/** The reviewer removes rows before deciding. */
export async function trimPlan(by: AppUser, plan: MonthlyPlan, rows: PlanRow[]) {
  const batch = writeBatch(db)
  batch.update(doc(db, 'monthly_plans', plan.id!), { rows, lines: linesFrom(rows), status: 'submitted', updatedAt: Date.now() })
  history(batch, plan.id!, by, 'trimmed', `${plan.rows.length - rows.length} row(s) removed`)
  await batch.commit()
}

export async function returnPlan(by: AppUser, plan: MonthlyPlan, note: string) {
  const batch = writeBatch(db)
  const fromMonth = plan.status === 'month_submitted'
  batch.update(doc(db, 'monthly_plans', plan.id!), {
    status: fromMonth ? 'approved' : 'returned',
    returnNote: note, returnedAt: Date.now(), returnedByName: by.name, updatedAt: Date.now(),
  })
  history(batch, plan.id!, by, fromMonth ? 'month_returned' : 'returned', note)
  alertTo(batch, plan.uid, 'plan_returned',
    `${by.name} sent back your ${monthName(plan.month)} ${fromMonth ? 'month' : 'plan'}: ${note}`, plan.id!)
  await batch.commit()
}

/**
 * Approve, and create every task in the plan on its day.
 *
 * The plan flips to approved in the same batch as the first tasks, so the
 * rules see an approved plan behind them. Task ids are fixed per row, so a
 * run that fails half way can be repeated without doubling anything.
 */
export async function approvePlan(by: AppUser, plan: MonthlyPlan, owner: AppUser): Promise<number> {
  const now = Date.now()
  // The worker owns the tasks of their own plan (so they can work them); the
  // reviewer only creates them, which the rules allow for an approved plan.
  const viewers = viewersFor(owner, owner.uid)
  const taskOf = (r: PlanRow): Omit<Task, 'id'> => ({
    title: r.title, date: r.date, status: 'todo', priority: r.priority,
    ...(r.notes ? { notes: r.notes } : {}),
    assigneeUid: owner.uid, assigneeName: owner.name,
    reporterUid: owner.uid, reporterName: owner.name,
    viewerUids: viewers, planId: plan.id!, planLineKey: lineKeyOf(r),
    commentCount: 0, createdAt: now,
  })
  const CHUNK = 400
  for (let i = 0; i < Math.max(plan.rows.length, 1); i += CHUNK) {
    const batch = writeBatch(db)
    if (i === 0) {
      batch.update(doc(db, 'monthly_plans', plan.id!), {
        status: 'approved', approvedBy: by.uid, approvedByName: by.name, approvedAt: now,
        returnNote: deleteField(), updatedAt: now,
      })
      history(batch, plan.id!, by, 'approved', `${plan.rows.length} tasks created`)
      alertTo(batch, plan.uid, 'plan_approved',
        `${by.name} approved your ${monthName(plan.month)} plan · ${plan.rows.length} tasks are on your days`, plan.id!)
    }
    plan.rows.slice(i, i + CHUNK).forEach(r => batch.set(doc(db, 'tasks', planTaskId(plan.id!, r.key)), taskOf(r)))
    await batch.commit()
  }
  return plan.rows.length
}

export async function submitMonth(me: AppUser, plan: MonthlyPlan) {
  const batch = writeBatch(db)
  batch.update(doc(db, 'monthly_plans', plan.id!), { status: 'month_submitted', monthSubmittedAt: Date.now(), updatedAt: Date.now() })
  history(batch, plan.id!, me, 'month_submitted')
  await batch.commit()
  await addSignOffAlert(me, {
    type: 'month_submitted',
    message: `${me.name} submitted their ${monthName(plan.month)} for review`,
    relatedId: plan.id!, url: `/?go=plans&plan=${plan.id}`,
  })
}

/** Close the month, freezing how much was achieved. */
export async function closeMonth(by: AppUser, plan: MonthlyPlan, achieved: Record<string, number>) {
  const batch = writeBatch(db)
  batch.update(doc(db, 'monthly_plans', plan.id!), {
    status: 'closed', closedBy: by.uid, closedByName: by.name, closedAt: Date.now(), achieved, updatedAt: Date.now(),
  })
  const done = Object.values(achieved).reduce((a, b) => a + b, 0)
  history(batch, plan.id!, by, 'closed', `${done} of ${plan.rows.length} done`)
  alertTo(batch, plan.uid, 'month_closed',
    `${by.name} closed your ${monthName(plan.month)}: ${done} of ${plan.rows.length} tasks done`, plan.id!)
  await batch.commit()
}

// ── Excel / CSV ──────────────────────────────────────────────────────────────

const PRIORITIES: TaskPriority[] = ['low', 'medium', 'high', 'urgent']
const pad = (n: number) => String(n).padStart(2, '0')

/** A cell as YYYY-MM-DD, or null. Excel dates, ISO, and day/month/year all read. */
function readDate(v: unknown): string | null {
  if (v instanceof Date && !isNaN(v.getTime())) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = XLSX.SSF.parse_date_code(v)
    return d ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : null
  }
  const s = String(v ?? '').trim()
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (m) return `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
  if (m) return `${m[3]}-${pad(+m[2])}-${pad(+m[1])}`
  return null
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z]/g, '')

export interface ParsedPlan {
  rows: PlanRow[]
  problems: { line: number; message: string }[]
}

/**
 * Read a plan sheet: Date | Task | Duty | Priority | Notes. The header row is
 * found in the first ten rows of any sheet, so a title above it is fine.
 * Every row that cannot be used is named, with its line number.
 */
// ── Weeks of a month ─────────────────────────────────────────────────────────
// Week 1 is the 1st–7th, week 2 the 8th–14th, and so on; week 5 is whatever
// is left. "Mon of week 1" is the Monday that falls in the 1st–7th, so a
// weekly pattern never spills into the month before or after.

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

export function daysInMonth(month: string): number {
  const [y, m] = month.split('-').map(Number)
  return new Date(y, m, 0).getDate()
}

export const weekOfMonth = (date: string) => Math.ceil(Number(date.slice(8, 10)) / 7)
export const weekdayOf = (date: string) => new Date(date + 'T00:00:00').getDay()

/** The date of `weekday` (0 = Sun) in week `week` of the month, or null if that week has none. */
export function dateFor(month: string, week: number, weekday: number): string | null {
  const last = daysInMonth(month)
  for (let d = (week - 1) * 7 + 1; d <= Math.min(week * 7, last); d++) {
    const iso = `${month}-${pad(d)}`
    if (weekdayOf(iso) === weekday) return iso
  }
  return null
}

/** Every date in the month that falls on one of `weekdays`. */
export function datesOn(month: string, weekdays: number[]): string[] {
  const out: string[] = []
  for (let d = 1; d <= daysInMonth(month); d++) {
    const iso = `${month}-${pad(d)}`
    if (weekdays.includes(weekdayOf(iso))) out.push(iso)
  }
  return out
}

function readWeekday(v: unknown): number | null {
  const s = String(v ?? '').trim().toLowerCase().slice(0, 3)
  const i = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(s)
  return i >= 0 ? i : null
}

function readWeek(v: unknown): number | null {
  const m = String(v ?? '').match(/(\d)/)
  const n = m ? Number(m[1]) : NaN
  return n >= 1 && n <= 5 ? n : null
}

/** "Carousel 3" → "Carousel", "poster" → "Poster": the line a format counts toward. */
export function lineFromFormat(f: string): string {
  const t = f.trim().replace(/\s*\d+$/, '').trim()
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : ''
}

/**
 * Read a plan sheet. Two layouts are understood:
 *
 *   Date | Task | Duty | Priority | Notes          (the template)
 *   Week | Day | Format | Content idea            (a content calendar)
 *
 * In the second, the date comes from the week and the weekday, the format
 * ("Carousel 2") becomes the line ("Carousel"), and the content idea the
 * task. The header row is found in the first ten rows of any sheet, so a
 * title above it is fine, and a "WEEK 2 — Product education" line above a
 * block of rows sets the week for the rows below it. Every row that cannot be
 * used is named, with its line number.
 */
export async function parsePlanFile(file: File, month: string): Promise<ParsedPlan> {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true })
  for (const name of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: '', blankrows: false })
    for (let h = 0; h < Math.min(10, grid.length); h++) {
      const head = (grid[h] || []).map(c => norm(String(c ?? '')))
      const col = (...names: string[]) => head.findIndex(x => names.includes(x))
      const cPri = col('priority'), cNotes = col('notes', 'note', 'remarks', 'details')
      const rows: PlanRow[] = []
      const problems: ParsedPlan['problems'] = []
      const priorityOf = (r: unknown[], line: number): TaskPriority | null => {
        const p = cPri >= 0 ? String(r[cPri] ?? '').trim().toLowerCase() : ''
        if (p && !PRIORITIES.includes(p as TaskPriority)) {
          problems.push({ line, message: `Priority "${p}" should be low, medium, high or urgent` })
          return null
        }
        return (p || 'medium') as TaskPriority
      }
      const notesOf = (r: unknown[]) =>
        cNotes >= 0 && String(r[cNotes] ?? '').trim() ? { notes: String(r[cNotes]).trim() } : {}

      // ── Week | Day | Format | Content idea ──
      const cWeek = col('week', 'weekno', 'weeknumber')
      const cWday = col('day', 'weekday')
      const cFormat = col('format', 'type', 'duty', 'category')
      const cIdea = col('contentidea', 'idea', 'content', 'task', 'title')
      const calendar = cWday >= 0 && (cFormat >= 0 || cIdea >= 0) && col('date') < 0
      if (calendar) {
        let week: number | null = null
        grid.slice(h + 1).forEach((r, i) => {
          const line = h + i + 2
          const cells = r.map(c => String(c ?? '').trim())
          // A "WEEK 2 — …" heading row, or a repeated header row, between blocks.
          const heading = cells.find(Boolean) ?? ''
          if (/^week\s*\d/i.test(heading) && cells.filter(Boolean).length <= 2) { week = readWeek(heading); return }
          if (norm(cells[cWday] ?? '') === 'day') return
          if (cWeek >= 0 && cells[cWeek]) week = readWeek(cells[cWeek]) ?? week
          const wd = readWeekday(cells[cWday])
          const format = cFormat >= 0 ? cells[cFormat] : ''
          const idea = cIdea >= 0 ? cells[cIdea] : ''
          if (!format && !idea && !cells[cWday]) return
          if (wd === null) return problems.push({ line, message: `"${cells[cWday]}" is not a day of the week` })
          if (!week) return problems.push({ line, message: 'No week given (add a Week column, or a "Week 1" line above the rows)' })
          if (!format && !idea) return problems.push({ line, message: 'No format or content written' })
          const date = dateFor(month, week, wd)
          if (!date) return problems.push({ line, message: `Week ${week} has no ${WEEKDAYS[wd]} this month` })
          const pr = priorityOf(r, line)
          if (!pr) return
          const duty = lineFromFormat(format)
          rows.push({
            key: `r${line}`, date, priority: pr,
            title: (format && idea ? `${format}: ${idea}` : format || idea).slice(0, 300),
            ...(duty ? { duty } : {}), ...notesOf(r),
          })
        })
        return { rows: rows.sort((a, b) => a.date.localeCompare(b.date)), problems }
      }

      // ── Date | Task | Duty | Priority | Notes ──
      const cDate = col('date'), cTask = col('task', 'title', 'work', 'activity')
      if (cDate < 0 || cTask < 0) continue
      const cDuty = col('duty', 'category', 'type', 'kra', 'format')
      grid.slice(h + 1).forEach((r, i) => {
        const line = h + i + 2
        const title = String(r[cTask] ?? '').trim()
        const rawDate = r[cDate]
        if (!title && !String(rawDate ?? '').trim()) return
        const date = readDate(rawDate)
        if (!title) return problems.push({ line, message: 'No task written' })
        if (!date) return problems.push({ line, message: `"${String(rawDate)}" is not a date` })
        if (!date.startsWith(month)) return problems.push({ line, message: `${date} is not in this month` })
        const pr = priorityOf(r, line)
        if (!pr) return
        rows.push({
          key: `r${line}`, date, title: title.slice(0, 300), priority: pr,
          ...(cDuty >= 0 && String(r[cDuty] ?? '').trim() ? { duty: String(r[cDuty]).trim() } : {}),
          ...notesOf(r),
        })
      })
      return { rows: rows.sort((a, b) => a.date.localeCompare(b.date)), problems }
    }
  }
  return { rows: [], problems: [{ line: 0, message: 'No sheet has a header row with Date and Task, or Week, Day and Format. Use the template.' }] }
}

/**
 * Carry a plan's pattern into another month: each row keeps its week of the
 * month and its weekday (the 2nd Wednesday stays the 2nd Wednesday). Rows
 * whose week has no such day in the new month are dropped.
 */
export function carryPattern(rows: PlanRow[], toMonth: string, newKey: () => string): PlanRow[] {
  const out: PlanRow[] = []
  for (const r of rows) {
    const date = dateFor(toMonth, weekOfMonth(r.date), weekdayOf(r.date))
    if (date) out.push({ ...r, key: newKey(), date })
  }
  return out
}

/** The template: the date layout, and a second sheet in the calendar layout. */
export function downloadTemplate(month: string) {
  const d = (n: number) => `${month}-${pad(n)}`
  const byDate = XLSX.utils.aoa_to_sheet([
    ['Date', 'Task', 'Duty', 'Priority', 'Notes'],
    [d(2), 'Instagram post: new 72s pack', 'Instagram post', 'medium', ''],
    [d(4), 'Instagram post: customer review', 'Instagram post', 'medium', ''],
    [d(10), 'Diwali campaign poster', '', 'high', 'Gold palette, logo top right'],
  ])
  byDate['!cols'] = [{ wch: 12 }, { wch: 40 }, { wch: 20 }, { wch: 10 }, { wch: 30 }]
  const byWeek = XLSX.utils.aoa_to_sheet([
    ['Week', 'Day', 'Format', 'Content idea', 'Priority'],
    [1, 'Mon', 'Regular reel', 'Product based', 'medium'],
    [1, 'Wed', 'Poster', 'Brand introduction', 'medium'],
    [1, 'Sat', 'Carousel 1', '4-slide brand introduction', 'medium'],
    [2, 'Mon', 'Poster', 'Baby wipes showcase', 'medium'],
  ])
  byWeek['!cols'] = [{ wch: 6 }, { wch: 6 }, { wch: 16 }, { wch: 50 }, { wch: 10 }]
  const wb = XLSX.utils.book_new()
  // Whichever sheet comes first and has its headers is the one read, so the
  // calendar layout goes second: delete the first sheet to use it.
  XLSX.utils.book_append_sheet(wb, byDate, 'By date')
  XLSX.utils.book_append_sheet(wb, byWeek, 'By week (calendar)')
  XLSX.writeFile(wb, `plan-${month}.xlsx`)
}

/**
 * Every plan this viewer may review for a month. Admins: everyone's. A sales
 * manager: their reportees' (managerId == them) and unassigned staff's
 * (managerId == null), which are the two queries the rules can prove.
 */
export function usePlansForMonth(viewer: AppUser | null | undefined, month: string) {
  const [plans, setPlans] = useState<MonthlyPlan[]>([])
  const admin = viewer?.role === 'admin' || viewer?.role === 'super_admin'
  const manager = viewer?.role === 'sales_manager'
  useEffect(() => {
    if (!viewer || (!admin && !manager)) { setPlans([]); return }
    const col = collection(db, 'monthly_plans')
    const read = (snap: { docs: { id: string; data: () => unknown }[] }) =>
      snap.docs.map(d => ({ id: d.id, ...(d.data() as object) } as MonthlyPlan)).filter(p => p.month === month)
    if (admin) {
      return onSnapshot(query(col, where('month', '==', month)), s => setPlans(read(s)))
    }
    let mine: MonthlyPlan[] = [], open: MonthlyPlan[] = []
    const push = () => setPlans([...mine, ...open])
    const u1 = onSnapshot(query(col, where('managerId', '==', viewer.uid)), s => { mine = read(s); push() })
    const u2 = onSnapshot(query(col, where('managerId', '==', null)), s => { open = read(s); push() })
    return () => { u1(); u2() }
  }, [viewer?.uid, admin, manager, month])
  return plans
}

/**
 * Plans waiting on this viewer in any month: sent for approval, or a month
 * submitted for closing. A December plan sent in November is still here.
 * Admins: everyone's (status query); a sales manager: their reportees' and
 * unassigned staff's, the two queries the rules can prove, filtered by status.
 */
export function usePendingPlans(viewer: AppUser | null | undefined) {
  const [plans, setPlans] = useState<MonthlyPlan[]>([])
  const admin = viewer?.role === 'admin' || viewer?.role === 'super_admin'
  const manager = viewer?.role === 'sales_manager'
  useEffect(() => {
    if (!viewer || (!admin && !manager)) { setPlans([]); return }
    const col = collection(db, 'monthly_plans')
    const waiting = (p: MonthlyPlan) => (p.status === 'submitted' || p.status === 'month_submitted') && p.uid !== viewer.uid
    const read = (snap: { docs: { id: string; data: () => unknown }[] }) =>
      snap.docs.map(d => ({ id: d.id, ...(d.data() as object) } as MonthlyPlan)).filter(waiting)
    const sort = (ps: MonthlyPlan[]) => ps.sort((a, b) => (a.submittedAt ?? 0) - (b.submittedAt ?? 0))
    if (admin) {
      return onSnapshot(query(col, where('status', 'in', ['submitted', 'month_submitted'])), s => setPlans(sort(read(s))))
    }
    let mine: MonthlyPlan[] = [], open: MonthlyPlan[] = []
    const push = () => setPlans(sort([...mine, ...open]))
    const u1 = onSnapshot(query(col, where('managerId', '==', viewer.uid)), s => { mine = read(s); push() })
    const u2 = onSnapshot(query(col, where('managerId', '==', null)), s => { open = read(s); push() })
    return () => { u1(); u2() }
  }, [viewer?.uid, admin, manager])
  return plans
}

export const monthTitle = (m: string) =>
  new Date(m + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
