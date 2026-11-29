import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import {
  usePlan, saveDraft, submitPlan, submitMonth, parsePlanFile, downloadTemplate,
  linesFrom, achievedFrom, PLAN_STATUS_LABEL, type ParsedPlan,
} from '../../data/plans'
import { useTasks, PRIORITY_LABEL } from '../../data/tasks'
import type { PlanRow, TaskPriority } from '../../types'
import { PageHeader, Field, GhostButton, PrimaryButton, Note, Eyebrow, EmptyState, inputStyle } from '../../components/ui'
import DateInput from '../../components/DateInput'
import { localMonthStr } from '../../utils/date'
import { useConfirm } from '../../hooks/useConfirm'

const monthEnd = (m: string) => {
  const d = new Date(m + '-01T00:00:00'); return `${m}-${String(new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()).padStart(2, '0')}`
}
const shortDay = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })

/**
 * The worker's month: build it (typed, or uploaded from the template), send it
 * for approval, then follow it through the tasks approval created.
 */
export default function MyPlan({ onBack, onOpenTasks }: { onBack: () => void; onOpenTasks: () => void }) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const { modal, showConfirm, showAlert } = useConfirm()
  const [month, setMonth] = useState(localMonthStr())
  const { plan, loaded } = usePlan(appUser?.uid, month)
  const { tasks } = useTasks(appUser, `${month}-01`, monthEnd(month))
  const [rows, setRows] = useState<PlanRow[]>([])
  const [dirty, setDirty] = useState(false)
  const [parsed, setParsed] = useState<ParsedPlan | null>(null)
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  // The rows being edited follow the saved plan until the worker changes them.
  useEffect(() => { if (!dirty) setRows(plan?.rows ?? []) }, [plan, dirty])
  useEffect(() => { setDirty(false); setParsed(null) }, [month])

  const editable = !plan || plan.status === 'draft' || plan.status === 'returned'
  const lines = useMemo(() => linesFrom(rows), [rows])
  const achieved = plan ? achievedFrom(plan, tasks) : {}
  if (!appUser) return null

  const change = (next: PlanRow[]) => { setRows(next.sort((a, b) => a.date.localeCompare(b.date))); setDirty(true) }
  const newKey = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try { await fn() } catch (e: any) {
      await showAlert('Could not save', e?.code === 'permission-denied' ? 'That change was refused.' : (e?.message || 'Try again.'))
    } finally { setBusy(false) }
  }

  const onFile = async (f: File | undefined) => {
    if (!f) return
    try { setParsed(await parsePlanFile(f, month)) } catch {
      await showAlert('Could not read that file', 'Use an .xlsx, .xls or .csv file, ideally the template.')
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  const takeParsed = async () => {
    if (!parsed) return
    if (rows.length > 0 && !await showConfirm('Replace your rows?',
      `You have ${rows.length} rows already. The file's ${parsed.rows.length} rows replace them.`, 'Replace')) return
    change(parsed.rows.map(r => ({ ...r, key: newKey() + r.key })))
    setParsed(null)
  }

  const save = () => run(async () => { await saveDraft(appUser, month, rows); setDirty(false) })
  const submit = () => run(async () => {
    if (rows.length === 0) { await showAlert('Nothing to send', 'Add at least one task to the plan.'); return }
    if (!await showConfirm('Send for approval?', `${rows.length} tasks for ${month}. ${appUser.managerName || 'A manager'} approves it, and the tasks then show up on their days.`, 'Send')) return
    await saveDraft(appUser, month, rows); setDirty(false)
    await submitPlan(appUser, { ...(plan ?? { uid: appUser.uid, name: appUser.name, month, managerId: appUser.managerId ?? null, createdAt: Date.now() }), id: `${appUser.uid}_${month}`, status: 'draft', rows, lines })
  })

  const totalDone = Object.values(achieved).reduce((a, b) => a + b, 0)

  return (
    <div data-testid="my-plan" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow="Your plan" title={new Date(month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}
        subtitle={plan ? `${PLAN_STATUS_LABEL[plan.status]} · ${plan.rows.length} tasks` : 'Not started'}
        onBack={onBack} />
      <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: 22, maxWidth: 860 }}>
        <div style={{ maxWidth: 220 }}>
          <Field label="Month"><DateInput type="month" value={month} onChange={setMonth} /></Field>
        </div>

        {plan?.status === 'returned' && plan.returnNote && (
          <Note tone="warn">Sent back by {plan.returnedByName}: {plan.returnNote}</Note>
        )}
        {plan?.status === 'approved' && plan.returnNote && (
          <Note tone="warn">Your month was sent back by {plan.returnedByName}: {plan.returnNote}</Note>
        )}
        {plan?.status === 'submitted' && (
          <Note>Waiting for {appUser.managerName || 'a manager'} to approve it. The tasks appear on your days once it is.</Note>
        )}

        {/* ── After approval: progress per line ── */}
        {plan && !editable && plan.status !== 'submitted' && (
          <div data-testid="plan-progress">
            <div style={{ marginBottom: 10 }}><Eyebrow>Progress · {totalDone} of {plan.rows.length} done</Eyebrow></div>
            {plan.lines.map(l => {
              const done = (plan.status === 'closed' ? plan.achieved?.[l.key] : achieved[l.key]) ?? 0
              const pct = Math.min(100, Math.round((done / Math.max(1, l.target)) * 100))
              return (
                <div key={l.key} style={{ borderTop: `0.5px solid ${t.border}`, padding: '10px 0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 14, color: t.text }}>
                    <span>{l.title}</span><span>{done} / {l.target}</span>
                  </div>
                  <div style={{ height: 4, background: t.tint, borderRadius: 2, marginTop: 6 }}>
                    <div style={{ width: `${pct}%`, height: 4, background: t.text2, borderRadius: 2 }} />
                  </div>
                </div>
              )
            })}
            <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
              <GhostButton onClick={onOpenTasks}>Open my tasks</GhostButton>
              {plan.status === 'approved' && (
                <PrimaryButton disabled={busy} onClick={() => run(async () => {
                  if (!await showConfirm('Submit the month?', `${totalDone} of ${plan.rows.length} tasks are done. ${appUser.managerName || 'Your manager'} reviews and closes it.`, 'Submit')) return
                  await submitMonth(appUser, plan)
                })}>Submit the month</PrimaryButton>
              )}
            </div>
            {plan.status === 'closed' && (
              <div style={{ fontSize: 13, color: t.text3, marginTop: 10 }}>Closed by {plan.closedByName}. These numbers are final.</div>
            )}
          </div>
        )}

        {/* ── Building it ── */}
        {editable && loaded && (
          <>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <GhostButton onClick={() => downloadTemplate(month)}>Download template</GhostButton>
              <GhostButton onClick={() => fileRef.current?.click()}>Upload Excel</GhostButton>
              <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv,text/csv" style={{ display: 'none' }}
                data-testid="plan-file" onChange={e => onFile(e.target.files?.[0])} />
              <GhostButton onClick={() => change([...rows, { key: newKey(), date: `${month}-01`, title: '', priority: 'medium' }])}>
                Add a row
              </GhostButton>
            </div>

            {parsed && (
              <div data-testid="plan-preview" style={{ background: t.tint, borderRadius: 6, padding: '13px 15px' }}>
                <div style={{ fontSize: 14, fontWeight: 500, color: t.text }}>
                  {parsed.rows.length} row{parsed.rows.length === 1 ? '' : 's'} ready
                  {parsed.problems.length > 0 && ` · ${parsed.problems.length} skipped`}
                </div>
                {parsed.problems.map(p => (
                  <div key={p.line + p.message} style={{ fontSize: 13, color: t.warn, marginTop: 4 }}>
                    {p.line > 0 ? `Line ${p.line}: ` : ''}{p.message}
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                  <GhostButton disabled={parsed.rows.length === 0} onClick={takeParsed}>Use these rows</GhostButton>
                  <GhostButton onClick={() => setParsed(null)}>Cancel</GhostButton>
                </div>
              </div>
            )}

            {rows.length === 0 ? (
              <EmptyState title="No tasks planned yet"
                body="Download the template, fill in one row per task (Date, Task, Duty, Priority, Notes) and upload it, or add rows here." />
            ) : (
              <div data-testid="plan-rows" style={{ borderBottom: `0.5px solid ${t.border}` }}>
                {rows.map((r, i) => (
                  // Wraps on a phone: date and priority share a line, task and duty
                  // each take their own.
                  <div key={r.key} data-testid="plan-row" style={{ borderTop: `0.5px solid ${t.border}`, padding: '10px 0',
                    display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    <div style={{ flex: '0 0 150px' }}>
                      <DateInput type="date" value={r.date} min={`${month}-01`} max={monthEnd(month)}
                        onChange={v => change(rows.map((x, j) => j === i ? { ...x, date: v } : x))} />
                    </div>
                    <input value={r.title} placeholder="Task" aria-label="Task" style={{ ...inputStyle(t), flex: '2 1 200px', width: 'auto' }}
                      onChange={e => change(rows.map((x, j) => j === i ? { ...x, title: e.target.value } : x))} />
                    <input value={r.duty ?? ''} placeholder="Duty (optional)" aria-label="Duty" style={{ ...inputStyle(t), flex: '1 1 140px', width: 'auto' }}
                      onChange={e => change(rows.map((x, j) => j === i ? { ...x, duty: e.target.value || undefined } : x))} />
                    <select value={r.priority} aria-label="Priority" style={{ ...inputStyle(t), flex: '0 0 110px', width: 'auto' }}
                      onChange={e => change(rows.map((x, j) => j === i ? { ...x, priority: e.target.value as TaskPriority } : x))}>
                      {(['low', 'medium', 'high', 'urgent'] as TaskPriority[]).map(p => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
                    </select>
                    <GhostButton ariaLabel={`Remove ${r.title || 'row'}`} onClick={() => change(rows.filter((_, j) => j !== i))}>Remove</GhostButton>
                  </div>
                ))}
              </div>
            )}

            {rows.length > 0 && (
              <div style={{ fontSize: 13, color: t.text3 }}>
                {lines.map(l => `${l.title} · ${l.target}`).join('   ')}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <GhostButton disabled={busy || !dirty || rows.some(r => !r.title.trim())} onClick={save}>Save draft</GhostButton>
              <PrimaryButton disabled={busy || rows.length === 0 || rows.some(r => !r.title.trim())} onClick={submit}>
                Send for approval
              </PrimaryButton>
            </div>
          </>
        )}

        {/* ── Waiting: the rows, read-only ── */}
        {plan?.status === 'submitted' && (
          <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
            {plan.rows.map(r => (
              <div key={r.key} style={{ borderTop: `0.5px solid ${t.border}`, padding: '9px 0', fontSize: 14, color: t.text,
                display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                <span>{r.title}{r.duty ? <span style={{ color: t.text3 }}> · {r.duty}</span> : null}</span>
                <span style={{ color: t.text3, whiteSpace: 'nowrap' }}>{shortDay(r.date)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      {modal}
    </div>
  )
}
