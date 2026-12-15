import { useEffect, useState } from 'react'
import { collection, doc, getDocs, query, setDoc, where, writeBatch } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useDutySession } from '../../hooks/useDutySession'
import { getFixOrReason } from '../../device/location'
import { useConfirm } from '../../hooks/useConfirm'
import { localDateStr } from '../../utils/date'
import type { AppUser, DutySession, LeaveRecord, Task } from '../../types'
import { PrimaryButton, GhostButton, ChipGroup, inputStyle } from '../../components/ui'
import { logWork, minutesLabel, logTime, timeLabel } from '../../data/tasks'
import DayActions from '../../components/DayActions'

const clock = (at: number) => new Date(at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
const span = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60000))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

/**
 * An Office worker's start and end of day.
 *
 * The same duty_sessions record a field rep makes, marked kind: 'office', with
 * no vehicle and no visits: so it counts as present on the attendance calendar
 * and register exactly like a field day, and the field screens leave it out.
 * Location is kept when the phone gives it, never required. Not a lock:
 * tasks can be worked without starting the day.
 *
 * Held to the same cutoffs as a field rep's punch-in: not started by the
 * half-day time (10:00 unless Settings say otherwise) and the morning is
 * recorded as a half day; still not by the full-day time and it is a full day.
 * The box says so before it happens. On a half day, Start day waits for the
 * afternoon, exactly as the field punch-in does.
 *
 * Ending the day shows what they did on their tasks, filled in from the
 * tasks themselves, then takes an additional note (optional) and whether
 * anything is in their way (optional). The list is the day; the note is
 * anything it does not show, in their words. A
 * blocker is sent to their manager (or, with no manager, the admins). The
 * note can be corrected for the rest of that day.
 *
 * Work that was never a task (a call, a meeting, something somebody asked
 * for) is logged here too, a line each with the time it took: the end of the
 * day is when people know what they did, rather than a button to remember
 * all day. Each line is saved as logged work, as it was before.
 */
const NOTE_MAX = 2000
const BLOCKER_MAX = 1000

/** Writes the note (and ends the day when `close`), and tells the manager of a new blocker. */
async function saveNote(u: AppUser, session: DutySession, note: string, blockers: string,
  close: { endAt: number; extra: Record<string, unknown> } | null) {
  const batch = writeBatch(db)
  const b = blockers.trim().slice(0, BLOCKER_MAX)
  batch.update(doc(db, 'duty_sessions', session.id!), {
    endNote: note.trim().slice(0, NOTE_MAX),
    blockers: b,
    ...(close ? { endAt: close.endAt, status: 'closed', ...close.extra } : { noteEditedAt: Date.now() }),
  })
  if (b && b !== (session.blockers ?? '').trim()) {
    batch.set(doc(collection(db, 'alerts')), {
      type: 'day_blocked',
      message: `${u.name} is blocked: ${b.slice(0, 200)}`,
      relatedId: session.id, aboutUid: u.uid,
      ...(u.managerId ? { toUid: u.managerId } : { toRole: 'admin_group' }),
      url: '/?go=office', read: false, createdAt: Date.now(),
    })
  }
  await batch.commit()
}

/** The attendance settings this screen needs, read the way the sweep reads them. */
interface Cutoffs {
  /** Whether this person is held to them today at all. */
  applies: boolean
  halfDayAt: string
  fullDayAt: string
  halfDayResumeAt: string
}
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/
const nowHHMM = () => new Date().toTimeString().slice(0, 5)

/**
 * Whether the missed-start sweep covers this person, and its times.
 *
 * Mirrors functions/attendance.js: on unless switched off; a roles list saved
 * before Office staff were offered (no rolesVersion 2) still covers them;
 * nobody exempted; never on a Sunday or a holiday.
 */
