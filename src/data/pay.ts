import { useCallback, useEffect, useState } from 'react'
import {
  collection, deleteDoc, doc, getDocFromServer, getDocsFromServer, query, setDoc, where,
} from 'firebase/firestore'
import type { Query } from 'firebase/firestore'
import { onSnapshot } from './live'
import { db } from '../firebase'
import type { AppUser, DutySession, Holiday, LeaveRecord, PayMonth, Salary, SalaryStep, UserRole } from '../types'
import { isAdminRole, isSuperAdmin, seesPayList } from '../auth/permissions'
import { datesOfMonth } from '../attendance/attendance'
import { figuresOf, monthPay, salaryIn, sweepCovers } from '../attendance/pay'
import type { MonthPay, SweepSettings } from '../attendance/pay'

/**
 * What the pay list reads and writes. What it makes of it is in
 * src/attendance/pay.ts, and who may see whose salary in firestore.rules.
 */

/** Whether the missed-start sweep covers somebody, by the settings as they are now. */
export function useSweepCovers(): (who: { uid?: string; role?: string }) => boolean {
  const [cfg, setCfg] = useState<SweepSettings>({})
  useEffect(() => onSnapshot(doc(db, 'config', 'settings'),
    snap => setCfg((snap.data() as any)?.attendance ?? {}), () => {}), [])
  return useCallback((who: { uid?: string; role?: string }) => sweepCovers(cfg, who), [cfg])
}

const dutyIn = (month: string) => {
  const dates = datesOfMonth(month)
  return query(collection(db, 'duty_sessions'), where('date', '>=', dates[0]), where('date', '<=', dates[dates.length - 1]))
}

/** Everybody's duty days in a month. `null` reads nothing. */
export function useDutyMonth(month: string | null): { sessions: DutySession[]; loaded: boolean } {
  const [read, setRead] = useState<{ month: string; sessions: DutySession[] } | null>(null)
  useEffect(() => {
    if (!month) return
    return onSnapshot(dutyIn(month),
      s => setRead({ month, sessions: s.docs.map(d => ({ id: d.id, ...d.data() } as DutySession)) }),
      err => console.error('[pay] duty days listener failed', err))
  }, [month])
  // Another month's days are never shown while this one's are on their way.
  const loaded = !!month && read?.month === month
  return { sessions: loaded ? read!.sessions : [], loaded }
}

// ── Salaries ─────────────────────────────────────────────────────────────────

/** Whether `by` may set this person's salary and lock their month. Mirrors mayPay in firestore.rules. */
export const mayPay = (by: AppUser | null | undefined, person: { uid: string; role: UserRole }) =>
  isSuperAdmin(by) || (isAdminRole(by) && by!.uid !== person.uid && !['admin', 'super_admin'].includes(person.role))

/**
 * The queries that, together, are every document of this kind an admin may read: the rest, and their own.
 * An accountant with the pay switch reads the same two.
 */
const readable = (me: AppUser, name: 'salaries' | 'pay_months', month?: string): Query[] => {
  const by = month ? [where('month', '==', month)] : []
  return isSuperAdmin(me) ? [query(collection(db, name), ...by)]
    : [query(collection(db, name), where('adminOnly', '==', false), ...by),
       query(collection(db, name), where('uid', '==', me.uid), ...by)]
}

function useReadable<T extends { uid: string }>(me: AppUser | null, name: 'salaries' | 'pay_months', month?: string) {
  const [read, setRead] = useState<Record<string, T[]>>({})
  const admin = seesPayList(me)
  const key = `${name}|${month ?? ''}|${me?.uid}|${me?.role}|${admin}`
  useEffect(() => {
    if (!me || !admin) return
    const stops = readable(me, name, month).map((q, i) => onSnapshot(q,
      s => setRead(r => ({ ...r, [`${key}|${i}`]: s.docs.map(d => d.data() as T) })),
      err => console.error(`[pay] ${name} listener failed`, err)))
    return () => stops.forEach(stop => stop())
    // `me` is a new object whenever any part of the account changes; the key says which parts matter.
  }, [key, admin]) // eslint-disable-line react-hooks/exhaustive-deps
  const parts = isSuperAdmin(me) ? [read[`${key}|0`]] : [read[`${key}|0`], read[`${key}|1`]]
  return { byUid: new Map(parts.flatMap(p => p ?? []).map(d => [d.uid, d])), loaded: admin && parts.every(Boolean) }
}

