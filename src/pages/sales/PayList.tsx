import { useMemo, useState } from 'react'
import type { AppUser, Holiday, LeaveRecord } from '../../types'
import { useTheme } from '../../context/ThemeContext'
import { POLICY_START, daysWord } from '../../attendance/leaveBalance'
import { fmtDays } from '../../attendance/attendance'
import { monthPay } from '../../attendance/pay'
import { useDutyMonth, useSweepCovers } from '../../data/pay'
import { datesText } from '../../data/leave'
import { localDateStr, localMonthStr } from '../../utils/date'
import { EmptyState, GhostButton, Section } from '../../components/ui'
import { LopDays } from './LopDays'

const nameOfMonth = (month: string) =>
  new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })

/** The month's Loss of Pay, person by person, for whoever does the payroll. */
export default function PayList({ people, leaves, holidays }: {
  people: AppUser[]; leaves: LeaveRecord[]; holidays: Holiday[]
}) {
  const { t } = useTheme()
  const today = localDateStr()
  const [month, setMonth] = useState(() => (localMonthStr() < POLICY_START ? POLICY_START : localMonthStr()))
  const [open, setOpen] = useState<string | null>(null)
  const { sessions, loaded } = useDutyMonth(month)
  const covers = useSweepCovers()
  const rows = useMemo(() => people.map(p => ({
    person: p, pay: monthPay(p, month, { today, sessions, leaves, holidays, punchesIn: covers(p) }),
  })), [people, month, today, sessions, leaves, holidays, covers])

  const step = (n: number) => {
    const [y, m] = month.split('-').map(Number)
    setMonth(localMonthStr(new Date(y, m - 1 + n, 1)))
    setOpen(null)
  }
  const arrow = (label: string, n: number, off = false) => (
    <button className="oc-action" aria-label={label} onClick={() => step(n)} disabled={off}
      style={{ background: 'none', border: `0.5px solid ${t.border2}`, borderRadius: 12, padding: '4px 10px',
               color: off ? t.text3 : t.text, cursor: off ? 'default' : 'pointer' }}>{n < 0 ? '‹' : '›'}</button>
  )

  const download = async () => {
    const XLSX = await import('xlsx')
    const wb = XLSX.utils.book_new()
    const add = (name: string, head: string[], body: (string | number)[][]) =>
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...body]), name)
    add('Loss of Pay', ['Name', 'Earned leave paid', 'Sick leave paid', 'Loss of Pay days', 'Days to check', 'Waiting for an answer'],
      rows.map(({ person, pay }) => [person.name, pay.EL, pay.SL, pay.lop, pay.check.length, pay.open]))
    add('Dates', ['Name', 'Date', 'Days', 'Reason'], rows.flatMap(({ person, pay }) => [
      ...pay.lines.map(l => [person.name, l.date, l.days, l.why]),
      ...pay.check.map(d => [person.name, d, 0, 'No record, to check']),
    ]))
    XLSX.writeFile(wb, `ocealgo-loss-of-pay-${month}.xlsx`)
  }

  const total = rows.reduce((n, r) => n + r.pay.lop, 0)
  return (
    <Section label="Loss of Pay">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        {arrow('Previous month', -1, month <= POLICY_START)}
        <span style={{ fontSize: 15, fontWeight: 500, color: t.text, minWidth: 140 }}>{nameOfMonth(month)}</span>
        {arrow('Next month', 1)}
        <span style={{ flex: 1 }} />
        <GhostButton onClick={download} disabled={!loaded || !rows.length}>Download Excel</GhostButton>
      </div>
      <div data-testid="pay-total" style={{ fontSize: 13, color: t.text2, marginBottom: 12, lineHeight: 1.6 }}>
        {!loaded ? 'Loading' : `${total ? daysWord(total) : 'No'} Loss of Pay across the team${month === today.slice(0, 7) ? ' so far' : ''}.`}
      </div>
      {!rows.length ? <EmptyState title="Nobody to show yet" body="People are listed here once they have an account." /> : loaded && (
        <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
          {rows.map(({ person, pay }) => {
            const notes = [
              pay.open && `${pay.open} waiting for an answer`,
              pay.check.length && `${daysWord(pay.check.length)} with no record`,
            ].filter(Boolean).join(' · ')
            const on = open === person.uid
            return (
              <div key={person.uid} data-testid={`pay-row-${person.uid}`} style={{ borderTop: `0.5px solid ${t.border}` }}>
                <button className="oc-action" aria-expanded={on} onClick={() => setOpen(on ? null : person.uid)}
                  style={{ display: 'flex', alignItems: 'baseline', gap: 16, width: '100%', padding: '14px 0', background: 'none',
                           border: 'none', textAlign: 'left', cursor: 'pointer', color: t.text }}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 15, fontWeight: 500 }}>{person.name}</span>
                    {notes && <span style={{ display: 'block', fontSize: 13, color: t.warn, marginTop: 3 }}>{notes}</span>}
                  </span>
                  <span style={{ fontSize: 14, whiteSpace: 'nowrap', color: pay.lop ? t.warn : t.text3 }}>
                    {pay.lop ? `${daysWord(pay.lop)} unpaid` : 'None'}
                  </span>
                </button>
                {on && (
                  <div style={{ paddingBottom: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <LopDays lines={pay.lines} />
                    <div style={{ fontSize: 13, color: t.text3 }}>
                      Paid leave: {fmtDays(pay.EL)} earned, {fmtDays(pay.SL)} sick
                    </div>
                    {pay.check.length > 0 && (
                      <div style={{ fontSize: 13, color: t.text2, lineHeight: 1.6 }}>
                        No record on {pay.check.map(d => datesText(d, d)).join('; ')}. Not deducted. Find out what happened first.
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </Section>
  )
}
