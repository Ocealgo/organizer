import { useTheme } from '../../context/ThemeContext'
import { Icon } from '../../components/icons'
import { payMonthNow, useTeamPay } from '../../attendance/teamPay'

/**
 * The accountant's way in, on their home screen: one card for the whole
 * company's days, leave and pay, with the three numbers that say whether the
 * month needs them yet. Mounted only for someone with the switch on
 * (canViewPay), so nobody else's home asks for a salary.
 */
export default function StaffSalariesCard({ onOpen }: { onOpen: () => void }) {
  const { t } = useTheme()
  const { totals, loaded } = useTeamPay(payMonthNow())
  const stat = (n: number, label: string, id: string) => (
    <span style={{ display: 'block', minWidth: 64 }}>
      <span data-testid={`staff-salaries-${id}`} style={{ display: 'block', fontSize: 26, fontWeight: 600, lineHeight: 1.15,
        fontVariantNumeric: 'tabular-nums' }}>{loaded ? n : '–'}</span>
      <span style={{ display: 'block', fontSize: 13, opacity: 0.9, marginTop: 2 }}>{label}</span>
    </span>
  )
  return (
    <button className="oc-action" data-testid="staff-salaries" onClick={onOpen}
      style={{ display: 'flex', alignItems: 'center', gap: '14px 18px', flexWrap: 'wrap', width: '100%', textAlign: 'left',
               background: t.brand, color: t.onBrand, border: 'none', borderRadius: 18, padding: '18px 22px',
               cursor: 'pointer', boxShadow: '0 6px 18px rgba(0,0,0,0.12)' }}>
      <span aria-hidden style={{ width: 40, height: 40, borderRadius: 12, background: 'rgba(255,255,255,0.18)',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        <Icon name="users" size={20} />
      </span>
      <span style={{ flex: '1 1 180px', minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 16, fontWeight: 600 }}>Staff salaries</span>
        <span style={{ display: 'block', fontSize: 13.5, opacity: 0.9, marginTop: 2 }}>Everyone's days, leave and pay</span>
      </span>
      <span style={{ display: 'flex', gap: 28, alignItems: 'flex-start' }}>
        {stat(totals.people, 'people', 'people')}
        {stat(totals.withDeduction, 'with a deduction', 'deduction')}
        {stat(totals.toCheck, 'to check', 'check')}
      </span>
      <Icon name="chevronRight" size={18} />
    </button>
  )
}
