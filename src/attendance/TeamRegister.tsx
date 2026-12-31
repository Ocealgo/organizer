import { useEffect, useMemo, useState } from 'react'
import { collection, orderBy, query } from 'firebase/firestore'
import { onSnapshot } from '../data/live'
import { db } from '../firebase'
import type { AppUser, Holiday, LeaveRecord } from '../types'
import { useTheme } from '../context/ThemeContext'
import { PageHeader } from '../components/ui'
import AttendanceRegister from './AttendanceRegister'

/** Everyone whose days are kept: staff on either dashboard, and the managers. */
const ON_REGISTER: AppUser['role'][] = [
  'offline_sales', 'online_sales', 'offline_marketing', 'online_marketing', 'staff', 'sales_manager',
]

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
