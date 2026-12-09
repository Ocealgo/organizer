import { useEffect, useMemo, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isOfficeStaff } from '../../auth/permissions'
import { useTeam, canSee, scopesFor, inScope as scopeTest, type Scope } from '../../data/team'
import ScopePicker from '../../components/ScopePicker'
import { useBoardColumns, BoardColumnPicker } from '../../components/BoardColumns'
import {
  usePlansForMonth, usePendingPlans, approvePlan, returnPlan, trimPlan, closeMonth,
  achievedFrom, monthTitle, PLAN_STATUS_LABEL,
} from '../../data/plans'
import { useTasks, PRIORITY_LABEL } from '../../data/tasks'
import type { AppUser, MonthlyPlan } from '../../types'
import { PageHeader, Field, GhostButton, PrimaryButton, Note, Eyebrow, EmptyState, ChipGroup, inputStyle } from '../../components/ui'
import DateInput from '../../components/DateInput'
import CustomSelect from '../../components/CustomSelect'
import PeriodPicker, { usePeriod } from '../../components/PeriodPicker'
import TaskDetail from '../tasks/TaskDetail'
import { usePlanBrowse } from './PlanBrowse'
import { STATUS_LABEL, isFinished } from '../../data/tasks'
import type { Task } from '../../types'
import { localDateStr, localMonthStr } from '../../utils/date'
import { useConfirm } from '../../hooks/useConfirm'

const monthEnd = (m: string) => {
  const d = new Date(m + '-01T00:00:00'); return `${m}-${String(new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()).padStart(2, '0')}`
}
const shortDay = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })

/** Office staff whose plans this viewer reviews: never themselves. */
export function reviewableStaff(viewer: AppUser, approved: AppUser[]) {
  return approved.filter(u => u.uid !== viewer.uid && isOfficeStaff(u) && canSee(viewer, u))
}

/**
 * A manager's (or admin's) view of their Office team's plans for a month:
 * who has sent one, approve or send it back, and at month end close it.
 */
