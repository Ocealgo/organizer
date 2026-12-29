import { useState, useEffect, useMemo } from 'react'
import { collection, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import { LeaveRecord, DutySession, Holiday } from '../../types'
import AttendanceCalendar from '../../attendance/AttendanceCalendar'
import { monthOf, Day } from '../../attendance/attendance'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useConfirm } from '../../hooks/useConfirm'
import { askToCancel, cancelLeave, datesText, withdrawRequest } from '../../data/leave'
import { addDays, daysWord, groupLeaves, leaveLabel, lengthOf } from '../../attendance/leaveBalance'
import type { LeaveGroup } from '../../attendance/leaveBalance'
import { localMonthStr, localDateStr } from '../../utils/date'
import LeaveBalances from './LeaveBalances'
import LeaveRequestForm from './LeaveRequestForm'
import AppealForm from './AppealForm'
import MyPay from './MyPay'
import { claimText } from '../../attendance/appeals'
import {
  GhostButton, PageHeader, Section, EmptyState, TabBar,
} from '../../components/ui'

interface Props {
  leaveRecords: LeaveRecord[]
  onBack: () => void
  /** Open on this absence's appeal form, for whoever has already said it is wrong. */
  appealId?: string | null
  /** The tab to open on, when not Leave. */
  tab?: LeaveTab
}

export type LeaveTab = 'leave' | 'attendance' | 'salary'

const STATUS_LABEL: Record<string, string> = {
  pending_approval: 'Awaiting approval',
  active: 'Approved',
  unmark_requested: 'Cancellation requested',
}

/**
 * Somebody's own leave, attendance and salary.
 *
 * Leave first: asking for it is what most people come here to do. Attendance
 * and Salary share one month, so the days and the pay on them always match.
 */
