import { useEffect, useMemo, useState } from 'react'
import { collection, orderBy, query } from 'firebase/firestore'
import { onSnapshot } from '../data/live'
import { db } from '../firebase'
import type { AppUser, Holiday, LeaveRecord } from '../types'
import { useTheme } from '../context/ThemeContext'
import { PageHeader } from '../components/ui'
import AttendanceRegister from './AttendanceRegister'
import PayList from '../pages/sales/PayList'
import { useConfirm } from '../hooks/useConfirm'

/** Everyone whose days are kept: staff on either dashboard, and the managers. */
const ON_REGISTER: AppUser['role'][] = [
  'offline_sales', 'online_sales', 'offline_marketing', 'online_marketing', 'staff', 'sales_manager',
]

/** Everyone on the register, their leave and the holidays: what both screens below are made of. */
function useTeamDays() {
  const [users, setUsers] = useState<AppUser[]>([])
  const [leaves, setLeaves] = useState<LeaveRecord[]>([])
  const [holidays, setHolidays] = useState<Holiday[]>([])
  const [refused, setRefused] = useState(false)

  useEffect(() => {
    const u1 = onSnapshot(collection(db, 'leave_records'),
      snap => setLeaves(snap.docs.map(d => ({ id: d.id, ...d.data() } as LeaveRecord))),
      () => setRefused(true))
    const u2 = onSnapshot(collection(db, 'users'), snap => {
      setUsers(snap.docs
        .map(d => ({ ...(d.data() as AppUser), uid: d.id }))
        .filter(u => u.status === 'approved' && ON_REGISTER.includes(u.role)))
    })
    const u3 = onSnapshot(query(collection(db, 'holidays'), orderBy('date')),
      snap => setHolidays(snap.docs.map(d => ({ id: d.id, ...d.data() } as Holiday))))
    return () => { u1(); u2(); u3() }
  }, [])

  const tracked = useMemo(() => new Set(users.map(u => u.uid)), [users])
  const ownLeave = useMemo(() => leaves.filter(l => tracked.has(l.uid)), [leaves, tracked])
  return { users, ownLeave, holidays, refused }
}

/**
 * The attendance register on its own, for somebody who reads it and decides
 * nothing: the accountant preparing the month's salaries.
 *
 * The same register an admin has under Leave, with the same people on it, and
 * none of what surrounds it there: no requests to approve, no holidays to
 * declare, no appeals. Who may open this is canViewAttendance, and the reads
 * below are what seesAttendance in firestore.rules allows.
 */
export default function TeamRegister({ onBack }: { onBack: () => void }) {
  const { t } = useTheme()
  const { users, ownLeave, holidays, refused } = useTeamDays()

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader title="Attendance register" onBack={onBack}
        subtitle="Everyone's days, month by month. For reading and for the salary papers; nothing here can be changed." />
      <div style={{ padding: '18px 20px' }}>
        {refused && (
          <div style={{ fontSize: 13, color: t.warn, marginBottom: 12 }}>
            The leave records could not be read, so leave is missing below. Ask an admin to check your access.
          </div>
        )}
        <AttendanceRegister reps={users} leaves={ownLeave} holidays={holidays} />
      </div>
    </div>
  )
}

/**
 * The month's pay, for the accountant: each person's salary, their Loss of
 * Pay days and what the month comes to, with the Excel download.
 *
 * The pay list an admin has under Attendance, for staff and managers, to
 * read. Setting a salary, and locking or unlocking a month, are not offered
 * here and are refused by the rules (mayPay). Admins' pay is never listed.
 * Who may open this is canViewPay; the reads are what seesPay allows.
 */
export function TeamPay({ onBack }: { onBack: () => void }) {
  const { t } = useTheme()
  const { users, ownLeave, holidays, refused } = useTeamDays()
  const { modal, showConfirm, showAlert } = useConfirm()
  const people = useMemo(() => [...users].sort((a, b) => a.name.localeCompare(b.name)), [users])

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      {modal}
      <PageHeader title="Salaries" onBack={onBack}
        subtitle="Each person's salary and what the month comes to after Loss of Pay. For reading and for the salary papers; an admin sets salaries and locks the month." />
      <div style={{ padding: '18px 20px' }}>
        {refused && (
          <div style={{ fontSize: 13, color: t.warn, marginBottom: 12 }}>
            The leave records could not be read, so Loss of Pay is missing below. Ask an admin to check your access.
          </div>
        )}
        <PayList people={people} admins={[]} leaves={ownLeave} holidays={holidays} confirm={showConfirm} alert={showAlert} />
      </div>
    </div>
  )
}
