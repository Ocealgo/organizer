import { useEffect, useMemo, useState } from 'react'
import { collection, orderBy, query } from 'firebase/firestore'
import { onSnapshot } from '../data/live'
import { db } from '../firebase'
import type { AppUser, Holiday, LeaveRecord } from '../types'
import { useTheme } from '../context/ThemeContext'
import { PageHeader, TabBar } from '../components/ui'
import AttendanceRegister from './AttendanceRegister'
import PayList from '../pages/sales/PayList'
import { useConfirm } from '../hooks/useConfirm'

/** Everyone whose days are kept: staff on either dashboard, and the managers. */
const ON_REGISTER: AppUser['role'][] = [
  'offline_sales', 'online_sales', 'offline_marketing', 'online_marketing', 'staff', 'sales_manager',
]

/** Everyone on the register, their leave and the holidays: what both tabs are made of. */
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
 * Attendance and salaries on one page, for somebody who reads them and
 * decides nothing: the accountant preparing the month's salaries.
 *
 * Two tabs. Attendance is the register an admin has under Leave, with the
 * same people on it, and four more columns a person: salary, what is
 * deducted, paid leave and unpaid leave. Salaries is the pay list an admin
 * has, for staff and managers, with what each month comes to and the Excel
 * download. None of what surrounds them there is here: no requests to
 * approve, no holidays to declare, no appeals, no setting a salary, no
 * locking a month. Admins' pay is never listed.
 *
 * Who may open this is canViewPay, and the reads are what seesAttendance and
 * seesPay in firestore.rules allow.
 */
export default function TeamRegister({ onBack }: { onBack: () => void }) {
  const { t } = useTheme()
  const { users, ownLeave, holidays, refused } = useTeamDays()
  const { modal, showConfirm, showAlert } = useConfirm()
  const [tab, setTab] = useState<'attendance' | 'salaries'>('attendance')
  const people = useMemo(() => [...users].sort((a, b) => a.name.localeCompare(b.name)), [users])

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      {modal}
      <PageHeader title="Attendance and salaries" onBack={onBack}
        subtitle="Everyone's days and what the month comes to. For reading and for the salary papers; nothing here can be changed." />
      <TabBar tabs={[{ id: 'attendance', label: 'Attendance' }, { id: 'salaries', label: 'Salaries' }]}
        value={tab} onChange={setTab} />
      <div style={{ padding: '18px 20px' }}>
        {refused && (
          <div style={{ fontSize: 13, color: t.warn, marginBottom: 12 }}>
            The leave records could not be read, so leave and Loss of Pay are missing below. Ask an admin to check your access.
          </div>
        )}
        {tab === 'attendance'
          ? <AttendanceRegister reps={people} leaves={ownLeave} holidays={holidays} withPay />
          : <PayList people={people} admins={[]} leaves={ownLeave} holidays={holidays} confirm={showConfirm} alert={showAlert} />}
      </div>
    </div>
  )
}
