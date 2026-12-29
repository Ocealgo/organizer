import type { AppUser, LeaveRecord } from '../../types'
import { useTheme } from '../../context/ThemeContext'
import { POLICY_START, balanceOf, creditsFrom } from '../../attendance/leaveBalance'
import type { Balance } from '../../attendance/leaveBalance'
import { fmtDays } from '../../attendance/attendance'
import { EmptyState, Section } from '../../components/ui'

const COLUMNS: { head: string; title: string; of: (el: Balance, sl: Balance) => number; key?: boolean; warn?: boolean }[] = [
  { head: 'EL left', title: 'Earned leave that can be taken now', of: el => el.available, key: true },
  { head: 'EL used', title: 'Paid earned leave taken this year', of: el => el.used },
  { head: 'EL booked', title: 'Earned leave approved for later this year', of: el => el.booked },
  { head: 'SL left', title: 'Sick leave that can be taken now', of: (_, sl) => sl.available, key: true },
  { head: 'SL used', title: 'Paid sick leave taken this year', of: (_, sl) => sl.used },
  { head: 'SL booked', title: 'Sick leave approved for later this year', of: (_, sl) => sl.booked },
  { head: 'Waiting', title: 'Days asked for and not answered', of: (el, sl) => el.waiting + sl.waiting, warn: true },
]

/** Everybody's earned and sick leave on one screen. */
export default function BalanceList({ people, leaves, holidays, today }: {
  people: AppUser[]; leaves: LeaveRecord[]; holidays: ReadonlySet<string>; today: string
}) {
  const { t } = useTheme()
  if (today.slice(0, 7) < POLICY_START) return (
    <EmptyState title="Balances start on 1 January 2027" body="Everyone then gets 1 day of earned leave and 1 of sick leave every month." />
  )
  if (!people.length) return <EmptyState title="Nobody to show yet" body="Balances are listed here once somebody has an account." />
  const cell = { padding: '9px 10px', borderBottom: `0.5px solid ${t.border}`, whiteSpace: 'nowrap' as const }
  return (
    <Section label={`Leave balances · ${today.slice(0, 4)}`}>
      <div className="oc-scroll-x" style={{ border: `0.5px solid ${t.border}`, borderRadius: 12 }}>
        <table data-testid="balance-list" style={{ width: '100%', minWidth: 640, borderCollapse: 'separate', borderSpacing: 0, fontSize: 13 }}>
          <thead>
            <tr>
              {[{ head: 'Person', title: undefined }, ...COLUMNS].map((c, i) => (
                <th key={c.head} title={c.title} style={{ ...cell, textAlign: i ? 'right' : 'left', fontSize: 11, fontWeight: 400, color: t.text3 }}>{c.head}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {people.map(p => {
              const mine = leaves.filter(l => l.uid === p.uid)
              const [el, sl] = (['EL', 'SL'] as const).map(cat => balanceOf(cat, creditsFrom(p), mine, holidays, today))
              return (
                <tr key={p.uid} data-testid={`balance-row-${p.uid}`}>
                  <td style={{ ...cell, fontWeight: 500, color: t.text }}>{p.name}</td>
                  {COLUMNS.map(c => {
                    const n = c.of(el, sl)
                    return (
                      <td key={c.head} style={{ ...cell, textAlign: 'right', fontVariantNumeric: 'tabular-nums',
                        fontWeight: c.key ? 600 : 400, color: !n ? t.text3 : c.warn ? t.warn : c.key ? t.text : t.text2 }}>{fmtDays(n)}</td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Section>
  )
}
