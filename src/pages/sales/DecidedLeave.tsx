import { useMemo } from 'react'
import type { LeaveRecord } from '../../types'
import { useTheme } from '../../context/ThemeContext'
import { PART_LABEL, answersOf, claimText } from '../../attendance/appeals'
import { EmptyState, Section } from '../../components/ui'
import { ScrollList } from '../../components/FilterBox'

const day = (d: string) => new Date(d + 'T00:00:00')
  .toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' })
const when = (at: number) => new Date(at)
  .toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Every leave request and appeal somebody has answered, newest answer first. */
export default function DecidedLeave({ leaves }: { leaves: LeaveRecord[] }) {
  const { t } = useTheme()
  const answers = useMemo(() => answersOf(leaves), [leaves])
  if (answers.length === 0) return (
    <EmptyState title="Nothing decided yet" body="Leave requests and appeals show here once somebody has answered them." />
  )
  return (
    <Section label={`Decided · ${answers.length}`}>
      <ScrollList count={answers.length} label="decisions">
        <div data-testid="decided-list" style={{ borderBottom: `0.5px solid ${t.border}` }}>
          {answers.map(a => {
            // The approver's own finish, or half of the claim: the hours that count.
            const d = a.decision
            const differs = !!d && !!a.claim && d.part !== 'none' && d.startAt !== undefined
              && (d.startAt !== a.claim.startAt || d.endAt !== a.claim.endAt)
            return (
              <div key={a.key} data-testid={`decided-${a.leave.id}`} style={{ borderTop: `0.5px solid ${t.border}`, padding: '14px 0' }}>
                <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>{a.leave.name}</div>
                <div style={{ fontSize: 13, color: t.text3, marginTop: 3 }}>
                  {day(a.leave.date)}{a.to ? ` to ${day(a.to)}` : ''} · {a.length} · {a.kind === 'request' ? 'Leave request'
                    : a.leave.autoMarked ? 'Appeal against an automatic absence' : 'Cancellation request'}
                </div>
                {a.claim && (
                  <div style={{ fontSize: 13, color: t.text2, marginTop: 6 }}>{PART_LABEL[a.claim.part]} · {claimText(a.claim)}</div>
                )}
                {a.reason && (
                  <div style={{ fontSize: 13, color: t.text2, marginTop: 4, lineHeight: 1.5 }}>
                    {a.kind === 'appeal' ? `${a.leave.name.split(' ')[0]} said: ` : 'Reason: '}{a.reason}
                  </div>
                )}
                <div style={{ fontSize: 14, color: a.approved ? t.good : t.warn, marginTop: 6 }}>
                  {a.result}
                  {differs && <span style={{ color: t.text3 }}> · hours approved: {claimText(d as { startAt: number; endAt?: number }).replace('claimed ', '')}</span>}
                </div>
                <div style={{ fontSize: 12, color: t.text3, marginTop: 3 }}>{a.byName} · {when(a.at)}</div>
              </div>
            )
          })}
        </div>
      </ScrollList>
    </Section>
  )
}
