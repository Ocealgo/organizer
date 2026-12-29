import { useMemo, useState } from 'react'
import type { AppUser, LeaveCategory, LeaveHalf, LeaveRecord } from '../../types'
import { useTheme } from '../../context/ThemeContext'
import {
  CATEGORY_LABEL, POLICY_START, addDays, creditsFrom, daysWord, needsReason, planRequest, workingDays,
} from '../../attendance/leaveBalance'
import type { RequestForm } from '../../attendance/leaveBalance'
import { datesText, sendRequest, useMorningCutoff } from '../../data/leave'
import { localDateStr, localTimeStr } from '../../utils/date'
import DateInput from '../../components/DateInput'
import { ChipGroup, Field, Note, PrimaryButton, inputStyle } from '../../components/ui'

const HINT: Record<LeaveCategory, string> = {
  EL: 'For personal work, family needs and planned breaks.',
  SL: 'For your own illness or treatment.',
}

/** Ask for leave: what kind, which days, and what it will cost before it is sent. */
export default function LeaveRequestForm({ me, leaves, holidays, confirm, alert }: {
  me: AppUser
  leaves: LeaveRecord[]
  /** Date → name. */
  holidays: ReadonlyMap<string, string>
  confirm: (message: string, detail?: string, label?: string) => Promise<boolean>
  alert: (message: string, detail?: string) => Promise<boolean>
}) {
  const { t } = useTheme()
  const today = localDateStr()
  const cutoff = useMorningCutoff()
  /** The first day that can still be asked for. */
  const firstOpen = () => {
    const from = localTimeStr() < cutoff ? today : addDays(today, 1)
    return workingDays(from, addDays(from, 14), new Set(holidays.keys()))[0] ?? from
  }
  const [category, setCategory] = useState<LeaveCategory | ''>('')
  const [length, setLength] = useState<'full' | 'half'>('full')
  const [half, setHalf] = useState<LeaveHalf>('morning')
  /** Empty until picked, so the default follows the holidays once they load. */
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)

  const start = from || firstOpen()
  const end = length === 'half' || !to || to < start ? start : to
  const creditMonth = creditsFrom(me)
  const work = (cat: LeaveCategory) => {
    const form: RequestForm = { category: cat, from: start, to: end, ...(length === 'half' ? { half } : {}) }
    return { form, result: planRequest(form, creditMonth, leaves, holidays, { today, now: localTimeStr(), cutoff }) }
  }
  const { result } = useMemo(() => work(category || 'EL'),
    [category, start, end, length, half, leaves, holidays, cutoff, today, creditMonth])
  const problem = 'error' in result && (category || !/notice/.test(result.error)) ? result.error : null
  const plan = 'plan' in result ? result.plan : null
  const reasonDue = !!category && needsReason({ category, to: end }, today)

  const send = async () => {
    if (!category || sending) return
    // Worked out again on the click: the cutoff may have passed since the last look.
    const { form, result: now } = work(category)
    if (needsReason(form, localDateStr()) && !note.trim()) return
    if ('error' in now) { await alert('Cannot send this', now.error); return }
    const p = now.plan
    const ok = await confirm(
      `Request ${length === 'half' ? `a half day (${half})` : daysWord(p.total)} of ${CATEGORY_LABEL[category].toLowerCase()}?`,
      datesText(p.days[0].date, p.days[p.days.length - 1].date)
        + (p.lop ? `\n\n${daysWord(p.lop)} will be Loss of Pay, deducted from your salary.` : '')
        + `\n\n${p.needsAdmin.length ? 'An admin' : 'Your manager'} approves it before it takes effect.`,
      'Send request')
    if (!ok) return
    setSending(true)
    try {
      await sendRequest(me, form, p, note)
      setCategory(''); setLength('full'); setFrom(''); setTo(''); setNote('')
    } catch (e) {
      console.error('Leave request failed:', e)
      await alert('Could not send the request', 'Check your connection and try again.')
    } finally { setSending(false) }
  }

  return (
    <div data-testid="leave-form" style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 460 }}>
      <Field label="Type" required missing={!category} note={category ? HINT[category] : undefined}>
        <ChipGroup value={category as LeaveCategory} onChange={setCategory}
          options={[{ id: 'EL', label: CATEGORY_LABEL.EL }, { id: 'SL', label: CATEGORY_LABEL.SL }]} />
      </Field>

      <Field label="How long">
        <ChipGroup value={length} onChange={setLength}
          options={[{ id: 'full', label: 'Full day' }, { id: 'half', label: 'Half day' }]} />
      </Field>
      {length === 'half' && (
        <Field label="Which half">
          <ChipGroup value={half} onChange={setHalf}
            options={[{ id: 'morning', label: 'Morning' }, { id: 'afternoon', label: 'Afternoon' }]} />
        </Field>
      )}

      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: length === 'half' ? '1fr' : 'repeat(auto-fit, minmax(170px, 1fr))' }}>
        <Field label={length === 'half' ? 'Date' : 'First day'}>
          <DateInput type="date" value={start} min={today} onChange={setFrom} ariaLabel={length === 'half' ? 'Date' : 'First day'} />
        </Field>
        {length === 'full' && (
          <Field label="Last day">
            <DateInput type="date" value={end} min={start} onChange={setTo} ariaLabel="Last day" />
          </Field>
        )}
      </div>

      <Field label={reasonDue ? 'Reason' : 'Note (optional)'} required={reasonDue} missing={!note.trim()}
        note={reasonDue ? 'Sick leave later than tomorrow needs a reason. Your manager will see it.' : undefined}>
        <input value={note} onChange={e => setNote(e.target.value)} maxLength={200} aria-label={reasonDue ? 'Reason' : 'Note'}
          placeholder={reasonDue ? 'An operation, a treatment, a doctor\'s advice' : 'Anything your manager should know'} style={inputStyle(t)} />
      </Field>

      {problem ? <div data-testid="leave-problem" style={{ fontSize: 13, color: t.warn }}>{problem}</div>
        : category && plan && (
          <Note tone={plan.lop ? 'warn' : 'plain'}>
            <div data-testid="leave-cost">
              {daysWord(plan.total)}
              {plan.days[0].date.slice(0, 7) < POLICY_START ? ' of leave'
                : !plan.lop ? ` from your ${CATEGORY_LABEL[category].toLowerCase()}`
                : plan.paid ? `: ${daysWord(plan.paid)} paid, ${daysWord(plan.lop)} Loss of Pay` : ': Loss of Pay, there is no balance left'}
              . Sundays and holidays are not counted.
            </div>
            {plan.needsAdmin.map(x => <div key={x} style={{ marginTop: 4 }}>{x}</div>)}
          </Note>
        )}

      <div>
        <PrimaryButton onClick={send} disabled={!category || !plan || sending || (reasonDue && !note.trim())}>{sending ? 'Sending' : 'Send request'}</PrimaryButton>
      </div>
    </div>
  )
}
