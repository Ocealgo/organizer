import { Fragment, useEffect, useMemo, useState } from 'react'
import { collection, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import type { DutySession } from '../../types'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useTeam, scopesFor, inScope as scopeTest, type Scope } from '../../data/team'
import { useTasks, minutesLabel, isFinished, isOverdue, useClosedTasks, useTasksWithStatus } from '../../data/tasks'
import { closedTotals } from '../tasks/closedReport'
import ScopePicker from '../../components/ScopePicker'
import { usePlansForMonth, achievedFrom, PLAN_STATUS_LABEL } from '../../data/plans'
import { reviewableStaff } from '../plans/PlanReview'
import { PageHeader, ChipGroup, EmptyState, StatGrid, StatCard, Field } from '../../components/ui'
import DateInput from '../../components/DateInput'
import DayPicker from '../../components/DayPicker'
import WeekPicker from '../../components/WeekPicker'
import { localDateStr, localMonthStr } from '../../utils/date'

type Period = 'day' | 'week' | 'month' | 'custom'

const addDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return localDateStr(d) }
const mondayOf = (s: string) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return localDateStr(d) }

/**
 * Monitor office staff, beside Monitor field reps: one row per Office worker the
 * viewer may see, for a day, a week, a month or a custom range (today, this
 * week and this month by default, and any other one picked): in/out, tasks
 * done, open and overdue, and how their monthly plan stands. A manager sees
 * their own team.
 *
 * And what the tasks do not say: the work they logged as they went, and for a
 * day, the note they wrote when they ended it — under their row, with any
 * blocker in amber. Over a week or a month, how many worked days have a note
 * and how many were never ended.
 *
 * And closing: per person, what was closed in the stretch (by closing date),
 * how much of it on time or late, what is Done and waiting to be closed now,
 * and how much was sent back. My team is direct reports; admins can also pick
 * Everyone.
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
  const [period, setPeriod] = useState<Period>('day')
  const [day, setDay] = useState(today)
  const [week, setWeek] = useState(mondayOf(today))
  const [monthSel, setMonthSel] = useState(localMonthStr())
  const [from, setFrom] = useState(addDays(today, -6))
  const [to, setTo] = useState(today)
  const scopes = scopesFor(appUser, { mine: false })
  const [scope, setScope] = useState<Scope>('team')

  const range = useMemo(() => {
    if (period === 'day') return { from: day, to: day }
    if (period === 'week') return { from: week, to: addDays(week, 6) }
    if (period === 'month') {
      const [y, m] = monthSel.split('-').map(Number)
      return { from: `${monthSel}-01`, to: localDateStr(new Date(y, m, 0)) }
    }
    return from <= to ? { from, to } : { from: to, to: from }
  }, [period, day, week, monthSel, from, to])
  // The plan shown is the one for the month the chosen stretch starts in.
  const month = period === 'month' ? monthSel : range.from.slice(0, 7)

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
  const { tasks: closedInRange } = useClosedTasks(appUser, range.from, range.to)
  const { tasks: waitingNow } = useTasksWithStatus(appUser, 'done')
  const test = scopeTest(appUser, team, scope)
  const people = appUser ? reviewableStaff(appUser, team.approved).filter(u => test(u.uid)).sort((a, b) => a.name.localeCompare(b.name)) : []

  const rows = people.map(u => {
    const mine = tasks.filter(x => x.assigneeUid === u.uid)
    const done = mine.filter(isFinished).length
    const overdue = mine.filter(x => isOverdue(x, today)).length
    const closing = closedTotals(closedInRange.filter(x => x.assigneeUid === u.uid), waitingNow.filter(x => x.assigneeUid === u.uid))
    const blockedTasks = mine.filter(x => x.status === 'blocked')
    const blocked = blockedTasks.length
    const plan = plans.find(p => p.uid === u.uid)
    const ach = plan ? (plan.status === 'closed' ? plan.achieved ?? {} : achievedFrom(plan, monthTasks)) : {}
    const planDone = Object.values(ach).reduce((a, b) => a + b, 0)
    const theirDays = days.filter(d => d.uid === u.uid)
    const logged = mine.filter(x => x.logged)
    const loggedMins = logged.reduce((n, x) => n + (x.minutes ?? 0), 0)
    // A day counts as ended when they ended it; the 23:59 sweep is not them.
    const ended = theirDays.filter(d => d.status === 'closed' && !d.autoClosed)
    const withNote = theirDays.filter(d => d.endNote?.trim() || d.blockers?.trim()).length
    const notEnded = theirDays.filter(d => d.autoClosed || (d.status === 'active' && d.date < today)).length
    const blockedDays = theirDays.filter(d => d.blockers?.trim())
    const dayRec = period === 'day' ? theirDays[0] : undefined
    const attendance = period === 'day'
      ? (theirDays[0]
          ? (theirDays[0].fromAppeal ? 'Claimed · ' : '') + (theirDays[0].status === 'active' ? `In ${clock(theirDays[0].startAt)}` : `${clock(theirDays[0].startAt)} – ${clock(theirDays[0].endAt)}`)
          : 'Not started')
      : `${new Set(theirDays.map(d => d.date)).size} day${new Set(theirDays.map(d => d.date)).size === 1 ? '' : 's'} in`
    return { u, total: mine.length, done, open: mine.length - done, overdue, blocked, plan, planDone, attendance,
      loggedCount: logged.length, loggedMins, blockedTasks, ended: ended.length, withNote, notEnded, blockedDays, dayRec, closing }
  })
  const sum = (k: 'total' | 'done' | 'overdue' | 'blocked') => rows.reduce((n, r) => n + r[k], 0)
  const inNow = days.filter(d => d.date === today && d.status === 'active').length
  const blockers = rows.reduce((n, r) => n + r.blockedDays.length, 0)
  const closedSum = rows.reduce((n, r) => n + r.closing.closed, 0)
  const waitingSum = rows.reduce((n, r) => n + r.closing.waiting, 0)
  const rangeName = period === 'day' ? (day === today ? 'Today' : new Date(day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }))
    : period === 'week' ? (week === mondayOf(today) ? 'This week' : `Week of ${new Date(week + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`)
    : period === 'month' ? (monthSel === localMonthStr() ? 'This month' : new Date(monthSel + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }))
    : `${range.from} to ${range.to}`

  return (
    <div data-testid="office-monitor" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow="Reports" title="Monitor office staff" subtitle={`${rangeName} · attendance, tasks and monthly plans`} onBack={onBack} />
      <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 20 }}>
        <ScopePicker scopes={scopes} value={scope} onChange={setScope} testId="office-scope" />
        <div data-testid="office-period" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <ChipGroup value={period} onChange={setPeriod}
            options={[{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'custom', label: 'Custom' }]} />
          {period === 'day' && <div style={{ maxWidth: 360 }}><DayPicker value={day} onChange={setDay} ariaLabel="Day" /></div>}
          {period === 'week' && <div style={{ maxWidth: 420 }}><WeekPicker value={week} onChange={setWeek} ariaLabel="Week" /></div>}
          {period === 'month' && <div data-testid="office-month" style={{ maxWidth: 220 }}><DateInput type="month" value={monthSel} onChange={setMonthSel} ariaLabel="Month" /></div>}
          {period === 'custom' && (
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', maxWidth: 420 }}>
              <Field label="From"><DateInput type="date" value={from} onChange={setFrom} /></Field>
              <Field label="To"><DateInput type="date" value={to} onChange={setTo} /></Field>
            </div>
          )}
        </div>

        <StatGrid>
          <StatCard value={`${sum('done')} / ${sum('total')}`} label="Tasks finished" context={`Done or closed · ${rangeName.toLowerCase()}`} />
          <StatCard value={closedSum} label="Closed" context={`By closing date · ${rangeName.toLowerCase()}`} />
          <StatCard value={waitingSum} label="Waiting to close" context="Done, not closed yet" />
          <StatCard value={sum('overdue')} label="Overdue" context="Past their day, not done" />
          <StatCard value={inNow} label="In now" context="Office staff who started today" />
          <StatCard value={sum('blocked') + blockers} label="Blocked" context={`Tasks marked Blocked · ${rangeName.toLowerCase()}`} />
          <StatCard value={plans.filter(p => p.status === 'submitted' || p.status === 'month_submitted').length}
            label="Plans to review" context={new Date(month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long' })} />
        </StatGrid>

        {rows.length === 0 ? (
          <EmptyState title="No office staff to show"
            body={scope === 'team' ? 'Office staff who report to you appear here.' : 'Office staff appear here.'} />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table data-testid="office-monitor-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14, minWidth: 1180 }}>
              <thead>
                <tr style={{ color: t.text3, fontSize: 12, textAlign: 'left' }}>
                  {['Person', period === 'day' ? 'In / out' : 'Attendance', 'Finished', 'Open', 'Overdue', 'Logged',
                    period === 'day' ? 'Day note' : 'Day notes', 'Closed', 'On time', 'Late', 'To close', 'Reopened', 'Month plan'].map(h => (
                    <th key={h} style={{ fontWeight: 400, padding: '8px 8px 8px 0', borderBottom: `0.5px solid ${t.border}` }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <Fragment key={r.u.uid}>
                  <tr data-testid={`office-row-${r.u.uid}`} className="oc-row" style={{ cursor: 'pointer' }}
                    onClick={() => onOpenPerson(r.u.uid)}>
                    <td style={{ padding: '10px 8px 10px 0', borderBottom: `0.5px solid ${t.border}` }}>
                      <div style={{ color: t.text }}>{r.u.name}</div>
                      <div style={{ color: t.text3, fontSize: 12 }}>{r.u.designation || 'Office'}</div>
                    </td>
                    <td data-testid="office-attendance" style={{ borderBottom: `0.5px solid ${t.border}`, color: r.attendance === 'Not started' ? t.text3 : t.text, whiteSpace: 'nowrap', paddingRight: 8 }}>
                      {r.attendance}
                      {/* Ending the day is not finishing the work: said where a closed day would read as done. */}
                      {r.dayRec?.status === 'closed' && r.open > 0 && (
                        <div data-testid="office-ended-open" style={{ fontSize: 12, color: t.warn }}>
                          Day ended · {r.done} of {r.total} tasks done
                        </div>
                      )}
                    </td>
                    <td style={{ borderBottom: `0.5px solid ${t.border}`, color: t.text }}>{r.done} / {r.total}</td>
                    <td style={{ borderBottom: `0.5px solid ${t.border}`, color: t.text2 }}>{r.open}</td>
                    <td style={{ borderBottom: `0.5px solid ${t.border}`, color: r.overdue ? t.warn : t.text3 }}>{r.overdue}</td>
                    <td data-testid="office-logged" style={{ borderBottom: `0.5px solid ${t.border}`, color: r.loggedCount ? t.text : t.text3, whiteSpace: 'nowrap', paddingRight: 8 }}>
                      {r.loggedCount ? `${r.loggedCount}${r.loggedMins ? ` · ${minutesLabel(r.loggedMins)}` : ''}` : '—'}
                    </td>
                    <td data-testid="office-notes" style={{ borderBottom: `0.5px solid ${t.border}`, whiteSpace: 'nowrap', paddingRight: 8,
                      color: (period === 'day' ? r.dayRec?.blockers : r.blockedDays.length) ? t.warn : t.text2 }}>
                      {period === 'day'
                        ? (!r.dayRec ? '—'
                          : r.dayRec.blockers?.trim() ? '⚠ Blocked'
                          : r.dayRec.endNote ? 'Written'
                          : r.dayRec.autoClosed ? 'Not ended'
                          : r.dayRec.status === 'active' ? 'Still in' : 'No note')
                        : (r.ended + r.notEnded === 0 ? '—'
                          : `${r.withNote} of ${new Set(days.filter(d => d.uid === r.u.uid).map(d => d.date)).size}`
                            + (r.notEnded ? ` · ${r.notEnded} not ended` : '')
                            + (r.blockedDays.length ? ` · ⚠ ${r.blockedDays.length}` : ''))}
                    </td>
                    <td data-testid="office-closed" style={{ borderBottom: `0.5px solid ${t.border}`, color: r.closing.closed ? t.text : t.text3 }}>{r.closing.closed}</td>
                    <td data-testid="office-ontime" style={{ borderBottom: `0.5px solid ${t.border}`, color: t.text2 }}>{r.closing.onTime}</td>
                    <td data-testid="office-late" style={{ borderBottom: `0.5px solid ${t.border}`, color: r.closing.late ? t.warn : t.text3 }}>{r.closing.late}</td>
                    <td data-testid="office-waiting" style={{ borderBottom: `0.5px solid ${t.border}`, color: r.closing.waiting ? t.text : t.text3 }}>{r.closing.waiting}</td>
                    <td data-testid="office-reopened" style={{ borderBottom: `0.5px solid ${t.border}`, color: r.closing.reopened ? t.warn : t.text3, paddingRight: 8 }}>{r.closing.reopened}</td>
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
                  {/* The day's note, in their words, where the manager is already looking. */}
                  {(r.dayRec?.endNote || r.dayRec?.blockers) && (
                    <tr data-testid={`office-note-${r.u.uid}`}>
                      <td colSpan={13} style={{ padding: '0 8px 12px 0', borderBottom: `0.5px solid ${t.border}`,
                        fontSize: 13, color: t.text2, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                        {r.dayRec!.endNote}
                        {r.dayRec!.blockers && <div style={{ color: t.warn, marginTop: 4 }}>Blocked: {r.dayRec.blockers}</div>}
                      </td>
                    </tr>
                  )}
                  {/* What is stuck, by task: the Blocked status is where a blocker is recorded now. */}
                  {r.blockedTasks.map(x => (
                    <tr key={x.id} data-testid={`office-blocked-task-${r.u.uid}`}>
                      <td colSpan={13} style={{ padding: '0 8px 10px 0', borderBottom: `0.5px solid ${t.border}`,
                        fontSize: 13, color: t.warn, lineHeight: 1.5 }}>
                        Blocked: {x.title}
                      </td>
                    </tr>
                  ))}
                  {/* Over a stretch, the blockers written with a day (before they moved to tasks). */}
                  {period !== 'day' && r.blockedDays.map(d => (
                    <tr key={d.id} data-testid={`office-blocker-${r.u.uid}`}>
                      <td colSpan={13} style={{ padding: '0 8px 10px 0', borderBottom: `0.5px solid ${t.border}`,
                        fontSize: 13, color: t.warn, lineHeight: 1.5 }}>
                        {new Date(d.date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}: blocked — {d.blockers}
                      </td>
                    </tr>
                  ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
