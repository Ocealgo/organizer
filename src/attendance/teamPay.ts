import { useEffect, useMemo, useState } from 'react'
import { collection, orderBy, query } from 'firebase/firestore'
import { onSnapshot } from '../data/live'
import { db } from '../firebase'
import type { AppUser, Holiday, LeaveRecord, LopLine, PayFigures, PayMonth } from '../types'
import { useAuth } from '../context/AuthContext'
import { dashboardOf, levelOf } from '../auth/permissions'
import { localDateStr, localMonthStr } from '../utils/date'
import { POLICY_START, daysWord } from './leaveBalance'
import { figuresOf, monthPay, salaryIn } from './pay'
import type { MonthPay } from './pay'
import { useDutyMonth, usePayMonths, useSalaries, useSweepCovers } from '../data/pay'

/**
 * The accountant's month: everyone on the register, their days and what each
 * is paid, worked out once for the home card and both tabs of the page.
 *
 * The figures are the pay list's own (pay.ts): a locked month as it was
 * locked, any other as it stands now. Who may read them is seesAttendance and
 * seesPay in firestore.rules; nothing here writes.
 */

/** Everyone whose days are kept: staff on either dashboard, and the managers. */
const ON_REGISTER: AppUser['role'][] = [
  'offline_sales', 'online_sales', 'offline_marketing', 'online_marketing', 'staff', 'sales_manager',
]

/** The month the pay opens on: this one, or the first the leave policy covers. */
export const payMonthNow = () => (localMonthStr() < POLICY_START ? POLICY_START : localMonthStr())

/** "Field staff", "Office staff" or "Manager": what a person is, in the accountant's words. */
export const kindOf = (u: Pick<AppUser, 'role'>) =>
  levelOf(u.role) === 'manager' ? 'Manager' : dashboardOf(u.role) === 'field' ? 'Field staff' : 'Office staff'

/** Everyone on the register, their leave and the holidays. */
export function useTeamDays() {
  const [users, setUsers] = useState<AppUser[] | null>(null)
  const [leaves, setLeaves] = useState<LeaveRecord[] | null>(null)
  const [holidays, setHolidays] = useState<Holiday[]>([])
  const [refused, setRefused] = useState(false)

  useEffect(() => {
    const u1 = onSnapshot(collection(db, 'leave_records'),
      snap => setLeaves(snap.docs.map(d => ({ id: d.id, ...d.data() } as LeaveRecord))),
      () => { setRefused(true); setLeaves([]) })
    const u2 = onSnapshot(collection(db, 'users'), snap => {
      setUsers(snap.docs
        .map(d => ({ ...(d.data() as AppUser), uid: d.id }))
        .filter(u => u.status === 'approved' && ON_REGISTER.includes(u.role))
        .sort((a, b) => a.name.localeCompare(b.name)))
    })
    const u3 = onSnapshot(query(collection(db, 'holidays'), orderBy('date')),
      snap => setHolidays(snap.docs.map(d => ({ id: d.id, ...d.data() } as Holiday))))
    return () => { u1(); u2(); u3() }
  }, [])

  const tracked = useMemo(() => new Set((users ?? []).map(u => u.uid)), [users])
  const ownLeave = useMemo(() => (leaves ?? []).filter(l => tracked.has(l.uid)), [leaves, tracked])
  return { users: users ?? [], ownLeave, holidays, refused, loaded: users !== null && leaves !== null }
}

/** One person's month on the salary sheet. */
export interface PayRow {
  person: AppUser
  pay: MonthPay
  locked?: PayMonth
  /** Null when no salary is set for the month. */
  figures: PayFigures | null
  /** Earned and sick leave taken and paid, in days. */
  paid: number
  /** Loss of Pay, in days. */
  unpaid: number
  lines: LopLine[]
  /** What somebody should look at before the month is final. Empty when nothing. */
  toCheck: string[]
}

export interface PayTotals {
  people: number
  /** The salaries for the month, before anything comes off. */
  base: number
  deduction: number
  net: number
  taken: number; paid: number; unpaid: number
  withDeduction: number
  toCheck: number
  locked: number
  /** People with a salary set. */
  salaried: number
}

export function useTeamPay(month: string) {
  const { appUser } = useAuth()
  const team = useTeamDays()
  const { sessions, loaded: dutyLoaded } = useDutyMonth(month)
  const covers = useSweepCovers()
  const salaries = useSalaries(appUser)
  const locks = usePayMonths(appUser, month)
  const today = localDateStr()

  // Not yet with us that month: nothing to pay.
  const people = useMemo(() => team.users.filter(p => !p.joinedOn || p.joinedOn.slice(0, 7) <= month), [team.users, month])

  const rows: PayRow[] = useMemo(() => people.map(person => {
    const pay = monthPay(person, month,
      { today, sessions, leaves: team.ownLeave, holidays: team.holidays, punchesIn: covers(person) })
    const locked = locks.byUid.get(person.uid)
    const monthly = salaryIn(salaries.byUid.get(person.uid), month)
    return {
      person, pay, locked,
      figures: locked ?? (monthly === null ? null : figuresOf(monthly, month, pay, person.joinedOn)),
      paid: pay.EL + pay.SL,
      unpaid: locked?.lop ?? pay.lop,
      lines: locked?.lines ?? pay.lines,
      toCheck: [
        pay.open ? `${pay.open} request${pay.open === 1 ? '' : 's'} waiting` : '',
        !locked && pay.check.length ? `${daysWord(pay.check.length)} with no record` : '',
        locked && locked.lop !== pay.lop ? 'Changed since it was locked' : '',
      ].filter(Boolean),
    }
  }), [people, month, today, sessions, team.ownLeave, team.holidays, covers, salaries.byUid, locks.byUid])

  /** Paid that month and gone since. */
  const gone = useMemo(() => [...locks.byUid.values()].filter(m => !people.some(p => p.uid === m.uid)),
    [locks.byUid, people])

  const totals: PayTotals = useMemo(() => {
    const sum = (f: (r: PayRow) => number) => rows.reduce((n, r) => n + f(r), 0)
    return {
      people: rows.length,
      base: sum(r => r.figures?.base ?? 0),
      deduction: sum(r => r.figures?.deduction ?? 0),
      net: sum(r => r.figures?.net ?? 0),
      taken: sum(r => r.paid + r.unpaid), paid: sum(r => r.paid), unpaid: sum(r => r.unpaid),
      withDeduction: rows.filter(r => r.unpaid > 0).length,
      toCheck: rows.filter(r => r.toCheck.length > 0).length,
      locked: rows.filter(r => r.locked).length,
      salaried: rows.filter(r => r.figures).length,
    }
  }, [rows])

  return {
    rows, gone, totals, people, sessions, today,
    leaves: team.ownLeave, holidays: team.holidays, refused: team.refused,
    loaded: team.loaded && dutyLoaded && salaries.loaded && locks.loaded,
  }
}
