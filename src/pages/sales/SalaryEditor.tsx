import { useState } from 'react'
import type { AppUser, Salary } from '../../types'
import { useTheme } from '../../context/ThemeContext'
import { POLICY_START } from '../../attendance/leaveBalance'
import { withStep } from '../../attendance/pay'
import { saveSalary } from '../../data/pay'
import DateInput from '../../components/DateInput'
import { Field, GhostButton, inputStyle } from '../../components/ui'
import { rupees } from './PayBreakdown'

const nameOfMonth = (month: string) =>
  new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })

/** Set somebody's monthly salary, and the month it starts from. */
export default function SalaryEditor({ by, person, salary, month, onDone, alert }: {
  by: AppUser; person: AppUser; salary: Salary | undefined
  /** The month on screen: a new figure starts here unless changed. */
  month: string
  onDone: () => void
  alert: (message: string, detail?: string) => Promise<boolean>
}) {
  const { t } = useTheme()
  const steps = salary?.steps ?? []
  const [amount, setAmount] = useState('')
  const [from, setFrom] = useState(steps.length ? month : POLICY_START)
  const [busy, setBusy] = useState(false)
  const monthly = Math.round(Number(amount))
  const ok = /^\d{4}-\d{2}$/.test(from) && Number.isFinite(monthly) && monthly > 0 && monthly < 10_000_000

  const save = async (next: Salary['steps'], done: () => void) => {
    setBusy(true)
    try { await saveSalary(person, next); done() }
    catch (e) {
      console.error('[pay] could not save a salary', e)
      await alert('Could not save the salary', 'Check your connection and try again.')
    } finally { setBusy(false) }
  }

  return (
    <div data-testid="salary-editor" style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 460,
      border: `0.5px solid ${t.border2}`, borderRadius: 14, padding: 14 }}>
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        <Field label="Monthly salary (₹)">
          <input value={amount} onChange={e => setAmount(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric"
            aria-label="Monthly salary" placeholder="26000" style={inputStyle(t)} />
        </Field>
        <Field label="From">
          <DateInput type="month" value={from} onChange={setFrom} ariaLabel="From month" />
        </Field>
      </div>
      <div style={{ fontSize: 12.5, color: t.text3, lineHeight: 1.6 }}>
        It applies from the 1st of that month. Earlier months, and months already locked, do not change.
      </div>
      {steps.length > 0 && (
        <div>
          {[...steps].reverse().map(s => (
            <div key={s.from} style={{ display: 'flex', gap: 12, fontSize: 13, color: t.text2, lineHeight: 2 }}>
              <span style={{ flex: 1 }}>{rupees(s.monthly)} from {nameOfMonth(s.from)}, set by {s.byName}</span>
              <button className="oc-action" disabled={busy} onClick={() => save(steps.filter(x => x !== s), () => {})}
                style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.text3, cursor: 'pointer' }}>Remove</button>
            </div>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8 }}>
        <GhostButton disabled={!ok || busy}
          onClick={() => save(withStep(steps, { from, monthly, by: by.uid, byName: by.name, at: Date.now() }), onDone)}>
          {busy ? 'Saving' : 'Save salary'}
        </GhostButton>
        <GhostButton disabled={busy} onClick={onDone}>Close</GhostButton>
      </div>
    </div>
  )
}
