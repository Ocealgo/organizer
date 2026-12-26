import { useEffect, useState } from 'react'
import { collection, doc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useDutySession } from '../../hooks/useDutySession'
import { getFixOrReason } from '../../device/location'
import { useConfirm } from '../../hooks/useConfirm'
import { localDateStr } from '../../utils/date'
import type { AppUser, DutySession, LeaveRecord } from '../../types'
import { PrimaryButton, GhostButton, inputStyle } from '../../components/ui'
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
 * End day opens a dialog with the day at a glance: when it started, how many
 * of today's tasks are done (and that the rest carry to tomorrow: ending the
 * day completes nothing, which some people had taken it to mean), and what
 * they did on their tasks, filled in from the tasks themselves. Then Confirm,
 * Cancel, or Log more, which goes to the task board with the day still
 * running. Nothing is asked for in the dialog: time is logged on a task, and
 * a task that is stuck is moved to Blocked, which tells whoever needs to know.
 *
 * Once the day is over, a note on it can still be added or corrected for the
 * rest of that day, for anyone who wants to write one. A blocker written with
 * an older day still shows on that day.
 */
const NOTE_MAX = 2000

/** Writes the note, and ends the day when `close`. A blocker on the day, from before, is left as it is. */
async function saveNote(session: DutySession, note: string,
  close: { endAt: number; extra: Record<string, unknown> } | null) {
  await updateDoc(doc(db, 'duty_sessions', session.id!), {
    endNote: note.trim().slice(0, NOTE_MAX),
    ...(close ? { endAt: close.endAt, status: 'closed', ...close.extra } : { noteEditedAt: Date.now() }),
  })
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

export default function OfficeDay({ tasksToday, todayLeave = null, onOpenTasks }: {
  tasksToday: { done: number; total: number }
  /** Today's leave, if any: a half day holds Start day until the afternoon. */
  todayLeave?: LeaveRecord | null
  /** Log more: the task board, with the day still running. */
  onOpenTasks?: () => void
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const { modal, showConfirm, showAlert } = useConfirm()
  const { session, loading, isOnDuty, isDayClosed } = useDutySession(appUser?.uid)
  const cut = useCutoffs(appUser?.uid, appUser?.role)
  const [busy, setBusy] = useState(false)
  const [, tick] = useState(0)
  /** The dialog: 'end' to look over the day and end it, 'note' to write a note on it after. */
  const [sheet, setSheet] = useState<'end' | 'note' | null>(null)
  const [note, setNote] = useState('')

  // Keep "on for 3h 10m" moving while the screen is open — and, before the
  // day starts, the cutoff note and the half-day hold, which change with the clock.
  useEffect(() => {
    if (isDayClosed) return
    const id = setInterval(() => tick(n => n + 1), 60_000)
    return () => clearInterval(id)
  }, [isDayClosed])

  // Escape leaves the dialog, as Cancel does — never while it is saving.
  useEffect(() => {
    if (!sheet) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) setSheet(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sheet, busy])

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

  const openSheet = (kind: 'end' | 'note') => { setNote(session?.endNote ?? ''); setSheet(kind) }

  const submit = async () => {
    if (!session) return
    setBusy(true)
    try {
      if (sheet === 'end') {
        const { fix, issue } = await getFixOrReason({ capturedBy: appUser.uid })
        await saveNote(session, session.endNote ?? '', {
          endAt: Date.now(),
          extra: fix ? { endLocation: fix } : issue ? { endLocationIssue: issue } : {},
        })
      } else {
        await saveNote(session, note, null)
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
  const inHalfDayMorning = leaveStands && todayLeave!.leaveType === 'half_day'
    // The morning was approved on appeal: the leave is the afternoon.
    && todayLeave!.leaveHalf !== 'afternoon' && now < cut.halfDayResumeAt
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
              On since {clock(session.startAt)}{session.fromAppeal ? ' (claimed)' : ''}
            </div>
            <div style={{ fontSize: 13, color: t.text3, marginTop: 2 }}>{span(Date.now() - session.startAt)} so far</div>
          </div>
          {!sheet && <GhostButton disabled={busy} onClick={() => openSheet('end')}>End day</GhostButton>}
        </>
      ) : isDayClosed ? (
        <>
          <div style={{ flex: '1 1 220px', minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>
              Day done · {session.fromAppeal ? 'claimed ' : ''}{clock(session.startAt)} – {session.endAt ? clock(session.endAt) : '—'}
            </div>
            <div style={{ fontSize: 13, color: t.text3, marginTop: 2 }}>
              {session.endAt ? span(session.endAt - session.startAt) : ''}
              {session.autoClosed ? ' · closed automatically' : ''}
            </div>
            {!sheet && (session.endNote || session.blockers) && (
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
                <DayActions date={session.date} compact listUpTo={5} />
              </div>
            )}
          </div>
          {!sheet && canEditNote && (
            <GhostButton onClick={() => openSheet('note')}>{session.endNote || session.blockers ? 'Edit note' : 'Add a note'}</GhostButton>
          )}
        </>
      ) : null}

      {sheet && session && (
        <div className="oc-overlay oc-dialog-wrap" role="dialog" aria-modal="true"
          aria-label={sheet === 'end' ? 'Wrap up your day' : "Today's note"}>
          <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.55)' }}
            onClick={() => { if (!busy) setSheet(null) }} />
          <div data-testid="end-day-sheet" className="oc-dialog"
            style={{ background: t.bg2, border: `0.5px solid ${t.border2}` }}>
            <div style={{ padding: '20px 20px 4px' }}>
              {/* The card's "End day" only opens this; the day ends on Confirm, which
                  is worded differently so the same "End day" is never asked for twice. */}
              <div style={{ fontSize: 17, fontWeight: 500, color: t.text }}>
                {sheet === 'end' ? 'Wrap up your day' : "Today's note"}
              </div>
              {sheet === 'end' && (
                <div style={{ fontSize: 13, color: t.text3, marginTop: 3 }}>
                  Started {clock(session.startAt)}{session.fromAppeal ? ' (claimed)' : ''} · {span(Date.now() - session.startAt)}
                </div>
              )}
            </div>

            <div style={{ padding: '12px 20px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 14 }}>
              {sheet === 'end' ? (
                <>
                  {tasksToday.total > 0 && (
                    <div data-testid="end-day-count" style={{ fontSize: 14, color: t.text, lineHeight: 1.5 }}>
                      {tasksToday.done} of {tasksToday.total} of today's tasks done
                      {openCount > 0 && (
                        <span style={{ display: 'block', fontSize: 13, color: t.warn }}>
                          {openCount === 1 ? 'The other one stays' : `The other ${openCount} stay`} open and carry to tomorrow. Ending the day doesn't complete them.
                        </span>
                      )}
                    </div>
                  )}
                  <div data-testid="end-day-actions" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 13, color: t.text2 }}>What you worked on today</span>
                    <DayActions date={session.date} compact listUpTo={5} />
                  </div>
                </>
              ) : (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ fontSize: 13, color: t.text2 }}>A note on today (optional)</span>
                  <textarea rows={3} value={note} maxLength={NOTE_MAX} onChange={e => setNote(e.target.value)}
                    aria-label="A note on today" placeholder="Anything your tasks do not show, in your words"
                    style={{ ...inputStyle(t), resize: 'vertical', lineHeight: 1.5 }} />
                </label>
              )}
            </div>

            <div style={{ padding: '12px 20px 18px', borderTop: `0.5px solid ${t.border}`, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <PrimaryButton disabled={busy} onClick={submit}>
                {busy ? 'Saving' : sheet === 'end' ? 'Confirm end of day' : 'Save note'}
              </PrimaryButton>
              <GhostButton disabled={busy} onClick={() => setSheet(null)}>Cancel</GhostButton>
              {sheet === 'end' && onOpenTasks && (
                <GhostButton disabled={busy} style={{ marginLeft: 'auto' }}
                  onClick={() => { setSheet(null); onOpenTasks() }}>Log more →</GhostButton>
              )}
            </div>
          </div>
        </div>
      )}
      {modal}
    </div>
  )
}