/** The salaries an admin may see. Nobody else's screen asks. */
export const useSalaries = (me: AppUser | null) => useReadable<Salary>(me, 'salaries')
/** The people whose month is already locked. */
export const usePayMonths = (me: AppUser | null, month: string) => useReadable<PayMonth>(me, 'pay_months', month)

/** Somebody's own salary, and their own locked months. */
export function useMyPay(uid: string | undefined): { salary: Salary | null; months: PayMonth[] } {
  const [salary, setSalary] = useState<Salary | null>(null)
  const [months, setMonths] = useState<PayMonth[]>([])
  useEffect(() => {
    if (!uid) return
    const stops = [
      onSnapshot(doc(db, 'salaries', uid), s => setSalary((s.data() as Salary) ?? null), () => setSalary(null)),
      onSnapshot(query(collection(db, 'pay_months'), where('uid', '==', uid)),
        s => setMonths(s.docs.map(d => d.data() as PayMonth)), () => setMonths([])),
    ]
    return () => stops.forEach(stop => stop())
  }, [uid])
  return { salary, months }
}

export const saveSalary = (person: { uid: string; role: UserRole }, steps: SalaryStep[]) =>
  setDoc(doc(db, 'salaries', person.uid),
    { uid: person.uid, adminOnly: ['admin', 'super_admin'].includes(person.role), steps } satisfies Salary)

// ── Locking a month ──────────────────────────────────────────────────────────

export interface LockPlan {
  ready: PayMonth[]
  /** Left out, with why. */
  waiting: string[]
  noSalary: string[]
  /** Ready, but with days nobody has explained. */
  unchecked: string[]
}

/**
 * Who can be locked, worked out from the server as it is now and not from what
 * the screen had: a list still loading looks like a month with no Loss of Pay.
 */
export async function planLock(by: AppUser, month: string, people: AppUser[]): Promise<LockPlan> {
  const all = async <T,>(qs: Query[]) =>
    (await Promise.all(qs.map(q => getDocsFromServer(q)))).flatMap(s => s.docs.map(d => ({ id: d.id, ...d.data() } as T)))
  const [leaves, sessions, holidays, settings, salaries, locked] = await Promise.all([
    all<LeaveRecord>([query(collection(db, 'leave_records'))]),
    all<DutySession>([dutyIn(month)]),
    all<Holiday>([query(collection(db, 'holidays'))]),
    getDocFromServer(doc(db, 'config', 'settings')),
    all<Salary>(readable(by, 'salaries')),
    all<PayMonth>(readable(by, 'pay_months', month)),
  ])
  const cfg: SweepSettings = (settings.data() as any)?.attendance ?? {}
  const out: LockPlan = { ready: [], waiting: [], noSalary: [], unchecked: [] }
  for (const p of people) {
    if (!mayPay(by, p) || locked.some(l => l.uid === p.uid)) continue
    const monthly = salaryIn(salaries.find(s => s.uid === p.uid), month)
    if (monthly === null) { out.noSalary.push(p.name); continue }
    const pay: MonthPay = monthPay(p, month,
      { today: '9999-12-31', leaves, sessions, holidays, punchesIn: sweepCovers(cfg, p) })
    if (pay.open) { out.waiting.push(p.name); continue }
    if (pay.check.length) out.unchecked.push(p.name)
    out.ready.push({
      ...figuresOf(monthly, month, pay, p.joinedOn),
      uid: p.uid, name: p.name, month, adminOnly: isAdminRole(p),
      // Firestore refuses a field that is there and undefined.
      lines: pay.lines.map(({ leaveId, ...l }) => (leaveId ? { ...l, leaveId } : l)),
      lockedAt: Date.now(), lockedBy: by.uid, lockedByName: by.name,
    })
  }
  return out
}

const lockRef = (m: { month: string; uid: string }) => doc(db, 'pay_months', `${m.month}_${m.uid}`)

/** Lock them one by one, so one refused does not undo the rest. Returns who was not locked. */
export async function lockMonths(months: PayMonth[]): Promise<string[]> {
  const done = await Promise.allSettled(months.map(m => setDoc(lockRef(m), m)))
  return months.filter((_, i) => done[i].status === 'rejected').map(m => m.name)
}

export const unlockMonth = (m: PayMonth) => deleteDoc(lockRef(m))
