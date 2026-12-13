import { useState, useEffect, useMemo } from 'react'
import { collection, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import {
  AppUser, ManagerActivity, TaskStatus, ManagerActivityKind, MANAGER_ACTIVITY_LABEL,
  ManagerActivityAudit, ManagerActivitySnapshot,
  DutySession, LeaveRecord,
} from '../../types'
import { Day, dayOf, statusOf } from '../../attendance/attendance'
import { useHolidays } from '../../data/useHolidays'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isAdminRole } from '../../auth/permissions'
import CustomSelect from '../../components/CustomSelect'
import DateInput from '../../components/DateInput'
import DayPicker, { HolidayNote } from '../../components/DayPicker'
import WeekPicker from '../../components/WeekPicker'
import { FilterBox } from '../../components/FilterBox'
import { usePaged } from '../../components/Pager'
import {
  PageHeader, Note, EmptyState, Eyebrow, GhostButton,
} from '../../components/ui'
import { useMeetingTasks, STATUS_LABEL } from '../../data/tasks'
import { localDateStr } from '../../utils/date'
import DayActions, { DayNoteView } from '../../components/DayActions'
import type { CallTarget, RemoteContact } from '../../types'
import { hasTarget, progressOn, progressText, targetText, weekStartOf } from '../../data/callFunnel'

interface Props {
  onBack: () => void
}

/** A log entry, or a meeting task read as one (with its status). */
type Entry = ManagerActivity & { taskStatus?: TaskStatus }

const longDay = (d: string) =>
  new Date(d + 'T00:00:00').toLocaleDateString('en-IN',
    { weekday: 'long', day: 'numeric', month: 'short' })

type WhenMode = 'day' | 'week' | 'month' | 'custom'
const WHEN_LABEL: Record<WhenMode, string> = {
  day: 'A day', week: 'A week', month: 'A month', custom: 'A range',
}

function mondayOf(d: string): string {
  const x = new Date(d + 'T00:00:00')
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7))
  return localDateStr(x)
}

function addDays(d: string, n: number): string {
  const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return localDateStr(x)
}

const shortDay = (d: string) =>
  new Date(d + 'T00:00:00').toLocaleDateString('en-IN',
    { weekday: 'short', day: 'numeric', month: 'short' })

/** Whole days between the day an entry is about and the moment it was written. */
function daysLate(date: string, at: number): number {
  const made = new Date(localDateStr(new Date(at)) + 'T00:00:00').getTime()
  return Math.round((made - new Date(date + 'T00:00:00').getTime()) / 86_400_000)
}


/** "Title: Team review → Month-end review", one line per field that moved. */
function diffLines(before?: ManagerActivitySnapshot, after?: ManagerActivitySnapshot): string[] {
  if (!before || !after) return []
  const show = (k: keyof ManagerActivitySnapshot, v: unknown) =>
    v === undefined || v === '' ? '—'
      : k === 'kind' ? MANAGER_ACTIVITY_LABEL[v as ManagerActivityKind]
      : Array.isArray(v) ? (v.length ? v.join(', ') : '—')
      : k === 'minutes' ? `${v} min` : String(v)
  const names: [keyof ManagerActivitySnapshot, string][] = [
    ['kind', 'Kind'], ['title', 'What'], ['withNames', 'With'],
    ['partyName', 'Party'], ['minutes', 'How long'], ['notes', 'Notes'],
  ]
  return names
    .filter(([k]) => show(k, before[k]) !== show(k, after[k]))
    .map(([k, label]) => `${label}: ${show(k, before[k])} → ${show(k, after[k])}`)
}

/**
 * A manager's day in one line for the admin: attendance as the register reads
 * it. A past working day with no punch-in
 * says absent outright — the register's "No record" is too gentle for a
 * manager, whose day is not swept and marked by the morning job.
 */
function managerDayLine(day: Day, logged: number): { text: string; warn: boolean } {
  const s = statusOf(day)
  const base = day.mark === 'none' ? 'Absent — did not start the day' : s.text
  const worked = !!day.session
  if (logged > 0) return { text: base, warn: !worked && (day.mark === 'none' || day.mark === 'absent') }
  // A started day with no meeting logged is an ordinary day now: its task
  // work is listed under the line, and logging is only for meetings and days
  // out with a rep.
  if (worked) return { text: base, warn: false }
  if (day.mark === 'not_yet') return { text: 'Not started yet', warn: false }
  return { text: base, warn: day.mark === 'none' || day.mark === 'absent' || s.tone === 'warn' }
}