export default function LeaveHistory({ leaveRecords: everyRecord, onBack, appealId = null, tab: openOn }: Props) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const { modal, showConfirm, showAlert } = useConfirm()
  const [selectedMonth, setSelectedMonth] = useState(localMonthStr())
  const [tab, setTab] = useState<LeaveTab>(appealId ? 'attendance' : openOn ?? 'leave')
  // A notification tapped while this screen is already open.
  useEffect(() => { if (openOn) setTab(openOn) }, [openOn])
  /** Which automatic absence the officer is appealing. */
  const [revokeFor, setRevokeFor] = useState<string | null>(appealId)

  const today = localDateStr()

  // ── attendance: the month's duty days and the holidays ────────────────────
  const [sessions, setSessions] = useState<DutySession[]>([])
  const [holidays, setHolidays] = useState<Holiday[]>([])
  useEffect(() => {
    if (!appUser) return
    // Own sessions only — the shape the rules allow a rep to ask for.
    return onSnapshot(query(collection(db, 'duty_sessions'), where('uid', '==', appUser.uid)),
      s => setSessions(s.docs.map(d => ({ id: d.id, ...d.data() } as DutySession))),
      err => console.error('[LeaveHistory] sessions listener failed', err))
  }, [appUser])
  useEffect(() => onSnapshot(collection(db, 'holidays'),
    s => setHolidays(s.docs.map(d => ({ id: d.id, ...d.data() } as Holiday))),
    err => console.error('[LeaveHistory] holidays listener failed', err)), [])
  /**
   * Nobody is absent on a Sunday or a holiday, so a mark the app left on one is
   * void and never shown. Dropped here, so reps and office staff see the same.
   */
  const leaveRecords = useMemo(() => everyRecord.filter(l => !(l.autoMarked === true
    && (holidays.some(h => h.date === l.date) || new Date(l.date + 'T00:00:00').getDay() === 0))),
    [everyRecord, holidays])
  const days = useMemo(
    () => appUser ? monthOf(appUser.uid, selectedMonth, today, sessions, leaveRecords, holidays) : [],
    [appUser, selectedMonth, today, sessions, leaveRecords, holidays])

  const scrollToLeave = (id: string) =>
    setTimeout(() => document.getElementById(`leave-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50)
  useEffect(() => {
    if (!appealId) return
    const timer = scrollToLeave(appealId)
    return () => clearTimeout(timer)
  }, [appealId])

  /** An automatic absence, on its appeal form where one is allowed. */
  const openAbsence = (l: LeaveRecord) => {
    setSelectedMonth(l.date.slice(0, 7))
    setTab('attendance')
    if (l.status === 'active' && !l.leaveHalf) setRevokeFor(l.id!)
    scrollToLeave(l.id!)
  }
  /** The calendar's appeal opens the same appeal the list below has. */
  const appealFromCalendar = (d: Day) => { if (d.leave?.id) openAbsence(d.leave) }

  const changeMonth = (delta: number) => {
    const [y, m] = selectedMonth.split('-').map(Number)
    const d = new Date(y, m - 1 + delta, 1)
    setSelectedMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }

  const monthLabel = new Date(selectedMonth + '-02').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })

  const holidayNames = useMemo(() => new Map(holidays.map(h => [h.date, h.name])), [holidays])
  const holidayDates = useMemo(() => new Set(holidayNames.keys()), [holidayNames])

  // Each request once, whole, in every month it touches.
  const inMonth = (g: LeaveGroup) => g.leaves.some(l => l.date.startsWith(selectedMonth))
  const groups = groupLeaves(leaveRecords.filter(l => l.status !== 'removed' && l.status !== 'rejected'))
    .sort((a, b) => a.from.localeCompare(b.from))
  /** The app's marks, not anything they asked for: on Attendance. */
  const absences = groups.filter(g => g.first.autoMarked && inMonth(g))
  const asked = groups.filter(g => !g.first.autoMarked)
  const ahead = (g: LeaveGroup) => g.to >= today || g.first.status !== 'active'
  const coming = asked.filter(ahead)
  const earlier = asked.filter(g => !ahead(g) && inMonth(g))
  /** Turned down: gone from the lists otherwise, reason and all. */
  const turnedDown = groupLeaves(leaveRecords.filter(l => l.status === 'rejected'))
  /** Marked in the last week and not yet argued with: what the notification sends people here for. */
  const lately = groups.filter(g => g.first.autoMarked && g.first.status === 'active' && !g.first.leaveHalf
    && !g.first.decision && g.from > addDays(today, -7) && g.from <= today).reverse()

  const pendingCount = groupLeaves(leaveRecords.filter(l => l.status === 'pending_approval')).length

  const act = async (fn: () => Promise<void>) => {
    try { await fn() } catch (e) {
      console.error('[LeaveHistory] could not save', e)
      await showAlert('Could not save that', 'It may have been answered already. Check your connection and try again.')
    }
  }
  const nameOf = (g: LeaveGroup) => `${datesText(g.from, g.to)} · ${lengthOf(g)}${leaveLabel(g.first) ? ` · ${leaveLabel(g.first)}` : ''}`

  const handleWithdraw = async (g: LeaveGroup) => {
    if (await showConfirm('Withdraw this request?', `${nameOf(g)}\n\nThe request is removed.`, 'Withdraw'))
      await act(() => withdrawRequest(g))
  }

  /**
   * Take off leave they asked for themselves. Before it starts it is theirs to
   * cancel; once it has, their manager decides. One the app marked is appealed
   * instead, with the hours worked: see AppealForm.
   */
  const handleCancel = async (g: LeaveGroup) => {
    if (g.from > today) {
      if (await showConfirm('Cancel this leave?', `${nameOf(g)}\n\nThe days go back to your balance.`, 'Cancel leave'))
        await act(() => cancelLeave(appUser!, g))
    } else if (await showConfirm('Ask to cancel this leave?', `${nameOf(g)}\n\nIt has started, so your manager decides.`, 'Ask to cancel'))
      await act(() => askToCancel(appUser!, g))
  }

  const arrow = (label: string, onClick: () => void) => (
    <button className="oc-action" onClick={onClick} aria-label={label}
      style={{ background: 'none', border: 'none', padding: '0 6px', fontSize: 18, lineHeight: 1, color: t.text2, cursor: 'pointer' }}>
      {label === 'Previous month' ? '‹' : '›'}
    </button>
  )

  /** One request or absence, with what can still be done about it. */
  const row = (g: LeaveGroup) => {
    const l = g.first
    const dayLabel = g.leaves.length > 1 ? datesText(g.from, g.to) : new Date(l.date + 'T00:00:00')
      .toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })
    const lop = g.leaves.reduce((n, x) => n + (x.lopDays ?? 0), 0)
    /**
     * Whether this leave can still be argued with.
     *
     * A leave the officer asked for themselves is theirs to
     * withdraw while it is still ahead of them; once the day has
     * passed there is nothing left to cancel.
     *
     * An automatic one is the opposite case and used to be treated
     * the same, which closed the appeal at midnight. The sweep
     * marks the day it happened, and the reasons it exists to
     * handle — a flat battery, no signal in a godown — are exactly
     * the reasons the officer does not see the notification until
     * the next morning. So the day the app decided they were absent
     * was the only day they could say otherwise, and anyone it was
     * actually wrong about had already missed it.
     *
     * A manager still decides. This only keeps the question
     * askable.
     */
    // Half already approved is an answer; there is no second appeal on it.
    const canAppeal = l.autoMarked === true ? !l.leaveHalf : g.to >= today
    return (
      <div key={g.key} id={`leave-${l.id}`} style={{ borderTop: `0.5px solid ${t.border}`, padding: '14px 0' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 16 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>{dayLabel}</div>
            <div style={{ fontSize: 13, fontWeight: 400, color: t.text3, marginTop: 3 }}>
              {lengthOf(g)}
              {leaveLabel(l) ? ` · ${leaveLabel(l)}` : ''}
            </div>
            {lop > 0 && l.status !== 'pending_approval' && (
              <div style={{ fontSize: 12, color: t.warn, marginTop: 4 }}>{daysWord(lop)} Loss of Pay</div>
            )}
            {l.autoMarked && (
              // Said plainly, because this is the app's conclusion
              // rather than anybody's decision, and the officer is
              // the only one who can correct it.
              <div style={{ fontSize: 12, color: t.warn, marginTop: 4, lineHeight: 1.5 }}>
                Marked automatically — no punch-in was received.
                {l.status === 'active' && !l.leaveHalf && ' If that is wrong, say when you worked and what happened.'}
              </div>
            )}
            {l.unmarkReason && (
              <div style={{ fontSize: 12, color: t.text3, marginTop: 4, lineHeight: 1.5 }}>
                You said: {l.unmarkReason}
              </div>
            )}
            {l.claim && l.status === 'unmark_requested' && (
              <div style={{ fontSize: 12, color: t.text3, marginTop: 4, lineHeight: 1.5 }}>
                You {claimText(l.claim)}
              </div>
            )}
            {l.decision && l.status === 'active' && (
              <div style={{ fontSize: 12, color: t.text2, marginTop: 4, lineHeight: 1.5 }}>
                {l.leaveHalf
                  ? `${l.decision.byName} approved the ${l.leaveHalf === 'afternoon' ? 'morning' : 'afternoon'}. The ${l.leaveHalf} is still leave.`
                  : `${l.decision.byName} rejected your appeal.`}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 14, flexShrink: 0 }}>
            <span style={{ fontSize: 14, fontWeight: 400, whiteSpace: 'nowrap',
                           color: l.status === 'active' ? t.text2 : t.warn }}>
              {l.autoMarked && l.status === 'active' ? 'Automatic' : STATUS_LABEL[l.status] ?? l.status}
            </span>
            {l.status === 'pending_approval' && (
              <button className="oc-action" onClick={() => handleWithdraw(g)}
                style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, fontWeight: 400, color: t.text3, cursor: 'pointer' }}>
                Withdraw
              </button>
            )}
            {l.status === 'active' && canAppeal && (
              <button className="oc-action"
                onClick={() => {
                  // An automatic one needs the hours and an
                  // explanation, so it opens a form.
                  if (l.autoMarked) setRevokeFor(l.id!)
                  else void handleCancel(g)
                }}
                style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, fontWeight: 400, color: t.text3, cursor: 'pointer' }}>
                {/* The same words the home screen uses for the
                    same button. "Cancel" is what you do to a plan
                    you made; this is disputing somebody else's
                    conclusion about you. */}
                {l.autoMarked ? 'This is wrong' : 'Cancel'}
              </button>
            )}
          </div>
        </div>

        {revokeFor === l.id && l.status === 'active' && (
          <AppealForm leave={l} onDone={() => setRevokeFor(null)} onCancel={() => setRevokeFor(null)} alert={showAlert} />
        )}
      </div>
    )
  }
  const list = (gs: LeaveGroup[]) => (
    <div style={{ borderBottom: `0.5px solid ${t.border}` }}>{gs.map(row)}</div>
  )
  const refused = (gs: LeaveGroup[]) => gs.map(g => (
    <div key={g.key} id={`leave-${g.first.id}`} style={{ fontSize: 13, color: t.text3, marginTop: 10, lineHeight: 1.5 }}>
      Not approved: {nameOf(g)}. {g.first.rejectReason}
    </div>
  ))
  const monthStep = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      {arrow('Previous month', () => changeMonth(-1))}
      {arrow('Next month', () => changeMonth(1))}
    </div>
  )
  const refusedAhead = turnedDown.filter(g => g.to >= today)
  const refusedEarlier = turnedDown.filter(g => g.to < today && inMonth(g))

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 40 }}>
      <PageHeader
        eyebrow="Yours"
        title="Leave & attendance"
        subtitle={pendingCount > 0
          ? `${pendingCount} request${pendingCount > 1 ? 's' : ''} awaiting approval`
          : undefined}
        onBack={onBack}
      />
      <TabBar value={tab} onChange={setTab} tabs={[
        { id: 'leave', label: 'Leave' }, { id: 'attendance', label: 'Attendance' }, { id: 'salary', label: 'Salary' },
      ]} />

      <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 28 }}>
        {tab === 'leave' && appUser && <>
          {lately.map(g => (
            <div key={g.key} data-testid="absence-notice" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
              border: `0.5px solid ${t.border2}`, borderRadius: 14, padding: '12px 14px' }}>
              <span style={{ flex: '1 1 200px', fontSize: 13, color: t.warn, lineHeight: 1.5 }}>
                {datesText(g.from, g.to)} was marked {g.first.leaveType === 'half_day' ? 'half a day' : 'a day'} absent. No punch-in was received.
              </span>
              <GhostButton onClick={() => openAbsence(g.first)}>This is wrong</GhostButton>
            </div>
          ))}
          <Section label="Leave balance">
            <LeaveBalances person={appUser} leaves={leaveRecords} holidays={holidayDates} today={today} />
          </Section>
          <Section label="Request leave">
            <LeaveRequestForm me={appUser} leaves={leaveRecords} holidays={holidayNames} confirm={showConfirm} alert={showAlert} />
          </Section>
          <Section label="Upcoming and waiting">
            {coming.length ? list(coming)
              : <div style={{ fontSize: 13, color: t.text3 }}>No leave coming up, and nothing waiting for an answer.</div>}
            {refused(refusedAhead)}
          </Section>
          <Section label={`Earlier leave · ${monthLabel}`} right={monthStep}>
            {earlier.length ? list(earlier)
              : <div style={{ fontSize: 13, color: t.text3 }}>No leave taken in {monthLabel}.</div>}
            {refused(refusedEarlier)}
          </Section>
        </>}

        {tab === 'attendance' && (
          <Section label={monthLabel} right={monthStep}>
            {/* The month as the app recorded it: worked, half, absent, leave. */}
            <div style={{ marginBottom: 22 }}>
              <AttendanceCalendar days={days} onAppeal={appealFromCalendar} />
              <div style={{ fontSize: 12, color: t.text3, marginTop: 10, lineHeight: 1.6 }}>
                Attendance as the app recorded it. No punch-in by the morning cutoff marks half a day,
                and none by the afternoon marks the day absent — both automatically, and both can be
                appealed. Tap a day to see what it was.
              </div>
            </div>
            <div style={{ fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase',
                          color: t.text3, marginBottom: 8 }}>Marked absent this month</div>
            {absences.length ? list(absences)
              : <EmptyState title="Nothing marked against you" body="A day with no punch-in is listed here, and you can say if it is wrong." />}
          </Section>
        )}

        {tab === 'salary' && appUser && (
          <Section label={monthLabel} right={monthStep}>
            <MyPay me={appUser} month={selectedMonth} today={today} sessions={sessions} leaves={leaveRecords} holidays={holidays}
              onOpen={id => {
                const l = leaveRecords.find(x => x.id === id)
                if (!l) return
                if (l.autoMarked) { openAbsence(l); return }
                setSelectedMonth(l.date.slice(0, 7))
                setTab('leave')
                scrollToLeave(id)
              }} />
          </Section>
        )}
      </div>
      {modal}
    </div>
  )
}
