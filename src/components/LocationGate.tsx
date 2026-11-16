import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Capacitor } from '@capacitor/core'
import { Geolocation } from '@capacitor/geolocation'
import { useTheme } from '../context/ThemeContext'
import { getFix, LocationError, howToAllowLocation, CHECK_LOCATION_SWITCH } from '../device/location'
import { Eyebrow, GhostButton, Note, PrimaryButton } from './ui'

/**
 * Asking for location when the app opens, not when it is too late.
 *
 * A rep used to find out location was off at the shop door, mid punch-in, when
 * the only thing left to do was carry on without it. So the people whose day is
 * located are asked up front, every time the app is opened — not only at
 * sign-in, because reps stay signed in for weeks and a check there would almost
 * never run.
 *
 * It is a request, never a lock. "Not now" lets them straight in, as the rest of
 * the app has always done: location is captured, not enforced, and a rep with a
 * broken GPS chip or a Chrome setting they cannot find still has to work. What
 * they skipped shows up on their day as "no location", which is where a manager
 * can ask about it.
 *
 * What a page can and cannot do decides the wording. A website can show the
 * "Allow location?" prompt but cannot switch GPS on, and once someone taps Block
 * Chrome never asks again — so those two cases get instructions, not a button
 * that would do nothing. Only the Android build can offer the one-tap "turn on
 * location" dialog, and it does so from the same getFix call as punch-in.
 */

type Status =
  | 'checking'   // finding out quietly; the app shows meanwhile
  | 'ok'         // a fix came back, or the permission works and only signal is weak
  | 'ask'        // never asked, or the browser cannot say
  | 'denied'     // blocked for this site or app
  | 'gps_off'    // allowed, but the phone's location switch is off

/** Skipped for this opening of the app. Asked again next time it is opened. */
const SKIPPED = 'oc-location-skipped'

const wasSkipped = () => {
  try { return sessionStorage.getItem(SKIPPED) === '1' } catch { return false }
}

/**
 * What a failed fix says about the phone.
 *
 * A timeout or a vague reading means the permission and the switch both work —
 * the rep is indoors, and nagging them about a setting that is already right
 * would teach them to tap "Not now" without reading. A browser reports GPS-off
 * as plain "unavailable", so on the web that is read as the switch.
 */
function fromError(e: unknown): Status {
  const kind = e instanceof LocationError ? e.kind : 'unavailable'
  if (kind === 'denied') return 'denied'
  if (kind === 'gps_off' || kind === 'unavailable') return 'gps_off'
  return 'ok'
}

/** A fix without asking anything — only called once permission is known to be granted. */
async function quietFix(): Promise<Status> {
  try {
    await getFix({ timeoutMs: 10000 })
    return 'ok'
  } catch (e) {
    return fromError(e)
  }
}

/**
 * Where things stand, without putting a prompt on screen.
 *
 * Never calls getCurrentPosition unless the permission is already granted: a
 * prompt that appears on its own, before the rep has read why, is the one most
 * likely to be answered "Block" — and on the web that answer is permanent.
 */
async function check(): Promise<Status> {
  if (Capacitor.isNativePlatform()) {
    try {
      const p = await Geolocation.checkPermissions()
      if (p.location === 'granted') return quietFix()
      if (p.location === 'denied') return 'denied'
      return 'ask'
    } catch {
      // The plugin throws here when location services are off altogether.
      return 'gps_off'
    }
  }

  let state: PermissionState | 'unknown' = 'unknown'
  try {
    state = (await navigator.permissions.query({ name: 'geolocation' as PermissionName })).state
  } catch { /* older Safari: no way to ask quietly */ }

  if (state === 'granted') return quietFix()
  if (state === 'denied') return 'denied'
  return 'ask'
}

export default function LocationGate({ children }: { children: ReactNode }) {
  const { t } = useTheme()
  const [status, setStatus] = useState<Status>(() => (wasSkipped() ? 'ok' : 'checking'))
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (status !== 'checking') return
    let live = true
    check().then(s => { if (live) setStatus(s) })
    return () => { live = false }
  }, [status])

  // Somebody sent to Settings comes back to the app; look again when they do,
  // so fixing it there is enough and they are not left tapping "Check again".
  useEffect(() => {
    if (status !== 'denied' && status !== 'gps_off') return
    const onBack = () => {
      if (document.visibilityState === 'visible') check().then(s => { if (s === 'ok') setStatus('ok') })
    }
    document.addEventListener('visibilitychange', onBack)
    return () => document.removeEventListener('visibilitychange', onBack)
  }, [status])

  /**
   * The button. A real getFix, so it is the tap that raises the browser's
   * prompt — or, on Android, the system's one-tap "turn on location".
   */
  const turnOn = useCallback(async () => {
    setBusy(true)
    try {
      await getFix({ timeoutMs: 15000 })
      setStatus('ok')
    } catch (e) {
      setStatus(fromError(e))
    } finally {
      setBusy(false)
    }
  }, [])

  const skip = () => {
    try { sessionStorage.setItem(SKIPPED, '1') } catch { /* private mode: asked again on reload */ }
    setStatus('ok')
  }

  // Checking happens behind the app, not in front of it. Opening Ocealgo should
  // never mean waiting on a GPS fix.
  if (status === 'ok' || status === 'checking') return <>{children}</>

  const native = Capacitor.isNativePlatform()
  const copy = {
    ask: {
      title: 'Switch on location',
      body: 'Ocealgo records where you start your day and which shops you visit. Tap the button, then choose Allow.',
      action: 'Turn on location',
    },
    gps_off: {
      title: 'Location is switched off on this phone',
      body: native
        ? 'Tap the button and choose Turn on. ' + CHECK_LOCATION_SWITCH
        : CHECK_LOCATION_SWITCH,
      action: native ? 'Turn on location' : 'Check again',
    },
    denied: {
      title: 'Ocealgo is blocked from using your location',
      body: `To allow it, go to ${howToAllowLocation()}.`,
      action: 'Check again',
    },
  }[status]

  // Laid over the app rather than swapped in for it. The quiet check can take a
  // few seconds, and a rep may already have started typing by the time it
  // answers — replacing the app would unmount that screen and lose what they
  // typed. Underneath, everything stays exactly as it was for "Not now".
  return (
    <>
    {children}
    <div
      data-testid="location-gate"
      role="dialog"
      aria-modal="true"
      aria-label={copy.title}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        overflowY: 'auto',
        background: t.bg,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        padding: '40px 24px',
      }}
    >
      <div style={{ width: '100%', maxWidth: 340, margin: '0 auto' }}>
        <div style={{ marginBottom: 6 }}>
          <Eyebrow>Location</Eyebrow>
        </div>
        <h1 style={{ fontSize: 22, fontWeight: 500, color: t.text, margin: 0, lineHeight: 1.3 }}>
          {copy.title}
        </h1>
        <div style={{ fontSize: 14, color: t.text3, marginTop: 10, lineHeight: 1.55 }}>
          {copy.body}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 28 }}>
          <PrimaryButton onClick={turnOn} disabled={busy}>
            {busy ? 'Getting your location…' : copy.action}
          </PrimaryButton>
          <GhostButton onClick={skip} disabled={busy}>Not now</GhostButton>
        </div>

        <div style={{ marginTop: 24 }}>
          <Note>
            You can still work without it, but your day and shop visits will show
            “no location” to your manager.
          </Note>
        </div>
      </div>
    </div>
    </>
  )
}
