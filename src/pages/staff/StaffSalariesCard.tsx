import { useState } from 'react'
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
  // The app's hover turns a plain button's text dark, which vanishes on this fill
  // (oc-filled opts out). Here the card lifts and brightens, and the arrow moves.
  const [hover, setHover] = useState(false)
  const stat = (n: number, label: string, id: string) => (
    <span style={{ display: 'block', minWidth: 64 }}>
      <span data-testid={`staff-salaries-${id}`} style={{ display: 'block', fontSize: 26, fontWeight: 600, lineHeight: 1.15,
        fontVariantNumeric: 'tabular-nums' }}>{loaded ? n : '–'}</span>
      <span style={{ display: 'block', fontSize: 13, opacity: 0.9, marginTop: 2 }}>{label}</span>
    </span>
  )
  return (
    <button className="oc-action oc-filled" data-testid="staff-salaries" onClick={onOpen}
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)} onBlur={() => setHover(false)}
      style={{ display: 'flex', alignItems: 'center', gap: '14px 18px', flexWrap: 'wrap', width: '100%', textAlign: 'left',
               background: t.brand, color: t.onBrand, border: 'none', borderRadius: 18, padding: '18px 22px',
               cursor: 'pointer',
               filter: hover ? 'brightness(1.12)' : 'none',
               transform: hover ? 'translateY(-1px)' : 'none',
               boxShadow: hover ? '0 10px 24px rgba(0,0,0,0.2)' : '0 6px 18px rgba(0,0,0,0.12)',
               transition: 'filter .15s ease, transform .15s ease, box-shadow .15s ease' }}>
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
      <Icon name="chevronRight" size={18}
        style={{ transform: hover ? 'translateX(4px)' : 'none', transition: 'transform .15s ease' }} />
    </button>
  )
}
