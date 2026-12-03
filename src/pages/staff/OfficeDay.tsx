import { useEffect, useState } from 'react'
import { collection, doc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useDutySession } from '../../hooks/useDutySession'
import { getFixOrReason } from '../../device/location'
import { useConfirm } from '../../hooks/useConfirm'
import { localDateStr } from '../../utils/date'
import type { DutySession } from '../../types'
import { PrimaryButton, GhostButton } from '../../components/ui'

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
 */
export default function OfficeDay({ tasksToday }: { tasksToday: { done: number; total: number } }) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const { modal, showConfirm, showAlert } = useConfirm()
  const { session, loading, isOnDuty, isDayClosed } = useDutySession(appUser?.uid)
  const [busy, setBusy] = useState(false)
  const [, tick] = useState(0)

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

  const end = async () => {
    if (!session) return
    const open = tasksToday.total - tasksToday.done
    if (!await showConfirm('End your day?',
      `Started ${clock(session.startAt)} · ${span(Date.now() - session.startAt)}.`
      + (tasksToday.total ? ` ${tasksToday.done} of ${tasksToday.total} tasks done${open ? `; ${open} still open` : ''}.` : ''),
      'End day')) return
    setBusy(true)
    try {
      const { fix, issue } = await getFixOrReason({ capturedBy: appUser.uid })
      await updateDoc(doc(db, 'duty_sessions', session.id!), {
        endAt: Date.now(), status: 'closed',
        ...(fix ? { endLocation: fix } : issue ? { endLocationIssue: issue } : {}),
      })
    } catch (e: any) {
      await showAlert('Could not end your day', e?.message || 'Check your connection and try again.')
    } finally { setBusy(false) }
  }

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
          <GhostButton disabled={busy} onClick={end}>{busy ? 'Ending' : 'End day'}</GhostButton>
        </>
      ) : isDayClosed ? (
        <div>
          <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>
            Day done · {clock(session.startAt)} – {session.endAt ? clock(session.endAt) : '—'}
          </div>
          <div style={{ fontSize: 13, color: t.text3, marginTop: 2 }}>
            {session.endAt ? span(session.endAt - session.startAt) : ''}
            {session.autoClosed ? ' · closed automatically' : ''}
          </div>
        </div>
      ) : null}
      {modal}
    </div>
  )
}