function useCutoffs(uid: string | undefined, role: string | undefined): Cutoffs {
  const [a, setA] = useState<any>(null)
  const [holidayToday, setHolidayToday] = useState(false)
  useEffect(() => onSnapshot(doc(db, 'config', 'settings'),
    (snap: any) => setA(snap.data()?.attendance ?? {}), () => setA({})), [])
  useEffect(() => onSnapshot(query(collection(db, 'holidays'), where('date', '==', localDateStr())),
    (snap: any) => setHolidayToday(!snap.empty), () => {}), [])
  const at = (v: unknown, d: string) => (typeof v === 'string' && HHMM.test(v) ? v : d)
  const cfg = a ?? {}
  const saved: string[] | null = Array.isArray(cfg.roles) && cfg.roles.length ? cfg.roles : null
  const roles = saved ? (cfg.rolesVersion === 2 ? saved : [...saved, 'staff']) : ['offline_sales', 'sales_manager', 'staff']
  return {
    applies: a !== null && cfg.enabled !== false && !!role && roles.includes(role)
      && !(Array.isArray(cfg.exemptUids) && uid && cfg.exemptUids.includes(uid))
      && new Date().getDay() !== 0 && !holidayToday,
    halfDayAt: at(cfg.halfDayAt, '10:00'),
    fullDayAt: at(cfg.fullDayAt, '14:00'),
    halfDayResumeAt: at(cfg.halfDayResumeAt, '13:00'),
  }
}

