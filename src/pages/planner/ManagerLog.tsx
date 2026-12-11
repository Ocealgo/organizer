import { useState, useEffect, useMemo } from 'react'
import { collection, doc, query, where, writeBatch } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import {
  AppUser, Party, ManagerActivity, ManagerActivityKind, MANAGER_ACTIVITY_LABEL,
  ManagerActivityAudit, ManagerActivitySnapshot, MANAGER_BACKDATE_DAYS,
  DutySession, LeaveRecord,
} from '../../types'
import { Day, dayOf, statusOf } from '../../attendance/attendance'
import { useHolidays } from '../../data/useHolidays'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useCanSee } from '../../data/team'
import { useConfirm } from '../../hooks/useConfirm'
import { isAdminRole, isFieldStaff } from '../../auth/permissions'
import CustomSelect from '../../components/CustomSelect'
import DateInput from '../../components/DateInput'
import DayPicker, { HolidayNote } from '../../components/DayPicker'
import WeekPicker from '../../components/WeekPicker'
import { FilterBox } from '../../components/FilterBox'
import { usePaged } from '../../components/Pager'
import {
  PageHeader, Section, Field, Note, EmptyState, Eyebrow,
  ChipGroup, GhostButton, PrimaryButton, inputStyle,
} from '../../components/ui'
import { localDateStr } from '../../utils/date'
import DayActions, { DayNoteBox, DayNoteView } from '../../components/DayActions'

interface Props {
  onBack: () => void
  /** Open one of the day's tasks, when the screen holding this can. */
  onOpenTask?: (taskId: string) => void
}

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

