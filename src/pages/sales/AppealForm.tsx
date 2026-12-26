import { useState } from 'react'
import type { LeavePart, LeaveRecord } from '../../types'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { localDateStr } from '../../utils/date'
import { PART_LABEL, buildClaim, clockOf, atTime, markedPart } from '../../attendance/appeals'
import { sendAppeal, useMidday } from '../../data/appeals'
import { ChipGroup, Field, GhostButton, inputStyle } from '../../components/ui'

const PARTS = (['whole', 'morning', 'afternoon'] as const).map(id => ({ id, label: PART_LABEL[id] }))

/**
 * "This is wrong", on an absence the app marked: which part of the day was
 * worked, from when to when, and what happened. The manager approves those
 * hours, so the form asks for hours rather than for the day back.
 */
export default function AppealForm({ leave, onDone, onCancel, alert }: {
  leave: LeaveRecord; onDone: () => void; onCancel: () => void
  /** For a send that failed: the form is gone by then, so it cannot say so itself. */
  alert: (message: string, detail?: string) => Promise<boolean>
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const midday = useMidday()
  const halfMarked = markedPart(leave) === 'morning'
  const [part, setPart] = useState<LeavePart | null>(halfMarked ? 'morning' : null)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [still, setStill] = useState(false)
  const [reason, setReason] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [sending, setSending] = useState(false)

  const today = localDateStr()
  // A full day claimed as the morning only is finished by definition.
  const mayBeWorking = leave.date === today && (halfMarked || part !== 'morning')
  const working = still && mayBeWorking

  const send = async () => {
    if (!appUser) return
    const out = buildClaim(leave, { part: halfMarked ? null : part, start, end, stillWorking: working, reason },
      { now: Date.now(), today, midday })
    if ('error' in out) { setProblem(out.error); return }
    setProblem(null); setSending(true)
    try {
      await sendAppeal(appUser, leave, out.claim, reason)
      onDone()
    } catch (e) {
      console.error('[AppealForm] send failed', e)
      void alert('Could not send your appeal', 'Check your connection and try again.')
    } finally { setSending(false) }
  }

  return (
    <div data-testid="appeal-form" style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 460 }}>
      {halfMarked ? (
        <div style={{ fontSize: 13, color: t.text2, lineHeight: 1.5 }}>
          The morning was marked. If you worked on past {clockOf(atTime(leave.date, midday))}, or are still working, this asks for the whole day.
        </div>
      ) : (
        <Field label="What did you work?" required missing={!part}>
          <ChipGroup options={PARTS} value={(part ?? '') as LeavePart} onChange={setPart} />
        </Field>
      )}

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 140px' }}>
          <Field label="Started at" required missing={!start}>
            <input type="time" aria-label="Started at" value={start} onChange={e => setStart(e.target.value)} style={inputStyle(t)} />
          </Field>
        </div>
        {!working && (
          <div style={{ flex: '1 1 140px' }}>
            <Field label="Finished at" required missing={!end}>
              <input type="time" aria-label="Finished at" value={end} onChange={e => setEnd(e.target.value)} style={inputStyle(t)} />
            </Field>
          </div>
        )}
      </div>
      {mayBeWorking && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, color: t.text, minHeight: 32, cursor: 'pointer' }}>
          <input type="checkbox" checked={still} onChange={e => setStill(e.target.checked)} />
          I'm still working today
        </label>
      )}

      <Field label="What happened" required missing={!reason.trim()}>
        <input
          value={reason}
          aria-label="What happened"
          onChange={e => setReason(e.target.value)}
          placeholder="Phone battery died · no signal at the godown · meeting arranged by phone"
          style={inputStyle(t, { missing: !reason.trim() })}
        />
      </Field>

      {problem && <div role="alert" style={{ fontSize: 13, color: t.warn }}>{problem}</div>}
      <div className="oc-wrap" style={{ gap: 10 }}>
        <GhostButton disabled={sending} onClick={() => void send()}>{sending ? 'Sending' : 'Send to my manager'}</GhostButton>
        <GhostButton disabled={sending} onClick={onCancel}>Cancel</GhostButton>
      </div>
    </div>
  )
}
