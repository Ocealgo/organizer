import { useEffect, useState } from 'react'
import { collection, doc, getDocs, query, setDoc, where, writeBatch } from 'firebase/firestore'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useDutySession } from '../../hooks/useDutySession'
import { getFixOrReason } from '../../device/location'
import { useConfirm } from '../../hooks/useConfirm'
import { localDateStr } from '../../utils/date'
import type { AppUser, DutySession } from '../../types'
import { PrimaryButton, GhostButton, inputStyle } from '../../components/ui'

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
 * Ending the day asks what they got done besides their tasks (required) and
 * whether anything is in their way (optional). Ticked tasks say only part of
 * what a day in the office was; this is the rest of it, in their words. A
 * blocker is sent to their manager (or, with no manager, the admins). The
 * note can be corrected for the rest of that day.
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

export default function OfficeDay({ tasksToday }: { tasksToday: { done: number; total: number } }) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const { modal, showConfirm, showAlert } = useConfirm()
  const { session, loading, isOnDuty, isDayClosed } = useDutySession(appUser?.uid)
  const [busy, setBusy] = useState(false)
  const [, tick] = useState(0)
  /** The end-of-day sheet: 'end' to close the day, 'edit' to correct the note after. */
  const [sheet, setSheet] = useState<'end' | 'edit' | null>(null)
  const [note, setNote] = useState('')
  const [blockers, setBlockers] = useState('')

  // Keep "on for 3h 10m" moving while the screen is open.
  useEffect(() => {
    if (!isOnDuty) return
    const id = setInterval(() => tick(n => n + 1), 60_000)
    return () => clearInterval(id)
  }, [isOnDuty])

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
    setNote(session?.endNote ?? ''); setBlockers(session?.blockers ?? ''); setSheet(kind)
  }

  const submit = async () => {
    if (!session || !note.trim()) return
    setBusy(true)
    try {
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

  const openCount = tasksToday.total - tasksToday.done
  // The note stays open to correction for the rest of that day.
  const canEditNote = isDayClosed && session?.date === localDateStr()

  const box = { background: t.tint, borderRadius: 6, padding: '14px 15px',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' as const }

  return (
    <div data-testid="office-day" style={box}>
      {!session ? (
        <>
          <div>
            <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>Start your day</div>
            <div style={{ fontSize: 13, color: t.text3, marginTop: 2 }}>Marks you present for today.</div>
          </div>
          <PrimaryButton disabled={busy} onClick={start}>{busy ? 'Starting' : 'Start day'}</PrimaryButton>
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
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 13, color: t.text2 }}>What did you get done today, besides your tasks?</span>
            <textarea rows={3} value={note} maxLength={NOTE_MAX} onChange={e => setNote(e.target.value)}
              aria-label="What did you get done today"
              placeholder="Calls, meetings, things people asked for… — required"
              style={{ ...inputStyle(t, { missing: !note.trim() }), resize: 'vertical', lineHeight: 1.5 }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 13, color: t.text2 }}>Anything blocking you? {appUser.managerName ? `${appUser.managerName} is told.` : 'Your manager is told.'}</span>
            <textarea rows={2} value={blockers} maxLength={BLOCKER_MAX} onChange={e => setBlockers(e.target.value)}
              aria-label="Anything blocking you"
              placeholder="Optional"
              style={{ ...inputStyle(t), resize: 'vertical', lineHeight: 1.5 }} />
          </label>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <PrimaryButton disabled={busy || !note.trim()} onClick={submit}>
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
