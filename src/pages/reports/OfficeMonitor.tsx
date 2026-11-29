import { useEffect, useMemo, useState } from 'react'
import { collection, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import type { DutySession } from '../../types'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useTeam } from '../../data/team'
import { useTasks } from '../../data/tasks'
import { usePlansForMonth, achievedFrom, PLAN_STATUS_LABEL } from '../../data/plans'
import { reviewableStaff } from '../plans/PlanReview'
import { PageHeader, ChipGroup, EmptyState, StatGrid, StatCard } from '../../components/ui'
import { localDateStr, localMonthStr } from '../../utils/date'

type Period = 'today' | 'week' | 'month'

const addDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return localDateStr(d) }
const mondayOf = (s: string) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return localDateStr(d) }

/**
 * The Office side of Monitor reps: one row per Office worker the viewer may
 * see, with their tasks for today, this week or this month (done, open,
 * overdue) and how their monthly plan stands. A manager sees their own team.
 */
export default function OfficeMonitor({ onBack, onOpenPerson }: {
  onBack: () => void
  /** Open one person's tasks. */
  onOpenPerson: (uid: string) => void
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const team = useTeam()
  const today = localDateStr()
  const month = localMonthStr()
  const [period, setPeriod] = useState<Period>('today')

  const range = useMemo(() => {
    if (period === 'today') return { from: today, to: today }
    if (period === 'week') { const m = mondayOf(today); return { from: m, to: addDays(m, 6) } }
    const d = new Date(today + 'T00:00:00')
    return { from: `${month}-01`, to: localDateStr(new Date(d.getFullYear(), d.getMonth() + 1, 0)) }
  }, [period, today, month])

  const { tasks } = useTasks(appUser, range.from, range.to)
  // Office start/end of day in the range (the same records field days use).
  const [days, setDays] = useState<DutySession[]>([])
  useEffect(() => onSnapshot(
    query(collection(db, 'duty_sessions'), where('date', '>=', range.from), where('date', '<=', range.to)),
    snap => setDays(snap.docs.map(d => ({ id: d.id, ...d.data() } as DutySession)).filter(d => d.kind === 'office')),
  ), [range.from, range.to])
  const clock = (at?: number) => at ? new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : ''
  const { tasks: monthTasks } = useTasks(appUser, `${month}-01`, addDays(`${month}-01`, 31))
  const plans = usePlansForMonth(appUser, month)
  const people = appUser ? reviewableStaff(appUser, team.approved).sort((a, b) => a.name.localeCompare(b.name)) : []

  const rows = people.map(u => {
    const mine = tasks.filter(x => x.assigneeUid === u.uid)
    const done = mine.filter(x => x.status === 'done').length
    const overdue = mine.filter(x => x.status !== 'done' && x.date < today).length
    const blocked = mine.filter(x => x.status === 'blocked').length
    const plan = plans.find(p => p.uid === u.uid)
    const ach = plan ? (plan.status === 'closed' ? plan.achieved ?? {} : achievedFrom(plan, monthTasks)) : {}
    const planDone = Object.values(ach).reduce((a, b) => a + b, 0)
    const theirDays = days.filter(d => d.uid === u.uid)
    const attendance = period === 'today'
      ? (theirDays[0]
          ? (theirDays[0].status === 'active' ? `In ${clock(theirDays[0].startAt)}` : `${clock(theirDays[0].startAt)} – ${clock(theirDays[0].endAt)}`)
          : 'Not started')
      : `${new Set(theirDays.map(d => d.date)).size} day${new Set(theirDays.map(d => d.date)).size === 1 ? '' : 's'} in`
    return { u, total: mine.length, done, open: mine.length - done, overdue, blocked, plan, planDone, attendance }
  })
  const sum = (k: 'total' | 'done' | 'overdue' | 'blocked') => rows.reduce((n, r) => n + r[k], 0)
  const inNow = days.filter(d => d.date === today && d.status === 'active').length

  return (
    <div data-testid="office-monitor" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow="Reports" title="Monitor office" subtitle="Tasks and monthly plans for your Office staff" onBack={onBack} />
      <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 20 }}>
        <ChipGroup value={period} onChange={setPeriod}
          options={[{ id: 'today', label: 'Today' }, { id: 'week', label: 'This week' }, { id: 'month', label: 'This month' }]} />

        <StatGrid>
          <StatCard value={`${sum('done')} / ${sum('total')}`} label="Tasks done" context={period === 'today' ? 'Today' : period === 'week' ? 'This week' : 'This month'} />
          <StatCard value={sum('overdue')} label="Overdue" context="Past their day, not done" />
          <StatCard value={inNow} label="In now" context="Office staff who started today" />
          <StatCard value={plans.filter(p => p.status === 'submitted' || p.status === 'month_submitted').length}
            label="Plans to review" context={new Date(month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long' })} />
        </StatGrid>

        {rows.length === 0 ? (
          <EmptyState title="No office staff to show" body="Office staff who report to you, or who have no manager yet, appear here." />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table data-testid="office-monitor-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14, minWidth: 640 }}>
              <thead>
                <tr style={{ color: t.text3, fontSize: 12, textAlign: 'left' }}>
                  {['Person', period === 'today' ? 'In / out' : 'Attendance', 'Done', 'Open', 'Overdue', 'Month plan'].map(h => (
                    <th key={h} style={{ fontWeight: 400, padding: '8px 8px 8px 0', borderBottom: `0.5px solid ${t.border}` }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.u.uid} data-testid={`office-row-${r.u.uid}`} className="oc-row" style={{ cursor: 'pointer' }}
                    onClick={() => onOpenPerson(r.u.uid)}>
                    <td style={{ padding: '10px 8px 10px 0', borderBottom: `0.5px solid ${t.border}` }}>
                      <div style={{ color: t.text }}>{r.u.name}</div>
                      <div style={{ color: t.text3, fontSize: 12 }}>{r.u.designation || 'Office'}</div>
                    </td>
                    <td data-testid="office-attendance" style={{ borderBottom: `0.5px solid ${t.border}`, color: r.attendance === 'Not started' ? t.text3 : t.text, whiteSpace: 'nowrap', paddingRight: 8 }}>{r.attendance}</td>
                    <td style={{ borderBottom: `0.5px solid ${t.border}`, color: t.text }}>{r.done} / {r.total}</td>
                    <td style={{ borderBottom: `0.5px solid ${t.border}`, color: t.text2 }}>{r.open}</td>
                    <td style={{ borderBottom: `0.5px solid ${t.border}`, color: r.overdue ? t.warn : t.text3 }}>{r.overdue}</td>
                    <td style={{ borderBottom: `0.5px solid ${t.border}`, color: t.text2 }}>
                      {r.plan ? (
                        <>
                          {PLAN_STATUS_LABEL[r.plan.status]}
                          {r.plan.status !== 'draft' && r.plan.status !== 'submitted' && r.plan.status !== 'returned' && (
                            <div style={{ fontSize: 12, color: t.text3 }}>{r.planDone} of {r.plan.rows.length} done</div>
                          )}
                        </>
                      ) : <span style={{ color: t.text3 }}>Not started</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
