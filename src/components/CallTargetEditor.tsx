import { useState } from 'react'
import type { AppUser, CallPeriod, CallTarget } from '../types'
import { callTargetPeriod, CALL_PERIOD_LABEL, CALL_PERIOD_PER } from '../types'
import { useTheme } from '../context/ThemeContext'
import { saveCallTarget } from '../data/callTargets'
import { MonthRecord, PeriodProgress, targetText, progressText, recordText } from '../data/callFunnel'
import { ChipGroup, Field, GhostButton, inputStyle } from './ui'

type Choice = CallPeriod | 'none'

/**
 * The Calls part of a person's card on Planner → Targets: their call target
 * for the month and how they stand on it, and, for whoever may set it, the
 * period (daily, weekly, monthly, or no target) and the two numbers.
 *
 * Saved on its own, apart from the packet target on the same card: the two
 * are set under different rules, and one Save for both would fail halfway for
 * a manager on a rep who does not report to them.
 */
export default function CallTargetEditor({ person, month, viewer, target, progress, record, canEdit }: {
  person: Pick<AppUser, 'uid' | 'name'>
  month: string
  viewer: AppUser
  target?: CallTarget
  /** Where they stand now (today, this week, this month). Null with no target, or a month not current. */
  progress: PeriodProgress | null
  record: MonthRecord | null
  canEdit: boolean
}) {
  const { t } = useTheme()
  const set = !!target && (target.calls > 0 || target.orders > 0)
  const [choice, setChoice] = useState<Choice>(set ? callTargetPeriod(target!) : 'none')
  const [calls, setCalls] = useState(set && target!.calls ? String(target!.calls) : '')
  const [orders, setOrders] = useState(set && target!.orders ? String(target!.orders) : '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ text: string; warn: boolean } | null>(null)

  const num = (s: string) => (s.trim() === '' ? 0 : Number(s))
  const empty = num(calls) === 0 && num(orders) === 0
  const dirty = set
    ? choice === 'none' || choice !== callTargetPeriod(target!) || num(calls) !== target!.calls || num(orders) !== target!.orders
    : choice !== 'none' && !empty
  const blocker = choice !== 'none' && empty ? 'Give a number of calls, orders, or both.' : null

  async function save() {
    setBusy(true); setMsg(null)
    try {
      await saveCallTarget(person, month,
        choice === 'none' ? null : { period: choice, calls: num(calls), orders: num(orders) }, viewer)
      setMsg({ text: choice === 'none' ? 'Call target removed.' : 'Call target saved.', warn: false })
    } catch (e: any) {
      console.error('[CallTargetEditor] could not save', e)
      setMsg({ text: e?.message || 'Could not save the call target.', warn: true })
    } finally { setBusy(false) }
  }

  const per = choice === 'none' ? '' : CALL_PERIOD_PER[choice]
  const box = (label: string, value: string, onChange: (v: string) => void) => (
    <div style={{ width: 150 }}>
      <Field label={label}>
        <input inputMode="numeric" aria-label={label} value={value} placeholder="0"
          onChange={e => onChange(e.target.value.replace(/\D/g, '').slice(0, 5))} style={inputStyle(t)} />
      </Field>
    </div>
  )

  return (
    <div data-testid={`call-target-${person.uid}`} style={{ borderTop: `0.5px solid ${t.border}`, paddingTop: 12,
      display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>
        <div style={{ fontSize: 13, fontWeight: 500, color: t.text }}>Calls</div>
        <div data-testid="call-target-status" style={{ fontSize: 13, color: t.text3, marginTop: 3, lineHeight: 1.6 }}>
          {set
            ? [targetText(target!), progress ? progressText(progress) : '', record ? recordText(record) : '']
                .filter(Boolean).join(' · ')
            : 'No call target'}
          {set && target!.setByName ? ` · set by ${target!.setByName}` : ''}
        </div>
      </div>

      {canEdit ? (
        <>
          <ChipGroup<Choice> value={choice} onChange={c => { setChoice(c); setMsg(null) }}
            options={[
              ...(['day', 'week', 'month'] as CallPeriod[]).map(p => ({ id: p as Choice, label: CALL_PERIOD_LABEL[p] })),
              { id: 'none' as Choice, label: 'No target' },
            ]} />
          {choice !== 'none' && (
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              {box(`Calls ${per}`, calls, setCalls)}
              {box(`Orders ${per}`, orders, setOrders)}
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <GhostButton onClick={save} disabled={busy || !dirty || !!blocker}>
              {busy ? 'Saving…' : 'Save calls'}
            </GhostButton>
            <span style={{ fontSize: 12, color: msg?.warn || (!msg && blocker) ? t.warn : t.text3, lineHeight: 1.5 }}>
              {msg?.text ?? (blocker ? blocker
                : choice === 'day' ? 'Counted on working days: not Sundays, holidays or full-day leave.'
                : choice === 'week' ? 'Monday to Sunday.'
                : 'Calls count every call and message, answered or not.')}
            </span>
          </div>
        </>
      ) : (
        <div style={{ fontSize: 12, color: t.text3 }}>
          Only an admin sets this: {person.name.split(' ')[0]} does not report to you.
        </div>
      )}
    </div>
  )
}
