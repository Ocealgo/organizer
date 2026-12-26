import { useState, useEffect, useMemo, ReactNode } from 'react'
import { isFieldStaff } from '../../auth/permissions'
import { collection, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import {
  AppUser, DutySession, GeoPoint, LocationIssue, LOCATION_ISSUE_LABEL, OutletVisit, LeaveRecord,
  RemoteContact, ORDER_CHANNEL_LABEL, callOutcomeText, callResultOf, isReached,
  OUTLET_TYPE_LABEL, ODOMETER_STATUS_LABEL, VISIT_OUTCOME_LABEL,
} from '../../types'
import { useHolidays } from '../../data/useHolidays'
import { useTheme } from '../../context/ThemeContext'
import { useCanSee } from '../../data/team'
import { useAuth } from '../../context/AuthContext'
import CustomSelect from '../../components/CustomSelect'
import DateInput from '../../components/DateInput'
import DayPicker, { HolidayNote } from '../../components/DayPicker'
import WeekPicker from '../../components/WeekPicker'
import { FilterBox } from '../../components/FilterBox'
import { usePaged } from '../../components/Pager'
import { PageHeader, Eyebrow, StatGrid, StatCard, EmptyState, ShowHide } from '../../components/ui'
import LazyRouteMap from '../../components/LazyRouteMap'
import { RouteStop, stopLabel } from '../../components/RouteMap'
import { proximity } from '../../device/location'
import { urlFor } from '../../device/photo'
import { localDateStr, localMonthStr } from '../../utils/date'
import { dayOf, statusOf, summaryOf } from '../../attendance/attendance'

interface Props {
  onBack: () => void
  /** Open already filtered to one person — used by the dashboard's day rows. */
  initialWho?: string
  /** Shown as a tab of Monitor field reps: no page header of its own. */
  embedded?: boolean
  /**
   * The dates, when a screen around it picks them — Monitor field reps picks
   * one window for all its tabs. Without it, this keeps its own picker.
   */
  range?: { mode: RangeMode; from: string; to: string }
}

type RangeMode = 'day' | 'week' | 'month' | 'custom'

function mondayOf(d: string): string {
  const x = new Date(d + 'T00:00:00')
  x.setDate(x.getDate() - (x.getDay() === 0 ? 6 : x.getDay() - 1))
  return localDateStr(x)
}
function addDays(d: string, n: number): string {
  const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return localDateStr(x)
}
function lastDayOfMonth(m: string): string {
  const [y, mo] = m.split('-').map(Number); return localDateStr(new Date(y, mo, 0))
}
const hhmm = (ts: number) =>
  new Date(ts).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })

/**
 * A stored photo, resolved lazily. Opens full size in a new tab.
 *
 * `unverified` means the app could not guarantee it came from a live camera —
 * true for anyone on the web app, which can only attach a file. There is no
 * iOS build, so reps on iPhone are always in that case, and a gallery picture
 * of yesterday's meter would otherwise sit here looking exactly like today's.
 * Marked rather than rejected: it is still the only photo there is.
 */
function StoragePhoto({ path, label, unverified }: {
  path: string; label: string; unverified?: boolean
}) {
  const { t } = useTheme()
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    urlFor(path).then(u => { if (alive) setUrl(u) }).catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [path])

  if (failed) return <span style={{ fontSize: 12, color: t.text3 }}>{label} — unavailable</span>
  if (!url) return <span style={{ fontSize: 12, color: t.text3 }}>{label} — loading…</span>
  return (
    <a href={url} target="_blank" rel="noopener noreferrer"
      style={{ display: 'inline-block', textDecoration: 'none' }}>
      <img src={url} alt={label}
        style={{ width: 74, height: 74, objectFit: 'cover', borderRadius: 12,
                 border: `0.5px solid ${unverified ? t.warn : t.border}`, display: 'block' }} />
      <span style={{ fontSize: 11, color: t.text3, display: 'block', marginTop: 4 }}>{label}</span>
      {unverified && (
        <span style={{ fontSize: 11, color: t.warn, display: 'block' }}>from a file</span>
      )}
    </a>
  )
}

