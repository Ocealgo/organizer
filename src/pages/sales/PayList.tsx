import { useMemo, useState } from 'react'
import type { AppUser, Holiday, LeaveRecord, PayMonth } from '../../types'
import { useTheme } from '../../context/ThemeContext'
import { useAuth } from '../../context/AuthContext'
import { isAdminRole, seesPayList } from '../../auth/permissions'
import { POLICY_START, daysWord } from '../../attendance/leaveBalance'
import { fmtDays } from '../../attendance/attendance'
import { figuresOf, monthPay, salaryIn } from '../../attendance/pay'
import {
  lockMonths, mayPay, planLock, unlockMonth, useDutyMonth, usePayMonths, useSalaries, useSweepCovers,
} from '../../data/pay'
import { datesText } from '../../data/leave'
import { localDateStr, localMonthStr } from '../../utils/date'
import { EmptyState, GhostButton, PrimaryButton, Section } from '../../components/ui'
import { LopDays } from './LopDays'
import PayBreakdown, { rupees } from './PayBreakdown'
import SalaryEditor from './SalaryEditor'

const nameOfMonth = (month: string) =>
  new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })

/**
 * The month's Loss of Pay, person by person, for whoever does the payroll.
 *
 * A manager sees their team's days. An admin also sees the salaries, what each
 * comes to after the deduction, and locks the month once it is checked.
 */
