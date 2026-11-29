import { useEffect, useState } from 'react'
import * as XLSX from 'xlsx'
import { collection, doc, getDoc, setDoc, updateDoc, writeBatch, deleteField, query, where } from 'firebase/firestore'
import { db } from '../firebase'
import { onSnapshot } from './live'
import { addSignOffAlert } from './team'
import { viewersFor } from './tasks'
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

/** Done counts per line, from the plan's tasks. */
export function achievedFrom(plan: MonthlyPlan, tasks: Task[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const t of tasks) {
    if (t.planId !== plan.id || t.status !== 'done' || !t.planLineKey) continue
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
    message: `${me.name} sent their ${monthName(plan.month)} plan for approval · ${plan.rows.length} tasks`,
    relatedId: plan.id!, url: '/?go=plans',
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
  const viewers = viewersFor(owner, by.uid)
  const taskOf = (r: PlanRow): Omit<Task, 'id'> => ({
    title: r.title, date: r.date, status: 'todo', priority: r.priority,
    ...(r.notes ? { notes: r.notes } : {}),
    assigneeUid: owner.uid, assigneeName: owner.name,
    reporterUid: by.uid, reporterName: by.name,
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
    relatedId: plan.id!, url: '/?go=plans',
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
export async function parsePlanFile(file: File, month: string): Promise<ParsedPlan> {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true })
  for (const name of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: '', blankrows: false })
    for (let h = 0; h < Math.min(10, grid.length); h++) {
      const head = (grid[h] || []).map(c => norm(String(c ?? '')))
      const col = (...names: string[]) => head.findIndex(x => names.includes(x))
      const cDate = col('date', 'day'), cTask = col('task', 'title', 'work', 'activity')
      if (cDate < 0 || cTask < 0) continue
      const cDuty = col('duty', 'category', 'type', 'kra'), cPri = col('priority'), cNotes = col('notes', 'note', 'remarks', 'details')
      const rows: PlanRow[] = []
      const problems: ParsedPlan['problems'] = []
      grid.slice(h + 1).forEach((r, i) => {
        const line = h + i + 2
        const title = String(r[cTask] ?? '').trim()
        const rawDate = r[cDate]
        if (!title && !String(rawDate ?? '').trim()) return
        const date = readDate(rawDate)
        if (!title) return problems.push({ line, message: 'No task written' })
        if (!date) return problems.push({ line, message: `"${String(rawDate)}" is not a date` })
        if (!date.startsWith(month)) return problems.push({ line, message: `${date} is not in this month` })
        const p = cPri >= 0 ? String(r[cPri] ?? '').trim().toLowerCase() : ''
        if (p && !PRIORITIES.includes(p as TaskPriority)) return problems.push({ line, message: `Priority "${p}" should be low, medium, high or urgent` })
        rows.push({
          key: `r${line}`, date, title: title.slice(0, 300), priority: (p || 'medium') as TaskPriority,
          ...(cDuty >= 0 && String(r[cDuty] ?? '').trim() ? { duty: String(r[cDuty]).trim() } : {}),
          ...(cNotes >= 0 && String(r[cNotes] ?? '').trim() ? { notes: String(r[cNotes]).trim() } : {}),
        })
      })
      return { rows: rows.sort((a, b) => a.date.localeCompare(b.date)), problems }
    }
  }
  return { rows: [], problems: [{ line: 0, message: 'No sheet has a header row with Date and Task columns. Use the template.' }] }
}

/** The template: headers and three example rows for the month. */
export function downloadTemplate(month: string) {
  const d = (n: number) => `${month}-${pad(n)}`
  const ws = XLSX.utils.aoa_to_sheet([
    ['Date', 'Task', 'Duty', 'Priority', 'Notes'],
    [d(2), 'Instagram post: new 72s pack', 'Instagram post', 'medium', ''],
    [d(4), 'Instagram post: customer review', 'Instagram post', 'medium', ''],
    [d(10), 'Diwali campaign poster', '', 'high', 'Gold palette, logo top right'],
  ])
  ws['!cols'] = [{ wch: 12 }, { wch: 40 }, { wch: 20 }, { wch: 10 }, { wch: 30 }]
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Plan')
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
