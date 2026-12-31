import { useMemo } from 'react'
import type { AppUser, DutySession, Holiday, LeaveRecord } from '../types'
import { useAuth } from '../context/AuthContext'
import { figuresOf, monthPay, salaryIn } from './pay'
import { usePayMonths, useSalaries, useSweepCovers } from '../data/pay'

/** One person's month in money, beside their days on the register. */
export interface RegisterPay {
  /** The monthly salary, or null when none is set for that month. */
  salary: number | null
  /** What Loss of Pay takes off it. 0 is "Nil". */
  deducted: number
  /** Earned and sick leave taken and paid, in days. */
  paidLeave: number
  /** Loss of Pay, in days. */
  unpaidLeave: number
}

/**
 * The pay columns of the register: salary, what is deducted, paid leave and
 * unpaid leave, for each person in the month shown.
 *
 * The same figures as the pay list (a locked month as it was locked, any other
 * as it stands now), so the two tabs of the accountant's page never disagree.
 * Off, it asks for no salaries at all; `loaded` is then false and the map
 * empty. Who may read them is seesPay in firestore.rules.
 */
export function useRegisterPay(on: boolean, month: string, people: AppUser[], today: string,
  sessions: DutySession[], leaves: LeaveRecord[], holidays: Holiday[]) {
  const { appUser } = useAuth()
  const viewer = on ? appUser : null
  const salaries = useSalaries(viewer)
  const locks = usePayMonths(viewer, month)
  const covers = useSweepCovers()

  const byUid = useMemo(() => {
    const out = new Map<string, RegisterPay>()
    if (!on) return out
    for (const p of people) {
      const pay = monthPay(p, month, { today, sessions, leaves, holidays, punchesIn: covers(p) })
      const locked = locks.byUid.get(p.uid)
      const monthly = salaryIn(salaries.byUid.get(p.uid), month)
      const figures = locked ?? (monthly === null ? null : figuresOf(monthly, month, pay, p.joinedOn))
      out.set(p.uid, {
        salary: figures?.monthly ?? null,
        deducted: figures?.deduction ?? 0,
        paidLeave: pay.EL + pay.SL,
        unpaidLeave: locked?.lop ?? pay.lop,
      })
    }
    return out
  }, [on, people, month, today, sessions, leaves, holidays, covers, salaries.byUid, locks.byUid])

  return { byUid, loaded: on && salaries.loaded && locks.loaded }
}
