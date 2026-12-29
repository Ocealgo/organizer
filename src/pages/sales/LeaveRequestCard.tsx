import { useState } from 'react'
import type { AppUser, LeaveRecord } from '../../types'
import { useTheme } from '../../context/ThemeContext'
import { useAuth } from '../../context/AuthContext'
import { isAdminRole } from '../../auth/permissions'
import {
  CATEGORY_LABEL, POLICY_START, balanceOf, categoryOf, creditsFrom, daysWord, lengthOf,
} from '../../attendance/leaveBalance'
import type { LeaveGroup } from '../../attendance/leaveBalance'
import { answerCancel, approveRequest, costOf, datesText, rejectRequest } from '../../data/leave'
import { fmtDays } from '../../attendance/attendance'
import { localDateStr } from '../../utils/date'
import { GhostButton, inputStyle } from '../../components/ui'

/** One request waiting for an answer, however many days it is, with what saying yes costs. */
export default function LeaveRequestCard({ group, person, leaves, holidays, confirm, alert }: {
  group: LeaveGroup
  person: AppUser | undefined
  leaves: LeaveRecord[]
  holidays: ReadonlySet<string>
  confirm: (message: string, detail?: string, label?: string) => Promise<boolean>
  alert: (message: string, detail?: string) => Promise<boolean>
}) {
  const { t } = useTheme()
  const { appUser } = useAuth()
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const l = group.first
  const cancelling = l.status === 'unmark_requested'
  const cat = categoryOf(l) ?? 'EL'
  const today = localDateStr()
  const inPolicy = group.to.slice(0, 7) >= POLICY_START
  const plan = costOf(group, person, leaves, holidays)
  const mine = leaves.filter(x => x.uid === l.uid)
  const left = balanceOf(cat, creditsFrom(person ?? {}), mine, holidays, today).available
  const blocked = plan.needsAdmin.length > 0 && !isAdminRole(appUser)
  const what = `${l.name} · ${datesText(group.from, group.to)} · ${lengthOf(group)}`

  const run = async (fn: () => Promise<string | null | void>) => {
    setBusy(true)
    try {
      const stopped = await fn()
      if (stopped) await alert('Not approved', stopped)
    } catch (e: any) {
      await alert('Could not save that', e?.code === 'permission-denied'
        ? 'This request is not yours to answer.' : 'Check your connection and try again.')
    } finally { setBusy(false) }
  }
  const approve = async () => {
    if (!await confirm('Approve this leave?', `${what}\n${CATEGORY_LABEL[cat]}`
      + (plan.lop ? `\n\n${daysWord(plan.lop)} of it is Loss of Pay.` : ''), 'Approve')) return
    await run(() => approveRequest(appUser!, group, person, holidays))
  }
  const answer = async (remove: boolean) => {
    if (!await confirm(remove ? 'Remove this leave?' : 'Keep this leave?',
      remove ? `${what}\n\nThe days go back to their balance.` : `${what}\n\nThe leave stays approved.`,
      remove ? 'Remove it' : 'Keep it')) return
    await run(() => answerCancel(appUser!, group, remove))
  }

  return (
    <div data-testid={`leave-request-${l.id}`} style={{ borderTop: `0.5px solid ${t.border}`, padding: '16px 0' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>{l.name}</div>
          <div style={{ fontSize: 13, color: t.text3, marginTop: 3 }}>
            {datesText(group.from, group.to)} · {lengthOf(group)} · {CATEGORY_LABEL[cat]}
            {!l.category && l.reason ? ` · ${l.reason}` : ''}
          </div>
          {l.note && !l.autoMarked && <div style={{ fontSize: 13, color: t.text2, marginTop: 6, lineHeight: 1.5 }}>{l.name.split(' ')[0]} says: {l.note}</div>}
          {!cancelling && inPolicy && (
            <div data-testid="request-cost" style={{ fontSize: 13, color: plan.lop ? t.warn : t.text2, marginTop: 6 }}>
              {plan.lop ? `${plan.paid ? `${daysWord(plan.paid)} paid, ` : ''}${daysWord(plan.lop)} Loss of Pay` : 'Paid in full'}
              {today.slice(0, 7) >= POLICY_START && ` · ${fmtDays(left)} available now`}
            </div>
          )}
          {!cancelling && plan.needsAdmin.map(x => <div key={x} style={{ fontSize: 13, color: t.warn, marginTop: 4 }}>{x}</div>)}
        </div>
        {!rejecting && (
          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            {cancelling ? <>
              <GhostButton onClick={() => answer(true)} disabled={busy}>Remove</GhostButton>
              <GhostButton onClick={() => answer(false)} disabled={busy}>Keep</GhostButton>
            </> : <>
              {!blocked && <GhostButton onClick={approve} disabled={busy}>Approve</GhostButton>}
              <GhostButton onClick={() => setRejecting(true)} disabled={busy}>Reject</GhostButton>
            </>}
          </div>
        )}
      </div>
      {rejecting && (
        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 460 }}>
          <input autoFocus value={reason} onChange={e => setReason(e.target.value)} maxLength={200} aria-label="Why not"
            placeholder={`Why not? ${l.name.split(' ')[0]} will see this`} style={inputStyle(t)} />
          <div style={{ display: 'flex', gap: 8 }}>
            <GhostButton onClick={() => run(() => rejectRequest(appUser!, group, reason))} disabled={busy || !reason.trim()}>Reject leave</GhostButton>
            <GhostButton onClick={() => { setRejecting(false); setReason('') }} disabled={busy}>Back</GhostButton>
          </div>
        </div>
      )}
    </div>
  )
}
