import { useTaskGate } from '../../data/taskGate'
import { useMemo, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useTeam, scopesFor, inScope as scopeTest, type Scope } from '../../data/team'
import { useTasks, useOpenTasks, useRecentlyFinished, RECENT_DAYS, STATUS_ORDER, PRIORITY_LABEL, isFinished, isOverdue, statusLabelFor, dueOf, overdueLabel, mayClose, moveTask, closeTask, checklistProgress, timeLabel, overEstimate, taskCode, matchesSearch, kindLabel, useRequests, REQUEST_LABEL } from '../../data/tasks'
import { useActiveSeries, stopSeries, repeatLabel } from '../../data/taskSeries'
import { useConfirm } from '../../hooks/useConfirm'
import { useDonePrompt } from '../../hooks/useDonePrompt'
import TaskBoard from './TaskBoard'
import { isOfficeStaff, isFieldStaff, isAdminRole } from '../../auth/permissions'
import CustomSelect from '../../components/CustomSelect'
import TaskCalendar from './TaskCalendar'
import ScopePicker from '../../components/ScopePicker'
import { useBoardColumns, BoardColumnPicker } from '../../components/BoardColumns'
import ClosedView from './ClosedView'
import type { Task, TaskStatus, TaskCallBack } from '../../types'
import { useTaskLabels, labelsOf } from '../../data/taskLabels'
import { LabelChips } from '../../components/TaskLabels'
import { PageHeader, EmptyState, GhostButton, ChipGroup, Field, Note, Eyebrow, inputStyle } from '../../components/ui'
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
 * Office work. Board (the default) and List show what is on people's plates
 * now: every unfinished task, whatever day it was planned for, and what was
 * finished in the last fortnight. There is no period to pick for them: a
 * range only ever showed what fell inside it, so last week's unfinished work
 * vanished from "this week". Dates are the Calendar's (what is due when) and
 * the Closed view's (what got done over a period), which keeps the picker.
 *
 * Managers get Mine and My team (direct reports); admins also Everyone.
 * Person narrows any view to one member of the team in view.
 *
 * `focusUid` opens it on one person (from My team).
 */