const ACTION_WORD: Record<ManagerActivityAudit['action'], string> = {
  added: 'added', edited: 'edited', deleted: 'deleted',
}

/**
 * Monitor managers: every manager's working days for an admin, with their
 * meetings and days out with a rep, their work on tasks and their note.
 *
 * Meetings and days out are tasks since Dec 2026 (kind 'meeting' /
 * 'joint_field'); the manager_activities log before that is read-only
 * history, shown alongside them for the days it covers, with its change
 * history. Admins only — a manager's own day is in My activity.
 */
export default function ManagerLog({ onBack }: Props) {
  const holidayOn = useHolidays()
  const { t } = useTheme()
  const { appUser } = useAuth()

  const isAdmin = isAdminRole(appUser)
  const today = localDateStr()

  const [logEntries, setEntries] = useState<ManagerActivity[]>([])
  const [mgrs, setMgrs] = useState<AppUser[]>([])
  const [sessions, setSessions] = useState<DutySession[]>([])
  const [leaves, setLeaves] = useState<LeaveRecord[]>([])
  const [readError, setReadError] = useState<string | null>(null)
  /** The window's first answer has arrived — until then a PDF would be of nothing. */
  const [loaded, setLoaded] = useState(false)
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [audit, setAudit] = useState<ManagerActivityAudit[]>([])
  // Admin view: a window and a person.
  // The same "When" as Monitor reps, so the two read alike. A manager's week is
  // Monday to Sunday — an office day or a meeting is not tied to the round.
  const [mode, setMode] = useState<WhenMode>('week')
  const [day, setDay] = useState(today)
  const [weekStart, setWeekStart] = useState(mondayOf(today))
  const [month, setMonth] = useState(today.slice(0, 7))
  const [customFrom, setCustomFrom] = useState(addDays(today, -6))
  const [customTo, setCustomTo] = useState(today)
  const [from, to] = useMemo((): [string, string] => {
    if (mode === 'day') return [day, day]
    if (mode === 'week') return [weekStart, addDays(weekStart, 6)]
    if (mode === 'month') {
      const [y, m] = month.split('-').map(Number)
      return [`${month}-01`, localDateStr(new Date(y, m, 0))]
    }
    return customFrom <= customTo ? [customFrom, customTo] : [customTo, customFrom]
  }, [mode, day, weekStart, month, customFrom, customTo])
  const [who, setWho] = useState('')

  useEffect(() => {
    const u1 = onSnapshot(collection(db, 'users'), s => {
      const users = s.docs.map(d => ({ uid: d.id, ...d.data() } as AppUser))
        .filter(u => u.status === 'approved')
        .sort((a, b) => a.name.localeCompare(b.name))
      setMgrs(users.filter(u => u.role === 'sales_manager'))
    })
    return () => { u1() }
  }, [])

  /**
   * The managers' attendance over the window, so a day with nothing logged is
   * told apart: absent, on leave, or present and simply silent. The same duty
   * sessions and leave the register reads, judged by the same dayOf, so the two
   * screens cannot disagree about a day.
   */
  useEffect(() => {
    if (!isAdmin) return
    const u1 = onSnapshot(
      query(collection(db, 'duty_sessions'), where('date', '>=', from), where('date', '<=', to)),
      s => setSessions(s.docs.map(d => ({ id: d.id, ...d.data() } as DutySession))),
      () => setSessions([]),
    )
    const u2 = onSnapshot(
      query(collection(db, 'leave_records'), where('date', '>=', from), where('date', '<=', to)),
      s => setLeaves(s.docs.map(d => ({ id: d.id, ...d.data() } as LeaveRecord))),
      () => setLeaves([]),
    )
    return () => { u1(); u2() }
  }, [isAdmin, from, to])

  /**
   * Meetings and days out with a rep, from both places: tasks of those kinds
   * (since Dec 2026) and the old log. A task reads as an entry, carrying its
   * status so one not yet held says so.
   */
  const meetingTasks = useMeetingTasks(isAdmin, from, to)
  const entries = useMemo((): Entry[] => [
    ...logEntries,
    ...meetingTasks.map(x => ({
      id: `task_${x.id}`, uid: x.assigneeUid, name: x.assigneeName, date: x.date,
      kind: x.kind!, title: x.title, withUids: x.withUids ?? [], withNames: x.withNames ?? [],
      ...(x.partyName ? { partyName: x.partyName } : {}),
      ...(x.spentMins ? { minutes: x.spentMins } : {}),
      ...(x.notes ? { notes: x.notes } : {}),
      createdAt: x.createdAt, taskStatus: x.status,
    })),
  ], [logEntries, meetingTasks])

  // The admin's change history, over the same window as the entries.
  useEffect(() => {
    if (!isAdmin) return
    return onSnapshot(
      query(collection(db, 'manager_activity_audit'),
        where('date', '>=', from), where('date', '<=', to)),
      s => setAudit(s.docs.map(d => ({ id: d.id, ...d.data() } as ManagerActivityAudit))),
      () => setAudit([]),
    )
  }, [isAdmin, from, to])

  useEffect(() => {
    if (!appUser) return
    setReadError(null)
    setLoaded(false)
    if (!isAdmin) return
    // By date, which the standalone admin branch of the rules answers.
    const q = query(collection(db, 'manager_activities'),
      where('date', '>=', from), where('date', '<=', to))
    return onSnapshot(q,
      s => { setLoaded(true); setEntries(s.docs.map(d => ({ id: d.id, ...d.data() } as ManagerActivity))) },
      err => {
        setLoaded(true)
        setReadError(err?.code === 'permission-denied'
          ? 'Firestore turned down the read. The deployed rules may be older than this build.'
          : 'Could not load the log.')
      },
    )
  }, [appUser, isAdmin, from, to])

  /**
   * Call targets for the months the window touches, and the managers' calls
   * from the first of the earliest month: a day's card reads its month's
   * target against the calls made from the 1st up to that day.
   */
  const months = useMemo(() => {
    const out: string[] = []
    for (let m = from.slice(0, 7); m <= to.slice(0, 7);) {
      out.push(m)
      const [y, mo] = m.split('-').map(Number)
      m = `${mo === 12 ? y + 1 : y}-${String(mo === 12 ? 1 : mo + 1).padStart(2, '0')}`
      if (out.length > 24) break
    }
    return out
  }, [from, to])
  const [callTargets, setCallTargets] = useState<CallTarget[]>([])
  const [mgrCalls, setMgrCalls] = useState<RemoteContact[]>([])
  useEffect(() => {
    if (!isAdmin) return
    const u1 = onSnapshot(
      query(collection(db, 'call_targets'), where('month', 'in', months.slice(0, 10))),
      s => setCallTargets(s.docs.map(d => ({ id: d.id, ...d.data() } as CallTarget))),
      () => setCallTargets([]),
    )
    const u2 = onSnapshot(
      // From the Monday before the first month, where a weekly target's first week starts.
      query(collection(db, 'remote_contacts'), where('date', '>=', weekStartOf(`${months[0]}-01`)), where('date', '<=', to)),
      s => setMgrCalls(s.docs.map(d => d.data() as RemoteContact).filter(c => c.role === 'sales_manager')),
      () => setMgrCalls([]),
    )
    return () => { u1(); u2() }
  }, [isAdmin, months, to])

  /**
   * A manager's call target as it stood on `date`: that day for a daily one,
   * the week to that day for a weekly one, the month to that day for a
   * monthly one. Null with no target that month.
   */
  const callLine = (uid: string, date: string) => {
    const tg = callTargets.find(x => x.uid === uid && x.month === date.slice(0, 7))
    if (!hasTarget(tg)) return null
    return {
      progress: progressOn(tg, mgrCalls, date, today),
      thatDay: mgrCalls.filter(c => c.uid === uid && c.date === date).length,
    }
  }

  const changes = useMemo(
    () => (who ? audit.filter(a => a.uid === who) : audit).sort((a, b) => b.at - a.at),
    [audit, who],
  )
  const changePage = usePaged(changes)

  const forAdmin = useMemo(() => {
    const rows = who ? entries.filter(e => e.uid === who) : entries
    const byDay = new Map<string, Entry[]>()
    rows.forEach(e => {
      if (!byDay.has(e.date)) byDay.set(e.date, [])
      byDay.get(e.date)!.push(e)
    })
    return [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0]))
  }, [entries, who])

  const managers = useMemo(() => {
    const seen = new Map<string, string>()
    mgrs.forEach(m => seen.set(m.uid, m.name))
    // Somebody who logged in this window but is no longer a manager still shows.
    entries.forEach(e => { if (!seen.has(e.uid)) seen.set(e.uid, e.name) })
    return [...seen.entries()].map(([uid, name]) => ({ value: uid, label: name }))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [mgrs, entries])

  /**
   * One row per manager per day, newest day first — every day, not only the
   * days with entries, because the day nothing was logged is the one worth
   * seeing. Days still to come are left out, and so is a Sunday or holiday
   * nobody worked or logged anything on; a row saying "Sunday" for each
   * manager would only bury the rest.
   */
  const dayRows = useMemo(() => {
    const out: { date: string; uid: string; name: string; day: Day; rows: Entry[] }[] = []
    const people = who ? managers.filter(m => m.value === who) : managers
    for (let d = to > today ? today : to; d >= from; d = addDays(d, -1)) {
      for (const m of people) {
        const day = dayOf(m.value, d, today, sessions, leaves, holidayOn)
        const rows = entries.filter(e => e.uid === m.value && e.date === d)
          .sort((a, b) => a.createdAt - b.createdAt)
        if ((day.mark === 'off' || day.mark === 'holiday' || day.mark === 'future') && rows.length === 0) continue
        out.push({ date: d, uid: m.value, name: m.label, day, rows })
      }
    }
    return out
  }, [managers, who, from, to, today, sessions, leaves, holidayOn, entries])

  // A fortnight of days a page, newest first. Paged by day rather than by row,
  // so a team of managers does not push the rest of the week onto page three.
  const byDay = useMemo(() => {
    const m = new Map<string, typeof dayRows>()
    dayRows.forEach(r => { if (!m.has(r.date)) m.set(r.date, []); m.get(r.date)!.push(r) })
    return [...m.entries()]
  }, [dayRows])
  const adminPage = usePaged(byDay, 14)
  const adminShown = adminPage.shown

  /** The window as shown, so the file still says what it covers once it has left the app. */
  const downloadPdf = async () => {
    setPdfBusy(true)
    setPdfError(null)
    try {
      const { downloadManagerLogPdf } = await import('./managerLogPdf')
      const [a, b] = from <= to ? [from, to] : [to, from]
      const short = (d: string) => new Date(d + 'T00:00:00')
        .toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
      await downloadManagerLogPdf(forAdmin, {
        period: a === b ? short(a) : `${short(a)} - ${short(b)}`,
        who: who ? managers.find(m => m.value === who)?.label ?? 'One manager' : 'Everybody',
        from: a, to: b,
      })
    } catch (e) {
      console.error('[ManagerLog] PDF failed', e)
      setPdfError('The PDF could not be made. Try again, or check the connection if this keeps happening.')
    } finally {
      setPdfBusy(false)
    }
  }

  const line = (e: Entry) => [
    MANAGER_ACTIVITY_LABEL[e.kind],
    // A meeting task not yet held says where it is.
    e.taskStatus && e.taskStatus !== 'done' && e.taskStatus !== 'closed' ? `not held yet · ${STATUS_LABEL[e.taskStatus]}` : null,
    e.withNames?.length ? e.withNames.join(', ') : null,
    e.partyName,
    e.minutes ? `${e.minutes} min` : null,
  ].filter(Boolean).join(' · ')

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader
        eyebrow="Reports"
        title="Monitor managers"
        subtitle="Each manager's days: meetings and days out with a rep, work on tasks, and their note."
        onBack={onBack}
      />

      <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 760 }}>
        {readError && <Note tone="warn">{readError}</Note>}

        {/* ── AN ADMIN READING IT BACK ────────────────────────────────────── */}
        {isAdmin && (
          <FilterBox title="Entries" testId="managers-box"
            note="The dates and manager you pick change everything in this box — the PDF too.">
            <div>
              <div style={{ marginBottom: 8 }}><Eyebrow>When</Eyebrow></div>
              <div className="oc-wrap" style={{ gap: 6, alignItems: 'center' }}>
                {(['day', 'week', 'month', 'custom'] as WhenMode[]).map(m => (
                  <button key={m} className="oc-action" onClick={() => setMode(m)}
                    aria-pressed={mode === m}
                    style={{
                      background: 'none',
                      border: `0.5px solid ${mode === m ? t.text2 : t.border}`,
                      borderRadius: 99, padding: '6px 13px', fontSize: 12,
                      color: mode === m ? t.text : t.text3, cursor: 'pointer', whiteSpace: 'nowrap',
                    }}>
                    {WHEN_LABEL[m]}
                  </button>
                ))}
                <div style={{ flex: '1 1 300px', display: 'flex', gap: 10, minWidth: 0 }}>
                  {mode === 'day' && (
                    <div style={{ flex: 1, minWidth: 140 }}>
                      <DayPicker value={day} onChange={setDay} ariaLabel="Day" />
                    </div>
                  )}
                  {mode === 'week' && (
                    <div style={{ flex: 1, minWidth: 140 }}>
                      <WeekPicker value={weekStart} onChange={setWeekStart} days={7} />
                    </div>
                  )}
                  {mode === 'month' && (
                    <div style={{ flex: 1, minWidth: 140 }}>
                      <DateInput type="month" value={month} onChange={setMonth} ariaLabel="Month" />
                    </div>
                  )}
                  {mode === 'custom' && (
                    <>
                      <div style={{ flex: 1, minWidth: 130 }}>
                        <DayPicker value={customFrom} onChange={setCustomFrom} ariaLabel="From" />
                      </div>
                      <div style={{ flex: 1, minWidth: 130 }}>
                        <DayPicker value={customTo} onChange={setCustomTo} ariaLabel="To" />
                      </div>
                    </>
                  )}
                </div>
              </div>
              {(mode === 'month' || mode === 'custom') && <HolidayNote from={from} to={to} />}
            </div>

            <div className="oc-wrap" style={{ gap: 16 }}>
              <div style={{ flex: 1, minWidth: 180 }}>
                <div style={{ marginBottom: 8 }}><Eyebrow>Who</Eyebrow></div>
                <CustomSelect
                  value={who}
                  onChange={setWho}
                  options={[{ value: '', label: 'Everybody' }, ...managers]}
                  placeholder="Everybody"
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              {pdfError && <span style={{ fontSize: 12, color: t.warn }}>{pdfError}</span>}
              <GhostButton onClick={downloadPdf} disabled={pdfBusy || !loaded || forAdmin.length === 0}>
                {pdfBusy ? 'Making the PDF…' : !loaded ? 'Loading…' : 'Download PDF'}
              </GhostButton>
            </div>

            {dayRows.length === 0 ? (
              <EmptyState
                title={managers.length === 0 ? 'No sales managers yet' : 'No working days in this window'}
                body="Every manager shows here for every working day — absent, on leave, or present — with what they logged."
              />
            ) : (
            <>
            <div data-testid="managers-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 18, padding: '10px 0' }}>
            {adminShown.map(([date, people]) => (
              <div key={date}>
                <div style={{ marginBottom: 10 }}>
                  <Eyebrow>{longDay(date)}</Eyebrow>
                  {holidayOn.has(date) && (
                    <span style={{ fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase',
                                   color: t.off, marginLeft: 8 }}>· Holiday — {holidayOn.get(date)}</span>
                  )}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {people.map(p => {
                    const status = managerDayLine(p.day, p.rows.length)
                    const calls = callLine(p.uid, date)
                    return (
                    <div key={p.uid} data-testid="manager-day" style={{ background: t.card, border: `0.5px solid ${t.border2}`,
                      borderRadius: 8, padding: '13px 16px' }}>
                      <div style={{ fontSize: 14, color: t.text, fontWeight: 500 }}>{p.name}</div>
                      <div style={{ fontSize: 12, color: status.warn ? t.warn : t.text3, marginTop: 2 }}>
                        {status.text}
                      </div>
                      {/* Their call target for the month, if one is set: made so far against it. */}
                      {calls && (
                        <div data-testid="manager-day-calls" style={{ fontSize: 12, color: t.text2, marginTop: 6 }}>
                          <span style={{ color: t.text3 }}>Call target {targetText(calls.progress.target)} · </span>
                          <span style={{ color: calls.progress.met ? t.good : undefined }}>
                            {progressText({ ...calls.progress, span: calls.progress.period === 'day' ? 'on the day'
                              : calls.progress.period === 'week' ? 'the week to this day' : 'the month to this day' })}
                          </span>
                          {calls.progress.period !== 'day' && ` · ${calls.thatDay} ${calls.thatDay === 1 ? 'call' : 'calls'} on the day`}
                        </div>
                      )}
                      {/* What their tasks show for the day, and their note on it. */}
                      <div data-testid="manager-day-tasks" style={{ marginTop: 10, background: t.tint, borderRadius: 6,
                        padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <Eyebrow>Task updates</Eyebrow>
                        <DayActions uid={p.uid} date={date} compact />
                        <DayNoteView uid={p.uid} date={date} />
                      </div>
                    {p.rows.map(e => (
                      <div key={e.id} style={{ padding: '8px 0 0 12px', borderLeft: `0.5px solid ${t.border}`, marginTop: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 14 }}>
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <span style={{ display: 'block', fontSize: 14, color: t.text }}>
                              {e.title}
                            </span>
                            <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                              {line(e)}
                            </span>
                            {(daysLate(e.date, e.createdAt) > 0 || e.updatedAt) && (
                              <span style={{ display: 'block', fontSize: 12, color: t.warn, marginTop: 2 }}>
                                {[
                                  daysLate(e.date, e.createdAt) > 0
                                    ? `Logged ${shortDay(localDateStr(new Date(e.createdAt)))} · ${daysLate(e.date, e.createdAt)} day${daysLate(e.date, e.createdAt) === 1 ? '' : 's'} late`
                                    : null,
                                  e.updatedAt ? `edited ${shortDay(localDateStr(new Date(e.updatedAt)))}` : null,
                                ].filter(Boolean).join(' · ')}
                              </span>
                            )}
                          </span>
                        </div>
                        {e.notes && (
                          <div style={{ fontSize: 12, color: t.text2, marginTop: 5, lineHeight: 1.6 }}>
                            {e.notes}
                          </div>
                        )}
                      </div>
                    ))}
                    </div>
                    )
                  })}
                </div>
              </div>
            ))}
            </div>
            {adminPage.pager}
            </>
            )}

            {/* Everything that was added late, changed or taken out, newest first.
                A deleted entry lives only here. */}
            <div data-testid="managers-changes">
              <div style={{ margin: '6px 0 10px' }}><Eyebrow>Changes · {changes.length}</Eyebrow></div>
              {changes.length === 0 ? (
                <div style={{ fontSize: 13, color: t.text3, lineHeight: 1.6 }}>
                  No entries for these days were added, edited or deleted. Changes made before
                  this history existed are not listed.
                </div>
              ) : (
                <>
                  <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
                    {changePage.shown.map(a => {
                      const late = daysLate(a.date, a.at)
                      const title = (a.after ?? a.before)?.title ?? ''
                      return (
                        <div key={a.id} style={{ borderTop: `0.5px solid ${t.border}`, padding: '12px 0' }}>
                          <div style={{ fontSize: 14, color: t.text }}>
                            {a.byName} {ACTION_WORD[a.action]} “{title}”
                            <span style={{ color: t.text3 }}> for {shortDay(a.date)}</span>
                          </div>
                          <div style={{ fontSize: 12, color: late > 0 || a.action === 'deleted' ? t.warn : t.text3, marginTop: 2 }}>
                            {new Date(a.at).toLocaleString('en-IN', {
                              weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
                            })}
                            {late > 0 ? ` · ${late} day${late === 1 ? '' : 's'} after` : ''}
                            {a.by !== a.uid ? ` · in ${a.name}’s log` : ''}
                          </div>
                          {a.action === 'edited' && diffLines(a.before, a.after).map((d, i) => (
                            <div key={i} style={{ fontSize: 12, color: t.text2, marginTop: 3, lineHeight: 1.5 }}>{d}</div>
                          ))}
                          {a.action === 'deleted' && a.before && (
                            <div style={{ fontSize: 12, color: t.text2, marginTop: 3, lineHeight: 1.5 }}>
                              Was: {line({ ...a.before } as ManagerActivity)}{a.before.notes ? ` — ${a.before.notes}` : ''}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                  {changePage.pager}
                </>
              )}
            </div>
          </FilterBox>
        )}
      </div>
    </div>
  )
}