export default function PayList({ people: team, admins, leaves, holidays, confirm, alert }: {
  people: AppUser[]
  /** The admins this viewer may see the pay of. They have no attendance, so no Loss of Pay. */
  admins: AppUser[]
  leaves: LeaveRecord[]; holidays: Holiday[]
  confirm: (message: string, detail?: string, label?: string) => Promise<boolean>
  alert: (message: string, detail?: string) => Promise<boolean>
}) {
  const { t } = useTheme()
  const { appUser } = useAuth()
  // An accountant with the pay switch reads the money too, and changes none of it.
  const money = seesPayList(appUser)
  const viewerIsAdmin = isAdminRole(appUser)
  const today = localDateStr()
  const [month, setMonth] = useState(() => (localMonthStr() < POLICY_START ? POLICY_START : localMonthStr()))
  const [open, setOpen] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const { sessions, loaded: dutyLoaded } = useDutyMonth(month)
  const covers = useSweepCovers()
  const salaries = useSalaries(appUser)
  const locks = usePayMonths(appUser, month)
  const loaded = dutyLoaded && (!money || (salaries.loaded && locks.loaded))

  // Not yet with us that month: nothing to pay.
  const people = useMemo(() => [...team, ...admins].filter(p => !p.joinedOn || p.joinedOn.slice(0, 7) <= month), [team, admins, month])
  const live = useMemo(() => new Map(people.map(p =>
    [p.uid, monthPay(p, month, { today, sessions, leaves, holidays, punchesIn: covers(p) })])),
    [people, month, today, sessions, leaves, holidays, covers])
  const rows = people.map(person => {
    const pay = live.get(person.uid)!
    const locked = locks.byUid.get(person.uid)
    const monthly = salaryIn(salaries.byUid.get(person.uid), month)
    return {
      person, pay, locked,
      figures: locked ?? (monthly === null ? null : figuresOf(monthly, month, pay, person.joinedOn)),
      lop: locked?.lop ?? pay.lop, lines: locked?.lines ?? pay.lines,
    }
  })
  /** Paid that month and gone since. */
  const gone = money ? [...locks.byUid.values()].filter(m => !people.some(p => p.uid === m.uid)) : []

  const step = (n: number) => {
    const [y, m] = month.split('-').map(Number)
    setMonth(localMonthStr(new Date(y, m - 1 + n, 1)))
    setOpen(null); setEditing(false)
  }
  const arrow = (label: string, n: number, off = false) => (
    <button className="oc-action" aria-label={label} onClick={() => step(n)} disabled={off}
      style={{ background: 'none', border: `0.5px solid ${t.border2}`, borderRadius: 12, padding: '4px 10px',
               color: off ? t.text3 : t.text, cursor: off ? 'default' : 'pointer' }}>{n < 0 ? '‹' : '›'}</button>
  )

  const over = month < today.slice(0, 7)
  const toLock = rows.filter(r => r.figures && !r.locked && !r.pay.open && mayPay(appUser, r.person))
  const lock = async () => {
    setBusy(true)
    try {
      const plan = await planLock(appUser!, month, people)
      if (!plan.ready.length) { await alert('Nobody to lock', 'Everyone left has a request waiting, or no salary set.'); return }
      const ok = await confirm(`Lock ${nameOfMonth(month)} for ${plan.ready.length} ${plan.ready.length === 1 ? 'person' : 'people'}?`, [
        `${rupees(plan.ready.reduce((n, m) => n + m.net, 0))} after Loss of Pay. They will see it as final.`,
        plan.unchecked.length && `Days with no record, not deducted: ${plan.unchecked.join(', ')}.`,
        plan.waiting.length && `Left out, a request or an appeal is waiting: ${plan.waiting.join(', ')}.`,
        plan.noSalary.length && `Left out, no salary set: ${plan.noSalary.join(', ')}.`,
      ].filter(Boolean).join('\n\n'), 'Lock the month')
      if (!ok) return
      const failed = await lockMonths(plan.ready)
      if (failed.length) await alert('Some were not locked', `${failed.join(', ')}. Check your connection and try again.`)
    } catch (e) {
      console.error('[pay] could not lock the month', e)
      await alert('Could not lock the month', 'Check your connection and try again.')
    } finally { setBusy(false) }
  }
  const unlock = async (m: PayMonth) => {
    if (!await confirm(`Unlock ${nameOfMonth(month)} for ${m.name}?`,
      'It goes back to an estimate, worked out again from what is recorded now.', 'Unlock')) return
    try { await unlockMonth(m) } catch { await alert('Could not unlock it', 'Check your connection and try again.') }
  }

  const download = async () => {
    const XLSX = await import('xlsx')
    const wb = XLSX.utils.book_new()
    const add = (name: string, head: string[], body: (string | number)[][]) =>
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...body]), name)
    const dates = [
      ...rows.flatMap(({ person, pay, lines, locked }) => [
        ...lines.map(l => [person.name, l.date, l.days, l.why]),
        ...(locked ? [] : pay.check.map(d => [person.name, d, 0, 'No record, to check'])),
      ]),
      ...gone.flatMap(m => m.lines.map(l => [m.name, l.date, l.days, l.why])),
    ]
    if (money) add('Pay', ['Name', 'Monthly salary', 'Days in month', 'Days employed', 'Salary for the month',
      'Loss of Pay days', 'Deduction', 'After Loss of Pay', 'Status'], [
      ...rows.map(({ person, pay, locked, figures: f, lop }) => f
        ? [person.name, f.monthly, f.daysInMonth, f.employedDays, f.base, lop, f.deduction, f.net,
           locked ? 'Final' : pay.open ? 'Estimate, a request is waiting' : 'Estimate']
        : [person.name, '', '', '', '', lop, '', '', 'No salary set']),
      ...gone.map(m => [m.name, m.monthly, m.daysInMonth, m.employedDays, m.base, m.lop, m.deduction, m.net, 'Final']),
    ])
    else add('Loss of Pay', ['Name', 'Earned leave paid', 'Sick leave paid', 'Loss of Pay days', 'Days to check', 'Waiting for an answer'],
      rows.map(({ person, pay }) => [person.name, pay.EL, pay.SL, pay.lop, pay.check.length, pay.open]))
    add('Dates', ['Name', 'Date', 'Days', 'Reason'], dates)
    XLSX.writeFile(wb, `ocealgo-${money ? 'pay' : 'loss-of-pay'}-${month}.xlsx`)
  }

  const total = rows.reduce((n, r) => n + r.lop, 0)
  const paid = rows.filter(r => r.figures)
  const lockedCount = rows.filter(r => r.locked).length
  return (
    <Section label={money ? 'Pay' : 'Loss of Pay'}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        {arrow('Previous month', -1, month <= POLICY_START)}
        <span style={{ fontSize: 15, fontWeight: 500, color: t.text, minWidth: 140 }}>{nameOfMonth(month)}</span>
        {arrow('Next month', 1)}
        <span style={{ flex: 1 }} />
        <GhostButton onClick={download} disabled={!loaded || !rows.length}>Download Excel</GhostButton>
        {money && over && toLock.length > 0 && (
          <PrimaryButton onClick={lock} disabled={!loaded || busy}>{busy ? 'Checking' : 'Lock the month'}</PrimaryButton>
        )}
      </div>
      <div data-testid="pay-total" style={{ fontSize: 13, color: t.text2, marginBottom: 12, lineHeight: 1.6 }}>
        {!loaded ? 'Loading' : <>
          {total ? daysWord(total) : 'No'} Loss of Pay{month === today.slice(0, 7) ? ' so far' : ''}.
          {money && paid.length > 0 && ` ${rupees(paid.reduce((n, r) => n + r.figures!.net, 0))} to pay after it, for ${paid.length} ${paid.length === 1 ? 'person' : 'people'}.`}
          {money && lockedCount > 0 && ` ${lockedCount} of ${rows.length} locked.`}
          {viewerIsAdmin && !over && ' The month can be locked once it is over.'}
        </>}
      </div>
      {!rows.length ? <EmptyState title="Nobody to show yet" body="People are listed here once they have an account." /> : loaded && (
        <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
          {rows.map(({ person, pay, locked, figures, lop, lines }) => {
            const notes = [
              pay.open && `${pay.open} waiting for an answer`,
              !locked && pay.check.length && `${daysWord(pay.check.length)} with no record`,
              locked && locked.lop !== pay.lop && 'Changed since it was locked',
            ].filter(Boolean).join(' · ')
            const on = open === person.uid
            const may = mayPay(appUser, person)
            return (
              <div key={person.uid} data-testid={`pay-row-${person.uid}`} style={{ borderTop: `0.5px solid ${t.border}` }}>
                <button className="oc-action" aria-expanded={on} onClick={() => { setOpen(on ? null : person.uid); setEditing(false) }}
                  style={{ display: 'flex', alignItems: 'baseline', gap: 16, width: '100%', padding: '14px 0', background: 'none',
                           border: 'none', textAlign: 'left', cursor: 'pointer', color: t.text }}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 15, fontWeight: 500 }}>{person.name}</span>
                    {notes && <span style={{ display: 'block', fontSize: 13, color: t.warn, marginTop: 3 }}>{notes}</span>}
                  </span>
                  <span style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {money && (
                      <span style={{ display: 'block', fontSize: figures ? 15 : 13, fontWeight: figures ? 600 : 400,
                                     color: figures ? t.text : t.text3, fontVariantNumeric: 'tabular-nums' }}>
                        {figures ? rupees(figures.net) : 'No salary set'}
                      </span>
                    )}
                    <span style={{ display: 'block', fontSize: money ? 13 : 14, marginTop: money ? 3 : 0, color: lop ? t.warn : t.text3 }}>
                      {lop ? `${daysWord(lop)} unpaid` : money ? 'No Loss of Pay' : 'None'}
                      {money && figures && <span style={{ color: locked ? t.good : t.text3 }}> · {locked ? 'Final' : 'Estimate'}</span>}
                    </span>
                  </span>
                </button>
                {on && (
                  <div style={{ paddingBottom: 16, display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 520 }}>
                    {figures ? <PayBreakdown figures={figures} lines={lines} /> : <LopDays lines={lines} />}
                    {(pay.EL > 0 || pay.SL > 0) && (
                      <div style={{ fontSize: 13, color: t.text3 }}>Paid leave: {fmtDays(pay.EL)} earned, {fmtDays(pay.SL)} sick</div>
                    )}
                    {!locked && pay.check.length > 0 && (
                      <div style={{ fontSize: 13, color: t.text2, lineHeight: 1.6 }}>
                        No record on {pay.check.map(d => datesText(d, d)).join('; ')}. Not deducted. Find out what happened first.
                      </div>
                    )}
                    {locked && (
                      <div style={{ fontSize: 13, color: t.text3, lineHeight: 1.6 }}>
                        Locked by {locked.lockedByName}.
                        {locked.lop !== pay.lop && ` Loss of Pay is ${pay.lop ? daysWord(pay.lop) : 'nothing'} now. Unlock it and lock it again to use that.`}
                      </div>
                    )}
                    {may && (editing
                      ? <SalaryEditor by={appUser!} person={person} salary={salaries.byUid.get(person.uid)} month={month}
                          onDone={() => setEditing(false)} alert={alert} />
                      : <div style={{ display: 'flex', gap: 8 }}>
                          <GhostButton onClick={() => setEditing(true)}>{salaries.byUid.get(person.uid)?.steps.length ? 'Change salary' : 'Set salary'}</GhostButton>
                          {locked && <GhostButton onClick={() => unlock(locked)}>Unlock</GhostButton>}
                        </div>)}
                    {viewerIsAdmin && !may && (
                      <div style={{ fontSize: 13, color: t.text3 }}>Your own pay is set by a super admin.</div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
          {gone.map(m => (
            <div key={m.uid} style={{ borderTop: `0.5px solid ${t.border}`, padding: '14px 0', display: 'flex', gap: 16, alignItems: 'baseline' }}>
              <span style={{ flex: 1, fontSize: 15, color: t.text }}>{m.name}<span style={{ fontSize: 13, color: t.text3 }}> · no longer active</span></span>
              <span style={{ fontSize: 15, fontWeight: 600, color: t.text }}>{rupees(m.net)}</span>
            </div>
          ))}
        </div>
      )}
    </Section>
  )
}
