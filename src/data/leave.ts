import { useEffect, useState } from 'react'
import { addDoc, collection, deleteField, doc, getDocs, query, where, writeBatch } from 'firebase/firestore'
import { onSnapshot } from './live'
import { db } from '../firebase'
import type { AppUser, LeaveAuditEntry, LeaveCategory, LeaveRecord } from '../types'
import { isAdminRole } from '../auth/permissions'
import { addSignOffAlert } from './team'
import {
  CATEGORY_LABEL, categoryOf, creditsFrom, daysWord, groupLeaves, lengthOf, planDays,
} from '../attendance/leaveBalance'
import type { LeaveGroup, LeavePlan, RequestForm } from '../attendance/leaveBalance'

/**
 * Asking for leave, answering it, and taking it back.
 *
 * A request is one record per day sharing a `requestId`, always written as one
 * batch: a request can never be half sent or half approved. What a request
 * costs is worked out in src/attendance/leaveBalance.ts.
 */

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

/** Leave for today has to be sent before this: the morning cutoff in Settings. */
export function useMorningCutoff(): string {
  const [cutoff, setCutoff] = useState('10:00')
  useEffect(() => onSnapshot(doc(db, 'config', 'settings'), snap => {
    const at = (snap.data() as any)?.attendance?.halfDayAt
    if (typeof at === 'string' && HHMM.test(at)) setCutoff(at)
  }, () => {}), [])
  return cutoff
}

const short = (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })

/** "Mon, 4 Jan", or "Mon, 4 Jan – Wed, 6 Jan". */
export const datesText = (from: string, to: string) => (from === to ? short(from) : `${short(from)} – ${short(to)}`)

const typeText = (l: LeaveRecord) => {
  const c = categoryOf(l)
  return c ? CATEGORY_LABEL[c].toLowerCase() : 'leave'
}
/** "2 days of earned leave, Mon, 4 Jan – Tue, 5 Jan". */
const inWords = (g: LeaveGroup) => `${lengthOf(g).toLowerCase()} of ${typeText(g.first)}, ${datesText(g.from, g.to)}`

const entry = (by: AppUser, action: LeaveAuditEntry['action']): LeaveAuditEntry =>
  ({ action, by: by.uid, byName: by.name, at: Date.now() })

/** The same change to every day of a request, with one line in each day's history. */
async function updateAll(g: LeaveGroup, by: AppUser, action: LeaveAuditEntry['action'], change: (l: LeaveRecord) => object) {
  const batch = writeBatch(db)
  const line = entry(by, action)
  for (const l of g.leaves)
    batch.update(doc(db, 'leave_records', l.id!), { ...change(l), auditLog: [...(l.auditLog ?? []), line] })
  await batch.commit()
}

const tellPerson = (g: LeaveGroup, message: string) => addDoc(collection(db, 'alerts'), {
  type: 'leave_approved', message, relatedId: g.first.id!, toUid: g.first.uid,
  url: '/?go=leaves', read: false, createdAt: Date.now(),
})

// ── The person taking it ─────────────────────────────────────────────────────

export async function sendRequest(me: AppUser, form: RequestForm, plan: LeavePlan, note: string) {
  const requestId = doc(collection(db, 'leave_records')).id
  const batch = writeBatch(db)
  const line = entry(me, 'leave_requested')
  const text = note.trim()
  const refs = plan.days.map(() => doc(collection(db, 'leave_records')))
  plan.days.forEach((d, i) => batch.set(refs[i], {
    uid: me.uid, name: me.name, role: me.role, date: d.date,
    leaveType: d.amount === 0.5 ? 'half_day' : 'full_day',
    ...(form.half ? { leaveHalf: form.half } : {}),
    category: form.category, requestId,
    ...(text ? { note: text } : {}),
    markedAt: line.at, markedBy: me.uid, markedByName: me.name,
    status: 'pending_approval', auditLog: [line],
  } satisfies Omit<LeaveRecord, 'id'>))
  await batch.commit()
  const length = form.half ? `a half day (${form.half})` : daysWord(plan.total)
  await addSignOffAlert(me, {
    type: 'leave_requested',
    message: `${me.name} requested ${length} of ${CATEGORY_LABEL[form.category].toLowerCase()}, `
      + `${datesText(plan.days[0].date, plan.days[plan.days.length - 1].date)}`
      + (plan.lop ? ` · ${daysWord(plan.lop)} Loss of Pay` : '')
      + (plan.needsAdmin.length ? ' · needs an admin' : ''),
    relatedId: refs[0].id,
  })
}

/** Take back a request nobody has answered. It leaves no record. */
export async function withdrawRequest(g: LeaveGroup) {
  const batch = writeBatch(db)
  for (const l of g.leaves) batch.delete(doc(db, 'leave_records', l.id!))
  await batch.commit()
}

/** Cancel approved leave that has not started. No approval needed; the days come back. */
export async function cancelLeave(me: AppUser, g: LeaveGroup) {
  await updateAll(g, me, 'leave_cancelled', () => ({ status: 'removed' }))
  await addSignOffAlert(me, {
    type: 'leave_requested',
    message: `${me.name} cancelled ${inWords(g)}. No answer is needed.`,
    relatedId: g.first.id!,
  })
}

