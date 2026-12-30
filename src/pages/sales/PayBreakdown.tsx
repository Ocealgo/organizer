import type { LopLine, PayFigures } from '../../types'
import { fmtDays } from '../../attendance/attendance'
import { useTheme } from '../../context/ThemeContext'
import { LopDays } from './LopDays'
import { PAY_DAYS } from '../../attendance/pay'

export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`

/** A month's pay, line by line. The same for whoever pays it and whoever is paid. */
export default function PayBreakdown({ figures: f, lines, onOpen }: {
  figures: PayFigures; lines: LopLine[]
  /** Go to the leave a day comes from. */
  onOpen?: (leaveId: string) => void
}) {
  const { t } = useTheme()
  const perDay = (f.monthly / PAY_DAYS).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const row = (label: string, value: string, strong = false) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, fontSize: strong ? 15 : 13.5, lineHeight: 1.8,
                  fontWeight: strong ? 600 : 400, color: strong ? t.text : t.text2 }}>
      <span>{label}</span><span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{value}</span>
    </div>
  )
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>
        {row('Salary', rupees(f.monthly))}
        {f.employedDays < f.daysInMonth && row(`For ${f.employedDays} ${f.employedDays === 1 ? 'day' : 'days'}, from the day they joined`, rupees(f.base))}
        {row(`Loss of Pay, ${fmtDays(f.lop)} ${f.lop > 0 && f.lop <= 1 ? 'day' : 'days'}`, f.deduction ? `−${rupees(f.deduction)}` : '₹0')}
        <div style={{ borderTop: `0.5px solid ${t.border}`, marginTop: 6, paddingTop: 6 }}>
          {row('After Loss of Pay', rupees(f.net), true)}
        </div>
      </div>
      <div style={{ fontSize: 12.5, color: t.text3, lineHeight: 1.6 }}>
        {f.nothing ? 'No work and no paid leave this month, so there is no salary for it.'
          : `One day is ₹${perDay}: the monthly salary ÷ ${PAY_DAYS}, in every month.`}
      </div>
      <LopDays lines={lines} onOpen={onOpen} />
    </div>
  )
}
