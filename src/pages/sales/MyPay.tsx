import { useMemo, useState } from 'react'
import type { AppUser, DutySession, Holiday, LeaveRecord } from '../../types'
import { useTheme } from '../../context/ThemeContext'
import { POLICY_START } from '../../attendance/leaveBalance'
import { figuresOf, monthPay, salaryIn } from '../../attendance/pay'
import { useMyPay, useSweepCovers } from '../../data/pay'
import { GhostButton, Section } from '../../components/ui'
import PayBreakdown from './PayBreakdown'

/** Somebody's own pay for the month on screen. Covered until asked for: phones get looked over. */
export default function MyPay({ me, month, today, sessions, leaves, holidays, onOpen }: {
  me: AppUser; month: string; today: string
  sessions: DutySession[]; leaves: LeaveRecord[]; holidays: Holiday[]
  onOpen: (leaveId: string) => void
}) {
  const { t } = useTheme()
  const [shown, setShown] = useState(false)
  const { salary, months } = useMyPay(me.uid)
  const covers = useSweepCovers()
  const locked = months.find(m => m.month === month)
  const monthly = salaryIn(salary ?? undefined, month)
  const live = useMemo(() => {
    if (monthly === null) return null
    const pay = monthPay(me, month, { today, sessions, leaves, holidays, punchesIn: covers(me) })
    return { pay, figures: figuresOf(monthly, month, pay, me.joinedOn) }
  }, [me, month, today, sessions, leaves, holidays, covers, monthly])
  if (month < POLICY_START || month > today.slice(0, 7) || (!locked && !live)) return null

  return (
    <Section label="Pay" right={<GhostButton onClick={() => setShown(s => !s)}>{shown ? 'Hide' : 'Show'}</GhostButton>}>
      <div data-testid="my-pay" style={{ maxWidth: 460 }}>
        {!shown ? <div style={{ fontSize: 13, color: t.text3 }}>Your salary and any Loss of Pay for this month.</div> : <>
          <div style={{ fontSize: 13, color: locked ? t.good : t.text3, marginBottom: 8 }}>
            {locked ? 'Final' : month === today.slice(0, 7) ? 'Estimate, up to today' : 'Estimate, until the month is checked'}
          </div>
          <PayBreakdown figures={locked ?? live!.figures} lines={locked ? locked.lines : live!.pay.lines} onOpen={onOpen} />
          {!locked && live!.pay.check.length > 0 && (
            <div style={{ fontSize: 13, color: t.text3, marginTop: 10, lineHeight: 1.6 }}>
              {live!.pay.check.length} {live!.pay.check.length === 1 ? 'day has' : 'days have'} no record. Tell your manager if you worked or were on leave.
            </div>
          )}
        </>}
      </div>
    </Section>
  )
}
