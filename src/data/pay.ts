import { useCallback, useEffect, useState } from 'react'
import { collection, doc, query, where } from 'firebase/firestore'
import { onSnapshot } from './live'
import { db } from '../firebase'
import type { DutySession } from '../types'
import { datesOfMonth } from '../attendance/attendance'
import { sweepCovers } from '../attendance/pay'
import type { SweepSettings } from '../attendance/pay'

/**
 * What the pay list reads. What it makes of it is in src/attendance/pay.ts.
 */

/** Whether the missed-start sweep covers somebody, by the settings as they are now. */
export function useSweepCovers(): (who: { uid?: string; role?: string }) => boolean {
  const [cfg, setCfg] = useState<SweepSettings>({})
  useEffect(() => onSnapshot(doc(db, 'config', 'settings'),
    snap => setCfg((snap.data() as any)?.attendance ?? {}), () => {}), [])
  return useCallback((who: { uid?: string; role?: string }) => sweepCovers(cfg, who), [cfg])
}

/** Everybody's duty days in a month. `null` reads nothing. */
export function useDutyMonth(month: string | null): { sessions: DutySession[]; loaded: boolean } {
  const [read, setRead] = useState<{ month: string; sessions: DutySession[] } | null>(null)
  useEffect(() => {
    if (!month) return
    const dates = datesOfMonth(month)
    return onSnapshot(
      query(collection(db, 'duty_sessions'), where('date', '>=', dates[0]), where('date', '<=', dates[dates.length - 1])),
      s => setRead({ month, sessions: s.docs.map(d => ({ id: d.id, ...d.data() } as DutySession)) }),
      err => console.error('[pay] duty days listener failed', err))
  }, [month])
  // Another month's days are never shown while this one's are on their way.
  const loaded = !!month && read?.month === month
  return { sessions: loaded ? read!.sessions : [], loaded }
}
