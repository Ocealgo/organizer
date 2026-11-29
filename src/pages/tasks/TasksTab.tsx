import { useMemo, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isAdminRole, isSalesManager } from '../../auth/permissions'
import { useTeam, canSee } from '../../data/team'
import { useTasks, STATUS_LABEL, STATUS_ORDER, PRIORITY_LABEL } from '../../data/tasks'
import type { Task, TaskStatus } from '../../types'
import { PageHeader, EmptyState, GhostButton, ChipGroup, Field } from '../../components/ui'
import DateInput from '../../components/DateInput'
import { localDateStr } from '../../utils/date'
import TaskDetail from './TaskDetail'
import TaskForm from './TaskForm'

type Period = 'today' | 'week' | 'month' | 'custom'
type Scope = 'mine' | 'team'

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
 * Office work, by the day it shows up on. Today by default; Week, Month or a
 * custom range. Managers and admins also get their team's tasks.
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
  const leads = isAdminRole(appUser) || isSalesManager(appUser)

  const [period, setPeriod] = useState<Period>('today')
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(addDays(today, 6))
  const [scope, setScope] = useState<Scope>(focusUid ? 'team' : 'mine')
  const [status, setStatus] = useState<TaskStatus | 'all'>('all')
  const [view, setView] = useState<'list' | 'board'>('list')
  const [openId, setOpenId] = useState<string | undefined>(initialTaskId)
  const [adding, setAdding] = useState(false)

  const range = useMemo(() => {
    if (period === 'today') return { from: today, to: today }
    if (period === 'week') { const m = mondayOf(today); return { from: m, to: addDays(m, 6) } }
    if (period === 'month') {
      const d = new Date(today + 'T00:00:00')
      return { from: localDateStr(new Date(d.getFullYear(), d.getMonth(), 1)), to: localDateStr(new Date(d.getFullYear(), d.getMonth() + 1, 0)) }
    }
    return from <= to ? { from, to } : { from: to, to: from }
  }, [period, from, to, today])

  const { tasks, loaded } = useTasks(appUser, range.from, range.to)

  const inScope = useMemo(() => tasks.filter(x => {
    if (!appUser) return false
    if (scope === 'mine') return x.assigneeUid === appUser.uid
    // Team: other people's tasks this viewer may see (a manager, only their own team).
    if (x.assigneeUid === appUser.uid) return false
    if (focusUid && x.assigneeUid !== focusUid) return false
    return canSee(appUser, team.byUid.get(x.assigneeUid), x.assigneeUid)
  }), [tasks, scope, appUser, team, focusUid])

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
  const overdue = (x: Task) => x.status !== 'done' && x.date < today

  const Row = ({ x }: { x: Task }) => (
    <button className="oc-row" data-testid={`task-${x.id}`} onClick={() => setOpenId(x.id)}
      style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, width: '100%',
        textAlign: 'left', background: 'none', border: 'none', borderTop: `0.5px solid ${t.border}`,
        padding: '11px 0', cursor: 'pointer', minHeight: 44,
      }}>
      <span style={{ minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 14, color: x.status === 'done' ? t.text3 : t.text,
          textDecoration: x.status === 'done' ? 'line-through' : 'none' }}>{x.title}</span>
        <span style={{ display: 'block', fontSize: 12, color: overdue(x) ? t.warn : t.text3, marginTop: 2 }}>
          {[
            scope === 'team' ? x.assigneeName : '',
            x.priority !== 'medium' ? PRIORITY_LABEL[x.priority] : '',
            overdue(x) ? `overdue since ${dayLabel(x.date, today)}` : '',
            x.commentCount > 0 ? `${x.commentCount} comment${x.commentCount === 1 ? '' : 's'}` : '',
          ].filter(Boolean).join(' · ') || ' '}
        </span>
      </span>
      <span style={{ fontSize: 13, color: x.status === 'blocked' ? t.warn : t.text2, whiteSpace: 'nowrap' }}>
        {STATUS_LABEL[x.status]}
      </span>
    </button>
  )

  const byDay = shown.reduce<Record<string, Task[]>>((m, x) => { (m[x.date] ||= []).push(x); return m }, {})

  return (
    <div data-testid="tasks-tab" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow={focusName ? `Tasks · ${focusName}` : 'Tasks'}
        title={period === 'today' ? "Today's tasks" : period === 'week' ? 'This week' : period === 'month' ? 'This month' : 'Tasks'}
        subtitle={`${counts.all - (counts.done ?? 0)} open · ${counts.done ?? 0} done`}
        onBack={onBack}
        right={<GhostButton onClick={() => setAdding(a => !a)}>{adding ? 'Close' : 'New task'}</GhostButton>} />

      <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {adding && (
          <TaskForm team={team} defaultDate={period === 'today' ? today : range.from}
            defaultAssignee={focusUid}
            onCancel={() => setAdding(false)}
            onDone={() => setAdding(false)} />
        )}

        <div data-testid="task-period" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <ChipGroup value={period} onChange={setPeriod}
            options={[{ id: 'today', label: 'Today' }, { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'custom', label: 'Custom' }]} />
          {period === 'custom' && (
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
              <Field label="From"><DateInput type="date" value={from} onChange={setFrom} /></Field>
              <Field label="To"><DateInput type="date" value={to} onChange={setTo} /></Field>
            </div>
          )}
        </div>

        {leads && !focusUid && (
          <div data-testid="task-scope">
            <ChipGroup value={scope} onChange={setScope}
              options={[{ id: 'mine', label: 'Mine' }, { id: 'team', label: isAdminRole(appUser) ? 'Everyone' : 'My team' }]} />
          </div>
        )}

        <div data-testid="task-status" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <ChipGroup value={status} onChange={setStatus}
            options={[{ id: 'all' as const, label: `All ${counts.all}` },
              ...STATUS_ORDER.map(s => ({ id: s, label: `${STATUS_LABEL[s]} ${counts[s]}` }))]} />
          <ChipGroup value={view} onChange={setView}
            options={[{ id: 'list', label: 'List' }, { id: 'board', label: 'Board' }]} />
        </div>

        {!loaded ? null : shown.length === 0 ? (
          <EmptyState title={period === 'today' ? 'Nothing for today' : 'No tasks in this range'}
            body={scope === 'mine'
              ? 'Tasks from your approved monthly plan, and ones you or your manager add, show up here on their day.'
              : 'Nobody on your team has tasks in this range.'} />
        ) : view === 'list' ? (
          <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
            {Object.keys(byDay).sort().map(d => (
              <div key={d}>
                {period !== 'today' && (
                  <div style={{ fontSize: 12, color: t.text3, padding: '14px 0 4px' }}>{dayLabel(d, today)}</div>
                )}
                {byDay[d].map(x => <Row key={x.id} x={x} />)}
              </div>
            ))}
          </div>
        ) : (
          <div className="oc-scroll-x" data-testid="task-board"
            style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(200px, 1fr))', gap: 12 }}>
            {STATUS_ORDER.map(s => (
              <div key={s} style={{ background: t.tint, borderRadius: 6, padding: '10px 12px', minHeight: 120 }}>
                <div style={{ fontSize: 12, color: t.text3, marginBottom: 4 }}>{STATUS_LABEL[s]} · {counts[s]}</div>
                {inScope.filter(x => x.status === s).sort((a, b) => a.date.localeCompare(b.date)).map(x => <Row key={x.id} x={x} />)}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
