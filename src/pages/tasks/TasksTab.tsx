import { useMemo, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useTeam, scopesFor, inScope as scopeTest, type Scope } from '../../data/team'
import { useTasks, STATUS_ORDER, PRIORITY_LABEL, isFinished, isOverdue, statusLabelFor, dueOf } from '../../data/tasks'
import { isOfficeStaff } from '../../auth/permissions'
import ScopePicker from '../../components/ScopePicker'
import { useBoardColumns, BoardColumnPicker } from '../../components/BoardColumns'
import ClosedView from './ClosedView'
import type { Task, TaskStatus } from '../../types'
import { PageHeader, EmptyState, GhostButton, ChipGroup, Field } from '../../components/ui'
import DateInput from '../../components/DateInput'
import DayPicker from '../../components/DayPicker'
import WeekPicker from '../../components/WeekPicker'
import { localDateStr, localMonthStr } from '../../utils/date'
import TaskDetail from './TaskDetail'
import TaskForm from './TaskForm'

type Period = 'day' | 'week' | 'month' | 'custom'

const addDays = (s: string, n: number) => {
  const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return localDateStr(d)
}
const mondayOf = (s: string) => {
  const d = new Date(s + 'T00:00:00'); const k = (d.getDay() + 6) % 7; d.setDate(d.getDate() - k); return localDateStr(d)
}
const dayLabel = (s: string, today: string) => {
  if (s === today) return 'Today'
  if (s === addDays(today, 1)) return 'Tomorrow'
  if (s === addDays(today, -1)) return 'Yesterday'
  return new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
}

/**
 * Office work over any stretch of time: a day, a week or a month you pick
 * (not only the current one), or a custom range. This week by default; today
 * alone is on the work screen. Managers get Mine and My team (direct
 * reports); admins also Everyone.
 *
 * List and Board go by the day a task is planned for; Closed goes by the day
 * it was closed. The board shows the columns this person ticked.
 *
 * `focusUid` narrows the team view to one person (opened from My team).
 */
