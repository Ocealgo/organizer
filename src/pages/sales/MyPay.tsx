import { useMemo, useState } from 'react'
import type { AppUser, DutySession, Holiday, LeaveRecord } from '../../types'
import { useTheme } from '../../context/ThemeContext'
import { POLICY_START, daysWord } from '../../attendance/leaveBalance'
import { figuresOf, monthPay, salaryIn } from '../../attendance/pay'
import { useMyPay, useSweepCovers } from '../../data/pay'
import { LopDays } from './LopDays'
import PayBreakdown from './PayBreakdown'

/** Somebody's own pay for the month on screen. The amount is covered until asked for: phones get looked over. */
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
    const pay = monthPay(me, month, { today, sessions, leaves, holidays, punchesIn: covers(me) })
    return { pay, figures: monthly === null ? null : figuresOf(monthly, month, pay, me.joinedOn) }
  }, [me, month, today, sessions, leaves, holidays, covers, monthly])
  const say = (text: string) => <div data-testid="my-pay" style={{ fontSize: 13.5, color: t.text2, lineHeight: 1.6 }}>{text}</div>
  if (month < POLICY_START) return say('Salary details start in January 2027.')
  if (month > today.slice(0, 7)) return say('This month has not started yet.')
  const figures = locked ?? live.figures
  if (!figures) return (
    <div data-testid="my-pay" style={{ maxWidth: 460, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 13.5, color: t.text2, lineHeight: 1.6 }}>Your salary has not been added yet. Ask your admin.</div>
      <LopDays lines={live.pay.lines} onOpen={onOpen} />
    </div>
  )

  const current = month === today.slice(0, 7)
  const lop = locked?.lop ?? live.pay.lop
  const name = new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long' })
  return (
    <div data-testid="my-pay" style={{ maxWidth: 460, background: t.card, border: `1px solid ${t.cardBorder}`,
                                       borderRadius: 18, boxShadow: t.shadow }}>
      <button className="oc-action" aria-expanded={shown} onClick={() => setShown(s => !s)}
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, width: '100%', padding: '14px 16px',
                 background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', color: t.text }}>
        <span>
          <span style={{ display: 'block', fontSize: 15, fontWeight: 500 }}>My salary for {name}</span>
          <span style={{ display: 'block', fontSize: 13, color: t.text3, marginTop: 3 }}>
            <span style={{ color: lop ? t.warn : t.text3 }}>{lop ? daysWord(lop) : 'No'} Loss of Pay{current ? ' so far' : ''}</span>
            {' · '}{shown ? 'Tap to hide' : 'Tap to see your salary'}
          </span>
        </span>
        <span aria-hidden style={{ fontSize: 20, lineHeight: 1, color: t.text3, transform: shown ? 'rotate(90deg)' : undefined }}>›</span>
      </button>
      {shown && (
        <div style={{ padding: '0 16px 16px' }}>
          <div style={{ fontSize: 13, color: locked ? t.good : t.text3, marginBottom: 8 }}>
            {locked ? 'Final' : current ? 'Estimate, up to today' : 'Estimate, until the month is checked'}
          </div>
          <PayBreakdown figures={figures} lines={locked ? locked.lines : live.pay.lines} onOpen={onOpen} />
          {!locked && live.pay.check.length > 0 && (
            <div style={{ fontSize: 13, color: t.text3, marginTop: 10, lineHeight: 1.6 }}>
              {live.pay.check.length} {live.pay.check.length === 1 ? 'day has' : 'days have'} no record. Tell your manager if you worked or were on leave.
            </div>
          )}
        </div>
      )}
    </div>
  )
}
