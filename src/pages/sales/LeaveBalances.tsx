import type { AppUser, LeaveCategory, LeaveRecord } from '../../types'
import { useTheme } from '../../context/ThemeContext'
import { CATEGORY_LABEL, POLICY_START, balanceOf, creditsFrom } from '../../attendance/leaveBalance'
import { fmtDays } from '../../attendance/attendance'

/** Somebody's EL and SL: what is left, and where the rest went. */
export default function LeaveBalances({ person, leaves, holidays, today }: {
  person: AppUser; leaves: LeaveRecord[]; holidays: ReadonlySet<string>; today: string
}) {
  const { t } = useTheme()
  if (today.slice(0, 7) < POLICY_START) return (
    <div data-testid="leave-balances" style={{ fontSize: 13.5, color: t.text2, lineHeight: 1.6 }}>
      Leave balances start on 1 January 2027. You then get 1 day of earned leave and 1 of sick leave every month.
    </div>
  )
  const from = creditsFrom(person)
  return (
    <div data-testid="leave-balances" style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
      {(['EL', 'SL'] as LeaveCategory[]).map(cat => {
        const b = balanceOf(cat, from, leaves, holidays, today)
        const rows: [string, number, boolean?][] = [
          ['Credited this year', b.credited],
          ...(b.carried ? [['From last year', b.carried] as [string, number]] : []),
          ['Used', b.used],
          ...(b.booked ? [['Booked ahead', b.booked] as [string, number]] : []),
          ...(b.waiting ? [['Awaiting approval', b.waiting, true] as [string, number, boolean]] : []),
          ...(b.lop ? [['Loss of Pay', b.lop, true] as [string, number, boolean]] : []),
        ]
        return (
          <div key={cat} data-testid={`balance-${cat}`} style={{
            background: t.card, border: `1px solid ${t.cardBorder}`, borderRadius: 18, boxShadow: t.shadow, padding: '14px 16px',
          }}>
            <div style={{ fontSize: 13.5, fontWeight: 500, color: t.text2 }}>{CATEGORY_LABEL[cat]}</div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, margin: '4px 0 8px' }}>
              <span data-testid={`available-${cat}`} style={{ fontSize: 28, fontWeight: 600, color: t.text }}>{fmtDays(b.available)}</span>
              <span style={{ fontSize: 13, color: t.text3 }}>available now</span>
            </div>
            {rows.map(([label, n, warn]) => (
              <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13,
                                        color: warn ? t.warn : t.text3, lineHeight: 1.7 }}>
                <span>{label}</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtDays(n)}</span>
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
}