export default function OfficeDay({ tasksToday, todayLeave = null, workedOn = [] }: {
  tasksToday: { done: number; total: number }
  /** Their own tasks from today and earlier ones still open: time can be logged on each when ending the day. */
  workedOn?: Task[]
  /** Today's leave, if any: a half day holds Start day until the afternoon. */
  todayLeave?: LeaveRecord | null
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const { modal, showConfirm, showAlert } = useConfirm()
  const { session, loading, isOnDuty, isDayClosed } = useDutySession(appUser?.uid)
  const cut = useCutoffs(appUser?.uid, appUser?.role)
  const [busy, setBusy] = useState(false)
  const [, tick] = useState(0)
  /** The end-of-day sheet: 'end' to close the day, 'edit' to correct the note after. */
  const [sheet, setSheet] = useState<'end' | 'edit' | null>(null)
  const [note, setNote] = useState('')
  const [blockers, setBlockers] = useState('')
  /** Work that was not a task, to log with the day. */
  const [logs, setLogs] = useState<{ title: string; minutes: number }[]>([])
  const [logTitle, setLogTitle] = useState('')
  const [logMins, setLogMins] = useState<'' | '15' | '30' | '60' | '120'>('')
  /** Time put in today, per task, to add to each when the day ends. */
  const [taskMins, setTaskMins] = useState<Record<string, '' | '15' | '30' | '60' | '120' | '240'>>({})

  // Keep "on for 3h 10m" moving while the screen is open — and, before the
  // day starts, the cutoff note and the half-day hold, which change with the clock.
  useEffect(() => {
    if (isDayClosed) return
    const id = setInterval(() => tick(n => n + 1), 60_000)
    return () => clearInterval(id)
  }, [isDayClosed])

  if (!appUser || loading) return null

  const start = async () => {
    setBusy(true)
    try {
      // One day per person per date, as the field app checks.
      const today = localDateStr()
      const existing = await getDocs(query(collection(db, 'duty_sessions'),
        where('uid', '==', appUser.uid), where('date', '==', today)))
      if (!existing.empty) return
      const { fix, issue } = await getFixOrReason({ capturedBy: appUser.uid })
      const ref = doc(collection(db, 'duty_sessions'))
      const day: Omit<DutySession, 'id'> = {
        uid: appUser.uid, name: appUser.name, date: today, kind: 'office',
        startAt: Date.now(), status: 'active', createdAt: Date.now(),
        odometerStatus: 'no_vehicle', odometerIssueNote: 'Office day',
        ...(fix ? { startLocation: fix } : issue ? { startLocationIssue: issue } : {}),
      }
      await setDoc(ref, day)
    } catch (e: any) {
      await showAlert('Could not start your day', e?.message || 'Check your connection and try again.')
    } finally { setBusy(false) }
  }

  const openSheet = (kind: 'end' | 'edit') => {
    setNote(session?.endNote ?? ''); setBlockers(session?.blockers ?? '')
    setLogs([]); setLogTitle(''); setLogMins(''); setTaskMins({}); setSheet(kind)
  }
  const addLog = () => {
    if (!logTitle.trim()) return
    setLogs(l => [...l, { title: logTitle.trim().slice(0, 300), minutes: Number(logMins) || 0 }])
    setLogTitle(''); setLogMins('')
  }

  const submit = async () => {
    if (!session) return
    setBusy(true)
    try {
      // A line typed but not added is still meant: add it.
      const lines = logTitle.trim() ? [...logs, { title: logTitle.trim(), minutes: Number(logMins) || 0 }] : logs
      for (const l of lines) {
        await logWork(appUser, { title: l.title, date: session.date, minutes: l.minutes || undefined })
      }
      for (const x of workedOn) {
        const m = Number(taskMins[x.id!] || 0)
        if (m > 0) await logTime(appUser, x, m)
      }
      setLogs([]); setLogTitle(''); setLogMins(''); setTaskMins({})
      if (sheet === 'end') {
        const { fix, issue } = await getFixOrReason({ capturedBy: appUser.uid })
        await saveNote(appUser, session, note, blockers, {
          endAt: Date.now(),
          extra: fix ? { endLocation: fix } : issue ? { endLocationIssue: issue } : {},
        })
      } else {
        await saveNote(appUser, session, note, blockers, null)
      }
      setSheet(null)
    } catch (e: any) {
      await showAlert(sheet === 'end' ? 'Could not end your day' : 'Could not save your note',
        e?.message || 'Check your connection and try again.')
    } finally { setBusy(false) }
  }

  // A leave under appeal still stands, as on the field side: asking to cancel
  // a half day is not itself the way to work the morning.
  const leaveStands = !!todayLeave && (todayLeave.status === 'active' || todayLeave.status === 'unmark_requested')
  const now = nowHHMM()
  const inHalfDayMorning = leaveStands && todayLeave!.leaveType === 'half_day' && now < cut.halfDayResumeAt
  const onFullLeave = leaveStands && todayLeave!.leaveType === 'full_day'
  /** What happens if they do not start, while it can still be avoided. */
  const deadline = !cut.applies || todayLeave ? null
    : now < cut.halfDayAt ? `Start by ${cut.halfDayAt}, or this morning is recorded as a half day.`
    : now < cut.fullDayAt ? `Start by ${cut.fullDayAt}, or today is recorded as a full day off.`
    : null

  const openCount = tasksToday.total - tasksToday.done
  // The note stays open to correction for the rest of that day.
  const canEditNote = isDayClosed && session?.date === localDateStr()

  const box = { background: t.card, borderRadius: 18, boxShadow: t.shadow, border: `1px solid ${t.cardBorder}`, padding: '14px 15px',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' as const }

  return (
    <div data-testid="office-day" style={box}>
      {!session ? (
        <>
          <div>
            <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>
              {inHalfDayMorning ? `Half day — starts at ${cut.halfDayResumeAt}`
                : onFullLeave ? 'On leave today' : 'Start your day'}
            </div>
            <div data-testid="office-day-start-note"
              style={{ fontSize: 13, color: deadline ? t.warn : t.text3, marginTop: 2 }}>
              {inHalfDayMorning ? `Half a day is recorded against this morning. You can start at ${cut.halfDayResumeAt}.`
                : onFullLeave ? 'Nothing is expected from you today.'
                : deadline ?? 'Marks you present for today.'}
            </div>
          </div>
          {!onFullLeave && (
            <PrimaryButton disabled={busy || inHalfDayMorning} onClick={start}>{busy ? 'Starting' : 'Start day'}</PrimaryButton>
          )}
        </>
      ) : isOnDuty ? (
        <>
          <div>
            <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>
              On since {clock(session.startAt)}
            </div>
            <div style={{ fontSize: 13, color: t.text3, marginTop: 2 }}>{span(Date.now() - session.startAt)} so far</div>
          </div>
          {!sheet && <GhostButton disabled={busy} onClick={() => openSheet('end')}>End day</GhostButton>}
        </>
      ) : isDayClosed ? (
        <>
          <div style={{ flex: '1 1 220px', minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>
              Day done · {clock(session.startAt)} – {session.endAt ? clock(session.endAt) : '—'}
            </div>
            <div style={{ fontSize: 13, color: t.text3, marginTop: 2 }}>
              {session.endAt ? span(session.endAt - session.startAt) : ''}
              {session.autoClosed ? ' · closed automatically' : ''}
            </div>
            {!sheet && session.endNote && (
              <div data-testid="office-day-note" style={{ fontSize: 13, color: t.text2, marginTop: 8, whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
                {session.endNote}
                {session.blockers && (
                  <div style={{ color: t.warn, marginTop: 4 }}>Blocked: {session.blockers}</div>
                )}
              </div>
            )}
            {!sheet && (
              <div data-testid="office-day-actions" style={{ marginTop: 10 }}>
                <div style={{ fontSize: 12, color: t.text3, marginBottom: 2 }}>From your tasks</div>
                <DayActions date={session.date} compact />
              </div>
            )}
          </div>
          {!sheet && canEditNote && (
            <GhostButton onClick={() => openSheet('edit')}>{session.endNote ? 'Edit note' : 'Add a note'}</GhostButton>
          )}
        </>
      ) : null}

      {sheet && session && (
        <div data-testid="end-day-sheet" style={{ flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 10, marginTop: 4 }}>
          {sheet === 'end' && (
            <div style={{ fontSize: 13, color: t.text3 }}>
              Started {clock(session.startAt)} · {span(Date.now() - session.startAt)}
              {tasksToday.total ? ` · ${tasksToday.done} of ${tasksToday.total} tasks done${openCount ? `, ${openCount} still open` : ''}` : ''}
            </div>
          )}
          <div data-testid="end-day-actions" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 13, color: t.text2 }}>From your tasks today — filled in by itself</span>
            <DayActions date={session.date} compact />
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 13, color: t.text2 }}>Additional note on the day (optional)</span>
            <textarea rows={3} value={note} maxLength={NOTE_MAX} onChange={e => setNote(e.target.value)}
              aria-label="Additional note on the day"
              placeholder="Anything the list above does not show — calls, meetings, things people asked for…"
              style={{ ...inputStyle(t), resize: 'vertical', lineHeight: 1.5 }} />
          </label>
          {workedOn.length > 0 && (
            <div data-testid="end-day-task-time" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 13, color: t.text2 }}>Time on your tasks today (optional)</span>
              {workedOn.map(x => (
                <div key={x.id} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
                  borderTop: `0.5px solid ${t.border}`, padding: '7px 0' }}>
                  <span style={{ flex: '1 1 180px', minWidth: 0, fontSize: 14, color: t.text }}>
                    {x.title}
                    {timeLabel(x) && <span style={{ display: 'block', fontSize: 12, color: t.text3 }}>{timeLabel(x)}</span>}
                  </span>
                  <ChipGroup value={taskMins[x.id!] ?? ''} onChange={v => setTaskMins(m => ({ ...m, [x.id!]: m[x.id!] === v ? '' : v }))}
                    options={[{ id: '15' as const, label: '15m' }, { id: '30' as const, label: '30m' }, { id: '60' as const, label: '1h' },
                      { id: '120' as const, label: '2h' }, { id: '240' as const, label: '4h' }]} />
                </div>
              ))}
            </div>
          )}
          <div data-testid="end-day-logs" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 13, color: t.text2 }}>Work that wasn't a task (optional)</span>
            {logs.map((l, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'baseline', gap: 10, fontSize: 14, color: t.text,
                borderTop: `0.5px solid ${t.border}`, padding: '7px 0' }}>
                <span style={{ flex: 1, minWidth: 0 }}>{l.title}
                  <span style={{ color: t.text3 }}>{l.minutes ? ` · ${minutesLabel(l.minutes)}` : ''}</span></span>
                <button type="button" className="oc-action" onClick={() => setLogs(x => x.filter((_, j) => j !== i))}
                  style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.text2, cursor: 'pointer' }}>Remove</button>
              </div>
            ))}
            <input value={logTitle} onChange={e => setLogTitle(e.target.value)} maxLength={300}
              aria-label="Work that wasn't a task" placeholder="e.g. Call with the printer about labels"
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addLog() } }}
              style={inputStyle(t)} />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <ChipGroup value={logMins} onChange={setLogMins}
                options={[{ id: '15' as const, label: '15m' }, { id: '30' as const, label: '30m' },
                  { id: '60' as const, label: '1h' }, { id: '120' as const, label: '2h' }]} />
              <GhostButton disabled={!logTitle.trim()} onClick={addLog}>Add another</GhostButton>
            </div>
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 13, color: t.text2 }}>Anything blocking you? {appUser.managerName ? `${appUser.managerName} is told.` : 'Your manager is told.'}</span>
            <textarea rows={2} value={blockers} maxLength={BLOCKER_MAX} onChange={e => setBlockers(e.target.value)}
              aria-label="Anything blocking you"
              placeholder="Optional"
              style={{ ...inputStyle(t), resize: 'vertical', lineHeight: 1.5 }} />
          </label>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <PrimaryButton disabled={busy} onClick={submit}>
              {busy ? 'Saving' : sheet === 'end' ? 'End day' : 'Save note'}
            </PrimaryButton>
            <GhostButton disabled={busy} onClick={() => setSheet(null)}>Cancel</GhostButton>
          </div>
        </div>
      )}
      {modal}
    </div>
  )
}
