import { useState, useEffect, useRef } from 'react'
import { collection, doc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore'
import { db } from '../../firebase'
import {
  AppUser, DutySession, GeoPoint, LocationIssue,
  OdometerStatus, ODOMETER_STATUS_LABEL,
} from '../../types'
import { useTheme } from '../../context/ThemeContext'
import { useConfirm } from '../../hooks/useConfirm'
import { PageHeader, Eyebrow, GhostButton, PrimaryButton, Note, inputStyle } from '../../components/ui'
import { getFixOrReason, howToAllowLocation, CHECK_LOCATION_SWITCH } from '../../device/location'
import { capture, upload, CapturedPhoto } from '../../device/photo'
import { cameraIsVerifiable } from '../../device/platform'
import { batteryPercent } from '../../device/battery'
import { lastDutyDay } from '../../hooks/useDutySession'
import { scheduleEndOfDayReminder, cancelEndOfDayReminder } from '../../device/notify'
import { localDateStr, isSunday } from '../../utils/date'
import DayActions, { DayNoteBox } from '../../components/DayActions'

interface Props {
  appUser: AppUser
  session: DutySession | null
  onBack: () => void
  /** Set when leave closes the morning: the time the afternoon opens. */
  blockedUntil?: string
  /** Whether a closed day has expenses to add — the done screen offers them. */
  offerExpenses?: boolean
  /** Back home, straight to the day's expenses. */
  onAddExpenses?: () => void
}

type Mode = 'punch_in' | 'punch_out' | 'done'

/**
 * Upload the meter photo, or say why it could not be.
 *
 * Never throws. The photo is evidence for the reading, and the reading is
 * evidence for the day; losing the first must not lose the other two. A full
 * Storage bucket once stopped every rep from ending their day, because the
 * upload ran before the save and its error took the whole submit down.
 */
async function tryUpload(
  photo: Parameters<typeof upload>[0],
  args: Parameters<typeof upload>[1],
): Promise<{ path?: string; failed?: string }> {
  try {
    return { path: await upload(photo, args) }
  } catch (e: any) {
    console.error('[DutyScreen] meter photo did not upload', e)
    return { failed: String(e?.code || e?.message || 'unknown') }
  }
}

const PHOTO_FAILED_NOTE =
  'Your reading is saved, but the meter photo could not be uploaded. ' +
  'Nothing for you to do — your manager will see that the photo did not go through, not that you skipped it.'

const MIN_NOTE = 5

const modeFor = (s: DutySession | null): Mode =>
  !s ? 'punch_in' : s.status === 'active' ? 'punch_out' : 'done'

export default function DutyScreen({ appUser, session, onBack, blockedUntil, offerExpenses, onAddExpenses }: Props) {
  const { t } = useTheme()
  const { modal: confirmModal, showConfirm } = useConfirm()

  /**
   * What this screen was opened to do, decided once and then left alone.
   *
   * `session` arrives from a live listener, so deriving the mode on every
   * render — which is what this used to do — lets the screen change what its
   * button does while somebody is filling the form in. It is not theoretical:
   * the home screen offers "Start the day" before the listener has answered,
   * so an officer who is already punched in taps it, gets the opening form,
   * and a moment later the same form and the same button in the same place
   * quietly become the closing ones. Ending a day cannot be undone and claims
   * a distance. Nobody should do it by pressing a button they read as "start".
   *
   * So the mode is latched, and a session that disagrees with it is reported
   * rather than applied. Nothing here writes on the strength of the latch —
   * `submit` re-checks against the server before it creates anything.
   */
  const [mode] = useState<Mode>(() => modeFor(session))
  const isIn = mode === 'punch_in'

  /** Our own write coming back through the listener is not the day moving on. */
  const selfWrite = useRef(false)
  const diverged = modeFor(session) !== mode && !selfWrite.current

  // Location is captured in the background and never blocks anything.
  const [fix, setFix] = useState<GeoPoint | null>(null)
  const [locIssue, setLocIssue] = useState<LocationIssue | null>(null)
  const [locating, setLocating] = useState(true)

  // Odometer. A manager is never asked: they claim no distance, and are as
  // likely to be on a train or at a desk as driving. Their day is recorded as
  // no vehicle, so ending it asks for no reading either.
  const meterless = appUser.role === 'sales_manager'
  const [odoStatus, setOdoStatus] = useState<OdometerStatus>(meterless ? 'no_vehicle' : 'recorded')
  const [odometer, setOdometer] = useState('')
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState<CapturedPhoto | null>(null)
  const [photoUrl, setPhotoUrl] = useState<string | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  /** Punch-out escape when the meter worked in the morning but not now. */
  const [meterUnreadable, setMeterUnreadable] = useState(false)

  const [prevClosing, setPrevClosing] = useState<number | null>(null)
  /** Set when the meter answer below was brought forward from the last day. */
  const [carriedOver, setCarriedOver] = useState<OdometerStatus | null>(null)
  /**
   * Whether the officer has said anything about the meter themselves yet.
   *
   * The lookup that carries the last day's answer forward is asynchronous, so
   * it can land after somebody has already tapped. Answering the question and
   * then having the answer overwritten a second later by a stale one is the
   * same class of thing as the screen changing its own mind, so it does not
   * happen: once they touch it, it is theirs.
   */
  const meterTouched = useRef(false)

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  // Set once the day is closed: the screen says so plainly before going home,
  // because a form that just disappears left people unsure the day had ended.
  const [done, setDone] = useState<{ at: number; km: number | null; photoFailed?: boolean } | null>(null)
  /** The day started, but its meter photo never reached Storage. */
  const [startedWithoutPhoto, setStartedWithoutPhoto] = useState(false)

  const objectUrl = useRef<string | null>(null)

  useEffect(() => { void locate() }, [])

  useEffect(() => {
    if (!isIn || meterless) return
    let alive = true
    void lastDutyDay(appUser.uid, localDateStr()).then(prev => {
      if (!alive) return
      setPrevClosing(prev.closingKm)

      // Only a *missing* meter is carried forward. "I can read my meter" is
      // already the default, so a rep with a working one sees no change at
      // all — and the one person this is for stops retyping the same sentence
      // every morning.
      if (!prev.odometerStatus || prev.odometerStatus === 'recorded') return
      if (meterTouched.current) return
      setOdoStatus(prev.odometerStatus)
      if (prev.odometerIssueNote) setNote(prev.odometerIssueNote)
      setCarriedOver(prev.odometerStatus)
    })
    return () => { alive = false }
  }, [isIn, appUser.uid])

  useEffect(() => () => { if (objectUrl.current) URL.revokeObjectURL(objectUrl.current) }, [])

  async function locate() {
    setLocating(true)
    const attempt = await getFixOrReason({ capturedBy: appUser.uid })
    setFix(attempt.fix)
    setLocIssue(attempt.issue)
    setLocating(false)
  }

  async function takePhoto() {
    setPhotoError(null)
    try {
      const shot = await capture()
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
      objectUrl.current = URL.createObjectURL(shot.blob)
      setPhoto(shot)
      setPhotoUrl(objectUrl.current)
    } catch (e: any) {
      setPhotoError(e?.message || 'Could not take the photo.')
    }
  }

  // ── what this punch needs ─────────────────────────────────────────────────
  // On punch-out the status was decided in the morning; it is not re-asked.
  const effectiveStatus: OdometerStatus = isIn
    ? odoStatus
    : (session?.odometerStatus ?? 'recorded')

  const needsReading = effectiveStatus === 'recorded' && !(!isIn && meterUnreadable)

  const km = parseFloat(odometer)
  const kmValid = !isNaN(km) && km >= 0

  const odometerProblem = (() => {
    if (!needsReading || odometer.trim() === '') return null
    if (!kmValid) return 'Enter the reading as a number.'
    if (isIn && prevClosing !== null && km < prevClosing)
      return `Lower than your last closing reading of ${prevClosing} km.`
    if (!isIn && session?.startOdometerKm !== undefined && km <= session.startOdometerKm)
      return `Must be more than this morning's ${session.startOdometerKm} km.`
    return null
  })()

  /**
   * No reading this punch — which is a different question from whether the
   * person has to justify it.
   *
   * The field is written either way, because the rules require an explanation
   * field to exist whenever a reading does not. Whether somebody must actually
   * type into it depends on what the reading is for.
   */
  const noMeterReading = isIn ? effectiveStatus !== 'recorded' : (!isIn && meterUnreadable)

  /**
   * An officer explains a missing reading; a manager does not.
   *
   * The reading and its photo are what evidence an officer's distance claim,
   * so a gap in them is a gap in the evidence and has to be accounted for. A
   * manager is as likely to spend the day on a train or in an office as in a
   * vehicle, and making them write a paragraph about not driving turns a
   * normal day into an exception report.
   */
  const mustExplainMissingReading = appUser.role !== 'sales_manager'
  const noteNeeded = noMeterReading && mustExplainMissingReading
  const noteOk = !noteNeeded || note.trim().length >= MIN_NOTE

  const ready = !saving && noteOk &&
    (!needsReading || (kmValid && !odometerProblem && !!photo))

  const distance = !isIn && session?.startOdometerKm !== undefined && needsReading && kmValid
    ? Math.max(0, km - session.startOdometerKm)
    : null

  // ── submit ────────────────────────────────────────────────────────────────
  async function submit() {
    if (!ready || diverged) return

    // Ending the day is the one thing in the field app that cannot be undone —
    // no more visits, no more expenses against it, and the distance is claimed
    // as it stands. Starting one is asked for again if it goes wrong; this is
    // not, so it is worth one deliberate tap.
    if (!isIn) {
      const ok = await showConfirm(
        'End your day?',
        distance !== null
          ? `${distance} km will be claimed for today. Nothing more can be logged once the day is closed.`
          : 'Nothing more can be logged once the day is closed, and no distance will be claimed.',
        'End the day',
      )
      if (!ok) return
    }

    setSaving(true)
    setSaveError(null)
    try {
      const battery = await batteryPercent()

      if (isIn) {
        // Ask the server, not the listener, whether today already exists.
        //
        // The listener is the thing that may not have answered yet, so it
        // cannot be the thing that decides this. Without the check a slow
        // first load lets an officer open a second session on top of the one
        // they are already working — invisibly, since the screen that reads
        // these takes the first document it is given and there is no second
        // one in sight.
        let already: DutySession | null = null
        try {
          const snap = await getDocs(query(
            collection(db, 'duty_sessions'),
            where('uid', '==', appUser.uid),
            where('date', '==', localDateStr()),
          ))
          const found = snap.docs[0]
          already = found ? ({ id: found.id, ...found.data() } as DutySession) : null
        } catch (e) {
          // A check that cannot be made must not stop somebody starting work.
          console.error('[DutyScreen] could not check for an existing day', e)
        }
        if (already) {
          setSaveError(already.status === 'active'
            ? 'Your day is already started. Go back — the app will offer you the closing reading instead.'
            : 'Today is already recorded as finished. Your next day starts with a fresh punch-in tomorrow.')
          return
        }

        // Mint the id first so any photo is filed under the session it belongs to.
        const sessionRef = doc(collection(db, 'duty_sessions'))
        const sent = needsReading && photo
          ? await tryUpload(photo, { uid: appUser.uid, sessionId: sessionRef.id, kind: 'odometer_start' })
          : {}
        const photoPath = sent.path

        const payload: Omit<DutySession, 'id'> = {
          uid: appUser.uid,
          name: appUser.name,
          date: localDateStr(),
          startAt: Date.now(),
          ...(fix ? { startLocation: fix } : locIssue ? { startLocationIssue: locIssue } : {}),
          odometerStatus: odoStatus,
          ...(needsReading ? { startOdometerKm: km } : {}),
          ...(photoPath
            ? { startOdometerPhoto: photoPath, startOdometerPhotoVerified: !!photo?.fromLiveCamera }
            : sent.failed ? { startOdometerPhotoFailed: sent.failed } : {}),
          ...(noMeterReading ? { odometerIssueNote: note.trim() } : {}),
          ...(battery !== undefined ? { startBatteryPct: battery } : {}),
          status: 'active',
          createdAt: Date.now(),
        }
        selfWrite.current = true
        await setDoc(sessionRef, payload)
        // Only once the day exists. Scheduling before the write would leave a
        // reminder for a day that failed to start.
        void scheduleEndOfDayReminder()
        if (sent.failed) {
          // The day started; the rep should hear about the photo before leaving.
          setSaving(false)
          setStartedWithoutPhoto(true)
          return
        }
      } else if (session?.id) {
        const sent = needsReading && photo
          ? await tryUpload(photo, { uid: appUser.uid, sessionId: session.id, kind: 'odometer_end' })
          : {}
        const photoPath = sent.path

        selfWrite.current = true
        await updateDoc(doc(db, 'duty_sessions', session.id), {
          endAt: Date.now(),
          ...(fix ? { endLocation: fix } : locIssue ? { endLocationIssue: locIssue } : {}),
          ...(needsReading ? { endOdometerKm: km } : {}),
          ...(photoPath
            ? { endOdometerPhoto: photoPath, endOdometerPhotoVerified: !!photo?.fromLiveCamera }
            : sent.failed ? { endOdometerPhotoFailed: sent.failed } : {}),
          ...(meterUnreadable ? { endOdometerIssueNote: note.trim() } : {}),
          ...(battery !== undefined ? { endBatteryPct: battery } : {}),
          ...(distance !== null ? { claimedDistanceKm: distance } : {}),
          status: 'closed',
        })
        void cancelEndOfDayReminder()
        setSaving(false)
        setDone({ at: Date.now(), km: distance, photoFailed: !!sent.failed })
        return
      }
      onBack()
    } catch (e: any) {
      // Nothing landed, so the screen goes back to being the form it was —
      // including its right to notice that the day has moved on underneath it.
      selfWrite.current = false
      console.error('[DutyScreen] submit failed', e)
      setSaveError(
        e?.code === 'permission-denied'
          ? 'Firestore rejected this. The deployed rules may be older than this build.'
          : e?.message || 'Could not save. Please try again.',
      )
    } finally {
      setSaving(false)
    }
  }


  // ── the day moved while this screen was open ──────────────────────────────
  // Said out loud rather than absorbed. Whatever was typed here is dropped,
  // which is the point: it was typed about a different day to the one on
  // record, and the app has no business guessing which of the two was meant.
  if (diverged) {
    const now = modeFor(session)
    const [title, body] = now === 'punch_out'
      ? ['Your day is already started',
         'A punch-in for today came through while this screen was open — a moment ago, or from another device. Nothing you entered here was saved. Go back and the app will offer you the closing reading instead.']
      : now === 'done'
        ? ['Your day is already finished',
           'Today was closed while this screen was open. Nothing you entered here was saved, and nothing more can be logged today.']
        : ['This day is no longer on record',
           'The session this screen was showing has gone. Nothing you entered here was saved. Go back and start again.']

    return (
      <div style={{ minHeight: 'var(--oc-screen)', background: t.bg }}>
        <PageHeader eyebrow="Duty" title={title} onBack={onBack} />
        <div style={{ padding: '24px 20px', maxWidth: 560 }}>
          <div style={{ fontSize: 14, color: t.text3, lineHeight: 1.6, marginBottom: 22 }}>{body}</div>
          <GhostButton onClick={onBack}>Back to today</GhostButton>
        </div>
      </div>
    )
  }

  // ── day already finished ──────────────────────────────────────────────────
  if (mode === 'done' && session) {
    const rows: [string, string][] = [
      [session.fromAppeal ? 'Started (claimed)' : 'Started', new Date(session.startAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })],
      ['Finished', new Date(session.endAt!).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })],
    ]
    if (session.startOdometerKm !== undefined) rows.push(['Opening reading', `${session.startOdometerKm} km`])
    if (session.endOdometerKm !== undefined) rows.push(['Closing reading', `${session.endOdometerKm} km`])
    if (session.claimedDistanceKm !== undefined) rows.push(['Distance', `${session.claimedDistanceKm} km`])
    if (session.odometerStatus && session.odometerStatus !== 'recorded')
      rows.push(['Meter', ODOMETER_STATUS_LABEL[session.odometerStatus]])
    if (session.autoClosed) rows.push(['Closed', 'Automatically — the day was left open'])

    return (
      <div style={{ minHeight: 'var(--oc-screen)', background: t.bg }}>
        <PageHeader eyebrow="Duty" title="Your day is finished" onBack={onBack} />
        <div style={{ padding: '24px 20px', maxWidth: 560 }}>
          <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
            {rows.map(([label, value]) => (
              <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 16, padding: '14px 0', borderTop: `0.5px solid ${t.border}` }}>
                <span style={{ fontSize: 14, color: t.text3 }}>{label}</span>
                <span style={{ fontSize: 14, color: t.text }}>{value}</span>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 13, color: t.text3, marginTop: 20, lineHeight: 1.6 }}>
            Nothing more can be logged today. Your next day starts with a fresh punch-in.
          </div>
        </div>
      </div>
    )
  }
  /**
   * Sunday is a day off, and the day cannot be started on one.
   *
   * Punch-in only. A session opened on Saturday and still running has to stay
   * closeable — refusing the punch-out too would strand the rep with an open
   * day, an unclosed meter reading and no way to claim the distance.
   *
   * The old visit logger has always worked this way; the field app simply never
   * learned about days of the week, so which rule applied depended on which
   * screen was open.
   */
  if (isIn && isSunday(localDateStr())) {
    return (
      <div style={{ minHeight: 'var(--oc-screen)', background: t.bg }}>
        <PageHeader eyebrow="Duty" title="Sunday is a day off" onBack={onBack} />
        <div style={{ padding: '24px 20px', maxWidth: 560 }}>
          <div style={{ fontSize: 14, color: t.text2, lineHeight: 1.7 }}>
            The day cannot be started today. Nothing is lost — your next punch-in is
            tomorrow morning.
          </div>
          <div style={{ fontSize: 13, color: t.text3, lineHeight: 1.7, marginTop: 14 }}>
            If you genuinely have to work a Sunday, speak to your manager first. It has to
            be arranged rather than recorded after the fact.
          </div>
        </div>
      </div>
    )
  }

  /**
   * A half day off is half a day off.
   *
   * Checked after Sunday because Sunday is the broader fact: on a Sunday there
   * is no day to be half of. Punch-in only, for the same reason — a session
   * already running has to stay closeable, or somebody is stranded with an open
   * day and no way to claim the distance. Checked here as well as on the row
   * that leads here, so the rule does not depend on that row staying the only
   * way in.
   */
  if (startedWithoutPhoto) {
    return (
      <div style={{ minHeight: 'var(--oc-screen)', background: t.bg }}>
        <PageHeader eyebrow="Duty" title="Your day has started" onBack={onBack} />
        <div style={{ padding: '24px 20px', maxWidth: 560, display: 'flex', flexDirection: 'column', gap: 18 }}>
          <Note tone="warn">{PHOTO_FAILED_NOTE}</Note>
          <PrimaryButton onClick={onBack} style={{ alignSelf: 'flex-start', minWidth: 160 }}>OK</PrimaryButton>
        </div>
      </div>
    )
  }

  if (done) {
    return (
      <div data-testid="day-done" style={{ minHeight: 'var(--oc-screen)', background: t.bg,
                    display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div style={{ textAlign: 'center', maxWidth: 420 }}>
          <div aria-hidden style={{ width: 72, height: 72, borderRadius: '50%', margin: '0 auto 18px',
                        background: t.good, color: t.bg, fontSize: 38, lineHeight: '72px' }}>✓</div>
          <div style={{ fontSize: 26, fontWeight: 600, color: t.text }}>Done for the day</div>
          <div style={{ fontSize: 15, color: t.text2, marginTop: 8, lineHeight: 1.6 }}>
            Your day ended at {new Date(done.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
            {done.km !== null ? ` · ${done.km} km recorded` : ''}.
            <br />Nothing more is logged today. See you tomorrow.
          </div>
          {done.photoFailed && (
            <div style={{ marginTop: 18, textAlign: 'left' }}>
              <Note tone="warn">{PHOTO_FAILED_NOTE}</Note>
            </div>
          )}
          {offerExpenses && onAddExpenses ? (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, marginTop: 26 }}>
              <PrimaryButton onClick={onAddExpenses} style={{ minWidth: 220 }}>Add today’s expenses</PrimaryButton>
              <GhostButton onClick={onBack}>Later</GhostButton>
            </div>
          ) : (
            <PrimaryButton onClick={onBack} style={{ marginTop: 26, minWidth: 200 }}>OK</PrimaryButton>
          )}
        </div>
        {confirmModal}
      </div>
    )
  }

  if (isIn && blockedUntil) {
    return (
      <div style={{ minHeight: 'var(--oc-screen)', background: t.bg }}>
        <PageHeader eyebrow="Duty" title="Half day" onBack={onBack} />
        <div style={{ padding: '24px 20px', maxWidth: 560 }}>
          <div style={{ fontSize: 14, color: t.text2, lineHeight: 1.7 }}>
            Half a day is recorded against this morning, so your day starts at {blockedUntil}.
          </div>
          <div style={{ fontSize: 13, color: t.text3, lineHeight: 1.7, marginTop: 14 }}>
            If that half day is wrong, open Attendance, tap This is wrong and give the hours
            you worked. Your manager decides, and the morning comes back if they agree.
          </div>
        </div>
      </div>
    )
  }

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader
        eyebrow="Duty"
        title={isIn ? 'Start your day' : 'End your day'}
        subtitle={isIn
          ? 'Your outlet list unlocks once this is done.'
          : 'Close the day off and your visits stop for today.'}
        onBack={onBack}
      />

      {/* A single-column form — capped so it reads as a column on a desktop. */}
      <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column',
                    gap: 26, maxWidth: 560 }}>

        {/* Location — recorded, never required */}
        <div>
          <div style={{ marginBottom: 10 }}><Eyebrow>Location</Eyebrow></div>
          {locating ? (
            <div style={{ fontSize: 14, color: t.text3 }}>Recording where you are…</div>
          ) : fix ? (
            <div style={{ fontSize: 14, color: t.text }}>
              Recorded, accurate to about {Math.round(fix.accuracy)} m.
              <div style={{ fontSize: 12, color: t.text3, marginTop: 3 }}>
                {fix.lat.toFixed(5)}, {fix.lng.toFixed(5)}
              </div>
            </div>
          ) : (
            /* Told plainly, and before the fact rather than after it. A declined
               permission reaches the report as a declined permission, not as bad
               signal, so the officer hears that from the app first — along with
               the one thing they can actually do about it. Nothing is blocked
               either way. */
            <Note tone={locIssue === 'denied' || locIssue === 'gps_off' ? 'warn' : 'plain'}>
              <div style={{ marginBottom: 10, lineHeight: 1.6 }}>
                {locIssue === 'denied' ? (
                  <>
                    Location is switched off for Ocealgo, so your day will be recorded
                    without one — and it will say the permission was declined rather
                    than that the signal was poor.
                    <div style={{ marginTop: 8 }}>
                      To turn it back on: {howToAllowLocation()}.
                    </div>
                  </>
                ) : locIssue === 'gps_off' ? (
                  'Location is switched off on this phone. Swipe down from the top of the screen, tap Location to turn it on, then try again — or carry on, and the day will be recorded without one.'
                ) : locIssue === 'timeout' ? (
                  'No location came back in time. Step into the open and try again, or carry on — the day will simply be recorded without one.'
                ) : locIssue === 'inaccurate' ? (
                  'The position was too vague to keep. Try again in the open, or carry on without one.'
                ) : (
                  `No location available. ${CHECK_LOCATION_SWITCH} Or carry on — the day will simply be recorded without one.`
                )}
              </div>
              <GhostButton onClick={locate}>Try again</GhostButton>
            </Note>
          )}
        </div>

        {/* Meter status — only asked at the start of the day, and never of a manager */}
        {isIn && !meterless && (
          <div>
            <div style={{ marginBottom: 10 }}><Eyebrow>Your vehicle meter</Eyebrow></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {(Object.keys(ODOMETER_STATUS_LABEL) as OdometerStatus[]).map(s => (
                <button key={s} className="oc-action"
                  onClick={() => { meterTouched.current = true; setOdoStatus(s) }}
                  style={{
                    background: 'none',
                    border: `0.5px solid ${odoStatus === s ? t.text2 : t.border}`,
                    borderRadius: 12, padding: '11px 14px', textAlign: 'left',
                    fontSize: 14, fontWeight: 400,
                    color: odoStatus === s ? t.text : t.text3, cursor: 'pointer',
                  }}>
                  {ODOMETER_STATUS_LABEL[s]}
                </button>
              ))}
            </div>
            {/* Said out loud. The app has answered a question on their behalf,
                and the one thing that makes that acceptable is that they can
                see it has, and that changing it is one tap. */}
            {carriedOver === odoStatus && (
              <div style={{ fontSize: 13, color: t.text3, marginTop: 8, lineHeight: 1.6 }}>
                Carried over from your last day. Change it if today is different.
              </div>
            )}
          </div>
        )}

        {/* Reading + photo, only when there is a meter to read */}
        {needsReading && (
          <>
            <div>
              <div style={{ marginBottom: 10 }}>
                <Eyebrow required missing={odometer.trim() === ''}>{isIn ? 'Opening reading' : 'Closing reading'}</Eyebrow>
              </div>
              <input
                type="number" inputMode="decimal" value={odometer}
                onChange={e => setOdometer(e.target.value)}
                placeholder="Kilometres on the meter" style={inputStyle(t, { missing: odometer.trim() === '' })}
              />
              {odometerProblem && (
                <div style={{ fontSize: 13, color: t.warn, marginTop: 8 }}>{odometerProblem}</div>
              )}
              {isIn && prevClosing !== null && !odometerProblem && (
                <div style={{ fontSize: 13, color: t.text3, marginTop: 8 }}>
                  You finished your last day on {prevClosing} km.
                </div>
              )}
              {distance !== null && !odometerProblem && (
                <div style={{ fontSize: 13, color: t.text3, marginTop: 8 }}>
                  That is {distance} km today.
                </div>
              )}
            </div>

            <div>
              <div style={{ marginBottom: 10 }}><Eyebrow required missing={!photo}>Photo of the meter</Eyebrow></div>
              {photoUrl ? (
                <div>
                  <img src={photoUrl} alt="Odometer"
                    style={{ width: '100%', maxWidth: 300, borderRadius: 12, display: 'block', border: `0.5px solid ${t.border}` }} />
                  <div style={{ marginTop: 10 }}><GhostButton onClick={takePhoto}>Retake</GhostButton></div>
                </div>
              ) : (
                <div>
                  <GhostButton onClick={takePhoto}>Take the photo</GhostButton>
                  <div style={{ fontSize: 13, color: t.text3, marginTop: 10, lineHeight: 1.6 }}>
                    The reading has to be legible in the photo.
                    {/* Said here rather than discovered later. The app build
                        opens a camera with no gallery behind it; the web app
                        cannot, so what it takes is a file and is recorded as
                        one. A rep should know which of the two they are
                        giving before they give it. */}
                    {!cameraIsVerifiable() && (
                      <div style={{ marginTop: 6 }}>
                        You are on the web app, which can only attach a file — so this
                        photo is stored as unverified and your manager sees it that way.
                        The Android app takes it straight from the camera.
                      </div>
                    )}
                  </div>
                </div>
              )}
              {photoError && <div style={{ fontSize: 13, color: t.warn, marginTop: 8 }}>{photoError}</div>}
            </div>

            {/* Escape hatch when the meter worked this morning but not now */}
            {!isIn && (
              <button className="oc-action" onClick={() => { setMeterUnreadable(true); setPhoto(null); setPhotoUrl(null) }}
                style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.text2, cursor: 'pointer', textAlign: 'left' }}>
                I cannot read the meter now
              </button>
            )}
          </>
        )}

        {/* Why there is no reading */}
        {noteNeeded && (
          <div>
            <div style={{ marginBottom: 10 }}>
              {/* Short of MIN_NOTE still blocks the save, so it stays marked until then. */}
              <Eyebrow required missing={!noteOk}>{isIn ? 'Tell us why' : 'What happened to the meter?'}</Eyebrow>
            </div>
            <textarea rows={2} value={note}
              onChange={e => { meterTouched.current = true; setNote(e.target.value) }}
              placeholder={odoStatus === 'no_vehicle' && isIn
                ? 'How are you travelling today?'
                : 'A short note about the meter'}
              style={{ ...inputStyle(t, { missing: !noteOk }), resize: 'none' }} />
            {!isIn && meterUnreadable && (
              <button className="oc-action" onClick={() => { setMeterUnreadable(false); setNote('') }}
                style={{ background: 'none', border: 'none', padding: 0, marginTop: 10, fontSize: 13, color: t.text2, cursor: 'pointer' }}>
                Actually, I can read it
              </button>
            )}
          </div>
        )}

        {/* A manager closing the day sees what their tasks show they did, and
            may add a note — the same list and note as What I did. */}
        {!isIn && meterless && (
          <div data-testid="duty-day-summary" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Eyebrow>From your tasks · today</Eyebrow>
            <DayActions date={localDateStr()} compact />
            <Eyebrow>Additional note on the day (optional)</Eyebrow>
            <DayNoteBox date={localDateStr()} />
          </div>
        )}

        {/* Submit */}
        <div>
          <PrimaryButton onClick={submit} disabled={!ready} style={{ width: '100%' }}>
            {saving ? (isIn ? 'Starting…' : 'Finishing…') : (isIn ? 'Start the day' : 'End the day')}
          </PrimaryButton>
          {!ready && !saving && (
            <div style={{ fontSize: 13, color: t.text3, marginTop: 10, lineHeight: 1.6 }}>
              {!noteOk ? 'Add a short note about the meter.'
                : !kmValid || odometerProblem ? 'Enter the meter reading.'
                : 'Take the photo of the meter.'}
            </div>
          )}
          {saveError && <div style={{ fontSize: 13, color: t.warn, marginTop: 10 }}>{saveError}</div>}
        </div>
      </div>
      {confirmModal}
    </div>
  )
}
