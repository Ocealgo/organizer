import { useState } from 'react'
import type { AppUser, LeavePart, LeaveRecord } from '../../types'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { localDateStr } from '../../utils/date'
import { PART_LABEL, atTime, claimText, clockOf, markedPart, needsFinish } from '../../attendance/appeals'
import { approveClaim, rejectClaim } from '../../data/appeals'
import { Field, GhostButton, PrimaryButton, inputStyle } from '../../components/ui'

const longDate = (d: string) => new Date(d + 'T00:00:00')
  .toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })

/**
 * An appeal with a claim, waiting on a decision: the hours claimed, why, and
 * Approve, Only half or Reject. Half is offered on a whole-day claim; a claim
 * for one half already is one.
 */
export default function AppealDecision({ leave, person, midday, confirm, alert }: {
  leave: LeaveRecord
  person: AppUser | undefined
  midday: string
  confirm: (message: string, detail?: string, confirmLabel?: string) => Promise<boolean>
  /**
   * For a save that failed. The row goes as soon as the answer is given and
   * comes back if the server refuses it, so a message kept in the row is lost.
   */
  alert: (message: string, detail?: string) => Promise<boolean>
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const [halves, setHalves] = useState(false)
  const [finish, setFinish] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const claim = leave.claim!
  const askFinish = needsFinish(leave, 'whole', localDateStr())

  const run = async (work: () => Promise<string | null | void>) => {
    setBusy(true); setProblem(null)
    try {
      const stopped = await work()
      if (stopped) setProblem(stopped)
    } catch (e: any) {
      console.error('[AppealDecision] failed', e)
      void alert('Could not save the answer', e?.code === 'permission-denied'
        ? 'It was refused. Somebody may have answered it already, or it is not yours to answer.'
        : 'Check your connection and try again.')
    } finally { setBusy(false) }
  }

  const approve = async (part: LeavePart) => {
    if (needsFinish(leave, part, localDateStr()) && !finish) { setProblem('Add the time they finished first.'); return }
    const rest = part === 'whole' ? 'They are marked present for the day.'
      : part === 'morning' ? 'The morning counts as worked.' : 'The afternoon counts as worked.'
    if (!await confirm(part === 'whole' ? 'Approve the whole day?' : `Approve the ${part}?`,
      `${leave.name} · ${longDate(leave.date)} · ${claimText(claim)}\n\n${rest}`, 'Approve')) return
    await run(() => approveClaim(appUser!, leave, part, { role: person?.role, finish: finish || undefined, midday }))
  }

  const reject = async () => {
    if (!await confirm('Reject this appeal?',
      `${leave.name} · ${longDate(leave.date)}\n\nThe ${leave.leaveType === 'half_day' ? 'half day' : 'full day'} stays.`, 'Reject')) return
    await run(() => rejectClaim(appUser!, leave))
  }

  return (
    <div data-testid={`appeal-${leave.id}`} style={{ borderTop: `0.5px solid ${t.border}`, padding: '16px 0' }}>
      <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>{leave.name}</div>
      <div style={{ fontSize: 13, color: t.text3, marginTop: 3 }}>
        {longDate(leave.date)} · {markedPart(leave) === 'morning' ? 'Morning' : 'Full day'} marked automatically
      </div>
      <div style={{ fontSize: 14, color: t.text, marginTop: 8, lineHeight: 1.5 }}>
        {PART_LABEL[claim.part]} · {claimText(claim)}
      </div>
      {leave.unmarkReason && (
        <div style={{ fontSize: 13, color: t.text2, marginTop: 4, lineHeight: 1.55 }}>
          {leave.name.split(' ')[0]} says: {leave.unmarkReason}
        </div>
      )}

      {askFinish && (
        <div style={{ marginTop: 12, maxWidth: 260 }}>
          <Field label="They finished at" note="They were still working when they sent this. Not needed to approve only the morning.">
            <input type="time" aria-label="They finished at" value={finish} onChange={e => setFinish(e.target.value)} style={inputStyle(t)} />
          </Field>
        </div>
      )}

      {problem && <div role="alert" style={{ fontSize: 13, color: t.warn, marginTop: 10 }}>{problem}</div>}

      <div className="oc-wrap" style={{ gap: 10, marginTop: 12 }}>
        <PrimaryButton disabled={busy} onClick={() => void approve(claim.part)}>{busy ? 'Saving' : 'Approve'}</PrimaryButton>
        {claim.part === 'whole' && (
          <GhostButton disabled={busy} onClick={() => setHalves(h => !h)}>Only half</GhostButton>
        )}
        <GhostButton disabled={busy} onClick={() => void reject()}>Reject</GhostButton>
      </div>
      {halves && (
        <div className="oc-wrap" style={{ gap: 10, marginTop: 10, alignItems: 'center' }}>
          <span style={{ fontSize: 13, color: t.text3 }}>Approve only the</span>
          <GhostButton disabled={busy} onClick={() => void approve('morning')}>Morning</GhostButton>
          <GhostButton disabled={busy} onClick={() => void approve('afternoon')}>Afternoon</GhostButton>
          <span style={{ fontSize: 13, color: t.text3 }}>The afternoon starts at {clockOf(atTime(leave.date, midday))}.</span>
        </div>
      )}
    </div>
  )
}