/** Leave that has begun is not theirs to cancel: ask. */
export async function askToCancel(me: AppUser, g: LeaveGroup) {
  await updateAll(g, me, 'unmark_requested', () => ({ status: 'unmark_requested', unmarkRequestedAt: Date.now() }))
  await addSignOffAlert(me, {
    type: 'leave_requested', message: `${me.name} asked to cancel ${inWords(g)}`, relatedId: g.first.id!,
  })
}

// ── Whoever answers it ───────────────────────────────────────────────────────

/** The person's leave as it is now, not as it was when the screen opened. */
async function leavesOf(uid: string): Promise<LeaveRecord[]> {
  const snap = await getDocs(query(collection(db, 'leave_records'), where('uid', '==', uid)))
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as LeaveRecord))
}

/** What approving this request costs, against the person's other leave that stands. */
export function costOf(g: LeaveGroup, person: AppUser | undefined, leaves: LeaveRecord[], holidays: ReadonlySet<string>): LeavePlan {
  const ids = new Set(g.leaves.map(l => l.id))
  return planDays(categoryOf(g.first) ?? 'EL', g.leaves, creditsFrom(person ?? {}),
    leaves.filter(l => l.uid === g.first.uid && !ids.has(l.id) && l.status !== 'pending_approval'), holidays)
}

const CHANGED = 'This request has changed since the screen opened. Look at it again.'

/** Approve a whole request, fixing what each day costs. Returns what stopped it, if anything did. */
export async function approveRequest(
  by: AppUser, g: LeaveGroup, person: AppUser | undefined, holidays: ReadonlySet<string>,
): Promise<string | null> {
  const now = await leavesOf(g.first.uid)
  const current = g.leaves.map(l => now.find(x => x.id === l.id))
  if (current.some(l => l?.status !== 'pending_approval')) return CHANGED
  const plan = costOf(g, person, now, holidays)
  if (plan.needsAdmin.length && !isAdminRole(by)) return plan.needsAdmin.join(' ')
  const lop = new Map(plan.days.map(d => [d.date, d.lop]))
  await updateAll(g, by, 'leave_approved', l => ({
    status: 'active', category: categoryOf(l) ?? 'EL', lopDays: lop.get(l.date) ?? 0,
  }))
  await tellPerson(g, `Your ${inWords(g)} was approved by ${by.name}.`
    + (plan.lop ? ` ${daysWord(plan.lop)} of it is Loss of Pay.` : ''))
  return null
}

export async function rejectRequest(by: AppUser, g: LeaveGroup, reason: string) {
  const why = reason.trim()
  await updateAll(g, by, 'leave_rejected', () => ({ status: 'rejected', rejectReason: why }))
  await tellPerson(g, `Your ${inWords(g)} was not approved by ${by.name}: ${why}`)
}

/** Answer a request to cancel leave the person had asked for themselves. */
export async function answerCancel(by: AppUser, g: LeaveGroup, remove: boolean) {
  await updateAll(g, by, remove ? 'unmark_approved' : 'unmark_rejected', () => ({ status: remove ? 'removed' : 'active' }))
  await tellPerson(g, remove
    ? `${by.name} removed your ${inWords(g)}. Nothing is recorded against ${g.leaves.length > 1 ? 'those days' : 'that day'}.`
    : `${by.name} kept your ${inWords(g)}. Speak to them if you think that is wrong.`)
}

/** Count one day of standing leave against the other balance, and work out its cost again. */
export async function changeCategory(
  by: AppUser, leave: LeaveRecord, to: LeaveCategory, person: AppUser | undefined, holidays: ReadonlySet<string>,
) {
  const g = groupLeaves([{ ...leave, category: to }])[0]
  const plan = costOf(g, person, await leavesOf(leave.uid), holidays)
  // The old reason said which balance it came from; the type says it now.
  await updateAll(g, by, 'type_changed', () => ({ category: to, lopDays: plan.lop, reason: deleteField() }))
  await tellPerson(g, `${by.name} counted your leave on ${short(leave.date)} as ${CATEGORY_LABEL[to].toLowerCase()}.`
    + (plan.lop ? ` ${daysWord(plan.lop)} of it is Loss of Pay.` : ''))
}

/**
 * Whether an absence the app marked can be counted as leave instead. Not while
 * it is being appealed or once half of it was, and not a half day of today: the
 * afternoon sweep still has to be able to make that a full one.
 */
export const canCount = (l: LeaveRecord, today: string) =>
  l.autoMarked === true && l.status === 'active' && !l.leaveHalf
  && (!l.decision || l.decision.part === 'none')
  && (l.date < today || (l.date === today && l.leaveType === 'full_day'))

/**
 * Somebody who was ill and could not ask: the absence the app marked becomes
 * leave from their balance, paid as far as the balance goes.
 */
export async function countAbsence(
  by: AppUser, leave: LeaveRecord, to: LeaveCategory, person: AppUser | undefined, holidays: ReadonlySet<string>,
) {
  const { autoMarked: _, ...asked } = leave
  const g = groupLeaves([{ ...asked, category: to }])[0]
  const plan = costOf(g, person, await leavesOf(leave.uid), holidays)
  await updateAll(g, by, 'counted_as_leave', () =>
    ({ category: to, lopDays: plan.lop, autoMarked: deleteField(), wasAuto: true }))
  await tellPerson(g, `${by.name} counted your absence on ${short(leave.date)} as ${CATEGORY_LABEL[to].toLowerCase()}.`
    + (plan.lop ? ` ${daysWord(plan.lop)} of it is Loss of Pay.` : ''))
}