export default function FieldReport({ onBack, initialWho, embedded, range: given }: Props) {
  const holidayOn = useHolidays()
  const { t } = useTheme()

  const [ownMode, setMode] = useState<RangeMode>('day')
  const mode = given?.mode ?? ownMode
  const [day, setDay] = useState(localDateStr())
  const [week, setWeek] = useState(mondayOf(localDateStr()))
  const [month, setMonth] = useState(localMonthStr())
  const [from, setFrom] = useState(addDays(localDateStr(), -7))
  const [to, setTo] = useState(localDateStr())
  const [who, setWho] = useState(initialWho ?? 'all')
  const [open, setOpen] = useState<Set<string>>(new Set())
  // The attendance list starts closed: the day's one-line count says most of it.
  const [attOpen, setAttOpen] = useState(false)

  const ownRange = useMemo(() => {
    if (ownMode === 'day') return { from: day, to: day }
    if (ownMode === 'week') return { from: week, to: addDays(week, 6) }
    if (ownMode === 'month') return { from: `${month}-01`, to: lastDayOfMonth(month) }
    return { from, to }
  }, [ownMode, day, week, month, from, to])
  const range = given ? { from: given.from, to: given.to } : ownRange

  const [usersRaw, setUsers] = useState<AppUser[]>([])
  const [sessionsRaw, setSessions] = useState<DutySession[]>([])
  const [visitsRaw, setVisits] = useState<OutletVisit[]>([])
  const [contactsRaw, setContacts] = useState<RemoteContact[]>([])
  const [leavesRaw, setLeaves] = useState<LeaveRecord[]>([])
  // A manager sees their own team here: their reportees, staff nobody is
  // assigned to yet, and themselves; never another manager or their people.
  // Admins see everyone. See canSee in data/team.ts.
  const seesViewer = useAuth().appUser
  const sees = useCanSee(seesViewer)
  const users = useMemo(() => usersRaw.filter((x: any) => sees(x.uid)), [usersRaw, sees])
  const sessions = useMemo(() => sessionsRaw.filter((x: any) => sees(x.uid)), [sessionsRaw, sees])
  const visits = useMemo(() => visitsRaw.filter((x: any) => sees(x.uid)), [visitsRaw, sees])
  const contacts = useMemo(() => contactsRaw.filter((x: any) => sees(x.uid)), [contactsRaw, sees])
  const leaves = useMemo(() => leavesRaw.filter((x: any) => sees(x.uid)), [leavesRaw, sees])
  const [loading, setLoading] = useState(true)
  const [readError, setReadError] = useState<string | null>(null)

  useEffect(() => {
    return onSnapshot(collection(db, 'users'), snap => {
      setUsers(snap.docs.map(d => ({ uid: d.id, ...d.data() } as AppUser))
        .filter(u => u.status === 'approved'))
    })
  }, [])

  useEffect(() => {
    setLoading(true); setReadError(null)
    const byDate = (col: string, set: (v: any[]) => void) =>
      onSnapshot(
        query(collection(db, col), where('date', '>=', range.from), where('date', '<=', range.to)),
        snap => { set(snap.docs.map(d => ({ id: d.id, ...d.data() }))); setLoading(false) },
        err => {
          console.error(`[FieldReport] ${col} listener failed`, err)
          setReadError(err?.code === 'permission-denied'
            ? 'Firestore turned down the read. The deployed rules may be older than this build.'
            : 'Could not load field activity.')
          setLoading(false)
        },
      )
    const u1 = byDate('duty_sessions', v => setSessions(v as DutySession[]))
    const u2 = byDate('outlet_visits', v => setVisits(v as OutletVisit[]))
    const u3 = byDate('remote_contacts', v => setContacts(v as RemoteContact[]))
    const u4 = byDate('leave_records', v => setLeaves(v as LeaveRecord[]))
    return () => { u1(); u2(); u3(); u4() }
  }, [range.from, range.to])

  const shown = useMemo(() => {
    const s = sessions
      // An office worker's start/end of day is not a field day.
      .filter(x => x.kind !== 'office')
      .filter(x => who === 'all' || x.uid === who)
      .sort((a, b) => b.date.localeCompare(a.date) || b.startAt - a.startAt)
    return s
  }, [sessions, who])

  const visitsFor = (sessionId?: string) =>
    visits.filter(v => v.sessionId === sessionId).sort((a, b) => a.punchInAt - b.punchInAt)

  const contactsFor = (sessionId?: string) =>
    contacts.filter(c => c.sessionId === sessionId).sort((a, b) => a.at - b.at)

  // ── headline numbers ──────────────────────────────────────────────────────
  const totals = useMemo(() => {
    const relevant = shown
    const ids = new Set(relevant.map(s => s.id))
    const vs = visits.filter(v => ids.has(v.sessionId) && (who === 'all' || v.uid === who))
    const km = relevant.reduce((n, s) => n + (s.claimedDistanceKm ?? 0), 0)
    const stillOut = relevant.filter(s => s.status === 'active').length
    const noMeter = relevant.filter(s => (s.odometerStatus ?? 'recorded') !== 'recorded').length
    return { days: relevant.length, visits: vs.length, km, stillOut, noMeter }
  }, [shown, visits, who])

  /**
   * Everybody's attendance in the window, including the people who never
   * started a day — the sessions list below only knows about those who did.
   * Read the way the attendance register reads it, so the two agree.
   */
  const attendance = useMemo(() => {
    const today = localDateStr()
    const reps = users
      .filter(u => isFieldStaff(u))
      .filter(u => who === 'all' || u.uid === who)
      .sort((a, b) => a.name.localeCompare(b.name))
    const dates: string[] = []
    for (let d = range.from; d <= range.to && d <= today; d = addDays(d, 1)) dates.push(d)
    return reps.map(u => {
      const days = dates.map(d => dayOf(u.uid, d, today, sessions, leaves, holidayOn))
      return { uid: u.uid, name: u.name, days, sum: summaryOf(days) }
    })
  }, [users, who, range.from, range.to, sessions, leaves, holidayOn])

  /** One day across the team, in one line: who is in, who is not, and why. */
  const dayLine = useMemo(() => {
    if (mode !== 'day') return null
    const marks = attendance.map(a => a.days[0]).filter(Boolean)
    const n = (f: (d: typeof marks[number]) => boolean) => marks.filter(f).length
    return {
      in: n(d => d.mark === 'present' || d.mark === 'auto_closed'),
      notYet: n(d => d.mark === 'not_yet'),
      half: n(d => d.mark === 'half'),
      leave: n(d => d.mark === 'leave'),
      absent: n(d => d.mark === 'absent'),
      appeal: n(d => d.appealPending),
      off: marks.length > 0 && marks.every(d => d.dayOff),
    }
  }, [attendance, mode])

  // Ten a page, for both lists.
  const attPage = usePaged(attendance)
  const dayPage = usePaged(shown)

  const toneColor = (tone: string) =>
    tone === 'good' ? t.good : tone === 'warn' ? t.warn : tone === 'off' ? t.off : t.text3

  const toggle = (id: string) =>
    setOpen(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })

  const chip = (active: boolean) => ({
    background: 'none',
    border: `0.5px solid ${active ? t.text2 : t.border}`,
    borderRadius: 99, padding: '6px 13px', fontSize: 12, fontWeight: 400 as const,
    color: active ? t.text : t.text3, cursor: 'pointer', whiteSpace: 'nowrap' as const,
  })

  return (
    <div style={embedded ? undefined : { minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      {/* Inside Monitor field reps the header and back button are that screen's. */}
      {!embedded && <PageHeader
        eyebrow="Reports"
        title="Field activity"
        subtitle="Attendance, meter readings and every outlet visit with its remarks."
        onBack={onBack}
      />}

      <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: 26 }}>

        <FilterBox title="Field activity" testId="field-box"
          note={given ? 'The person you pick changes everything in this box.'
            : 'The dates and person you pick change everything in this box.'}>
        {/* Range, unless the screen around it picks the dates. */}
        {!given && <div>
          <div style={{ marginBottom: 8 }}><Eyebrow>When</Eyebrow></div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
            {(['day', 'week', 'month', 'custom'] as RangeMode[]).map(m => (
              <button key={m} className="oc-action" onClick={() => setMode(m)} style={chip(mode === m)}>
                {m === 'day' ? 'Day' : m === 'week' ? 'Week' : m === 'month' ? 'Month' : 'Range'}
              </button>
            ))}
          </div>
          {mode === 'day' && <DayPicker value={day} onChange={setDay} />}
          {mode === 'week' && <WeekPicker value={week} onChange={setWeek} days={7} />}
          {mode === 'month' && <DateInput type="month" value={month} onChange={setMonth} />}
          {(mode === 'month' || mode === 'custom') && <HolidayNote from={range.from} to={range.to} />}
          {mode === 'custom' && (
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 12, color: t.text3, marginBottom: 5 }}>From</div>
                <DayPicker value={from} onChange={setFrom} />
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 12, color: t.text3, marginBottom: 5 }}>To</div>
                <DayPicker value={to} onChange={setTo} />
              </div>
            </div>
          )}
        </div>}

        {/* Who */}
        <div>
          <div style={{ marginBottom: 8 }}><Eyebrow>Who</Eyebrow></div>
          <CustomSelect value={who} onChange={setWho} placeholder="Everyone"
            options={[{ value: 'all', label: 'Everyone' },
              ...users.map(u => ({ value: u.uid, label: u.name }))]} />
        </div>

        {readError && <div style={{ fontSize: 13, color: t.warn }}>{readError}</div>}

        {/* Totals */}
        <StatGrid>
          <StatCard value={totals.days} label="Days worked"
            context={totals.stillOut > 0 ? `${totals.stillOut} still out` : 'All punched out'} />
          <StatCard value={totals.visits} label="Outlet visits"
            context={totals.days > 0 ? `${(totals.visits / totals.days).toFixed(1)} per day` : undefined} />
          <StatCard value={`${totals.km} km`} label="Distance claimed"
            context={totals.noMeter > 0 ? `${totals.noMeter} days with no meter` : 'All from meter readings'} />
        </StatGrid>

        {/* Attendance: everybody, not just who started a day. */}
        {!loading && attendance.length > 0 && (
          <div data-testid="field-attendance">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 8 }}>
              <Eyebrow>Attendance</Eyebrow>
              <ShowHide open={attOpen} onToggle={() => setAttOpen(o => !o)}
                what={`everybody · ${attendance.length}`} testId="field-attendance-toggle" />
            </div>
            {dayLine && (
              <div data-testid="field-attendance-line" style={{ fontSize: 13, color: dayLine.off ? t.off : t.text, marginBottom: 10 }}>
                {dayLine.off ? 'A day off for everyone'
                  : <>
                      <b>{dayLine.in}</b> in
                      {dayLine.notYet > 0 && <> · <b>{dayLine.notYet}</b> not started yet</>}
                      {dayLine.half > 0 && <> · <b>{dayLine.half}</b> half day</>}
                      {dayLine.leave > 0 && <> · <b>{dayLine.leave}</b> on leave</>}
                      {dayLine.absent > 0 && <> · <b>{dayLine.absent}</b> absent</>}
                      {dayLine.appeal > 0 && <span style={{ color: t.warn }}> · {dayLine.appeal} appeal waiting</span>}
                    </>}
              </div>
            )}
            {attOpen && (<>
            <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
              {attPage.shown.map(a => {
                const one = mode === 'day' ? a.days[0] : null
                const st = one ? statusOf(one) : null
                const rest = [a.sum.half && `${a.sum.half} half`, a.sum.leave && `${a.sum.leave} leave`,
                              a.sum.absent && `${a.sum.absent} absent`,
                              a.sum.appealsPending && `${a.sum.appealsPending} appeal waiting`].filter(Boolean).join(' · ')
                return (
                  <div key={a.uid} data-testid={`field-att-${a.uid}`}
                    style={{ display: 'flex', alignItems: 'baseline', gap: 16, borderTop: `0.5px solid ${t.border}`, padding: '11px 4px' }}>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 500, color: t.text }}>{a.name}</span>
                    <span style={{ fontSize: 13, textAlign: 'right',
                                   color: st ? toneColor(st.tone) : a.sum.absent > 0 ? t.warn : t.text2 }}>
                      {st ? (st.text || '—')
                        : `Present ${a.sum.present} of ${a.sum.working} working days${rest ? ` · ${rest}` : ''}`}
                    </span>
                  </div>
                )
              })}
            </div>
            {attPage.pager}
            </>)}
          </div>
        )}

        {/* Sessions */}
        {loading ? (
          <div style={{ fontSize: 14, color: t.text3 }}>Loading…</div>
        ) : shown.length === 0 ? (
          <EmptyState
            title="Nobody worked in this period"
            body="Once an officer punches in, their day appears here with their meter readings and every outlet they visited."
          />
        ) : (
          <>
          <div data-testid="field-scroll" className="oc-list-flush" style={{ borderBottom: `0.5px solid ${t.border}` }}>
            {dayPage.shown.map(s => {
              const vs = visitsFor(s.id)
              const cs = contactsFor(s.id)
              // Derived, never stored. A day with contacts and no visits was
              // worked from a desk — and saying so from what is on the record
              // stays true if a visit turns up late, which a label written at
              // nine in the morning would not.
              const isDesk = cs.length > 0 && vs.length === 0
              const isOpen = open.has(s.id!)
              const meterIssue = (s.odometerStatus ?? 'recorded') !== 'recorded'
              return (
                <div key={s.id} style={{ borderTop: `0.5px solid ${t.border}` }}>
                  <button className="oc-row" onClick={() => toggle(s.id!)} aria-expanded={isOpen}
                    style={{ width: '100%', display: 'flex', alignItems: 'baseline', gap: 16,
                             background: 'none', border: 'none', padding: '15px 10px',
                             textAlign: 'left', cursor: 'pointer' }}>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: 'block', fontSize: 15, fontWeight: 500, color: t.text }}>
                        {s.name}
                      </span>
                      <span style={{ display: 'block', fontSize: 13, color: t.text3, marginTop: 3 }}>
                        {s.date} · {s.fromAppeal ? 'claimed ' : ''}{hhmm(s.startAt)}
                        {s.endAt ? `–${hhmm(s.endAt)}` : ' · still out'}
                        {/* The nightly job ended it, not the rep: said so beside the time. */}
                        {s.autoClosed && <span style={{ color: t.warn }}> · auto-closed</span>}
                        {/* Worked on a declared holiday — worth seeing, it is not a usual day. */}
                        {holidayOn.has(s.date) && <span style={{ color: t.off }}> · holiday ({holidayOn.get(s.date)})</span>}
                        {/* Counted apart, always. A call is cheap to claim and
                            a visit is not; adding them together would destroy
                            the only number that says anybody went anywhere. */}
                        {isDesk
                          ? ` · from a desk · ${cs.length} ${cs.length === 1 ? 'contact' : 'contacts'}`
                          : ` · ${vs.length} ${vs.length === 1 ? 'visit' : 'visits'}` +
                            (cs.length ? ` · ${cs.length} ${cs.length === 1 ? 'contact' : 'contacts'}` : '')}
                      </span>
                    </span>
                    <span style={{ fontSize: 14, whiteSpace: 'nowrap',
                                   color: s.status === 'active' || s.autoClosed || meterIssue ? t.warn : t.text2 }}>
                      {s.autoClosed ? 'Not ended'
                        : s.claimedDistanceKm !== undefined ? `${s.claimedDistanceKm} km`
                        : meterIssue ? 'No meter' : '—'}
                    </span>
                  </button>

                  {isOpen && (
                    <div style={{ padding: '0 10px 18px' }}>

                      {/* The day itself */}
                      <div style={{ marginBottom: 14 }}>
                        <div style={{ marginBottom: 8 }}><Eyebrow>The day</Eyebrow></div>
                        <Detail label={s.fromAppeal ? 'Start claimed on appeal' : 'Punched in'} value={hhmm(s.startAt)}
                          loc={s.startLocation} locIssue={s.startLocationIssue} locExpected />
                        <Detail label="Punched out"
                          value={s.autoClosed ? 'Never — closed automatically'
                            : s.endAt ? hhmm(s.endAt) : 'Still out'}
                          warn={s.autoClosed}
                          loc={s.autoClosed ? undefined : s.endLocation}
                          locIssue={s.autoClosed ? undefined : s.endLocationIssue}
                          locExpected={!s.autoClosed && !!s.endAt} />
                        {meterIssue ? (
                          <Detail label="Meter"
                            value={`${ODOMETER_STATUS_LABEL[s.odometerStatus!]}${s.odometerIssueNote ? ` — ${s.odometerIssueNote}` : ''}`} warn />
                        ) : (
                          <>
                            <Detail label="Opening" value={s.startOdometerKm !== undefined ? `${s.startOdometerKm} km` : '—'} />
                            <Detail label="Closing" value={s.endOdometerKm !== undefined ? `${s.endOdometerKm} km` : '—'} />
                          </>
                        )}
                        {s.endOdometerIssueNote && (
                          <Detail label="At close" value={s.endOdometerIssueNote} warn />
                        )}
                        {s.startBatteryPct !== undefined && (
                          <Detail label="Battery"
 value={`${s.startBatteryPct}%${s.endBatteryPct !== undefined ?` → ${s.endBatteryPct}%` :''}`} />
                        )}

                        {(s.startOdometerPhoto || s.endOdometerPhoto) && (
                          <div style={{ display: 'flex', gap: 12, marginTop: 12 }}>
                            {s.startOdometerPhoto && (
                              <StoragePhoto path={s.startOdometerPhoto} label="Opening"
                                unverified={s.startOdometerPhotoVerified === false} />
                            )}
                            {s.endOdometerPhoto && (
                              <StoragePhoto path={s.endOdometerPhoto} label="Closing"
                                unverified={s.endOdometerPhotoVerified === false} />
                            )}
                          </div>
                        )}
                        {/* Taken but never stored — the app's fault or Storage's, not the rep's. */}
                        {(s.startOdometerPhotoFailed || s.endOdometerPhotoFailed) && (
                          <div style={{ fontSize: 12, color: t.text3, marginTop: 8, lineHeight: 1.5 }}>
                            {[
                              s.startOdometerPhotoFailed ? 'Opening photo' : null,
                              s.endOdometerPhotoFailed ? 'closing photo' : null,
                            ].filter(Boolean).join(' and ').replace(/^./, c => c.toUpperCase())}
                            {' '}taken but did not upload ({s.startOdometerPhotoFailed ?? s.endOdometerPhotoFailed}).
                          </div>
                        )}
                      </div>

                      {/* Where the day went.
                          Built from positions the app already records — the
                          opening punch, each shop punched into, the closing
                          punch — rather than from any kind of tracking. A stop
                          with no position is left out entirely rather than
                          guessed at, and the count says how many that was. */}
                      {(() => {
                        const stops: RouteStop[] = []
                        if (s.startLocation) stops.push({
                          lat: s.startLocation.lat, lng: s.startLocation.lng,
                          title: s.fromAppeal ? 'Started the day (claimed)' : 'Started the day', detail: hhmm(s.startAt),
                        })
                        vs.forEach(v => {
                          if (!v.punchInLocation) return
                          stops.push({
                            lat: v.punchInLocation.lat, lng: v.punchInLocation.lng,
                            title: v.partyName,
                            detail: `${hhmm(v.punchInAt)} · ${
                              proximity(v.distanceFromOutletM, v.punchInLocation.accuracy).label}`,
                          })
                        })
                        if (!s.autoClosed && s.endLocation && s.endAt) stops.push({
                          lat: s.endLocation.lat, lng: s.endLocation.lng,
                          title: 'Finished', detail: hhmm(s.endAt),
                        })

                        const missing = (s.startLocation ? 0 : 1)
                          + vs.filter(v => !v.punchInLocation).length

                        if (stops.length < 2) return (
                          <div style={{ marginBottom: 16 }}>
                            <div style={{ marginBottom: 8 }}><Eyebrow>Where the day went</Eyebrow></div>
                            <div style={{ fontSize: 13, color: t.text3, lineHeight: 1.6 }}>
                              Not enough positions to draw. A stop only appears here when a
                              location was recorded for it, and{' '}
                              {missing === 0 ? 'there was only one' : `${missing} had none`}.
                            </div>
                          </div>
                        )

                        return (
                          <div style={{ marginBottom: 16 }}>
                            <div style={{ marginBottom: 8 }}>
                              <Eyebrow>Where the day went ({stops.length} stops)</Eyebrow>
                            </div>
                            <LazyRouteMap stops={stops} />
                            <div style={{ marginTop: 10, borderBottom: `0.5px solid ${t.border}` }}>
                              {stops.map((stop, i) => (
                                <div key={i} style={{ display: 'flex', alignItems: 'baseline', gap: 10,
                                                      borderTop: `0.5px solid ${t.border}`, padding: '8px 0' }}>
                                  <span style={{
                                    width: 20, height: 20, borderRadius: '50%', flexShrink: 0,
                                    background: t.accent, color: t.bg, fontSize: 11, fontWeight: 600,
                                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                  }}>{stopLabel(i)}</span>
                                  <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: t.text }}>
                                    {stop.title}
                                    {stop.detail && (
                                      <span style={{ color: t.text3 }}>{' · '}{stop.detail}</span>
                                    )}
                                  </span>
                                </div>
                              ))}
                            </div>
                            <div style={{ fontSize: 12, color: t.text3, marginTop: 8, lineHeight: 1.6 }}>
                              The line joins the stops in the order they happened. It is not the
                              road taken — nothing records that.
                              {missing > 0 && ` ${missing} ${missing === 1 ? 'stop had' : 'stops had'} no location and ${missing === 1 ? 'is' : 'are'} not shown.`}
                            </div>
                          </div>
                        )
                      })()}

                      {/* Contacts — shown, and kept out of the visit count.
                          Nothing evidences a call beyond the rep's word, so it
                          is context rather than a number to be judged on. */}
                      {cs.length > 0 && (
                        <div style={{ marginBottom: 16 }}>
                          <div style={{ marginBottom: 8 }}><Eyebrow>Calls and messages ({cs.length})</Eyebrow></div>
                          <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
                            {cs.map(c => (
                              <div key={c.id} style={{ borderTop: `0.5px solid ${t.border}`, padding: '11px 0' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline' }}>
                                  <span style={{ fontSize: 14, fontWeight: 500, color: t.text }}>{c.partyName}{c.leadId && !c.partyId ? ' · lead' : ''}</span>
                                  <span style={{ fontSize: 12, color: t.text3, whiteSpace: 'nowrap' }}>{hhmm(c.at)}</span>
                                </div>
                                <div style={{ fontSize: 12, color: t.text3, marginTop: 3 }}>
                                  {ORDER_CHANNEL_LABEL[c.channel]}
                                  {c.contactPerson ? ` · spoke to ${c.contactPerson}` : isReached(callResultOf(c)) ? ' · nobody named' : ''}
                                  {c.allocationIds?.length
                                    ? ` · ${c.allocationIds.length} ${c.allocationIds.length === 1 ? 'order' : 'orders'}`
                                    : ''}
                                </div>
                                <div style={{ fontSize: 13, color: t.text2, marginTop: 4 }}>
                                  {callOutcomeText(c)}
                                </div>
                                {c.remarks && (
                                  <div style={{ fontSize: 13, color: t.text, marginTop: 3, lineHeight: 1.6 }}>
                                    “{c.remarks}”
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Visits */}
                      <div style={{ marginBottom: 8 }}><Eyebrow>Outlets ({vs.length})</Eyebrow></div>
                      {vs.length === 0 ? (
                        <div style={{ fontSize: 13, color: t.text3 }}>
                          {isDesk
                            ? 'None — this day was worked from a desk.'
                            : 'No outlets visited on this day.'}
                        </div>
                      ) : (
                        <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
                          {vs.map(v => (
                            <div key={v.id} style={{ borderTop: `0.5px solid ${t.border}`, padding: '13px 0' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline' }}>
                                <span style={{ fontSize: 14, fontWeight: 500, color: t.text }}>{v.partyName}</span>
                                <span style={{ fontSize: 12, whiteSpace: 'nowrap',
                                               color: v.status === 'abandoned' ? t.warn : t.text3 }}>
                                  {hhmm(v.punchInAt)}
                                  {v.status === 'abandoned' ? ' · never closed'
                                    : v.punchOutAt ? `–${hhmm(v.punchOutAt)}` : ' · open'}
                                  {v.durationMinutes ? ` · ${v.durationMinutes}m` : ''}
                                </span>
                              </div>
                              <div style={{ fontSize: 12, color: t.text3, marginTop: 3 }}>
                                {OUTLET_TYPE_LABEL[v.outletType]}
                                {v.paymentCollected !== undefined && (
                                  <span style={{ color: t.text2 }}>
                                    {` · ₹${v.paymentCollected.toLocaleString('en-IN')} collected`}
                                  </span>
                                )}
                                {(() => {
                                  // A verdict rather than a raw number. Coloured only
                                  // for the one band that deserves a question — a
                                  // manager scanning forty visits should see the one
                                  // logged from the next town without reading any of
                                  // them, and should not have that same colour thrown
                                  // by a phone that could not get a fix.
                                  const p = proximity(
                                    v.distanceFromOutletM,
                                    v.punchInLocation?.accuracy,
                                  )
                                  if (p.kind === 'no_pin') return null
                                  return (
                                    <span style={{ color: p.flag ? t.warn : undefined }}>
                                      {` · ${p.label}`}
                                    </span>
                                  )
                                })()}
                                {v.orderPlaced && ' · order booked'}
                              </div>

                              {/* Where the officer actually stood, at each end of the
                                  visit. Both fixes have been recorded since the outlet
                                  screen was written; until now nothing displayed them,
                                  so the only thing anybody could see about a visit's
                                  position was how far it was from the shop — which says
                                  nothing about where they were instead. */}
                              <div style={{ fontSize: 12, color: t.text3, marginTop: 4 }}>
                                Where the rep stood:{' '}
                                {v.punchInLocation
                                  ? <MapLink loc={v.punchInLocation}>arriving</MapLink>
                                  : <>arriving <NoFix issue={v.punchInLocationIssue} /></>}
                                {' · '}
                                {v.punchOutLocation
                                  ? <MapLink loc={v.punchOutLocation}>leaving</MapLink>
                                  : v.status === 'abandoned'
                                    ? 'never left'
                                    : v.status === 'open'
                                      ? 'still inside'
                                      : <>leaving <NoFix issue={v.punchOutLocationIssue} /></>}
                              </div>

                              {v.remarksCategory && (
                                <div style={{ fontSize: 13, color: t.text2, marginTop: 6 }}>
                                  {VISIT_OUTCOME_LABEL[v.remarksCategory]}
                                  {v.remarksReason ? ` — ${v.remarksReason}` : ''}
                                </div>
                              )}
                              {v.remarksText && (
                                <div style={{ fontSize: 13, color: t.text, marginTop: 4, lineHeight: 1.6 }}>
                                  “{v.remarksText}”
                                </div>
                              )}
                              {v.competitors?.length > 0 && (
                                <div style={{ fontSize: 12, color: t.text3, marginTop: 5 }}>
                                  Competitors: {v.competitors.map(c =>
                                    `${c.brand}${c.pricePerPack ? ` ₹${c.pricePerPack}` : ''}`).join(', ')}
                                </div>
                              )}
                              {v.stock?.length > 0 && (
                                <div style={{ fontSize: 12, color: t.text3, marginTop: 3 }}>
                                  On shelf: {v.stock.map(l => `${l.productName} ${l.qtyOnShelf}`).join(', ')}
                                </div>
                              )}
                              {v.photos?.length > 0 && (
                                <div className="oc-wrap" style={{ gap: 10, marginTop: 10 }}>
                                  {v.photos.map((p, i) => <StoragePhoto key={i} path={p.path} label={p.kind} />)}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          {dayPage.pager}
          </>
        )}
        </FilterBox>
      </div>
    </div>
  )
}

/**
 * A fix, as somewhere you can go and look.
 *
 * A latitude and a longitude on a screen tell a manager nothing. The whole
 * reason for recording where somebody was standing is being able to put it
 * against the street, so a fix is always a link out to a map and never a pair
 * of numbers. How good the fix was travels with it in the tooltip, because
 * "12 m" and "900 m" are very different claims about the same dot.
 */
function MapLink({ loc, children }: { loc: GeoPoint; children: ReactNode }) {
  const { t } = useTheme()
  return (
    <a href={`https://www.google.com/maps?q=${loc.lat},${loc.lng}`}
      target="_blank" rel="noopener noreferrer"
      title={typeof loc.accuracy === 'number'
        ? `Accurate to about ${Math.round(loc.accuracy)} m`
        : 'Accuracy not recorded'}
      style={{ color: t.accent, textDecoration: 'underline', textUnderlineOffset: 3 }}>
      {children}
    </a>
  )
}

/**
 * Why a fix is missing, when one is.
 *
 * `denied` is the only one of the four that is somebody's decision rather than
 * the world's, and the only one anybody can act on, so it is the only one that
 * gets the colour. The rest are stated and left alone — a rep who spent the
 * morning inside a concrete market has done nothing that needs answering for.
 */
function NoFix({ issue }: { issue?: LocationIssue }) {
  const { t } = useTheme()
  return (
    <span style={{ color: issue === 'denied' || issue === 'gps_off' ? t.warn : t.text3 }}>
      {issue ? LOCATION_ISSUE_LABEL[issue] : 'no location'}
    </span>
  )
}

/**
 * `locExpected` says a fix should have been taken here, so its absence is
 * reported rather than left blank. A blank reads as "the screen does not show
 * this"; what a manager needs to know is "the device did not supply it, and
 * here is why" — which is a fact about the day, and sometimes about the person.
 */
function Detail({ label, value, loc, locIssue, locExpected, warn }: {
  label: string; value: string
  loc?: GeoPoint; locIssue?: LocationIssue; locExpected?: boolean; warn?: boolean
}) {
  const { t } = useTheme()
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, padding: '7px 0' }}>
      <span style={{ fontSize: 13, color: t.text3 }}>{label}</span>
      <span style={{ fontSize: 13, color: warn ? t.warn : t.text, textAlign: 'right' }}>
        {value}
        {loc ? (
          <span style={{ marginLeft: 8 }}><MapLink loc={loc}>map</MapLink></span>
        ) : locExpected || locIssue ? (
          <span style={{ marginLeft: 8 }}><NoFix issue={locIssue} /></span>
        ) : null}
      </span>
    </div>
  )
}
