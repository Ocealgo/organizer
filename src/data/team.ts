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
 *
 * The admins' copy skips the manager (`exceptUid`), who has their own: a
 * manager who is also an admin would otherwise hear it twice.
 */
export function signOffAudience(owner: Owner): Pick<Alert, 'toUid' | 'toRole' | 'exceptUid'>[] {
  if (owner?.role === 'sales_manager') return [{ toRole: 'admins' }]
  return owner?.managerId
    ? [{ toUid: owner.managerId }, { toRole: 'admins', exceptUid: owner.managerId }]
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

// ── Who a manager may see ────────────────────────────────────────────────────

/**
 * May `viewer` see `person` (and their records) on screen?
 *
 * Only sales managers are narrowed. A manager sees themselves, the people who
 * report to them, staff nobody has been assigned to yet (any manager may act
 * for those), and admins, whose names appear on shared company records. Not
 * other managers, and not anyone who reports to another manager.
 *
 * Everyone else is unaffected: admins see everyone, and staff screens already
 * show only their own records.
 *
 * Presentation only. The rules still let a manager read these collections.
 */
export function canSee(
  viewer: AppUser | null | undefined,
  person: Pick<AppUser, 'uid' | 'role' | 'managerId'> | undefined,
  uid?: string,
): boolean {
  if (!viewer || viewer.role !== 'sales_manager') return true
  const id = person?.uid ?? uid
  if (id && id === viewer.uid) return true
  if (!person) return false
  if (person.role === 'admin' || person.role === 'super_admin') return true
  if (person.role === 'sales_manager') return false
  return !person.managerId || person.managerId === viewer.uid
}

/**
 * `sees(uid)` for the signed-in viewer. Until users have loaded, a manager
 * sees only their own records, rather than briefly everybody's.
 */
export function useCanSee(viewer: AppUser | null | undefined, team?: Team) {
  const own = useTeam()
  const t = team ?? own
  return useMemo(() => {
    const sees = (uid: string | undefined | null) =>
      !uid ? !viewer || viewer.role !== 'sales_manager' : canSee(viewer, t.byUid.get(uid), uid)
    return sees
  }, [viewer, t])
}

// ── Whose work a screen shows ────────────────────────────────────────────────

/**
 * Mine, My team (direct reports: managerId is the viewer), or Everyone.
 * Admins and super admins get all three; managers get Mine and My team.
 */
export type Scope = 'mine' | 'team' | 'everyone'

export const SCOPE_LABEL: Record<Scope, string> = { mine: 'Mine', team: 'My team', everyone: 'Everyone' }

/** The scopes this viewer may pick from, optionally without Mine (screens about other people). */
export function scopesFor(viewer: AppUser | null | undefined, opts: { mine?: boolean } = {}): Scope[] {
  const admin = viewer?.role === 'admin' || viewer?.role === 'super_admin'
  const lead = admin || viewer?.role === 'sales_manager'
  if (!lead) return ['mine']
  return [...(opts.mine === false ? [] : ['mine' as const]), 'team' as const, ...(admin ? ['everyone' as const] : [])]
}

/** Whether a person's work belongs in `scope` for this viewer. */
export function inScope(viewer: AppUser | null | undefined, team: Team, scope: Scope) {
  const reports = new Set(team.reporteesOf(viewer?.uid).map(u => u.uid))
  return (uid: string | undefined) => {
    if (!viewer || !uid) return false
    if (scope === 'mine') return uid === viewer.uid
    if (scope === 'team') return reports.has(uid)
    return canSee(viewer, team.byUid.get(uid), uid)
  }
}
