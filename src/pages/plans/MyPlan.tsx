import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import {
  usePlan, saveDraft, submitPlan, submitMonth, parsePlanFile, downloadTemplate,
  linesFrom, achievedFrom, carryPattern, datesOn, weekOfMonth, daysInMonth, WEEKDAYS,
  PLAN_STATUS_LABEL, type ParsedPlan,
} from '../../data/plans'
import { useTasks, PRIORITY_LABEL } from '../../data/tasks'
import { usePlanBrowse } from './PlanBrowse'
import type { PlanRow, TaskPriority } from '../../types'
import { PageHeader, Field, GhostButton, PrimaryButton, Note, Eyebrow, EmptyState, inputStyle } from '../../components/ui'
import DateInput from '../../components/DateInput'
import { localMonthStr } from '../../utils/date'
import { useConfirm } from '../../hooks/useConfirm'

const PRIORITIES: TaskPriority[] = ['low', 'medium', 'high', 'urgent']
const monthEnd = (m: string) => `${m}-${String(daysInMonth(m)).padStart(2, '0')}`
const monthLabel = (m: string) => new Date(m + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
const shortMonth = (m: string) => new Date(m + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short' })
const prevMonth = (m: string) => { const [y, n] = m.split('-').map(Number); return n === 1 ? `${y - 1}-12` : `${y}-${String(n - 1).padStart(2, '0')}` }
const dayChip = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' })

/** Priority as a small pill: tap to step Low → Medium → High → Urgent. */
function PriorityPill({ value, onChange }: { value: TaskPriority; onChange: (p: TaskPriority) => void }) {
  const { t } = useTheme()
  const strong = value === 'high' || value === 'urgent'
  return (
    <button type="button" className="oc-action" data-testid="priority-pill"
      aria-label={`Priority: ${PRIORITY_LABEL[value]}. Tap to change.`}
      onClick={() => onChange(PRIORITIES[(PRIORITIES.indexOf(value) + 1) % PRIORITIES.length])}
      style={{
        background: 'none', cursor: 'pointer', whiteSpace: 'nowrap', minHeight: 32,
        border: `0.5px solid ${strong ? t.warn : t.border2}`, borderRadius: 99, padding: '4px 11px',
        fontSize: 12, color: strong ? t.warn : t.text2,
      }}>
      {PRIORITY_LABEL[value]}
    </button>
  )
}

/** One planned task, as a compact card. */
function RowCard({ row, month, onChange, onRemove }: {
  row: PlanRow; month: string; onChange: (r: PlanRow) => void; onRemove: () => void
}) {
  const { t } = useTheme()
  const [notesOpen, setNotesOpen] = useState(!!row.notes)
  const [pickDate, setPickDate] = useState(false)
  const small = { ...inputStyle(t), padding: '9px 11px', fontSize: 15 }
  return (
    <div data-testid="plan-row" style={{ borderTop: `0.5px solid ${t.border}`, padding: '10px 0', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {pickDate ? (
          <div style={{ width: 160 }}>
            <DateInput type="date" value={row.date} min={`${month}-01`} max={monthEnd(month)}
              onChange={v => { onChange({ ...row, date: v }); setPickDate(false) }} />
          </div>
        ) : (
          <button type="button" className="oc-action" onClick={() => setPickDate(true)} aria-label="Change the day"
            style={{ background: t.tint, border: 'none', borderRadius: 12, padding: '6px 10px', fontSize: 13,
              color: t.text, cursor: 'pointer', minWidth: 70, minHeight: 32 }}>
            {dayChip(row.date)}
          </button>
        )}
        <input value={row.title} placeholder="Task" aria-label="Task"
          onChange={e => onChange({ ...row, title: e.target.value })}
          style={{ ...small, flex: '1 1 220px', width: 'auto' }} />
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <input value={row.duty ?? ''} placeholder="Line (e.g. Carousel)" aria-label="Line"
          onChange={e => onChange({ ...row, duty: e.target.value || undefined })}
          style={{ ...small, flex: '1 1 150px', width: 'auto', fontSize: 14 }} />
        <PriorityPill value={row.priority} onChange={p => onChange({ ...row, priority: p })} />
        <button type="button" className="oc-action" onClick={() => setNotesOpen(o => !o)}
          style={{ background: 'none', border: 'none', fontSize: 12, color: t.text2, cursor: 'pointer', padding: '6px 4px', minHeight: 32 }}>
          {notesOpen ? 'Hide notes' : row.notes ? 'Notes ·' : 'Notes'}
        </button>
        <button type="button" className="oc-action" onClick={onRemove} aria-label={`Remove ${row.title || 'row'}`}
          style={{ background: 'none', border: 'none', fontSize: 12, color: t.text3, cursor: 'pointer', padding: '6px 4px', minHeight: 32 }}>
          Remove
        </button>
      </div>
      {notesOpen && (
        <textarea rows={2} value={row.notes ?? ''} placeholder="Notes"
          onChange={e => onChange({ ...row, notes: e.target.value || undefined })}
          style={{ ...small, resize: 'vertical', fontFamily: 'inherit', fontSize: 14 }} />
      )}
    </div>
  )
}

/** "Stories (3 frames) every day": one task on each matching day of the month. */
function RepeatForm({ month, onAdd, onCancel }: {
  month: string; onAdd: (rows: Omit<PlanRow, 'key'>[]) => void; onCancel: () => void
}) {
  const { t } = useTheme()
  const [title, setTitle] = useState('')
  const [line, setLine] = useState('')
  const [days, setDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6])
  const [priority, setPriority] = useState<TaskPriority>('medium')
  const [perDay, setPerDay] = useState(false)
  const [notes, setNotes] = useState<string[]>(['', '', '', '', '', '', ''])
  const dates = datesOn(month, days)
  const order = [1, 2, 3, 4, 5, 6, 0] // Mon first

  return (
    <div data-testid="repeat-form" style={{ background: t.card, borderRadius: 18, boxShadow: t.shadow, border: `1px solid ${t.cardBorder}`, padding: '14px 15px', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ fontSize: 14, fontWeight: 500, color: t.text }}>Add a repeating task</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Task, e.g. Stories (3 frames)"
          aria-label="Repeating task" style={{ ...inputStyle(t), flex: '2 1 220px', width: 'auto' }} />
        <input value={line} onChange={e => setLine(e.target.value)} placeholder="Line, e.g. Stories"
          aria-label="Repeating line" style={{ ...inputStyle(t), flex: '1 1 150px', width: 'auto' }} />
      </div>
      <div>
        <div style={{ fontSize: 12, color: t.text3, marginBottom: 6 }}>On</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="oc-action" onClick={() => setDays(days.length === 7 ? [] : [0, 1, 2, 3, 4, 5, 6])}
            aria-pressed={days.length === 7}
            style={{ background: 'none', borderRadius: 99, padding: '6px 12px', fontSize: 12, cursor: 'pointer',
              border: `0.5px solid ${days.length === 7 ? t.text2 : t.border}`, color: days.length === 7 ? t.text : t.text3 }}>
            Every day
          </button>
          {order.map(d => {
            const on = days.includes(d)
            return (
              <button key={d} type="button" className="oc-action" aria-pressed={on}
                onClick={() => setDays(on ? days.filter(x => x !== d) : [...days, d])}
                style={{ background: 'none', borderRadius: 99, padding: '6px 11px', fontSize: 12, cursor: 'pointer',
                  border: `0.5px solid ${on ? t.text2 : t.border}`, color: on ? t.text : t.text3 }}>
                {WEEKDAYS[d]}
              </button>
            )
          })}
        </div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <PriorityPill value={priority} onChange={setPriority} />
        <button type="button" className="oc-action" onClick={() => setPerDay(o => !o)}
          style={{ background: 'none', border: 'none', fontSize: 12, color: t.text2, cursor: 'pointer', padding: 4 }}>
          {perDay ? 'Hide notes per weekday' : 'Notes per weekday'}
        </button>
      </div>
      {perDay && (
        <div style={{ display: 'grid', gap: 6 }}>
          {order.filter(d => days.includes(d)).map(d => (
            <div key={d} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span style={{ width: 36, fontSize: 12, color: t.text3 }}>{WEEKDAYS[d]}</span>
              <input value={notes[d]} aria-label={`Notes for ${WEEKDAYS[d]}`}
                placeholder={d === 1 ? 'e.g. Intro / product close-up / poll' : ''}
                onChange={e => setNotes(notes.map((n, i) => i === d ? e.target.value : n))}
                style={{ ...inputStyle(t), padding: '8px 10px', fontSize: 14 }} />
            </div>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <PrimaryButton disabled={!title.trim() || dates.length === 0}
          onClick={() => onAdd(dates.map(date => {
            const n = notes[new Date(date + 'T00:00:00').getDay()].trim()
            return { date, title: title.trim(), priority, ...(line.trim() ? { duty: line.trim() } : {}), ...(n ? { notes: n } : {}) }
          }))}>
          Add {dates.length} task{dates.length === 1 ? '' : 's'}
        </PrimaryButton>
        <GhostButton onClick={onCancel}>Cancel</GhostButton>
      </div>
    </div>
  )
}

/**
 * The worker's month: build it (typed, repeated, uploaded from the template or
 * a content calendar, or carried over from last month), send it for approval,
 * then follow it through the tasks approval created.
 */
export default function MyPlan({ onBack, onOpenTasks }: { onBack: () => void; onOpenTasks: () => void }) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const { modal, showConfirm, showAlert } = useConfirm()
  const [month, setMonth] = useState(localMonthStr())
  const { plan, loaded } = usePlan(appUser?.uid, month)
  const { plan: lastPlan } = usePlan(appUser?.uid, prevMonth(month))
  const { tasks } = useTasks(appUser, `${month}-01`, monthEnd(month))
  const [rows, setRows] = useState<PlanRow[]>([])
  const [dirty, setDirty] = useState(false)
  const [parsed, setParsed] = useState<ParsedPlan | null>(null)
  const [repeating, setRepeating] = useState(false)
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  // The rows being edited follow the saved plan until the worker changes them.
  useEffect(() => { if (!dirty) setRows(plan?.rows ?? []) }, [plan, dirty])
  useEffect(() => { setDirty(false); setParsed(null); setRepeating(false) }, [month])

  const editable = !plan || plan.status === 'draft' || plan.status === 'returned'
  const lines = useMemo(() => linesFrom(rows), [rows])
  const achieved = plan ? achievedFrom(plan, tasks) : {}
  // One week at a time, by line or a word, a page at a time: a month is long.
  const browse = usePlanBrowse(editable ? rows : (plan?.rows ?? []), month)
  if (!appUser) return null

  const newKey = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
  const change = (next: PlanRow[]) => { setRows([...next].sort((a, b) => a.date.localeCompare(b.date))); setDirty(true) }
  const addRows = (more: Omit<PlanRow, 'key'>[]) => change([...rows, ...more.map(r => ({ ...r, key: newKey() }))])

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

  const takeParsed = (mode: 'replace' | 'add') => {
    if (!parsed) return
    const fresh = parsed.rows.map(r => ({ ...r, key: newKey() }))
    change(mode === 'replace' ? fresh : [...rows, ...fresh])
    setParsed(null)
  }

  const copyLast = async () => {
    if (!lastPlan?.rows.length) return
    const carried = carryPattern(lastPlan.rows, month, newKey)
    if (rows.length > 0 && !await showConfirm('Replace your rows?',
      `${carried.length} rows from ${monthLabel(lastPlan.month)} replace the ${rows.length} you have.`, 'Replace')) return
    change(carried)
  }

  const save = () => run(async () => { await saveDraft(appUser, month, rows); setDirty(false) })
  const submit = () => run(async () => {
    if (rows.length === 0) { await showAlert('Nothing to send', 'Add at least one task to the plan.'); return }
    if (!await showConfirm('Send for approval?', `${rows.length} tasks for ${monthLabel(month)}. ${appUser.managerName || 'A manager'} approves it, and the tasks then show up on their days.`, 'Send')) return
    await saveDraft(appUser, month, rows); setDirty(false)
    await submitPlan(appUser, { ...(plan ?? { uid: appUser.uid, name: appUser.name, month, managerId: appUser.managerId ?? null, createdAt: Date.now() }), id: `${appUser.uid}_${month}`, status: 'draft', rows, lines })
  })

  const totalDone = Object.values(achieved).reduce((a, b) => a + b, 0)
  const weeks = Math.ceil(daysInMonth(month) / 7)
  const byWeek = (rs: PlanRow[]) => Array.from({ length: weeks }, (_, i) => i + 1)
    .map(w => ({ w, rows: rs.filter(r => weekOfMonth(r.date) === w) }))
  const weekLabel = (w: number) =>
    `Week ${w} · ${(w - 1) * 7 + 1}–${Math.min(w * 7, daysInMonth(month))} ${shortMonth(month)}`

  const Summary = ({ ls, total }: { ls: typeof lines; total: number }) => (
    <div data-testid="plan-summary" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      {ls.filter(l => !l.key.startsWith('one-')).map(l => (
        <span key={l.key} style={{ background: t.tint, borderRadius: 99, padding: '4px 10px', fontSize: 12, color: t.text }}>
          {l.title} · {l.target}
        </span>
      ))}
      {ls.some(l => l.key.startsWith('one-')) && (
        <span style={{ background: t.tint, borderRadius: 99, padding: '4px 10px', fontSize: 12, color: t.text }}>
          One-offs · {ls.filter(l => l.key.startsWith('one-')).length}
        </span>
      )}
      <span style={{ fontSize: 12, color: t.text3, marginLeft: 4 }}>Total {total} tasks</span>
    </div>
  )

  return (
    <div data-testid="my-plan" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow="Your plan" title={monthLabel(month)}
        subtitle={plan ? `${PLAN_STATUS_LABEL[plan.status]} · ${plan.rows.length} tasks` : 'Not started'}
        onBack={onBack} />
      <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: 20 }}>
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
            {rows.length > 0 && <Summary ls={lines} total={rows.length} />}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <GhostButton onClick={() => addRows([{ date: `${month}-01`, title: '', priority: 'medium' }])}>Add a task</GhostButton>
              <GhostButton onClick={() => setRepeating(r => !r)}>Add a repeating task</GhostButton>
              <GhostButton onClick={() => fileRef.current?.click()}>Upload Excel</GhostButton>
              <GhostButton onClick={() => downloadTemplate(month)}>Template</GhostButton>
              {!!lastPlan?.rows.length && (
                <GhostButton onClick={copyLast}>Copy {shortMonth(lastPlan.month)}'s pattern</GhostButton>
              )}
              <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv,text/csv" style={{ display: 'none' }}
                data-testid="plan-file" onChange={e => onFile(e.target.files?.[0])} />
            </div>

            {repeating && (
              <RepeatForm month={month} onCancel={() => setRepeating(false)}
                onAdd={more => { addRows(more); setRepeating(false) }} />
            )}

            {parsed && (
              <div data-testid="plan-preview" style={{ background: t.card, borderRadius: 18, boxShadow: t.shadow, border: `1px solid ${t.cardBorder}`, padding: '13px 15px' }}>
                <div style={{ fontSize: 14, fontWeight: 500, color: t.text }}>
                  {parsed.rows.length} row{parsed.rows.length === 1 ? '' : 's'} ready
                  {parsed.problems.length > 0 && ` · ${parsed.problems.length} skipped`}
                </div>
                {parsed.rows.length > 0 && <div style={{ marginTop: 8 }}><Summary ls={linesFrom(parsed.rows)} total={parsed.rows.length} /></div>}
                {parsed.problems.map(p => (
                  <div key={p.line + p.message} style={{ fontSize: 13, color: t.warn, marginTop: 4 }}>
                    {p.line > 0 ? `Line ${p.line}: ` : ''}{p.message}
                  </div>
                ))}
                <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                  {rows.length > 0 ? (
                    <>
                      <GhostButton disabled={parsed.rows.length === 0} onClick={() => takeParsed('add')}>Add to the plan</GhostButton>
                      <GhostButton disabled={parsed.rows.length === 0} onClick={() => takeParsed('replace')}>Replace the plan</GhostButton>
                    </>
                  ) : (
                    <GhostButton disabled={parsed.rows.length === 0} onClick={() => takeParsed('replace')}>Use these rows</GhostButton>
                  )}
                  <GhostButton onClick={() => setParsed(null)}>Cancel</GhostButton>
                </div>
              </div>
            )}

            {rows.length === 0 ? (
              <EmptyState title="No tasks planned yet"
                body="Upload your content calendar (Week, Day, Format, Content idea) or the template, add repeating tasks such as daily stories, or add tasks one by one." />
            ) : (
              <div data-testid="plan-rows" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {browse.bar}
                {browse.matching === 0 && (
                  <div style={{ fontSize: 13, color: t.text3, padding: '8px 0' }}>No tasks match. Try another week or line.</div>
                )}
                <div>
                {byWeek(browse.shown).filter(g => g.rows.length).map(g => (
                  <div key={g.w} data-testid={`plan-week-${g.w}`} style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 12, color: t.text3, padding: '6px 0' }}>
                      {weekLabel(g.w)} · {g.rows.length} task{g.rows.length === 1 ? '' : 's'}
                    </div>
                    <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
                      {g.rows.map(r => (
                        <RowCard key={r.key} row={r} month={month}
                          onChange={next => change(rows.map(x => x.key === r.key ? next : x))}
                          onRemove={() => change(rows.filter(x => x.key !== r.key))} />
                      ))}
                    </div>
                  </div>
                ))}
                </div>
                {browse.pager}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', position: 'sticky', bottom: 0, background: t.bg, padding: '10px 0' }}>
              <GhostButton disabled={busy || !dirty || rows.some(r => !r.title.trim())} onClick={save}>Save draft</GhostButton>
              <PrimaryButton disabled={busy || rows.length === 0 || rows.some(r => !r.title.trim())} onClick={submit}>
                Send for approval
              </PrimaryButton>
              {rows.some(r => !r.title.trim()) && (
                <span style={{ fontSize: 12, color: t.warn, alignSelf: 'center' }}>Every task needs a name.</span>
              )}
            </div>
          </>
        )}

        {/* ── Waiting: the rows, read-only, by week ── */}
        {plan?.status === 'submitted' && (
          <>
            <Summary ls={plan.lines} total={plan.rows.length} />
            {browse.bar}
            {byWeek(browse.shown).filter(g => g.rows.length).map(g => (
              <div key={g.w}>
                <div style={{ fontSize: 12, color: t.text3, padding: '6px 0' }}>{weekLabel(g.w)}</div>
                {g.rows.map(r => (
                  <div key={r.key} style={{ borderTop: `0.5px solid ${t.border}`, padding: '9px 0', fontSize: 14, color: t.text,
                    display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                    <span>{r.title}{r.duty ? <span style={{ color: t.text3 }}> · {r.duty}</span> : null}</span>
                    <span style={{ color: t.text3, whiteSpace: 'nowrap' }}>{dayChip(r.date)}</span>
                  </div>
                ))}
              </div>
            ))}
            {browse.pager}
          </>
        )}
      </div>
      {modal}
    </div>
  )
}
