import { useState } from 'react'
import { useTheme } from '../context/ThemeContext'
import { PageHeader, TabBar } from '../components/ui'
import AttendanceRegister from './AttendanceRegister'
import SalarySheet from './SalarySheet'
import { useTeamDays } from './teamPay'

/**
 * Attendance and salaries on one page, for somebody who reads them and
 * decides nothing: the accountant preparing the month's salaries.
 *
 * Two tabs. Attendance is the register an admin has under Leave, with the
 * same people on it, and four more columns a person: salary, what is
 * deducted, paid leave and unpaid leave. Salaries is the month in money: the
 * sum, a row a person, and the days behind each figure. None of what an admin
 * has around them is here: no requests to approve, no holidays to declare, no
 * appeals, no setting a salary, no locking a month. Admins' pay is never
 * listed.
 *
 * Who may open this is canViewPay, and the reads are what seesAttendance and
 * seesPay in firestore.rules allow.
 */
export default function TeamRegister({ onBack, startOn = 'attendance' }: {
  onBack: () => void
  startOn?: 'attendance' | 'salaries'
}) {
  const { t } = useTheme()
  const { users, ownLeave, holidays, refused } = useTeamDays()
  const [tab, setTab] = useState<'attendance' | 'salaries'>(startOn)
  /** A person and a month to open the register on, from "See the month day by day". */
  const [jump, setJump] = useState<{ uid: string; month: string } | null>(null)

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader title="Attendance and salaries" onBack={onBack}
        subtitle="Everyone's days and what the month comes to. For reading; nothing here can be changed." />
      <TabBar tabs={[{ id: 'attendance', label: 'Attendance' }, { id: 'salaries', label: 'Salaries' }]}
        value={tab} onChange={id => { setJump(null); setTab(id) }} />
      <div style={{ padding: '18px 20px' }}>
        {refused && (
          <div style={{ fontSize: 13, color: t.warn, marginBottom: 12 }}>
            The leave records could not be read, so leave and unpaid days are missing below. Ask an admin to check your access.
          </div>
        )}
        {tab === 'attendance'
          ? <AttendanceRegister key={jump ? `${jump.uid}-${jump.month}` : 'register'} reps={users} leaves={ownLeave} holidays={holidays}
              withPay initialMonth={jump?.month} initialRep={jump?.uid} />
          : <SalarySheet onSeeDays={(uid, month) => { setJump({ uid, month }); setTab('attendance') }} />}
      </div>
    </div>
  )
}
