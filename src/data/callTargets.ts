import { useEffect, useMemo, useState } from 'react'
import { collection, query, where, doc, setDoc, deleteDoc } from 'firebase/firestore'
import { onSnapshot } from './live'
import { db } from '../firebase'
import {
  AppUser, CallPeriod, CallTarget, LeaveRecord, RemoteContact, callTargetId,
} from '../types'
import { isAdminRole } from '../auth/permissions'
import { useHolidays } from './useHolidays'
import { WorkingDay, weekStartOf, monthEndOf } from './callFunnel'

/**
 * Call targets: who may set them, saving them, and what reading progress on
 * them needs (the month's targets, the calls behind them, and the days off
 * that a daily target does not count as missed).
 */

/**
 * May this viewer set this person's call target? An admin, for anyone but
 * themselves; a manager who plans work, for the people who report to them.
 * The same as the rules on call_targets.
 */
export function maySetCallTarget(viewer: AppUser | null | undefined, person: Pick<AppUser, 'uid' | 'managerId'>): boolean {
  if (!viewer || person.uid === viewer.uid) return false
  if (isAdminRole(viewer)) return true
  return viewer.role === 'sales_manager'
    && viewer.permissions?.assign_work === true
    && person.managerId === viewer.uid
}

/** Set, change, or (with `null`) take away a person's call target for a month. */
export async function saveCallTarget(
  person: Pick<AppUser, 'uid' | 'name'>, month: string,
  value: { period: CallPeriod; calls: number; orders: number } | null,
  by: Pick<AppUser, 'uid' | 'name'>,
): Promise<void> {
  const ref = doc(db, 'call_targets', callTargetId(person.uid, month))
  if (!value || (value.calls <= 0 && value.orders <= 0)) { await deleteDoc(ref); return }
  const data: Omit<CallTarget, 'id'> = {
    uid: person.uid, name: person.name, month, period: value.period,
    calls: value.calls, orders: value.orders,
    setByUid: by.uid, setByName: by.name, updatedAt: Date.now(),
  }
  await setDoc(ref, data)
}

/** Leave that takes a whole day off: on the books, full day. */
const offOnLeave = (l: LeaveRecord) =>
  l.leaveType === 'full_day' && (l.status === 'active' || l.status === 'unmark_requested')

/**
 * Everything progress on a month's call targets reads: the targets, the calls
 * from the Monday before the 1st (a weekly target's first week starts there)
 * to the month's end, and a working-day test that leaves out Sundays,
 * holidays and full-day leave.
 */
export function useCallTargets(month: string, enabled = true) {
  const [targets, setTargets] = useState<CallTarget[]>([])
  const [calls, setCalls] = useState<RemoteContact[]>([])
  const [leaves, setLeaves] = useState<LeaveRecord[]>([])
  const holidays = useHolidays()
  const from = weekStartOf(`${month}-01`)
  const to = monthEndOf(month)

  useEffect(() => {
    if (!enabled) return
    const u1 = onSnapshot(query(collection(db, 'call_targets'), where('month', '==', month)),
      s => setTargets(s.docs.map(d => ({ id: d.id, ...d.data() } as CallTarget))), () => setTargets([]))
    const u2 = onSnapshot(query(collection(db, 'remote_contacts'), where('date', '>=', from), where('date', '<=', to)),
      s => setCalls(s.docs.map(d => ({ id: d.id, ...d.data() } as RemoteContact))), () => setCalls([]))
    const u3 = onSnapshot(query(collection(db, 'leave_records'), where('date', '>=', from), where('date', '<=', to)),
      s => setLeaves(s.docs.map(d => d.data() as LeaveRecord)), () => setLeaves([]))
    return () => { u1(); u2(); u3() }
  }, [month, from, to, enabled])

  const working: WorkingDay = useMemo(() => {
    const off = new Set(leaves.filter(offOnLeave).map(l => `${l.uid}_${l.date}`))
    return (uid: string, date: string) =>
      new Date(date + 'T00:00:00').getDay() !== 0 && !holidays.has(date) && !off.has(`${uid}_${date}`)
  }, [leaves, holidays])

  return { targets, calls, working, targetOf: (uid: string) => targets.find(x => x.uid === uid) }
}
