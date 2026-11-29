import { useEffect, useMemo, useState } from 'react'
import { addDoc, collection } from 'firebase/firestore'
import { db } from '../firebase'
import { onSnapshot } from './live'
import type { Alert, AppUser } from '../types'

/**
 * Reporting lines, read once.
 *
 * Every screen that needs "who reports to whom" uses this rather than opening
 * its own users subscription. Users are a small collection and every approved
 * account may read it.
 */
export function useTeam() {
  const [users, setUsers] = useState<AppUser[]>([])
  const [loaded, setLoaded] = useState(false)

  useEffect(() => onSnapshot(collection(db, 'users'), snap => {
    setUsers(snap.docs.map(d => ({ ...(d.data() as AppUser), uid: d.id })))
    setLoaded(true)
  }), [])

  return useMemo(() => {
    const byUid = new Map(users.map(u => [u.uid, u]))
    const approved = users.filter(u => u.status === 'approved')
    return {
      users,
      loaded,
      approved,
      byUid,
      /** Approved people who report directly to `uid`. */
      reporteesOf: (uid: string | undefined) =>
        uid ? approved.filter(u => u.managerId === uid) : [],
      /** Approved people who should have a named manager and have none. */
      unassigned: approved.filter(u =>
        !u.managerId && u.role !== 'admin' && u.role !== 'super_admin' && u.role !== 'sales_manager'),
    }
  }, [users, loaded])
}

export type Team = ReturnType<typeof useTeam>

type Owner = { managerId?: string; role?: AppUser['role'] } | null | undefined

/**
 * Who hears about something a person has asked to be signed off: their own
 * manager plus the admins. A sales manager reports to the admins, so only
 * they hear. Somebody with no manager yet: management, as before.
 */
export function signOffAudience(owner: Owner): Pick<Alert, 'toUid' | 'toRole'>[] {
  if (owner?.role === 'sales_manager') return [{ toRole: 'admins' }]
  return owner?.managerId
    ? [{ toUid: owner.managerId }, { toRole: 'admins' }]
    : [{ toRole: 'admin_group' }]
}

/** Write one alert per audience from signOffAudience. */
export async function addSignOffAlert(
  owner: Owner,
  // `type` is a plain string: some alert types written today predate the union.
  alert: { type: string; message: string; relatedId: string; url?: string },
) {
  const at = Date.now()
  for (const to of signOffAudience(owner)) {
    await addDoc(collection(db, 'alerts'), { ...alert, ...to, read: false, createdAt: at })
  }
}
