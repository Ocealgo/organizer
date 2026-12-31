import { useMemo, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { LeaveRecord } from '../types'
import { useTheme } from '../context/ThemeContext'
import { localMonthStr } from '../utils/date'
import { GhostButton } from '../components/ui'
import { Icon } from '../components/icons'
import { fmtDays, monthOf, summaryOf } from './attendance'
import { CATEGORY_LABEL, POLICY_START, amountOf, categoryOf, daysWord } from './leaveBalance'
import { PAY_DAYS } from './pay'
import { kindOf, payMonthNow, useTeamPay } from './teamPay'
import type { PayRow } from './teamPay'

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`
const monthName = (month: string, long = true) =>
  new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', long ? { month: 'long', year: 'numeric' } : { month: 'long' })
const dayName = (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')

type Filter = 'all' | 'deduction' | 'check'

/**
 * The month's salaries, for the accountant: what everyone is paid, what comes
 * off for unpaid leave, and what is left, with the days behind each figure.
 *
 * To read. Setting a salary and locking the month stay with an admin (the pay
 * list under Attendance), and an admin's own pay is never here.
 */
export default function SalarySheet({ onSeeDays }: {
  /** Open this person's calendar for the month, on the Attendance tab. */
  onSeeDays: (uid: string, month: string) => void
}) {
  const { t } = useTheme()
  const [month, setMonth] = useState(payMonthNow)
  const [filter, setFilter] = useState<Filter>('all')
  const [openUid, setOpenUid] = useState<string | null>(null)
  const { rows, gone, totals, loaded, sessions, leaves, holidays, today } = useTeamPay(month)

  const step = (n: number) => {
    const [y, m] = month.split('-').map(Number)
    setMonth(localMonthStr(new Date(y, m - 1 + n, 1)))
    setOpenUid(null)
  }
  const shown = rows.filter(r => filter === 'all' || (filter === 'deduction' ? r.unpaid > 0 : r.toCheck.length > 0))
  const opened = rows.find(r => r.person.uid === openUid)

  const download = async () => {
    const XLSX = await import('xlsx')
    const wb = XLSX.utils.book_new()
    const add = (name: string, head: string[], body: (string | number)[][]) =>
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...body]), name)
    add('Pay', ['Name', 'Leave taken', 'Paid leave', 'Unpaid leave', 'Monthly salary', 'Days in month', 'Days employed',
      'Salary for the month', 'Deduction', 'After deduction', 'Status'], [
      ...rows.map(({ person, pay, locked, figures: f, paid, unpaid }) => f
        ? [person.name, paid + unpaid, paid, unpaid, f.monthly, f.daysInMonth, f.employedDays, f.base, f.deduction, f.net,
           locked ? 'Final' : pay.open ? 'Estimate, a request is waiting' : 'Estimate']
        : [person.name, paid + unpaid, paid, unpaid, '', '', '', '', '', '', 'No salary set']),
      ...gone.map(m => [m.name, '', '', m.lop, m.monthly, m.daysInMonth, m.employedDays, m.base, m.deduction, m.net, 'Final']),
    ])
    add('Dates', ['Name', 'Date', 'Days', 'Reason'], [
      ...rows.flatMap(({ person, pay, lines, locked }) => [
        ...lines.map(l => [person.name, l.date, l.days, l.why]),
        ...(locked ? [] : pay.check.map(d => [person.name, d, 0, 'No record, to check'])),
      ]),
      ...gone.flatMap(m => m.lines.map(l => [m.name, l.date, l.days, l.why])),
    ])
    XLSX.writeFile(wb, `ocealgo-pay-${month}.xlsx`)
  }

  const arrow = (label: string, n: number, off = false) => (
    <button className="oc-action" aria-label={label} onClick={() => step(n)} disabled={off}
      style={{ background: t.bg2, border: `0.5px solid ${t.border2}`, borderRadius: 12, width: 36, height: 36,
               display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
               color: off ? t.text3 : t.text, cursor: off ? 'default' : 'pointer' }}>
      <Icon name={n < 0 ? 'chevronLeft' : 'chevronRight'} size={16} />
    </button>
  )
  const chip = (id: Filter, label: string, n: number) => {
    const on = filter === id
    return (
      <button key={id} className="oc-action" aria-pressed={on} onClick={() => setFilter(id)}
        style={{ background: on ? t.brand : t.bg2, color: on ? t.onBrand : t.text, borderRadius: 12,
                 border: `0.5px solid ${on ? t.brand : t.border2}`, padding: '9px 14px', fontSize: 13.5,
                 fontWeight: on ? 600 : 500, cursor: 'pointer', whiteSpace: 'nowrap' }}>
        {label} {n}
      </button>
    )
  }

  const th: CSSProperties = { padding: '14px 12px', fontSize: 12.5, fontWeight: 400, color: t.text2, textAlign: 'right',
    borderBottom: `0.5px solid ${t.border}`, lineHeight: 1.25, verticalAlign: 'middle' }
  const td: CSSProperties = { padding: '13px 12px', fontSize: 14, textAlign: 'right', color: t.text,
    borderBottom: `0.5px solid ${t.border}`, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
  const days = (n: number, warn = false) =>
    <span style={{ color: n ? (warn ? t.warn : t.text) : t.text3, fontWeight: warn && n ? 600 : 400 }}>{fmtDays(n)}</span>

  const allLocked = totals.salaried > 0 && totals.locked === rows.length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        {arrow('Previous month', -1, month <= POLICY_START)}
        <span style={{ fontSize: 17, fontWeight: 500, color: t.text, minWidth: 130, textAlign: 'center' }}>{monthName(month)}</span>
        {arrow('Next month', 1)}
        <span style={{ flex: 1 }} />
        <GhostButton onClick={download} disabled={!loaded || !rows.length}>Download Excel</GhostButton>
      </div>

      {/* The month in one line of sums: what is owed, what comes off, what is left. */}
      <div className="oc-cardbox" data-testid="pay-total"
        style={{ padding: '18px 22px', display: 'flex', alignItems: 'center', gap: '14px 36px', flexWrap: 'wrap' }}>
        {!loaded ? <span style={{ fontSize: 14, color: t.text3 }}>Loading</span> : <>
          <Sum label="Salaries for the month" value={rupees(totals.base)}
            note={`${totals.salaried} ${totals.salaried === 1 ? 'person' : 'people'}${totals.salaried < rows.length ? `, ${rows.length - totals.salaried} with no salary set` : ''}`} />
          <span aria-hidden style={{ fontSize: 22, color: t.text3 }}>−</span>
          <Sum label="Deducted for unpaid leave" value={rupees(totals.deduction)} warn={totals.deduction > 0}
            note={totals.unpaid ? `${daysWord(totals.unpaid)}, ${totals.withDeduction} ${totals.withDeduction === 1 ? 'person' : 'people'}` : 'No unpaid leave'} />
          <span aria-hidden style={{ fontSize: 22, color: t.text3 }}>=</span>
          <Sum label="After deduction" value={rupees(totals.net)}
            note={allLocked ? `Final, locked by an admin`
              : `Estimate, until an admin locks ${monthName(month, false)}${totals.locked ? ` · ${totals.locked} of ${rows.length} locked` : ''}`} />
        </>}
      </div>

      <div style={{ display: 'flex', gap: 20, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ flex: '3 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {chip('all', 'Everyone', rows.length)}
            {chip('deduction', 'With a deduction', totals.withDeduction)}
            {chip('check', 'To check', totals.toCheck)}
            <span style={{ flex: 1 }} />
            <span style={{ fontSize: 12.5, color: t.text3 }}>Leave is counted in days</span>
          </div>

          <div className="oc-cardbox" style={{ overflowX: 'auto', padding: 0 }}>
            <table style={{ borderCollapse: 'separate', borderSpacing: 0, width: '100%', minWidth: 640 }}>
              <thead>
                <tr>
                  <th style={{ ...th, textAlign: 'left', paddingLeft: 20 }}>Name</th>
                  <th style={th}>Leave<br />taken</th>
                  <th style={th}>Paid<br />leave</th>
                  <th style={th}>Unpaid<br />leave</th>
                  <th style={th}>Salary</th>
                  <th style={th}>Deduction</th>
                  <th style={{ ...th, paddingRight: 20 }}>After deduction</th>
                </tr>
              </thead>
              <tbody>
                {loaded && shown.map(r => {
                  const { person, figures: f } = r
                  const on = openUid === person.uid
                  const joined = person.joinedOn?.startsWith(month)
                  return (
                    <tr key={person.uid} data-testid={`pay-row-${person.uid}`} aria-selected={on}
                      onClick={() => setOpenUid(on ? null : person.uid)}
                      style={{ cursor: 'pointer', background: on ? t.tint : undefined }}>
                      <td style={{ ...td, textAlign: 'left', paddingLeft: 20, whiteSpace: 'normal' }}>
                        <button className="oc-action" aria-expanded={on}
                          style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left',
                                   fontSize: 15, fontWeight: 600, color: t.text }}>{person.name}</button>
                        <div style={{ fontSize: 12.5, marginTop: 2, color: r.toCheck.length ? t.warn : t.text2 }}>
                          {r.toCheck.join(' · ') || (joined ? `Joined ${dayName(person.joinedOn!).split(' ').slice(1).join(' ')}` : kindOf(person))}
                        </div>
                      </td>
                      <td style={{ ...td, fontWeight: 600 }}>{days(r.paid + r.unpaid)}</td>
                      <td style={td}>{days(r.paid)}</td>
                      <td style={td} data-testid={`pay-unpaid-${person.uid}`}>{days(r.unpaid, true)}</td>
                      <td style={td}>
                        {f ? rupees(f.base) : <span style={{ color: t.text3 }}>Not set</span>}
                        {f && f.base !== f.monthly && <div style={{ fontSize: 12, color: t.text3 }}>of {rupees(f.monthly)}</div>}
                      </td>
                      <td style={{ ...td, color: f?.deduction ? t.warn : t.text3 }} data-testid={`pay-deduction-${person.uid}`}>
                        {!f ? '–' : f.deduction ? `−${rupees(f.deduction)}` : 'Nil'}
                      </td>
                      <td style={{ ...td, paddingRight: 20, fontWeight: 600, fontSize: 15 }} data-testid={`pay-net-${person.uid}`}>
                        {f ? rupees(f.net) : <span style={{ color: t.text3, fontWeight: 400 }}>–</span>}
                      </td>
                    </tr>
                  )
                })}
                {loaded && shown.length === 0 && (
                  <tr><td colSpan={7} style={{ ...td, textAlign: 'left', paddingLeft: 20, color: t.text3 }}>
                    {rows.length === 0 ? 'Nobody to show yet. People are listed here once they have an account.'
                      : filter === 'deduction' ? 'Nobody has a deduction this month.' : 'Nothing to check this month.'}
                  </td></tr>
                )}
                {loaded && filter === 'all' && gone.map(m => (
                  <tr key={m.uid}>
                    <td style={{ ...td, textAlign: 'left', paddingLeft: 20 }}>
                      <div style={{ fontSize: 15, fontWeight: 600 }}>{m.name}</div>
                      <div style={{ fontSize: 12.5, marginTop: 2, color: t.text2 }}>No longer active</div>
                    </td>
                    <td style={td} /><td style={td} /><td style={td}>{days(m.lop, true)}</td>
                    <td style={td}>{rupees(m.base)}</td>
                    <td style={{ ...td, color: m.deduction ? t.warn : t.text3 }}>{m.deduction ? `−${rupees(m.deduction)}` : 'Nil'}</td>
                    <td style={{ ...td, paddingRight: 20, fontWeight: 600 }}>{rupees(m.net)}</td>
                  </tr>
                ))}
              </tbody>
              {loaded && filter === 'all' && rows.length > 0 && (
                <tfoot>
                  <tr data-testid="pay-total-row">
                    {[
                      ['Total', 'left'], [fmtDays(totals.taken)], [fmtDays(totals.paid)], [fmtDays(totals.unpaid)],
                      [rupees(totals.base)], [totals.deduction ? `−${rupees(totals.deduction)}` : 'Nil'], [rupees(totals.net)],
                    ].map(([text, left], i) => (
                      <td key={i} style={{ ...td, borderBottom: 'none', fontWeight: 600,
                        textAlign: left ? 'left' : 'right', paddingLeft: left ? 20 : 12, paddingRight: i === 6 ? 20 : 12 }}>{text}</td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>

        {opened && (
          <Detail row={opened} month={month}
            worked={(() => {
              const s = summaryOf(monthOf(opened.person.uid, month, today, sessions, leaves, holidays))
              return { done: s.present + s.half / 2, of: s.working }
            })()}
            leaves={leaves} hasSession={date => sessions.some(s => s.uid === opened.person.uid && s.date === date)}
            onSeeDays={() => onSeeDays(opened.person.uid, month)} />
        )}
      </div>
    </div>
  )
}

function Sum({ label, value, note, warn }: { label: string; value: string; note: string; warn?: boolean }) {
  const { t } = useTheme()
  return (
    <div>
      <div style={{ fontSize: 13, color: t.text2 }}>{label}</div>
      <div style={{ fontSize: 28, fontWeight: 600, letterSpacing: '-0.01em', color: warn ? t.warn : t.text,
                    fontVariantNumeric: 'tabular-nums', lineHeight: 1.25 }}>{value}</div>
      <div style={{ fontSize: 13, color: t.text2 }}>{note}</div>
    </div>
  )
}

/** One person's month, opened beside the table: the sum, the leave behind it, and the days. */
function Detail({ row, month, worked, leaves, hasSession, onSeeDays }: {
  row: PayRow; month: string
  worked: { done: number; of: number }
  leaves: LeaveRecord[]
  hasSession: (date: string) => boolean
  onSeeDays: () => void
}) {
  const { t } = useTheme()
  const { person, figures: f, pay, lines, unpaid } = row

  /** The paid days, one line each: leave that stands, less whatever of it is Loss of Pay. */
  const paidLines = useMemo(() => leaves
    .filter(l => l.uid === person.uid && l.date.startsWith(month) && (l.status === 'active' || l.status === 'unmark_requested'))
    .filter(l => categoryOf(l) && (l.leaveType === 'half_day' || !hasSession(l.date)))
    .map(l => ({ date: l.date, cat: categoryOf(l)!, days: amountOf(l) - (lines.find(x => x.leaveId === l.id)?.days ?? 0) }))
    .filter(l => l.days > 0), [leaves, person.uid, month, lines]) // eslint-disable-line react-hooks/exhaustive-deps

  const all: { date: string; what: string; right: string; warn: boolean }[] = [
    ...paidLines.map(l => ({ date: l.date, what: CATEGORY_LABEL[l.cat], right: `${fmtDays(l.days)} paid`, warn: false })),
    ...lines.map(l => ({ date: l.date, what: l.why, right: `${fmtDays(l.days)} unpaid`, warn: true })),
    ...(row.locked ? [] : pay.check.map(d => ({ date: d, what: 'No record. Not deducted; find out what happened', right: 'to check', warn: true }))),
  ].sort((a, b) => a.date.localeCompare(b.date))

  const taken = pay.EL + pay.SL + unpaid
  const bar: [string, number, string][] = [['Earned', pay.EL, t.brand], ['Sick', pay.SL, t.border2], ['Unpaid', unpaid, t.warn]]
  const line = (label: ReactNode, value: ReactNode, warn = false) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 14, color: t.text2 }}>
      <span>{label}</span>
      <span style={{ color: warn ? t.warn : t.text, fontVariantNumeric: 'tabular-nums' }}>{value}</span>
    </div>
  )
  const rule = <div style={{ borderTop: `0.5px solid ${t.border}` }} />

  return (
    <aside className="oc-cardbox" data-testid="pay-detail"
      style={{ flex: '1 1 320px', maxWidth: 420, padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div>
        <div style={{ fontSize: 17, fontWeight: 600, color: t.text }}>{person.name}</div>
        <div style={{ fontSize: 13, color: t.text2, marginTop: 2 }}>
          {kindOf(person)} · worked {fmtDays(worked.done)} of {worked.of} working day{worked.of === 1 ? '' : 's'}
        </div>
      </div>

      {f ? <>
        {line('Monthly salary', rupees(f.monthly))}
        {f.base !== f.monthly && line(`For ${f.employedDays} ${f.employedDays === 1 ? 'day' : 'days'}, from the day they joined`, rupees(f.base))}
        {f.deduction > 0 && line(f.nothing ? 'No work and no paid leave all month' : `Unpaid leave, ${daysWord(unpaid)}`, `−${rupees(f.deduction)}`, true)}
        {rule}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
          <span style={{ fontSize: 15, fontWeight: 600, color: t.text }}>After deduction</span>
          <span style={{ fontSize: 26, fontWeight: 600, color: t.text, fontVariantNumeric: 'tabular-nums' }}>{rupees(f.net)}</span>
        </div>
        <div style={{ fontSize: 12.5, color: t.text2, marginTop: -6 }}>
          One day is {rupees(Math.round(f.monthly / PAY_DAYS))}: the monthly salary ÷ {PAY_DAYS}.
          {row.locked ? ` Final, locked by ${row.locked.lockedByName}.` : ''}
        </div>
      </> : (
        <div style={{ fontSize: 14, color: t.text2, lineHeight: 1.5 }}>
          No salary is set for {monthName(month)}. An admin sets it under Attendance, on the Pay tab.
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 15, fontWeight: 600, color: t.text, marginTop: 6 }}>
        <span>Leave taken</span><span>{taken ? daysWord(taken) : 'None'}</span>
      </div>
      {taken > 0 && <>
        <div aria-hidden style={{ display: 'flex', gap: 3, height: 8 }}>
          {bar.filter(([, n]) => n > 0).map(([name, n, colour]) => (
            <span key={name} style={{ flex: n, background: colour, borderRadius: 99 }} />
          ))}
        </div>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12.5, color: t.text2 }}>
          {bar.map(([name, n, colour]) => (
            <span key={name} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span aria-hidden style={{ width: 9, height: 9, borderRadius: 3, background: colour }} />
              {name} <span style={{ color: t.text }}>{fmtDays(n)}</span>
            </span>
          ))}
        </div>
      </>}

      {all.length > 0 && (
        <div>
          {all.map((l, i) => (
            <div key={`${l.date}-${i}`} style={{ display: 'flex', gap: 12, padding: '10px 0', fontSize: 13.5,
              borderTop: `0.5px solid ${t.border}`, alignItems: 'baseline' }}>
              <span style={{ width: 86, flexShrink: 0, color: t.text }}>{dayName(l.date)}</span>
              <span style={{ flex: 1, minWidth: 0, color: t.text2 }}>{l.what}</span>
              <span style={{ whiteSpace: 'nowrap', color: l.warn ? t.warn : t.text, fontWeight: l.warn ? 500 : 400 }}>{l.right}</span>
            </div>
          ))}
        </div>
      )}

      <GhostButton onClick={onSeeDays} style={{ width: '100%', marginTop: 4 }}>
        See {monthName(month, false)} day by day
      </GhostButton>
    </aside>
  )
}
