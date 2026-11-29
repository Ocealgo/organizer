import { useMemo, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isOfficeStaff } from '../../auth/permissions'
import { useTeam, canSee } from '../../data/team'
import {
  usePlansForMonth, approvePlan, returnPlan, trimPlan, closeMonth,
  achievedFrom, PLAN_STATUS_LABEL,
} from '../../data/plans'
import { useTasks, PRIORITY_LABEL } from '../../data/tasks'
import type { AppUser, MonthlyPlan } from '../../types'
import { PageHeader, Field, GhostButton, PrimaryButton, Note, Eyebrow, EmptyState, inputStyle } from '../../components/ui'
import DateInput from '../../components/DateInput'
import { localMonthStr } from '../../utils/date'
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
export default function PlanReview({ onBack, initialUid }: { onBack: () => void; initialUid?: string }) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const team = useTeam()
  const { modal, showConfirm, showAlert } = useConfirm()
  const [month, setMonth] = useState(localMonthStr())
  const [openUid, setOpenUid] = useState<string | undefined>(initialUid)
  const plans = usePlansForMonth(appUser, month)
  const { tasks } = useTasks(appUser, `${month}-01`, monthEnd(month))
  const [note, setNote] = useState('')
  const [removing, setRemoving] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)

  const people = useMemo(() => appUser ? reviewableStaff(appUser, team.approved).sort((a, b) => a.name.localeCompare(b.name)) : [],
    [appUser, team.approved])
  const planOf = (uid: string) => plans.find(p => p.uid === uid)
  const waiting = plans.filter(p => p.status === 'submitted' || p.status === 'month_submitted').length
  if (!appUser) return null

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try { await fn() } catch (e: any) {
      await showAlert('Could not save that', e?.code === 'permission-denied' ? 'That change was refused.' : (e?.message || 'Try again.'))
    } finally { setBusy(false) }
  }

  // ── One person's plan ──
  if (openUid) {
    const owner = team.byUid.get(openUid)
    const plan = planOf(openUid)
    const back = () => { setOpenUid(undefined); setNote(''); setRemoving(new Set()) }
    if (!owner) return null
    const achieved = plan ? achievedFrom(plan, tasks) : {}
    const done = Object.values(achieved).reduce((a, b) => a + b, 0)
    const byDay = (plan?.rows ?? []).reduce<Record<string, MonthlyPlan['rows']>>((m, r) => { (m[r.date] ||= []).push(r); return m }, {})

    return (
      <div data-testid="plan-review" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
        <PageHeader eyebrow={`Plan · ${owner.name}`}
          title={new Date(month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}
          subtitle={plan ? `${PLAN_STATUS_LABEL[plan.status]} · ${plan.rows.length} tasks${owner.designation ? ` · ${owner.designation}` : ''}` : 'Not started'}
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
        <div style={{ maxWidth: 220 }}><Field label="Month"><DateInput type="month" value={month} onChange={setMonth} /></Field></div>
        {people.length === 0 ? (
          <EmptyState title="No office staff on your team" body="Plans come from Office staff who report to you, or who have no manager yet." />
        ) : (
          <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
            {people.map(u => {
              const p = planOf(u.uid)
              const ach = p ? achievedFrom(p, tasks) : {}
              const d = Object.values(ach).reduce((a, b) => a + b, 0)
              const needsYou = p && (p.status === 'submitted' || p.status === 'month_submitted')
              return (
                <button key={u.uid} className="oc-row" data-testid={`plan-of-${u.uid}`} onClick={() => setOpenUid(u.uid)}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, width: '100%',
                    textAlign: 'left', background: 'none', border: 'none', borderTop: `0.5px solid ${t.border}`,
                    padding: '11px 0', cursor: 'pointer', minHeight: 44 }}>
                  <span>
                    <span style={{ display: 'block', fontSize: 14, color: t.text }}>{u.name}</span>
                    <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>{u.designation || 'Office'}</span>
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