export default function PlanReview({ onBack, initialUid, initialPlanId }: {
  onBack: () => void; initialUid?: string
  /** "<uid>_<YYYY-MM>", from a notification: opens that person's plan in that month. */
  initialPlanId?: string
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const team = useTeam()
  const { modal, showConfirm, showAlert } = useConfirm()
  const fromLink = initialPlanId?.match(/^(.+)_(\d{4}-\d{2})$/)
  // The stretch being looked at; Month (this month) to start. The plans shown
  // are for the month it starts in; the board shows the tasks inside it.
  const period = usePeriod('month')
  const month = period.month
  const setMonth = (m: string) => { period.setKind('month'); period.setMonth(m) }
  useEffect(() => { if (fromLink) setMonth(fromLink[2]) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [view, setView] = useState<'plans' | 'board'>('plans')
  // Whose plans: My team (direct reports), or Everyone for an admin.
  const scopes = scopesFor(appUser, { mine: false })
  const [scope, setScope] = useState<Scope>('team')
  /** Office staff shown; null means everyone. */
  const [chosen, setChosen] = useState<string[] | null>(null)
  const [taskOpen, setTaskOpen] = useState<string | undefined>()
  const [openUid, setOpenUid] = useState<string | undefined>(fromLink ? fromLink[1] : initialUid)
  const pending = usePendingPlans(appUser)
  const plans = usePlansForMonth(appUser, month)
  const { tasks } = useTasks(appUser, `${month}-01`, monthEnd(month))
  const { tasks: rangeTasks } = useTasks(appUser, period.range.from, period.range.to)
  const [note, setNote] = useState('')
  const [removing, setRemoving] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)

  const people = useMemo(() => {
    if (!appUser) return []
    const test = scopeTest(appUser, team, scope)
    return reviewableStaff(appUser, team.approved).filter(u => test(u.uid)).sort((a, b) => a.name.localeCompare(b.name))
  }, [appUser, team, scope])
  const planOf = (uid: string) => plans.find(p => p.uid === uid)
  const shownPeople = chosen ? people.filter(u => chosen.includes(u.uid)) : people
  const toggle = (uid: string) => {
    if (uid === '__all') { setChosen(chosen ? null : []); return }
    const cur = chosen ?? people.map(u => u.uid)
    const next = cur.includes(uid) ? cur.filter(x => x !== uid) : [...cur, uid]
    setChosen(next.length === people.length ? null : next)
  }
  // Waiting on you, within the scope picked.
  const pendingShown = pending.filter(p => people.some(u => u.uid === p.uid))
  const waiting = pendingShown.length
  const when = (at?: number) => at ? new Date(at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''
  // The plan being reviewed, a week, a line or a page at a time.
  const reviewBrowse = usePlanBrowse(openUid ? (planOf(openUid)?.rows ?? []) : [], month)
  if (!appUser) return null

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try { await fn() } catch (e: any) {
      await showAlert('Could not save that', e?.code === 'permission-denied' ? 'That change was refused.' : (e?.message || 'Try again.'))
    } finally { setBusy(false) }
  }

  if (taskOpen) return <TaskDetail id={taskOpen} team={team} onBack={() => setTaskOpen(undefined)} />

  // ── One person's plan ──
  if (openUid) {
    const owner = team.byUid.get(openUid)
    const plan = planOf(openUid)
    const back = () => { setOpenUid(undefined); setNote(''); setRemoving(new Set()) }
    if (!owner) return null
    const achieved = plan ? achievedFrom(plan, tasks) : {}
    const done = Object.values(achieved).reduce((a, b) => a + b, 0)
    const byDay = reviewBrowse.shown.reduce<Record<string, MonthlyPlan['rows']>>((m, r) => { (m[r.date] ||= []).push(r); return m }, {})

    return (
      <div data-testid="plan-review" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
        <PageHeader eyebrow={`Plan · ${owner.name}`}
          title={`Plan for ${monthTitle(month)}`}
          subtitle={plan
            ? [PLAN_STATUS_LABEL[plan.status], `${plan.rows.length} tasks`,
               plan.status === 'submitted' && plan.submittedAt ? `asked ${when(plan.submittedAt)}` : '',
               plan.status === 'month_submitted' && plan.monthSubmittedAt ? `month submitted ${when(plan.monthSubmittedAt)}` : '',
               owner.designation].filter(Boolean).join(' · ')
            : 'Not started'}
          onBack={back} />
        <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 22, maxWidth: 860 }}>
          {!plan || plan.status === 'draft' || plan.status === 'returned' ? (
            <EmptyState title={plan?.status === 'returned' ? 'Sent back, waiting for changes' : 'Nothing sent yet'}
              body={`${owner.name} has not sent a plan for this month${plan?.status === 'returned' ? ' since it was sent back' : ''}.`} />
          ) : (
            <>
              <div data-testid="plan-lines">
                <div style={{ marginBottom: 8 }}><Eyebrow>Lines{plan.status !== 'submitted' ? ` · ${done} of ${plan.rows.length} done` : ''}</Eyebrow></div>
                {plan.lines.map(l => (
                  <div key={l.key} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 14, color: t.text,
                    borderTop: `0.5px solid ${t.border}`, padding: '8px 0' }}>
                    <span>{l.title}</span>
                    <span style={{ color: t.text2 }}>
                      {plan.status === 'submitted' ? l.target : `${(plan.status === 'closed' ? plan.achieved?.[l.key] : achieved[l.key]) ?? 0} / ${l.target}`}
                    </span>
                  </div>
                ))}
              </div>

              <div data-testid="plan-days">
                <div style={{ marginBottom: 8 }}><Eyebrow>By day</Eyebrow></div>
                <div style={{ marginBottom: 8 }}>{reviewBrowse.bar}</div>
                {Object.keys(byDay).sort().map(d => (
                  <div key={d}>
                    <div style={{ fontSize: 12, color: t.text3, padding: '12px 0 4px' }}>{shortDay(d)}</div>
                    {byDay[d].map(r => {
                      const gone = removing.has(r.key)
                      return (
                        <div key={r.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12,
                          borderTop: `0.5px solid ${t.border}`, padding: '8px 0', opacity: gone ? 0.45 : 1 }}>
                          <span style={{ fontSize: 14, color: t.text, textDecoration: gone ? 'line-through' : 'none' }}>
                            {r.title}
                            <span style={{ color: t.text3, fontSize: 12 }}>
                              {[r.duty, r.priority !== 'medium' ? PRIORITY_LABEL[r.priority] : ''].filter(Boolean).map(x => ` · ${x}`).join('')}
                            </span>
                          </span>
                          {plan.status === 'submitted' && (
                            <GhostButton onClick={() => setRemoving(s => { const n = new Set(s); gone ? n.delete(r.key) : n.add(r.key); return n })}>
                              {gone ? 'Keep' : 'Remove'}
                            </GhostButton>
                          )}
                        </div>
                      )
                    })}
                  </div>
                ))}
                {reviewBrowse.pager}
              </div>

              {(plan.status === 'submitted' || plan.status === 'month_submitted') && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <Field label="Note" hint="Needed to send it back.">
                    <textarea rows={2} value={note} onChange={e => setNote(e.target.value)}
                      style={{ ...inputStyle(t), resize: 'vertical', fontFamily: 'inherit' }} />
                  </Field>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {plan.status === 'submitted' ? (
                      <PrimaryButton disabled={busy} onClick={() => run(async () => {
                        const keep = plan.rows.filter(r => !removing.has(r.key))
                        if (keep.length === 0) { await showAlert('Nothing left', 'Send it back instead.'); return }
                        if (!await showConfirm(`Approve ${owner.name}'s plan?`,
                          `${keep.length} tasks are created and show up on their days.${removing.size ? ` ${removing.size} removed rows are dropped.` : ''}`, 'Approve')) return
                        let p = plan
                        if (removing.size) { await trimPlan(appUser, plan, keep); p = { ...plan, rows: keep } }
                        const n = await approvePlan(appUser, p, owner)
                        setRemoving(new Set())
                        await showAlert('Approved', `${n} tasks are on ${owner.name}'s days.`)
                      })}>Approve{removing.size ? ` ${plan.rows.length - removing.size}` : ''} and create tasks</PrimaryButton>
                    ) : (
                      <PrimaryButton disabled={busy} onClick={() => run(async () => {
                        if (!await showConfirm('Close the month?', `${done} of ${plan.rows.length} done. The numbers are frozen once closed.`, 'Close')) return
                        await closeMonth(appUser, plan, achieved)
                      })}>Close the month</PrimaryButton>
                    )}
                    <GhostButton disabled={busy || !note.trim()} onClick={() => run(async () => {
                      await returnPlan(appUser, plan, note.trim()); setNote('')
                    })}>Send back</GhostButton>
                  </div>
                </div>
              )}
              {plan.status === 'approved' && <Note>Approved by {plan.approvedByName}. {owner.name} submits the month at its end.</Note>}
              {plan.status === 'closed' && <Note>Closed by {plan.closedByName}.</Note>}
            </>
          )}
        </div>
        {modal}
      </div>
    )
  }

  // ── The team for the month ──
  return (
    <div data-testid="plans-list" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow="Plans" title="Team plans"
        subtitle={waiting > 0 ? `${waiting} waiting on you` : 'Nothing waiting on you'} onBack={onBack} />
      <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 860 }}>
        {pendingShown.length > 0 && (
          <div data-testid="plans-waiting">
            <div style={{ marginBottom: 6 }}><Eyebrow>Waiting on you · {pendingShown.length}</Eyebrow></div>
            <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
              {pendingShown.map(p => (
                <button key={p.id} className="oc-row" data-testid={`waiting-${p.id}`}
                  onClick={() => { setMonth(p.month); setOpenUid(p.uid) }}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, width: '100%',
                    textAlign: 'left', background: 'none', border: 'none', borderTop: `0.5px solid ${t.border}`,
                    padding: '11px 0', cursor: 'pointer', minHeight: 44 }}>
                  <span>
                    <span style={{ display: 'block', fontSize: 14, color: t.text }}>
                      {p.name} {p.status === 'submitted' ? 'asked for approval of' : 'submitted'} <strong style={{ fontWeight: 500 }}>{monthTitle(p.month)}</strong>
                      {p.status === 'month_submitted' ? ' for closing' : ''}
                    </span>
                    <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                      {p.rows.length} tasks · {p.status === 'submitted' ? `asked ${when(p.submittedAt)}` : `sent ${when(p.monthSubmittedAt)}`}
                    </span>
                  </span>
                  <span style={{ fontSize: 13, color: t.warn, whiteSpace: 'nowrap' }}>
                    {p.status === 'submitted' ? 'Approve' : 'Close'}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div data-testid="plans-filters" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <ScopePicker scopes={scopes} value={scope} onChange={s => { setScope(s); setChosen(null) }} testId="plans-scope" />
          <PeriodPicker p={period} testId="plans-period" />
          {people.length > 0 && (
            <div data-testid="plans-people" style={{ maxWidth: 420 }}>
              <Field label="Office staff">
                <CustomSelect value="" onChange={() => {}} placeholder="Nobody chosen"
                  values={chosen === null ? ['__all', ...people.map(u => u.uid)] : chosen}
                  onToggle={toggle}
                  options={[
                    { value: '__all', label: `Everyone (${people.length})` },
                    ...people.map(u => ({ value: u.uid, label: u.name, sub: u.designation || 'Office' })),
                  ]} />
              </Field>
            </div>
          )}
          <ChipGroup value={view} onChange={setView}
            options={[{ id: 'plans', label: 'Plans' }, { id: 'board', label: 'Board' }]} />
        </div>
        {people.length === 0 ? (
          <EmptyState title={scope === 'team' ? 'No office staff on your team' : 'No office staff yet'}
            body={scope === 'team' ? 'Plans come from Office staff who report to you.' : 'Plans come from Office staff.'} />
        ) : view === 'board' ? (
          <TeamBoard tasks={rangeTasks.filter(x => shownPeople.some(u => u.uid === x.assigneeUid))}
            label={period.label} onOpen={setTaskOpen} />
        ) : (
          <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
            <div style={{ fontSize: 12, color: t.text3, paddingBottom: 6 }}>
              Plans for {monthTitle(month)} · tasks done: {period.label}
            </div>
            {shownPeople.map(u => {
              const p = planOf(u.uid)
              const ach = p ? achievedFrom(p, tasks) : {}
              const d = Object.values(ach).reduce((a, b) => a + b, 0)
              const needsYou = p && (p.status === 'submitted' || p.status === 'month_submitted')
              const inRange = rangeTasks.filter(x => x.assigneeUid === u.uid)
              const inRangeDone = inRange.filter(isFinished).length
              return (
                <button key={u.uid} className="oc-row" data-testid={`plan-of-${u.uid}`} onClick={() => setOpenUid(u.uid)}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, width: '100%',
                    textAlign: 'left', background: 'none', border: 'none', borderTop: `0.5px solid ${t.border}`,
                    padding: '11px 0', cursor: 'pointer', minHeight: 44 }}>
                  <span>
                    <span style={{ display: 'block', fontSize: 14, color: t.text }}>{u.name}</span>
                    <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                      {u.designation || 'Office'} · {inRangeDone} of {inRange.length} tasks done
                    </span>
                  </span>
                  <span style={{ textAlign: 'right', fontSize: 13, color: needsYou ? t.warn : t.text2, whiteSpace: 'nowrap' }}>
                    {p ? PLAN_STATUS_LABEL[p.status] : 'Not started'}
                    {p && (p.status === 'approved' || p.status === 'month_submitted' || p.status === 'closed') && (
                      <span style={{ display: 'block', fontSize: 12, color: t.text3 }}>{p.status === 'closed' ? Object.values(p.achieved ?? {}).reduce((a, b) => a + b, 0) : d} of {p.rows.length} done</span>
                    )}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>
      {modal}
    </div>
  )
}

/**
 * The team's tasks as a board: one column per status, a card per task with
 * who it is for and its day. Moving is done from the task itself (only its
 * owner may), so the board is for seeing where everything stands.
 */
function TeamBoard({ tasks, label, onOpen }: { tasks: Task[]; label: string; onOpen: (id: string) => void }) {
  const { t } = useTheme()
  const { appUser } = useAuth()
  const board = useBoardColumns(appUser?.uid)
  const today = localDateStr()
  const short = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
  if (tasks.length === 0) {
    return <EmptyState title="No tasks in this stretch" body={`Nobody chosen has tasks for ${label}.`} />
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
    <BoardColumnPicker cols={board.cols} toggle={board.toggle} />
    <div className="oc-scroll-x" data-testid="team-board"
      style={{ display: 'grid', gridTemplateColumns: `repeat(${board.cols.length}, minmax(210px, 1fr))`, gap: 12 }}>
      {board.cols.map(s => {
        const col = tasks.filter(x => x.status === s).sort((a, b) => a.date.localeCompare(b.date))
        return (
          <div key={s} data-testid={`board-col-${s}`} style={{ background: t.tint, borderRadius: 6, padding: '10px 10px 12px', minHeight: 140 }}>
            <div style={{ fontSize: 12, color: t.text3, marginBottom: 8 }}>{STATUS_LABEL[s]} · {col.length}</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {col.map(x => {
                const late = !isFinished(x) && x.date < today
                return (
                  <button key={x.id} type="button" className="oc-row" data-testid={`card-${x.id}`} onClick={() => onOpen(x.id!)}
                    style={{ textAlign: 'left', background: t.bg, border: `0.5px solid ${t.border}`, borderRadius: 6,
                      padding: '9px 10px', cursor: 'pointer' }}>
                    <span style={{ display: 'block', fontSize: 13, color: t.text, lineHeight: 1.4 }}>{x.title}</span>
                    <span style={{ display: 'block', fontSize: 12, color: late ? t.warn : t.text3, marginTop: 4 }}>
                      {x.assigneeName} · {short(x.date)}{late ? ' · overdue' : ''}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
    </div>
  )
}