/** Firestore refuses `undefined`, so a snapshot carries only what is set. */
function snapshotOf(e: Partial<ManagerActivity>): ManagerActivitySnapshot {
  const s: Record<string, unknown> = { kind: e.kind, title: e.title }
  if (e.withNames?.length) s.withNames = e.withNames
  if (e.partyName) s.partyName = e.partyName
  if (e.minutes !== undefined) s.minutes = e.minutes
  if (e.notes) s.notes = e.notes
  return s as ManagerActivitySnapshot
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
 * What a manager did.
 *
 * Deliberately only the parts nothing else records. The app already knows who
 * assigned the week, approved the leave, confirmed the money and dispatched the
 * stock — every one of those stamps its actor. Asking for those again is how a
 * log turns into fiction: people stop filling in what the system plainly
 * already has, and then the whole thing is half-true, which is worse than
 * empty.
 *
 * So three things, and only three. A meeting leaves no trace anywhere. A day
 * out with a rep records the visits but never who was being coached. And a day
 * at the desk produces nothing at all.
 *
 * A manager works on one day at a time — today, or any of the last
 * MANAGER_BACKDATE_DAYS — and sees that day's entries, so they do not log the
 * same meeting twice and can fix a typo. A day that got away can be caught up
 * on later; every add, edit and delete leaves a line in manager_activity_audit,
 * so an admin sees what was written late and what was changed or taken out.
 * Other people's days are an admin's.
 */
export default function ManagerLog({ onBack, onOpenTask }: Props) {
  const holidayOn = useHolidays()
  const { t } = useTheme()
  const { appUser } = useAuth()
  const { modal, showConfirm } = useConfirm()

  const isAdmin = isAdminRole(appUser)
  const today = localDateStr()

  const [entries, setEntries] = useState<ManagerActivity[]>([])
  const [repsRaw, setReps] = useState<AppUser[]>([])
  // A manager sees their own team here: their reportees, staff nobody is
  // assigned to yet, and themselves; never another manager or their people.
  // Admins see everyone. See canSee in data/team.ts.
  const seesViewer = useAuth().appUser
  const sees = useCanSee(seesViewer)
  const reps = useMemo(() => repsRaw.filter((x: any) => sees(x.uid)), [repsRaw, sees])
  const [mgrs, setMgrs] = useState<AppUser[]>([])
  const [sessions, setSessions] = useState<DutySession[]>([])
  const [leaves, setLeaves] = useState<LeaveRecord[]>([])
  const [parties, setParties] = useState<Party[]>([])
  const [readError, setReadError] = useState<string | null>(null)
  /** The window's first answer has arrived — until then a PDF would be of nothing. */
  const [loaded, setLoaded] = useState(false)
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [audit, setAudit] = useState<ManagerActivityAudit[]>([])
  /** The day the manager is logging for. */
  const [logDate, setLogDate] = useState(today)
  const earliest = addDays(today, -MANAGER_BACKDATE_DAYS)
  /** uid → when they punched in on logDate. Only these can be named in a meeting. */
  const [startedToday, setStartedToday] = useState<Map<string, number>>(new Map())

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

  // The form.
  const [kind, setKind] = useState<ManagerActivityKind>('meeting')
  const [title, setTitle] = useState('')
  const [withUids, setWithUids] = useState<string[]>([])
  const [partyId, setPartyId] = useState('')
  const [minutes, setMinutes] = useState('')
  const [notes, setNotes] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [blocked, setBlocked] = useState<string | null>(null)

  useEffect(() => {
    const u1 = onSnapshot(collection(db, 'users'), s => {
      const users = s.docs.map(d => ({ uid: d.id, ...d.data() } as AppUser))
        .filter(u => u.status === 'approved')
        .sort((a, b) => a.name.localeCompare(b.name))
      setReps(users.filter(u => isFieldStaff(u)))
      setMgrs(users.filter(u => u.role === 'sales_manager'))
    })
    const u2 = onSnapshot(collection(db, 'parties'), s =>
      setParties(s.docs.map(d => ({ id: d.id, ...d.data() } as Party))))
    return () => { u1(); u2() }
  }, [])

  /**
   * Who actually started work on the day being logged.
   *
   * Only they can be named in a meeting. It means somebody has to punch in
   * before they can be recorded as attending — so a rep at a nine o'clock
   * meeting has to start their day first, which is worth telling them once
   * rather than leaving managers to discover the list is empty. For an earlier
   * day it is that day's punch-ins, so a late entry cannot name somebody who
   * was not working.
   */
  useEffect(() => {
    if (isAdmin) return
    return onSnapshot(
      query(collection(db, 'duty_sessions'), where('date', '==', logDate)),
      s => setStartedToday(new Map(s.docs.map(d => {
        const v = d.data() as { uid: string; startAt: number }
        return [v.uid, v.startAt]
      }))),
      () => setStartedToday(new Map()),
    )
  }, [isAdmin, logDate])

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
    // A manager asks only for their own, which is the shape their rule allows.
    // An admin asks by date, which the standalone admin branch answers.
    const q = isAdmin
      ? query(collection(db, 'manager_activities'),
          where('date', '>=', from), where('date', '<=', to))
      : query(collection(db, 'manager_activities'), where('uid', '==', appUser.uid))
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

  const mine = useMemo(
    () => entries.filter(e => e.uid === appUser?.uid && e.date === logDate)
      .sort((a, b) => b.createdAt - a.createdAt),
    [entries, appUser, logDate],
  )

  const changes = useMemo(
    () => (who ? audit.filter(a => a.uid === who) : audit).sort((a, b) => b.at - a.at),
    [audit, who],
  )
  const changePage = usePaged(changes)

  const forAdmin = useMemo(() => {
    const rows = who ? entries.filter(e => e.uid === who) : entries
    const byDay = new Map<string, ManagerActivity[]>()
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
    const out: { date: string; uid: string; name: string; day: Day; rows: ManagerActivity[] }[] = []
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

  /**
   * Only people who have started their day can be named.
   *
   * It means a rep at a nine o'clock meeting has to punch in before the meeting
   * can be recorded against them — worth knowing, because the alternative
   * reading is that the list is broken. The form says so when it is empty.
   */
  const startedReps = useMemo(
    () => reps.filter(r => startedToday.has(r.uid)),
    [reps, startedToday],
  )

  const reset = () => {
    setEditingId(null); setKind('meeting'); setTitle('')
    setWithUids([]); setPartyId(''); setMinutes(''); setNotes(''); setBlocked(null)
  }

  const openEdit = (e: ManagerActivity) => {
    setEditingId(e.id!); setKind(e.kind); setTitle(e.title)
    setWithUids(e.withUids ?? []); setPartyId(e.partyId ?? '')
    setMinutes(e.minutes?.toString() ?? ''); setNotes(e.notes ?? ''); setBlocked(null)
  }

  const save = async () => {
    if (!appUser) return
    if (!title.trim()) { setBlocked('Say what it was — a few words is enough.'); return }
    if (kind === 'joint_field' && withUids.length === 0) {
      // The whole point of this kind is which rep was being coached.
      setBlocked('Choose who you were out with.')
      return
    }
    setBlocked(null); setSaving(true)
    try {
      const party = parties.find(p => p.id === partyId)
      const existing = editingId ? entries.find(e => e.id === editingId) : undefined
      const payload = {
        uid: appUser.uid,
        name: appUser.name,
        // An edit stays on the day it is about.
        date: existing?.date ?? logDate,
        kind,
        title: title.trim(),
        // Always written, empty array included. The rule that lets a rep read a
        // meeting they were at checks membership of this field, and a rule
        // cannot check a field that is sometimes absent.
        withUids,
        withNames: withUids.map(u => reps.find(r => r.uid === u)?.name ?? ''),
        ...(party ? { partyId: party.id, partyName: party.name } : {}),
        ...(minutes.trim() ? { minutes: Number(minutes) } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      }
      // The entry and its audit line land together or not at all.
      const now = Date.now()
      const batch = writeBatch(db)
      const ref = editingId
        ? doc(db, 'manager_activities', editingId)
        : doc(collection(db, 'manager_activities'))
      if (editingId) batch.update(ref, { ...payload, updatedAt: now })
      else batch.set(ref, { ...payload, createdAt: now })
      const line: Omit<ManagerActivityAudit, 'id'> = {
        activityId: ref.id,
        uid: appUser.uid, name: appUser.name, date: payload.date,
        action: editingId ? 'edited' : 'added',
        by: appUser.uid, byName: appUser.name, at: now,
        ...(existing ? { before: snapshotOf(existing) } : {}),
        after: snapshotOf(payload),
      }
      batch.set(doc(collection(db, 'manager_activity_audit')), line)
      await batch.commit()
      reset()
    } catch (e: any) {
      setBlocked(e?.code === 'permission-denied'
        ? 'Firestore refused that. Only a sales manager can log their own day.'
        : e?.message || 'Could not save it.')
    } finally { setSaving(false) }
  }

  const remove = async (e: ManagerActivity) => {
    const ok = await showConfirm('Delete this entry?', `${e.title} — ${longDay(e.date)}.`, 'Delete')
    if (!ok || !appUser) return
    const batch = writeBatch(db)
    batch.delete(doc(db, 'manager_activities', e.id!))
    const line: Omit<ManagerActivityAudit, 'id'> = {
      activityId: e.id!,
      uid: e.uid, name: e.name, date: e.date,
      action: 'deleted',
      by: appUser.uid, byName: appUser.name, at: Date.now(),
      before: snapshotOf(e),
    }
    batch.set(doc(collection(db, 'manager_activity_audit')), line)
    try {
      await batch.commit()
      if (editingId === e.id) reset()
    } catch (err: any) {
      setBlocked(err?.code === 'permission-denied'
        ? 'Firestore refused that. The deployed rules may be older than this build.'
        : err?.message || 'Could not delete it.')
    }
  }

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

  const line = (e: ManagerActivity) => [
    MANAGER_ACTIVITY_LABEL[e.kind],
    e.withNames?.length ? e.withNames.join(', ') : null,
    e.partyName,
    e.minutes ? `${e.minutes} min` : null,
  ].filter(Boolean).join(' · ')

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      {modal}
      <PageHeader
        eyebrow={isAdmin ? 'Reports' : 'My day'}
        title={isAdmin ? 'Monitor managers' : 'What I did'}
        subtitle={isAdmin
          ? 'Meetings and days out with a rep — and every change made to them.'
          : 'What your tasks show you did, a note on the day, and any meetings or days out with a rep.'}
        onBack={onBack}
      />

      <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 760 }}>
        {readError && <Note tone="warn">{readError}</Note>}

        {/* ── A MANAGER'S OWN DAY ─────────────────────────────────────────── */}
        {!isAdmin && (
          <>
            <Note>
              Approvals, dispatches, the week you assigned and the money you confirmed are
              already recorded against your name — no need to write those here. Your work on
              tasks fills in below by itself. This is for what nothing else sees.
            </Note>

            <Section label={`From your tasks · ${logDate === today ? 'today' : longDay(logDate)}`}>
              <DayActions date={logDate} onOpenTask={onOpenTask} />
            </Section>

            <Section label="Additional note on the day (optional)">
              <DayNoteBox date={logDate} />
            </Section>

            <Section label={editingId ? 'Edit this entry' : 'Log something'}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <Field label="Which day"
                  hint={`Today, or any of the last ${MANAGER_BACKDATE_DAYS} days you did not get to log.`}>
                  <div style={{ maxWidth: 220 }}>
                    <DayPicker
                      value={logDate}
                      min={earliest}
                      max={today}
                      ariaLabel="Which day"
                      onChange={d => {
                        if (d < earliest || d > today) return
                        // Who can be named depends on the day, so a half-made
                        // entry does not carry across to another one.
                        reset(); setLogDate(d)
                      }}
                    />
                  </div>
                  {logDate !== today && (
                    <div style={{ marginTop: 8 }}>
                      <Note tone="warn">
                        Logging for {longDay(logDate)}. That is fine — the admin team sees
                        it was added later, on {shortDay(today)}.
                      </Note>
                    </div>
                  )}
                </Field>

                <Field label="What kind">
                  <ChipGroup
                    value={kind}
                    onChange={(k: ManagerActivityKind) => { setKind(k); setBlocked(null) }}
                    // A desk day is no longer logged here — tasks and the day
                    // note cover it. An old one being edited keeps its chip.
                    options={(['meeting', 'joint_field', ...(editingId && kind === 'office' ? ['office'] : [])] as ManagerActivityKind[])
                      .map(k => ({ id: k, label: MANAGER_ACTIVITY_LABEL[k] }))}
                  />
                </Field>

                <Field label="What was it"
                  hint={kind === 'meeting' ? 'Team review · month-end planning · distributor call'
                    : kind === 'joint_field' ? 'Beach Road with Sanjay'
                    : 'Depot — month end'}>
                  <input value={title} onChange={e => setTitle(e.target.value)}
                    placeholder={kind === 'office' ? 'Depot — month end' : 'Team review'}
                    style={inputStyle(t)} />
                </Field>

                {kind !== 'office' && (
                  <Field
                    label={kind === 'joint_field' ? 'Who you were out with' : `Who was there · ${withUids.length}`}
                    hint={(kind === 'joint_field'
                      ? 'Required — this is the part the visits do not record. '
                      : 'Optional. ')
                      + (logDate === today
                        ? 'Only people who have started their day today can be named.'
                        : 'Only people who started their day on that day can be named.')}
                  >
                    {startedReps.length === 0 ? (
                      <Note tone="warn">
                        {logDate === today
                          ? 'Nobody has started their day yet, so there is nobody to name. A rep has to punch in before they can be recorded as being somewhere — ask them to start their day and this fills in.'
                          : `Nobody punched in on ${longDay(logDate)}, so there is nobody to name for that day.`}
                      </Note>
                    ) : (
                      <CustomSelect
                        values={withUids}
                        onToggle={(uid: string) => setWithUids(prev =>
                          prev.includes(uid) ? prev.filter(x => x !== uid) : [...prev, uid])}
                        value=""
                        onChange={() => {}}
                        options={startedReps.map(r => ({
                          value: r.uid,
                          label: r.name,
                          sub: `started ${new Date(startedToday.get(r.uid)!)
                            .toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`,
                        }))}
                        placeholder="Choose reps"
                      />
                    )}
                  </Field>
                )}

                {kind === 'meeting' && (
                  <Field label="With a distributor or retailer" hint="Optional — for a meeting at a party rather than with the team.">
                    <CustomSelect
                      value={partyId}
                      onChange={setPartyId}
                      options={[
                        { value: '', label: 'Nobody in particular' },
                        ...parties
                          .slice()
                          .sort((a, b) => a.name.localeCompare(b.name))
                          .map(p => ({ value: p.id!, label: p.name, sub: p.place })),
                      ]}
                      placeholder="Nobody in particular"
                    />
                  </Field>
                )}

                <Field label="How long" hint="Minutes. Optional — some things are not worth timing.">
                  <input type="number" inputMode="numeric" value={minutes}
                    onChange={e => setMinutes(e.target.value)}
                    placeholder="45" style={inputStyle(t)} />
                </Field>

                <Field label="Notes" hint="What came of it. Optional.">
                  <textarea value={notes} onChange={e => setNotes(e.target.value)}
                    rows={3} placeholder="Agreed the Onam scheme targets · Ravi to chase Anand Stores"
                    style={{ ...inputStyle(t), resize: 'vertical', lineHeight: 1.5 }} />
                </Field>

                {blocked && <Note tone="warn">{blocked}</Note>}

                <div className="oc-wrap" style={{ gap: 10 }}>
                  <PrimaryButton onClick={save} disabled={saving}>
                    {saving ? 'Saving…' : editingId ? 'Save changes' : 'Log it'}
                  </PrimaryButton>
                  {editingId && <GhostButton onClick={reset}>Cancel</GhostButton>}
                </div>
              </div>
            </Section>

            <Section label={`${logDate === today ? 'Today' : longDay(logDate)} · ${mine.length} logged`}>
              {mine.length === 0 ? (
                <div style={{ fontSize: 13, color: t.text3, lineHeight: 1.6 }}>
                  {logDate === today ? 'Nothing logged yet today.' : 'Nothing logged for this day.'}
                </div>
              ) : (
                <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
                  {mine.map(e => (
                    <div key={e.id} style={{
                      display: 'flex', alignItems: 'baseline', gap: 14,
                      borderTop: `0.5px solid ${t.border}`, padding: '13px 0',
                    }}>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: 'block', fontSize: 14, color: t.text }}>{e.title}</span>
                        <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                          {line(e)}
                        </span>
                        {e.notes && (
                          <span style={{ display: 'block', fontSize: 12, color: t.text2, marginTop: 4, lineHeight: 1.5 }}>
                            {e.notes}
                          </span>
                        )}
                      </span>
                      <button className="oc-action" onClick={() => openEdit(e)}
                        style={{ background: 'none', border: 'none', fontSize: 13, color: t.text3, cursor: 'pointer' }}>
                        Edit
                      </button>
                      <button className="oc-action" onClick={() => remove(e)}
                        style={{ background: 'none', border: 'none', fontSize: 13, color: t.text3, cursor: 'pointer' }}>
                        Delete
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div style={{ fontSize: 12, color: t.text3, lineHeight: 1.6, marginTop: 12 }}>
                This shows the day picked above so you do not log the same meeting twice.
                Adding, editing or deleting is recorded, and the admin team can see it.
              </div>
            </Section>
          </>
        )}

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
                <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
                  {people.map(p => {
                    const status = managerDayLine(p.day, p.rows.length)
                    return (
                    <div key={p.uid} data-testid="manager-day" style={{ borderTop: `0.5px solid ${t.border}`, padding: '13px 0' }}>
                      <div style={{ fontSize: 14, color: t.text, fontWeight: 500 }}>{p.name}</div>
                      <div style={{ fontSize: 12, color: status.warn ? t.warn : t.text3, marginTop: 2 }}>
                        {status.text}
                      </div>
                      {/* What their tasks show for the day, and their note on it. */}
                      <div data-testid="manager-day-tasks" style={{ marginTop: 8, paddingLeft: 12, borderLeft: `0.5px solid ${t.border}`,
                        display: 'flex', flexDirection: 'column', gap: 6 }}>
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