export default function TasksTab({ onBack, initialTaskId, focusUid }: {
  onBack: () => void
  initialTaskId?: string
  focusUid?: string
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const team = useTeam()
  const today = localDateStr()
  const scopes = scopesFor(appUser)

  const [period, setPeriod] = useState<Period>('week')
  const [day, setDay] = useState(today)
  const [week, setWeek] = useState(mondayOf(today))
  const [month, setMonth] = useState(localMonthStr())
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(addDays(today, 6))
  const [scope, setScope] = useState<Scope>(focusUid ? (scopes.includes('everyone') ? 'everyone' : 'team') : 'mine')
  const [status, setStatus] = useState<TaskStatus | 'all'>('all')
  const [view, setView] = useState<'list' | 'board' | 'closed'>('list')
  const board = useBoardColumns(appUser?.uid)
  // Office staff see every column, and Closed reads Approved; the column
  // chooser and the closing wording are for the managers who close.
  const office = isOfficeStaff(appUser)
  const cols = office ? STATUS_ORDER : board.cols
  const label = (s: TaskStatus) => statusLabelFor(appUser, s)
  const [openId, setOpenId] = useState<string | undefined>(initialTaskId)
  const [adding, setAdding] = useState(false)

  const range = useMemo(() => {
    if (period === 'day') return { from: day, to: day }
    if (period === 'week') return { from: week, to: addDays(week, 6) }
    if (period === 'month') {
      const [y, m] = month.split('-').map(Number)
      return { from: `${month}-01`, to: localDateStr(new Date(y, m, 0)) }
    }
    return from <= to ? { from, to } : { from: to, to: from }
  }, [period, day, week, month, from, to])

  const { tasks, loaded } = useTasks(appUser, range.from, range.to)

  /** Whose work is in view: the scope, and one person when opened for them. */
  const wanted = useMemo(() => {
    const test = scopeTest(appUser, team, scope)
    return (uid: string) => (!focusUid || uid === focusUid) && test(uid)
  }, [appUser, team, scope, focusUid])
  const inScope = useMemo(() => tasks.filter(x => wanted(x.assigneeUid)), [tasks, wanted])

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: inScope.length }
    STATUS_ORDER.forEach(s => { c[s] = inScope.filter(x => x.status === s).length })
    return c
  }, [inScope])
  const shown = (status === 'all' ? inScope : inScope.filter(x => x.status === status))
    .slice().sort((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt)

  if (!appUser) return null
  if (openId) return <TaskDetail id={openId} team={team} onBack={() => setOpenId(undefined)} />

  const focusName = focusUid ? team.byUid.get(focusUid)?.name : undefined
  const overdue = (x: Task) => isOverdue(x, today)
  const periodLabel = period === 'day' ? dayLabel(day, today)
    : period === 'week' ? (week === mondayOf(today) ? 'This week' : `Week of ${dayLabel(week, today)}`)
    : period === 'month' ? new Date(month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
    : `${range.from} to ${range.to}`
  const finished = (counts.done ?? 0) + (counts.closed ?? 0)

  const Row = ({ x }: { x: Task }) => (
    <button className="oc-row" data-testid={`task-${x.id}`} onClick={() => setOpenId(x.id)}
      style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, width: '100%',
        textAlign: 'left', background: 'none', border: 'none', borderTop: `0.5px solid ${t.border}`,
        padding: '11px 0', cursor: 'pointer', minHeight: 44,
      }}>
      <span style={{ minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 14, color: isFinished(x) ? t.text3 : t.text,
          textDecoration: isFinished(x) ? 'line-through' : 'none' }}>{x.title}</span>
        <span style={{ display: 'block', fontSize: 12, color: overdue(x) ? t.warn : t.text3, marginTop: 2 }}>
          {[
            scope !== 'mine' ? x.assigneeName : '',
            x.priority !== 'medium' ? PRIORITY_LABEL[x.priority] : '',
            x.targetDate && !isFinished(x) && !overdue(x) ? `target ${dayLabel(x.targetDate, today)}` : '',
            overdue(x) ? `overdue since ${dayLabel(dueOf(x), today)}` : '',
            x.commentCount > 0 ? `${x.commentCount} comment${x.commentCount === 1 ? '' : 's'}` : '',
            x.reopenCount ? `reopened ${x.reopenCount}×` : '',
          ].filter(Boolean).join(' · ') || ' '}
        </span>
      </span>
      <span style={{ fontSize: 13, color: x.status === 'blocked' ? t.warn : t.text2, whiteSpace: 'nowrap' }}>
        {label(x.status)}
      </span>
    </button>
  )

  const byDay = shown.reduce<Record<string, Task[]>>((m, x) => { (m[x.date] ||= []).push(x); return m }, {})

  return (
    <div data-testid="tasks-tab" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow={focusName ? `Tasks · ${focusName}` : 'Tasks'}
        title={period === 'custom' ? 'Tasks' : periodLabel}
        subtitle={view === 'closed' ? (office ? 'Your finished and approved work' : 'Closed work, by the day it was closed')
          : `${counts.all - finished} open · ${counts.done ?? 0} done · ${counts.closed ?? 0} ${office ? 'approved' : 'closed'}`}
        onBack={onBack}
        right={<GhostButton onClick={() => setAdding(a => !a)}>{adding ? 'Close' : 'New task'}</GhostButton>} />

      <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {adding && (
          <TaskForm team={team} defaultDate={period === 'day' ? day : range.from <= today && today <= range.to ? today : range.from}
            defaultAssignee={focusUid}
            onCancel={() => setAdding(false)}
            onDone={() => setAdding(false)} />
        )}

        <div data-testid="task-period" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <ChipGroup value={period} onChange={setPeriod}
            options={[{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'custom', label: 'Custom' }]} />
          {period === 'day' && (
            <div data-testid="pick-day" style={{ maxWidth: 360 }}><DayPicker value={day} onChange={setDay} ariaLabel="Day" /></div>
          )}
          {period === 'week' && (
            <div data-testid="pick-week" style={{ maxWidth: 420 }}><WeekPicker value={week} onChange={setWeek} ariaLabel="Week" /></div>
          )}
          {period === 'month' && (
            <div data-testid="pick-month" style={{ maxWidth: 220 }}><DateInput type="month" value={month} onChange={setMonth} ariaLabel="Month" /></div>
          )}
          {period === 'custom' && (
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
              <Field label="From"><DateInput type="date" value={from} onChange={setFrom} ariaLabel="From" /></Field>
              <Field label="To"><DateInput type="date" value={to} onChange={setTo} ariaLabel="To" /></Field>
            </div>
          )}
        </div>

        {!focusUid && <ScopePicker scopes={scopes} value={scope} onChange={setScope} testId="task-scope" />}

        <div data-testid="task-status" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          {view === 'list' ? (
            <ChipGroup value={status} onChange={setStatus}
              options={[{ id: 'all' as const, label: `All ${counts.all}` },
                ...STATUS_ORDER.map(s => ({ id: s, label: `${label(s)} ${counts[s]}` }))]} />
          ) : view === 'board' && !office ? <BoardColumnPicker cols={board.cols} toggle={board.toggle} /> : <span />}
          <ChipGroup value={view} onChange={setView}
            options={[{ id: 'list', label: 'List' }, { id: 'board', label: 'Board' }, { id: 'closed', label: office ? 'Overview' : 'Closed' }]} />
        </div>

        {view === 'closed' ? (
          <ClosedView range={range} periodLabel={periodLabel} inScope={wanted} onOpen={setOpenId} approvedWords={office} />
        ) : !loaded ? null : (view === 'list' ? shown : inScope).length === 0 ? (
          <EmptyState title={period === 'day' ? 'Nothing on this day' : 'No tasks in this range'}
            body={scope === 'mine'
              ? 'Tasks you or your manager add, and any from an approved monthly plan, show up here on their day.'
              : scope === 'team' ? 'Nobody who reports to you has tasks in this range.' : 'Nobody has tasks in this range.'} />
        ) : view === 'list' ? (
          <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
            {Object.keys(byDay).sort().map(d => (
              <div key={d}>
                {period !== 'day' && (
                  <div style={{ fontSize: 12, color: t.text3, padding: '14px 0 4px' }}>{dayLabel(d, today)}</div>
                )}
                {byDay[d].map(x => <Row key={x.id} x={x} />)}
              </div>
            ))}
          </div>
        ) : (
          <div className="oc-scroll-x" data-testid="task-board"
            style={{ display: 'grid', gridTemplateColumns: `repeat(${cols.length}, minmax(200px, 1fr))`, gap: 12 }}>
            {cols.map(s => (
              <div key={s} data-testid={`task-col-${s}`} style={{ background: t.tint, borderRadius: 6, padding: '10px 12px', minHeight: 120 }}>
                <div style={{ fontSize: 12, color: t.text3, marginBottom: 4 }}>{label(s)} · {counts[s]}</div>
                {inScope.filter(x => x.status === s).sort((a, b) => a.date.localeCompare(b.date)).map(x => <Row key={x.id} x={x} />)}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