export default function TasksTab({ onBack, initialTaskId, focusUid, startAdding, backToCaller, onLogCall }: {
  onBack: () => void
  /** Log the call a call-back task asks for. Only where calls can be logged (Your day). */
  onLogCall?: (c: TaskCallBack) => void
  /** Open with the new-task form already out (Your day → Add my task). */
  startAdding?: boolean
  /** Back from the task given in initialTaskId leaves Tasks altogether. */
  backToCaller?: boolean
  initialTaskId?: string
  focusUid?: string
}) {
  const { appUser } = useAuth()
  const { locked, text: gateText } = useTaskGate(appUser)
  const { t } = useTheme()
  const team = useTeam()
  const today = localDateStr()
  /**
   * Mine for everyone; My team for whoever has office people under them; and
   * Everyone for admins only. A manager sees their own work and their own
   * team's, never the rest of the company's (the rules hold them to that too:
   * a task is readable only by its viewers). A manager with no office team
   * gets Mine alone rather than an empty My team.
   */
  const hasOfficeTeam = team.reporteesOf(appUser?.uid).some(u => !isFieldStaff(u))
  const scopes = scopesFor(appUser).filter(s => s !== 'team' || hasOfficeTeam || isAdminRole(appUser))

  const [period, setPeriod] = useState<Period>('week')
  const [day, setDay] = useState(today)
  const [week, setWeek] = useState(mondayOf(today))
  const [month, setMonth] = useState(localMonthStr())
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(addDays(today, 6))
  const [scope, setScope] = useState<Scope>(focusUid ? (scopes.includes('everyone') ? 'everyone' : 'team') : 'mine')
  const [status, setStatus] = useState<TaskStatus | 'all' | 'overdue'>('all')
  const [view, setView] = useState<'list' | 'board' | 'calendar' | 'closed'>('board')
  const [person, setPerson] = useState<string>(focusUid ?? 'all')
  const [calMonth, setCalMonth] = useState(localMonthStr())
  const [search, setSearch] = useState('')
  const { labels: allLabels } = useTaskLabels()
  /** The label to narrow to, or 'all'. */
  const [labelF, setLabelF] = useState('all')
  const shownLabel = labelF === 'all' || allLabels.some(l => l.id === labelF) ? labelF : 'all'
  /** The search box and the label filter together. */
  const matches = (x: Task) => matchesSearch(x, search) && (shownLabel === 'all' || !!x.labels?.includes(shownLabel))
  /**
   * Closed work is finished and signed off: it stays out of List, Board and
   * Calendar until asked for, so what is left to do is what you see. The
   * Closed view (Overview) is about closed work and ignores this.
   */
  const [showClosed, setShowClosed] = useState(false)
  const [moveError, setMoveError] = useState('')
  const board = useBoardColumns(appUser?.uid)
  // Office staff see every column; the column chooser is for the managers
  // who close.
  const office = isOfficeStaff(appUser)
  const cols = (office ? STATUS_ORDER : board.cols).filter(s => showClosed || s !== 'closed')
  const label = (s: TaskStatus) => statusLabelFor(appUser, s)
  const [openId, setOpenId] = useState<string | undefined>(initialTaskId)
  const [adding, setAdding] = useState(!!startAdding)

  const range = useMemo(() => {
    if (period === 'day') return { from: day, to: day }
    if (period === 'week') return { from: week, to: addDays(week, 6) }
    if (period === 'month') {
      const [y, m] = month.split('-').map(Number)
      return { from: `${month}-01`, to: localDateStr(new Date(y, m, 0)) }
    }
    return from <= to ? { from, to } : { from: to, to: from }
  }, [period, day, week, month, from, to])

  /**
   * The calendar shows a month by due day, and a task can be due after its own
   * day; a month's worth either side catches all but the longest stretches.
   * Anything still open is covered whatever its day, by the open-task query.
   */
  const calRange = useMemo(() => {
    const [y, m] = calMonth.split('-').map(Number)
    return { from: localDateStr(new Date(y, m - 1, 1 - 31)), to: localDateStr(new Date(y, m, 0)) }
  }, [calMonth])
  // The calendar reads tasks by day; Board and List read what is open, plus
  // what was finished lately.
  const { tasks: calDayTasks } = useTasks(appUser, calRange.from, calRange.to)
  const { tasks: openAll, loaded: openLoaded } = useOpenTasks(appUser)
  // The search box narrows every view by name or code; the Person filter's
  // counts still read everything open.
  const openTasks = useMemo(() => openAll.filter(x => matches(x)), [openAll, search, shownLabel])
  const { tasks: recent, loaded: recentLoaded } = useRecentlyFinished(appUser, addDays(today, -RECENT_DAYS))
  const loaded = openLoaded && recentLoaded
  const tasks = useMemo(() => [...new Map([...openTasks, ...recent.filter(x => matches(x))]
    .map(x => [x.id, x] as const)).values()], [openTasks, recent, search, shownLabel])
  const series = useActiveSeries(appUser)
  const [showSeries, setShowSeries] = useState(false)
  // Requests: an admin's are the ones waiting on them; a manager's, all they asked.
  const requests = useRequests(appUser)
  // Open tasks others brought this person onto with a mention.
  const sharedWithMe = useMemo(() => appUser ? openAll.filter(x => x.addedUids?.includes(appUser.uid) && x.assigneeUid !== appUser.uid) : [],
    [openAll, appUser])
  const [showShared, setShowShared] = useState(false)
  const [showAsked, setShowAsked] = useState(false)
  const { modal, showConfirm } = useConfirm()
  const { doneModal, askDone } = useDonePrompt()

  /** The people the scope covers who can have tasks, for the Person filter. */
  const scopeOk = useMemo(() => scopeTest(appUser, team, scope), [appUser, team, scope])
  const people = useMemo(() => team.approved
    .filter(u => scopeOk(u.uid) && !isFieldStaff(u))
    .sort((a, b) => a.name.localeCompare(b.name)), [team, scopeOk])
  // A person picked under one scope who is not in the next falls back to All.
  const who = person !== 'all' && people.some(u => u.uid === person) ? person : 'all'

  /** Whose work is in view: the scope, and the one person picked, if any. */
  const wanted = useMemo(() =>
    (uid: string) => scopeOk(uid) && (who === 'all' || uid === who), [scopeOk, who])
  const overdueList = useMemo(() => openTasks
    .filter(x => wanted(x.assigneeUid) && isOverdue(x, today))
    .sort((a, b) => dueOf(a).localeCompare(dueOf(b)) || a.createdAt - b.createdAt), [openTasks, wanted, today])
  /** Open and overdue per person, for the Person filter's labels. */
  const perPerson = useMemo(() => {
    const m = new Map<string, { open: number; late: number }>()
    for (const x of openAll) {
      const c = m.get(x.assigneeUid) ?? { open: 0, late: 0 }
      c.open++; if (isOverdue(x, today)) c.late++
      m.set(x.assigneeUid, c)
    }
    return m
  }, [openAll, today])
  const inScopeAll = useMemo(() => tasks.filter(x => wanted(x.assigneeUid)), [tasks, wanted])
  const inScope = useMemo(() => showClosed ? inScopeAll : inScopeAll.filter(x => x.status !== 'closed'),
    [inScopeAll, showClosed])
  // A Closed chip picked, then the box unticked: back to All.
  const statusShown = status === 'closed' && !showClosed ? 'all' : status

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: inScope.length }
    STATUS_ORDER.forEach(s => { c[s] = inScopeAll.filter(x => x.status === s).length })
    return c
  }, [inScope, inScopeAll])
  const shown = statusShown === 'overdue' ? overdueList
    : (statusShown === 'all' ? inScope : inScope.filter(x => x.status === statusShown))
      .slice().sort((a, b) => dueOf(a).localeCompare(dueOf(b)) || a.createdAt - b.createdAt)

  if (!appUser) return null
  // A task opened from a list elsewhere (My activity) goes back there, not to
  // a board the person never saw.
  if (openId) return <TaskDetail key={openId} id={openId} team={team} onOpenTask={setOpenId} onLogCall={onLogCall}
    onBack={() => { if (backToCaller && openId === initialTaskId) onBack(); else setOpenId(undefined) }} />

  const focusName = who !== 'all' ? team.byUid.get(who)?.name : undefined
  const calMonthStart = `${calMonth}-01`
  /** The calendar's tasks: the month's, plus anything open from before it, once each. */
  const calTasks = view !== 'calendar' ? [] : [...new Map(
    [...calDayTasks, ...openTasks].filter(x => wanted(x.assigneeUid) && matches(x) && (showClosed || x.status !== 'closed')).map(x => [x.id, x] as const)).values()]
  const overdue = (x: Task) => isOverdue(x, today)
  const periodLabel = period === 'day' ? dayLabel(day, today)
    : period === 'week' ? (week === mondayOf(today) ? 'This week' : `Week of ${dayLabel(week, today)}`)
    : period === 'month' ? new Date(month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
    : `${range.from} to ${range.to}`

  /** One task. On the board the column already says its status, so the row does not. */
  const Row = ({ x, status = true, boxed = false }: { x: Task; status?: boolean; boxed?: boolean }) => (
    <button className="oc-row" data-testid={`task-${x.id}`} onClick={() => setOpenId(x.id)}
      style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, width: '100%',
        textAlign: 'left', background: 'none', border: 'none', borderTop: boxed ? 'none' : `0.5px solid ${t.border}`,
        padding: boxed ? '10px 12px' : '11px 0', cursor: boxed ? 'inherit' : 'pointer', minHeight: 44,
      }}>
      <span style={{ minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 14, color: isFinished(x) ? t.text3 : t.text,
          textDecoration: isFinished(x) ? 'line-through' : 'none' }}>{x.title}</span>
        <span style={{ display: 'block', fontSize: 12, color: overdue(x) || (!isFinished(x) && (overEstimate(x) || (x.openBlockers ?? 0) > 0)) ? t.warn : t.text3, marginTop: 2 }}>
          {[
            `#${taskCode(x.id)}`,
            kindLabel(x),
            x.followUpOf ? 'follow-up' : '',
            x.parentId ? 'sub-task' : '',
            x.subTotal ? `⊞ ${x.subDone ?? 0}/${x.subTotal} sub-tasks` : '',
            (x.openBlockers ?? 0) > 0 && !isFinished(x) ? `⛔ waiting on ${x.openBlockers}` : '',
            x.callBack ? `call back · from ${x.callBack.fromUid === appUser.uid ? 'your call' : `${x.callBack.fromName.split(' ')[0]}’s call`}` : '',
            scope !== 'mine' ? x.assigneeName : '',
            x.priority !== 'medium' ? PRIORITY_LABEL[x.priority] : '',
            x.targetDate && !isFinished(x) && !overdue(x) ? `target ${dayLabel(x.targetDate, today)}` : '',
            overdue(x) ? `${overdueLabel(x, today)}, due ${dayLabel(dueOf(x), today)}` : '',
            checklistProgress(x) ? `☑ ${checklistProgress(x)}` : '',
            timeLabel(x),
            x.seriesId ? 'repeats' : '',
            x.commentCount > 0 ? `${x.commentCount} comment${x.commentCount === 1 ? '' : 's'}` : '',
            x.reopenCount ? `reopened ${x.reopenCount}×` : '',
          ].filter(Boolean).join(' · ') || ' '}
        </span>
        {labelsOf(x, allLabels).length > 0 && (
          <span style={{ display: 'block', marginTop: 5 }}><LabelChips labels={labelsOf(x, allLabels)} /></span>
        )}
      </span>
      {status && (
        <span style={{ fontSize: 13, color: x.status === 'blocked' ? t.warn : t.text2, whiteSpace: 'nowrap' }}>
          {label(x.status)}
        </span>
      )}
    </button>
  )

  /**
   * Why a card may not be dropped on a column, or null if it may. Mirrors the
   * rules: the person a task is for moves it between the working columns;
   * only their manager (or an admin) closes Done work; and reopening needs a
   * note, so it is done from the task itself.
   */
  const whyNot = (x: Task, s: TaskStatus): string | null => {
    if (s === x.status) return null
    if (locked) return 'start your day first'
    if (x.status === 'closed') return 'reopen it from the task, with a note'
    const closer = mayClose(appUser, team.byUid.get(x.assigneeUid), x.assigneeUid)
    if (s === 'closed') {
      if (!closer) return x.assigneeUid === appUser.uid ? 'your manager closes your work' : 'only their manager closes it'
      return x.status === 'done' ? null : 'only Done work can be closed'
    }
    if (x.assigneeUid !== appUser.uid) {
      return closer && x.status === 'done' ? 'reopen it from the task, with a note'
        : `only ${x.assigneeName.split(' ')[0]} moves their own work`
    }
    return null
  }

  /**
   * The list's groups: overdue first, then unfinished work by the day it is
   * due, then what was finished lately.
   */
  const groups: { key: string; label: string; warn?: boolean; tasks: Task[] }[] = (() => {
    const late = shown.filter(x => overdue(x))
    const open = shown.filter(x => !isFinished(x) && !overdue(x))
    const fin = shown.filter(x => isFinished(x))
      .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))
    const byDue = open.reduce<Record<string, Task[]>>((m, x) => { (m[dueOf(x)] ||= []).push(x); return m }, {})
    return [
      ...(late.length ? [{ key: 'overdue', label: `Overdue · ${late.length}`, warn: true, tasks: late }] : []),
      ...Object.keys(byDue).sort().map(d => ({ key: d, label: `Due ${dayLabel(d, today)}`, tasks: byDue[d] })),
      ...(fin.length ? [{ key: 'finished', label: `Finished in the last ${RECENT_DAYS} days · ${fin.length}`, tasks: fin }] : []),
    ]
  })()

  /** Dropping on Done asks first, with the day it was done, as the task screen does. */
  const drop = async (x: Task, s: TaskStatus) => {
    setMoveError('')
    const left = (x.checklist ?? []).filter(i => !i.done).length
    const subs = Math.max(0, (x.subTotal ?? 0) - (x.subDone ?? 0))
    let doneOn: string | null = null
    if (s === 'done') {
      doneOn = await askDone(x, [
        left > 0 ? `${left} of ${x.checklist!.length} checklist steps are not ticked.` : '',
        subs > 0 ? `${subs} sub-task${subs === 1 ? ' is' : 's are'} still open.` : '',
      ].filter(Boolean).join('\n') || undefined)
      if (!doneOn) return
    }
    try { await (s === 'closed' ? closeTask(appUser, x) : moveTask(appUser, x, s, doneOn ?? undefined)) }
    catch (e: any) { setMoveError(e?.message || 'Could not move it. Try again.') }
  }
  const mySeries = series.filter(x => wanted(x.assigneeUid))

  return (
    <div data-testid="tasks-tab" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow={focusName ? `Tasks · ${focusName}` : 'Tasks'}
        title={view === 'calendar'
          ? new Date(calMonthStart + 'T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
          : view === 'closed' ? (period === 'custom' ? 'Closed work' : periodLabel)
          : status === 'overdue' && view === 'list' ? 'Overdue' : 'Open work'}
        subtitle={view === 'closed' ? (office ? 'Your finished and closed work' : 'Closed work, by the day it was closed')
          : view === 'calendar' ? 'Each task on the day it is due'
          : status === 'overdue' && view === 'list' ? 'Unfinished and past its due day, from any date'
          : `${inScope.filter(x => !isFinished(x)).length} open, whatever day it was planned for · ${counts.done ?? 0} done and ${counts.closed ?? 0} closed in the last ${RECENT_DAYS} days`}
        onBack={onBack}
        right={<GhostButton disabled={locked} onClick={() => setAdding(a => !a)}>{adding ? 'Close' : 'New task'}</GhostButton>} />

      <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {locked && <Note tone="warn"><span data-testid="task-gate">{gateText}</span></Note>}
        {adding && !locked && (
          <TaskForm team={team} defaultDate={today}
            defaultAssignee={who !== 'all' ? who : undefined}
            onCancel={() => setAdding(false)}
            onDone={() => setAdding(false)} />
        )}

        {/* While a task is being made, only the form: the board comes back on Add or Close. */}
        {!(adding && !locked) && (<>

        {/* A period only means something for the Closed view: what got done when. */}
        {view === 'closed' && (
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
        )}

        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <ScopePicker scopes={scopes} value={scope} onChange={setScope} testId="task-scope" />
          {scope !== 'mine' && people.length > 0 && (
            <div data-testid="task-person" style={{ minWidth: 220, flex: '0 1 300px' }}>
              <CustomSelect value={who} onChange={setPerson}
                options={[{ value: 'all', label: scope === 'team' ? 'Everyone on my team' : 'Everyone' },
                  ...people.map(u => {
                    const c = perPerson.get(u.uid)
                    return {
                      value: u.uid, label: u.name,
                      sub: c ? `${c.open} open${c.late ? ` · ${c.late} overdue` : ''}` : 'nothing open',
                    }
                  })]} />
            </div>
          )}
        </div>

        {/* Requests waiting on this admin: not on the board until accepted. */}
        {view !== 'closed' && appUser && isAdminRole(appUser) && requests.length > 0 && (
          <div data-testid="task-requests" style={{ border: `1px solid ${t.border2}`, borderRadius: 10, padding: '12px 16px' }}>
            <Eyebrow>{`Requests for you · ${requests.length}`}</Eyebrow>
            {requests.map(x => (
              <button key={x.id} type="button" className="oc-row" onClick={() => setOpenId(x.id)}
                style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none',
                  borderTop: `0.5px solid ${t.border}`, padding: '10px 0', cursor: 'pointer', marginTop: 8 }}>
                <span style={{ display: 'block', fontSize: 14, color: t.text }}>{x.title}</span>
                <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                  {[`from ${x.reporterName}`, x.neededBy ? `hoped for by ${dayLabel(x.neededBy, today)}` : '', 'accept or decline'].filter(Boolean).join(' · ')}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Tasks someone brought this person onto by mentioning them: not
            theirs to do, so not on their board, but theirs to follow. */}
        {view !== 'closed' && sharedWithMe.length > 0 && (
          <div data-testid="task-shared">
            <button type="button" className="oc-action" onClick={() => setShowShared(v => !v)} aria-expanded={showShared}
              style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.text2, cursor: 'pointer', minHeight: 44 }}>
              {showShared ? '▾' : '▸'} Shared with you · {sharedWithMe.length}
            </button>
            {showShared && sharedWithMe.map(x => (
              <button key={x.id} type="button" className="oc-row" onClick={() => setOpenId(x.id)}
                style={{ display: 'flex', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left', background: 'none',
                  border: 'none', borderTop: `0.5px solid ${t.border}`, padding: '9px 0', cursor: 'pointer' }}>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 14, color: t.text }}>{x.title}</span>
                  <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                    {`#${taskCode(x.id)} · for ${x.assigneeName} · set by ${x.reporterName}`}
                  </span>
                </span>
                <span style={{ fontSize: 13, whiteSpace: 'nowrap', color: t.text2 }}>{label(x.status)}</span>
              </button>
            ))}
          </div>
        )}

        {/* What this manager asked of admins, in every state. */}
        {view !== 'closed' && appUser?.role === 'sales_manager' && requests.length > 0 && (
          <div data-testid="task-asked">
            <button type="button" className="oc-action" onClick={() => setShowAsked(v => !v)} aria-expanded={showAsked}
              style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.text2, cursor: 'pointer', minHeight: 44 }}>
              {showAsked ? '▾' : '▸'} Asked of admins · {requests.filter(x => x.request === 'pending').length} waiting
            </button>
            {showAsked && requests.map(x => (
              <button key={x.id} type="button" className="oc-row" onClick={() => setOpenId(x.id)}
                style={{ display: 'flex', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left', background: 'none',
                  border: 'none', borderTop: `0.5px solid ${t.border}`, padding: '9px 0', cursor: 'pointer' }}>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 14, color: t.text }}>{x.title}</span>
                  <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                    {[`to ${x.assigneeName}`, x.request === 'accepted' ? label(x.status) : '',
                      x.request === 'declined' && x.requestNote ? `“${x.requestNote}”` : ''].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <span style={{ fontSize: 13, whiteSpace: 'nowrap', color: x.request === 'declined' ? t.warn : t.text2 }}>
                  {REQUEST_LABEL[x.request!]}
                </span>
              </button>
            ))}
          </div>
        )}

        {view !== 'closed' && (
          <input data-testid="task-search" type="search" value={search} onChange={e => setSearch(e.target.value)}
            aria-label="Search tasks" placeholder="Search by name or #code"
            style={{ ...inputStyle(t), maxWidth: 360 }} />
        )}

        {view !== 'closed' && allLabels.length > 0 && (
          <div data-testid="label-filter">
            <ChipGroup value={shownLabel} onChange={setLabelF}
              options={[{ id: 'all', label: 'All labels' }, ...allLabels.map(l => ({ id: l.id, label: l.name }))]} />
          </div>
        )}

        <div data-testid="task-status" style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          {view === 'list' ? (
            <ChipGroup value={statusShown} onChange={setStatus}
              options={[{ id: 'all' as const, label: `All ${counts.all}` },
                { id: 'overdue' as const, label: `Overdue ${overdueList.length}` },
                ...STATUS_ORDER.filter(s => showClosed || s !== 'closed')
                  .map(s => ({ id: s, label: `${label(s)} ${counts[s]}` }))]} />
          ) : view === 'board' && !office ? <BoardColumnPicker cols={board.cols} toggle={board.toggle} /> : <span />}
          <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
          {view !== 'closed' && (
            <label data-testid="show-closed" style={{ display: 'inline-flex', alignItems: 'center', gap: 8,
              fontSize: 13, color: t.text2, cursor: 'pointer', minHeight: 44 }}>
              <input type="checkbox" checked={showClosed} onChange={e => setShowClosed(e.target.checked)}
                style={{ width: 16, height: 16, accentColor: t.text2, cursor: 'pointer' }} />
              Show closed{counts.closed ? ` · ${counts.closed}` : ''}
            </label>
          )}
          <ChipGroup value={view} onChange={setView}
            options={[{ id: 'list', label: 'List' }, { id: 'board', label: 'Board' }, { id: 'calendar', label: 'Calendar' },
              { id: 'closed', label: office ? 'Overview' : 'Closed' }]} />
          </div>
        </div>

        {view === 'closed' ? (
          <ClosedView range={range} periodLabel={periodLabel} inScope={wanted} onOpen={setOpenId} approvedWords={office} />
        ) : view === 'calendar' ? (
          <TaskCalendar tasks={calTasks} month={calMonth} onMonth={setCalMonth} today={today} onOpen={setOpenId}
            showNames={scope !== 'mine' && who === 'all'}
            earlierOverdue={overdueList.filter(x => dueOf(x) < calMonthStart).length}
            onShowOverdue={() => { setView('list'); setStatus('overdue') }} />
        ) : !loaded ? null : view === 'list' && status === 'overdue' && shown.length === 0 ? (
          <EmptyState title="Nothing overdue" body={who !== 'all' ? `${focusName ?? 'They'} has nothing past its due day.` : 'Every unfinished task is still within its time.'} />
        ) : view === 'list' && status === 'overdue' ? (
          <div data-testid="task-overdue" style={{ borderBottom: `0.5px solid ${t.border}` }}>
            {shown.map(x => <Row key={x.id} x={x} />)}
          </div>
        ) : (view === 'list' ? shown : inScope).length === 0 ? (
          <EmptyState title="Nothing open"
            body={scope === 'mine'
              ? 'Tasks you or your manager add, and any from an approved monthly plan, show up here until they are done.'
              : scope === 'team' ? 'Nobody who reports to you has open work.' : 'Nobody has open work.'} />
        ) : view === 'list' ? (
          <div data-testid="task-list" style={{ borderBottom: `0.5px solid ${t.border}` }}>
            {groups.map(g => (
              <div key={g.key} data-testid={`task-group-${g.key}`}>
                <div style={{ fontSize: 12, color: g.warn ? t.warn : t.text3, padding: '14px 0 4px' }}>{g.label}</div>
                {g.tasks.map(x => <Row key={x.id} x={x} />)}
              </div>
            ))}
          </div>
        ) : (
          <>
            <TaskBoard cols={cols} tasks={inScope} label={label} count={s => counts[s] ?? 0}
              card={x => <Row x={x} status={false} boxed />} whyNot={whyNot} onDrop={drop} />
            {moveError && <div role="alert" style={{ fontSize: 13, color: t.warn }}>{moveError}</div>}
          </>
        )}

        {/* Repeating tasks: the patterns behind tasks that come round. */}
        {view !== 'closed' && mySeries.length > 0 && (
          <div data-testid="task-series-list">
            <button type="button" className="oc-action" onClick={() => setShowSeries(v => !v)} aria-expanded={showSeries}
              style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.text2, cursor: 'pointer', minHeight: 44 }}>
              {showSeries ? '▾' : '▸'} Repeating · {mySeries.length}
            </button>
            {showSeries && mySeries.map(x => (
              <div key={x.id} style={{ display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'space-between',
                borderTop: `0.5px solid ${t.border}`, padding: '9px 0' }}>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 14, color: t.text }}>{x.title}</span>
                  <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                    {[repeatLabel(x.repeat), scope !== 'mine' || x.assigneeUid !== appUser.uid ? `for ${x.assigneeName}` : '',
                      x.endDate ? `until ${dayLabel(x.endDate, today)}` : ''].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {(x.reporterUid === appUser.uid || mayClose(appUser, team.byUid.get(x.assigneeUid), x.assigneeUid)) && (
                  <GhostButton disabled={locked} onClick={async () => {
                    if (await showConfirm('Stop repeating?', `No more “${x.title}” tasks are made. The ones already made stay.`, 'Stop repeating')) {
                      await stopSeries(appUser, x)
                    }
                  }}>Stop</GhostButton>
                )}
              </div>
            ))}
          </div>
        )}
        </>)}
        {modal}
        {doneModal}
      </div>
    </div>
  )
}
