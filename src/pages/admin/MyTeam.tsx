import { useEffect, useState } from 'react'
import { collection } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { can, ROLE_LABELS_PLAIN, isFieldStaff } from '../../auth/permissions'
import { useTeam } from '../../data/team'
import { isFinished } from '../../data/tasks'
import { usePendingPlans, monthTitle } from '../../data/plans'
import { unfiledPastWeeks } from '../../data/expenses'
import { localDateStr } from '../../utils/date'
import { groupLeaves } from '../../attendance/leaveBalance'
import type { AppUser, ExpenseReport, LeaveRecord, Task } from '../../types'


/**
 * The people who report to you, one row each, with what they are doing today
 * and anything of theirs waiting on you.
 *
 * Shown only to someone who has reportees. Reads what the dashboard already
 * holds (today's duty, visits, leave) and adds only the expense weeks.
 */
export default function MyTeam({ todayDuty, outletVisits, leaveRecords, tasksToday = [], onOpenField, onOpenTasks }: {
  todayDuty: any[]
  outletVisits: any[]
  leaveRecords: LeaveRecord[]
  /** Today's tasks this viewer can see, for the Office rows. */
  tasksToday?: Task[]
  /** Open a field rep's day in Field activity. */
  onOpenField: (uid: string) => void
  /** Open an Office worker's tasks. */
  onOpenTasks?: (uid: string) => void
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const team = useTeam()
  const pendingPlans = usePendingPlans(appUser)
  const [reports, setReports] = useState<ExpenseReport[]>([])
  const seesExpenses = can(appUser, 'view_expenses') || can(appUser, 'view_reports')

  useEffect(() => {
    if (!seesExpenses) return
    return onSnapshot(collection(db, 'expense_reports'), snap =>
      setReports(snap.docs.map(d => ({ id: d.id, ...d.data() } as ExpenseReport))))
  }, [seesExpenses])

  const people = team.reporteesOf(appUser?.uid)
    .slice().sort((a, b) => a.name.localeCompare(b.name))
  if (!appUser || people.length === 0) return null

  const today = localDateStr()

  const rowFor = (u: AppUser) => {
    const field = isFieldStaff(u)
    const duty = todayDuty.filter((d: any) => d.uid === u.uid)
    const onLeave = leaveRecords.some(l => l.uid === u.uid && l.date === today && l.status === 'active')
    const visits = outletVisits.filter((v: any) => v.uid === u.uid && v.date === today && v.status !== 'abandoned').length

    const theirs = tasksToday.filter(x => x.assigneeUid === u.uid)
    const openTasks = theirs.filter(x => !isFinished(x)).length
    const clock = (at: number) => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
    const officeDay = duty.find((d: any) => d.kind === 'office')
    const taskLine = theirs.length === 0 ? 'No tasks today' : openTasks === 0 ? `${theirs.length} tasks · all done` : `${openTasks} of ${theirs.length} tasks open`
    const status = onLeave ? 'On leave'
      : !field ? (officeDay
          ? (officeDay.status === 'active' ? `In since ${clock(officeDay.startAt)}${officeDay.fromAppeal ? ' (claimed)' : ''}` : `Ended ${officeDay.endAt ? clock(officeDay.endAt) : ''}`)
          : 'Not started')
      : duty.some((d: any) => d.status === 'active') ? 'Out now'
      : duty.length > 0 ? 'Day closed'
      : 'Not started'

    const mine = reports.filter(r => r.userId === u.uid)
    const leaveWaiting = groupLeaves(leaveRecords.filter(l => l.uid === u.uid
      && (l.status === 'pending_approval' || l.status === 'unmark_requested'))).length
    const toVerify = mine.filter(r => r.status === 'submitted' && !r.verifiedAt).length
    const unfiled = unfiledPastWeeks(mine).length

    const plan = pendingPlans.find(p => p.uid === u.uid)
    const waiting = [
      plan && `${monthTitle(plan.month)} ${plan.status === 'submitted' ? 'plan' : 'month'} waiting for you`,
      leaveWaiting > 0 && `${leaveWaiting} leave to decide`,
      toVerify > 0 && `${toVerify} expense week${toVerify === 1 ? '' : 's'} to verify`,
      unfiled > 0 && `${unfiled} week${unfiled === 1 ? '' : 's'} not filed`,
    ].filter(Boolean) as string[]

    return { u, field, status, visits, waiting, taskLine, out: status === 'Out now', in: status.startsWith('In since') }
  }

  const rows = people.map(rowFor)
  const outNow = rows.filter(r => r.out).length
  const inNow = rows.filter(r => r.in).length
  const needYou = rows.filter(r => r.waiting.length > 0).length

  return (
    <div data-testid="my-team">
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
        <div style={{ fontSize: 11, letterSpacing: '0.09em', textTransform: 'uppercase', color: t.text3 }}>
          My team · {people.length}
        </div>
        <div style={{ fontSize: 12, color: t.text3 }}>
          {[outNow > 0 && `${outNow} out now`, inNow > 0 && `${inNow} in the office`, needYou > 0 && `${needYou} need you`].filter(Boolean).join(' · ')}
        </div>
      </div>
      <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
        {rows.map(r => {
          const inner = (
            <>
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontSize: 14, color: t.text }}>{r.u.name}</span>
                <span style={{ display: 'block', fontSize: 12, color: r.waiting.length ? t.warn : t.text3, marginTop: 2 }}>
                  {r.waiting.length ? r.waiting.join(' · ') : 'Nothing waiting on you'}
                </span>
              </span>
              <span style={{ fontSize: 13, color: r.out || r.in ? t.text : t.text2, whiteSpace: 'nowrap', textAlign: 'right' }}>
                {r.status}
                {!r.field && (
                  <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>{r.taskLine}</span>
                )}
                {r.field && r.visits > 0 && (
                  <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                    {r.visits} {r.visits === 1 ? 'visit' : 'visits'} today
                  </span>
                )}
              </span>
            </>
          )
          const style = {
            display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16,
            width: '100%', textAlign: 'left' as const, background: 'none', border: 'none',
            padding: '11px 0', borderTop: `0.5px solid ${t.border}`, minHeight: 44,
          }
          const open = r.field ? () => onOpenField(r.u.uid) : onOpenTasks ? () => onOpenTasks(r.u.uid) : undefined
          return open ? (
            <button key={r.u.uid} className="oc-row" data-testid={`my-team-${r.u.uid}`}
              onClick={open} style={{ ...style, cursor: 'pointer' }}>
              {inner}
            </button>
          ) : (
            <div key={r.u.uid} data-testid={`my-team-${r.u.uid}`} style={style}>{inner}</div>
          )
        })}
      </div>
    </div>
  )
}
