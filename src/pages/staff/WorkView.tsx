import { useEffect, useState, type ReactNode } from 'react'
import { collection, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import type { LeaveRecord, Task } from '../../types'

/** "Fri, 11 Dec". */
const shortDay = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
import { PageHeader, RowGroup, ListRow, Section, GhostButton } from '../../components/ui'
import LeaveHistory from '../sales/LeaveHistory'
import type { LeaveTab } from '../sales/LeaveHistory'
import { groupLeaves } from '../../attendance/leaveBalance'
import TasksTab from '../tasks/TasksTab'
import { useTaskLabels, labelsOf } from '../../data/taskLabels'
import { LabelChips } from '../../components/TaskLabels'
import { useTasks, useOpenTasks, moveTask, dueOf, overdueLabel, STATUS_LABEL, PRIORITY_LABEL } from '../../data/tasks'
import { useTeam } from '../../data/team'
import TaskForm from '../tasks/TaskForm'
import { minutesLabel, isFinished, isOverdue, checklistProgress, timeLabel } from '../../data/tasks'
import { useDonePrompt } from '../../hooks/useDonePrompt'
import OfficeDay from './OfficeDay'
import { useTaskGate } from '../../data/taskGate'
import { localDateStr, localMonthStr } from '../../utils/date'
import MyPlan from '../plans/MyPlan'
import { usePlan, PLAN_STATUS_LABEL } from '../../data/plans'
import { canViewAttendance, canViewPay } from '../../auth/permissions'
import TeamRegister, { TeamPay } from '../../attendance/TeamRegister'

/**
 * Home for everybody who works in the office rather than the field: in-house
 * staff, and the marketing roles, whose existing screen sits inside as one
 * row. Reps have SalesView; managers the dashboard.
 *
 * Today is only today: the start/end of the day, and today's tasks with a
 * tick to finish each. Other days, weeks and months are under All my tasks.
 */
export default function WorkView({ primary }: {
  /** The role's own screen, e.g. the content calendar for online marketing. */
  primary?: { title: string; desc: string; node: ReactNode }
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const [screen, setScreen] = useState<'home' | 'primary' | 'leave' | 'tasks' | 'plan' | 'register' | 'pay'>('home')
  const [taskId, setTaskId] = useState<string | undefined>()
  const [adding, setAdding] = useState(false)
  // Before Start the day the tasks are for reading only.
  const { locked } = useTaskGate(appUser)
  const { labels: allLabels } = useTaskLabels()
  const { doneModal, askDone } = useDonePrompt()
  const team = useTeam()
  const today = localDateStr()
  const { tasks: todays } = useTasks(appUser, today, today)
  const { tasks: open_ } = useOpenTasks(appUser)
  const { plan } = usePlan(appUser?.uid, localMonthStr())
  /** The tab a notification asked for. */
  const [leaveTab, setLeaveTab] = useState<LeaveTab | undefined>()
  const [leaves, setLeaves] = useState<LeaveRecord[]>([])

  useEffect(() => {
    if (!appUser) return
    return onSnapshot(
      query(collection(db, 'leave_records'), where('uid', '==', appUser.uid)),
      snap => setLeaves(snap.docs.map(d => ({ id: d.id, ...d.data() } as LeaveRecord))),
    )
  }, [appUser?.uid])

  // Same deep links the push notifications carry, e.g. /?go=leaves.
  useEffect(() => {
    const open = (p: URLSearchParams) => {
      const go = p.get('go')
      if (go === 'leaves') {
        setLeaveTab(p.get('tab') === 'attendance' ? 'attendance' : 'leave')
        setScreen('leave')
      }
      if (go === 'plan') setScreen('plan')
      // go=today (the end-of-day reminder) is the home screen itself.
      if (go === 'today') setScreen('home')
      if (go === 'tasks') {
        setTaskId(p.get('task') || undefined)
        setScreen('tasks')
      }
    }
    open(new URLSearchParams(window.location.search))

    // A notification tapped while the app is already open: the service worker
    // focuses this window and posts the link (sw.ts), since the URL does not
    // change. Without this the tap left the worker on whatever screen was up.
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type !== 'NAVIGATE' || typeof e.data.url !== 'string') return
      try {
        open(new URL(e.data.url, window.location.origin).searchParams)
      } catch { /* a malformed link is not worth breaking the screen over */ }
    }
    navigator.serviceWorker?.addEventListener('message', onMessage)
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage)
  }, [])

  if (!appUser) return null

  if (screen === 'leave') return <LeaveHistory leaveRecords={leaves} tab={leaveTab}
    onBack={() => { setLeaveTab(undefined); setScreen('home') }} />
  // The row is only drawn for someone allowed in, and the rules refuse the rest.
  if (screen === 'register' && canViewAttendance(appUser)) return <TeamRegister onBack={() => setScreen('home')} />
  if (screen === 'pay' && canViewPay(appUser)) return <TeamPay onBack={() => setScreen('home')} />
  if (screen === 'plan') return <MyPlan onBack={() => setScreen('home')} onOpenTasks={() => setScreen('tasks')} />
  // Keyed by the task: a second tapped notification, with the board already
  // open, must open its own task, and initialTaskId is only read on mount.
  if (screen === 'tasks') return <TasksTab key={taskId ?? 'board'} initialTaskId={taskId} onBack={() => { setTaskId(undefined); setScreen('home') }} />
  if (screen === 'primary' && primary) {
    return (
      <div>
        <div style={{ padding: '12px 20px 0' }}>
          <button className="oc-action" onClick={() => setScreen('home')}
            style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.text2, cursor: 'pointer', minHeight: 44 }}>
            ← Back
          </button>
        </div>
        {primary.node}
      </div>
    )
  }

  const pendingLeave = groupLeaves(leaves.filter(l => l.status === 'pending_approval')).length
  // Job title, not role: roles are an admin's concern (see accountTag).
  const who = [
    appUser.designation,
    appUser.managerName ? `Reports to ${appUser.managerName}` : 'No manager assigned yet',
  ].filter(Boolean).join(' · ')
  const mine = todays.filter(x => x.assigneeUid === appUser.uid)
    .sort((a, b) => Number(isFinished(a)) - Number(isFinished(b)) || a.createdAt - b.createdAt)
  const done = mine.filter(isFinished).length
  const open = mine.length - done
  const loggedMins = mine.reduce((n, x) => n + (x.logged ? x.minutes ?? 0 : 0), 0)
  /**
   * Unfinished work from before today. A task shows on its own day, so
   * without this one not done yesterday dropped off this screen at midnight
   * and was only findable by paging back through All my tasks. It stays here,
   * oldest first, until it is done.
   */
  const earlier = open_.filter(x => x.assigneeUid === appUser.uid && x.date < today)
    .sort((a, b) => dueOf(a).localeCompare(dueOf(b)) || a.date.localeCompare(b.date))

  /** One task with its tick box: today's, or one carried forward from an earlier day. */
  const taskRow = (x: Task, prefix: 'today' | 'earlier') => {
    const carried = prefix === 'earlier'
    const isDone = isFinished(x)
    const isClosed = x.status === 'closed'
    return (
      <div key={x.id} data-testid={`${prefix}-${x.id}`} style={{ display: 'flex', alignItems: 'center', gap: 10,
        borderTop: `0.5px solid ${t.border}`, minHeight: 48 }}>
        {/* The person a task is for ticks it Done, whoever set it.
            Once their manager has closed it, the mark stays put. */}
        {!isClosed ? (
          <button type="button" className="oc-action" aria-pressed={isDone}
            aria-label={isDone ? `Mark "${x.title}" not done` : `Mark "${x.title}" done`}
            disabled={locked} title={locked ? 'Start your day first' : undefined}
            onClick={async () => {
              // Ticking is one tap on a small circle, so it always asks first,
              // with the day it was done, and says so when checklist steps are still open.
              const left = (x.checklist ?? []).filter(i => !i.done).length
              if (isDone) { await moveTask(appUser, x, 'todo'); return }
              const subs = Math.max(0, (x.subTotal ?? 0) - (x.subDone ?? 0))
              const doneOn = await askDone(x, [
                left > 0 ? `${left} of ${x.checklist!.length} checklist steps are not ticked.` : '',
                subs > 0 ? `${subs} sub-task${subs === 1 ? ' is' : 's are'} still open.` : '',
              ].filter(Boolean).join('\n') || `“${x.title}” moves to Done, ready for your manager to close.`)
              if (doneOn) await moveTask(appUser, x, 'done', doneOn)
            }}
            style={{ width: 26, height: 26, flexShrink: 0, borderRadius: 12,
              cursor: locked ? 'not-allowed' : 'pointer', opacity: locked ? 0.45 : 1,
              border: `0.5px solid ${isDone ? t.text2 : t.border2}`, background: isDone ? t.text2 : 'transparent',
              color: t.bg, fontSize: 14, lineHeight: '24px', padding: 0 }}>
            {isDone ? '✓' : ''}
          </button>
        ) : (
          <span aria-label={`"${x.title}" is closed`} title={`Closed by ${x.closedByName ?? 'your manager'}`}
            style={{ width: 26, height: 26, flexShrink: 0, borderRadius: 12, display: 'inline-flex', alignItems: 'center',
              justifyContent: 'center', border: `0.5px dashed ${t.border2}`, color: t.text3, fontSize: 13,
              background: isDone ? t.tint : 'transparent' }}>
            {isDone ? '✓' : ''}
          </span>
        )}
        <button type="button" className="oc-row" onClick={() => { setTaskId(x.id); setScreen('tasks') }}
          style={{ flex: 1, minWidth: 0, textAlign: 'left', background: 'none', border: 'none', cursor: 'pointer', padding: '10px 0' }}>
          <span style={{ display: 'block', fontSize: 14, color: isDone ? t.text3 : t.text,
            textDecoration: isDone ? 'line-through' : 'none' }}>{x.title}</span>
          <span style={{ display: 'block', fontSize: 12, color: carried && isOverdue(x, today) ? t.warn : t.text3, marginTop: 2 }}>
            {[carried ? (isOverdue(x, today) ? overdueLabel(x, today) : `planned ${shortDay(x.date)}`) : '',
              x.logged ? `Logged${x.minutes ? ` · ${minutesLabel(x.minutes)}` : ''}` : '',
              checklistProgress(x) ? `☑ ${checklistProgress(x)}` : '',
              timeLabel(x),
              isClosed ? `Closed by ${x.closedByName ?? 'your manager'}` : '',
              x.targetDate && !isDone && !(carried && isOverdue(x, today)) ? `${isOverdue(x, today) ? 'overdue · ' : ''}target ${shortDay(x.targetDate)}` : '',
              x.reopenCount && !isDone ? `Reopened: ${x.lastReopenNote ?? ''}` : '',
              x.status !== 'todo' && !isDone ? STATUS_LABEL[x.status] : '',
              x.reporterUid !== appUser.uid ? `from ${x.reporterName}` : '',
              x.priority !== 'medium' ? PRIORITY_LABEL[x.priority] : '',
              x.subTotal ? `⊞ ${x.subDone ?? 0}/${x.subTotal} sub-tasks` : '',
              (x.openBlockers ?? 0) > 0 && !isDone ? `⛔ waiting on ${x.openBlockers}` : '',
              x.notes ? x.notes.slice(0, 80) : ''].filter(Boolean).join(' · ') || ' '}
          </span>
          {labelsOf(x, allLabels).length > 0 && (
            <span style={{ display: 'block', marginTop: 5 }}><LabelChips labels={labelsOf(x, allLabels)} /></span>
          )}
        </button>
      </div>
    )
  }

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      {doneModal}
      <PageHeader eyebrow="Your work" title={`Hello, ${appUser.name.split(' ')[0]}`} subtitle={who} />
      <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: 28 }}>
        <Section label="Today">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <OfficeDay tasksToday={{ done, total: mine.length }}
              onOpenTasks={() => { setTaskId(undefined); setScreen('tasks') }}
              todayLeave={leaves.find((l) => l.date === today
                && (l.status === 'active' || l.status === 'unmark_requested' || l.status === 'pending_approval')) ?? null} />

            {/* Said once, above both lists, since both wait for the day. */}
            {locked && (
              <div data-testid="task-gate" style={{ fontSize: 13, color: t.warn, marginTop: -4 }}>
                Start your day first. Until then your tasks can be read, not changed.
              </div>
            )}

            {earlier.length > 0 && (
              <div data-testid="earlier-tasks">
                <div style={{ fontSize: 14, fontWeight: 500, color: t.text, marginBottom: 6 }}>
                  Still open from earlier · {earlier.length}
                  <span style={{ fontWeight: 400, color: earlier.some(x => isOverdue(x, today)) ? t.warn : t.text3 }}>
                    {earlier.some(x => isOverdue(x, today)) ? ` · ${earlier.filter(x => isOverdue(x, today)).length} overdue` : ''}
                  </span>
                </div>
                <div className="oc-cardbox oc-tasklist" style={{ padding: "0 14px" }}>
                  {earlier.map(x => taskRow(x, 'earlier'))}
                </div>
              </div>
            )}

            <div data-testid="today-tasks">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 6 }}>
                <span style={{ fontSize: 14, fontWeight: 500, color: t.text }}>
                  Today's tasks · {mine.length}
                  <span style={{ fontWeight: 400, color: t.text3 }}>
                    {mine.length ? (open === 0 ? ' · all done' : ` · ${open} to do`) : ''}
                    {loggedMins ? ` · ${minutesLabel(loggedMins)} logged` : ''}
                  </span>
                </span>
                {/* Work that was never a task is logged when ending the day. */}
                <GhostButton disabled={locked} onClick={() => setAdding(a => !a)}>{adding ? 'Close' : 'Add a task'}</GhostButton>
              </div>
              {adding && !locked && (
                <div style={{ margin: '8px 0 14px' }}>
                  <TaskForm team={team} defaultDate={today} onCancel={() => setAdding(false)} onDone={() => setAdding(false)} />
                </div>
              )}
              {mine.length === 0 ? (
                <div style={{ fontSize: 13, color: t.text3, padding: '8px 0' }}>
                  Nothing planned for today. Add a task, or plan your month.
                </div>
              ) : (
                <div className="oc-cardbox oc-tasklist" style={{ padding: "0 14px" }}>
                  {mine.map(x => taskRow(x, 'today'))}
                </div>
              )}
            </div>
          </div>
        </Section>

        <Section label="Your work">
          <RowGroup>
            <ListRow title="All my tasks" desc="Any day, week or month, with the board"
              onClick={() => { setTaskId(undefined); setScreen('tasks') }} />
            <ListRow title="My plan"
              desc={plan
                ? `${new Date(plan.month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long' })} · ${PLAN_STATUS_LABEL[plan.status]}`
                : 'Plan this month: type it in or upload the Excel template'}
              warn={plan?.status === 'returned'}
              onClick={() => setScreen('plan')} />
            {primary && (
              <ListRow title={primary.title} desc={primary.desc} onClick={() => setScreen('primary')} />
            )}
            <ListRow title="Leave & attendance"
              desc={pendingLeave > 0
                ? `${pendingLeave} request${pendingLeave === 1 ? '' : 's'} waiting on ${appUser.managerName || 'a manager'}`
                : 'Apply for leave, see your month and your salary'}
              onClick={() => setScreen('leave')} />
            {/* One switch in Users opens both rows: the accountant, for the month's salaries. */}
            {canViewAttendance(appUser) && (
              <ListRow title="Attendance register"
                desc="Everyone's present days, leave and absences for the month"
                onClick={() => setScreen('register')} />
            )}
            {canViewPay(appUser) && (
              <ListRow title="Salaries"
                desc="Each person's salary, Loss of Pay and what the month comes to"
                onClick={() => setScreen('pay')} />
            )}
          </RowGroup>
        </Section>
      </div>
    </div>
  )
}
