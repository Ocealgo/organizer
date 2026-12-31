// `import type`, not a plain import: all three are only ever used in type
// positions, and saying so means the statement is erased rather than resolved.
// That is what lets the rules suite import the shipped defaults from here
// instead of keeping a copy — Node strips the types and has nothing left to
// look for, where an extensionless runtime import of '../types' would have
// been a module it could not find.
import type { AppUser, Permission, PermissionMap } from '../types'

/**
 * Single source of truth for "is this user allowed to do X".
 *
 * Replaces the scattered `role === 'admin' || role === 'super_admin'` checks.
 * Mirrored in firestore.rules — if you add a permission here, add it there too,
 * otherwise it is cosmetic and a determined user can bypass it.
 */

// ── Grouped for the User Management editor ───────────────────────────────────
export const PERMISSION_GROUPS: {
  title: string
  items: { key: Permission; label: string; hint?: string }[]
}[] = [
  {
    title: 'Screens they can open',
    items: [
      { key: 'view_parties',     label: 'Network (distributors & retailers)' },
      { key: 'view_allocations', label: 'Allocations' },
      { key: 'view_stock',       label: 'Stock' },
      { key: 'view_products',    label: 'Products' },
      { key: 'view_credit',      label: 'Credit Book' },
      { key: 'view_expenses',    label: 'Expenses (whole team)' },
      { key: 'view_leave',       label: 'Leave Tracker' },
      { key: 'view_reports',     label: 'Sales Reports' },
      { key: 'view_users',       label: 'User Management' },
      { key: 'view_workspace',   label: 'Workspace (reminders, notes)' },
    ],
  },
  {
    title: 'Actions they can take',
    items: [
      { key: 'edit_parties',         label: 'Add & edit parties' },
      { key: 'approve_leave',        label: 'Approve leave requests' },
      { key: 'approve_sales_users',  label: 'Approve staff signups', hint: 'Field or office staff only; cannot create admins or managers' },
      { key: 'assign_work',          label: 'Plan beats & assign the week', hint: 'Advisory — never blocks a rep' },
      { key: 'manage_products',      label: 'Create & edit products' },
      { key: 'edit_stock',           label: 'Edit company stock levels' },
      { key: 'dispatch_allocations', label: 'Dispatch stock & fulfil indents', hint: 'Moves real inventory' },
      { key: 'mark_paid',            label: 'Mark allocations paid', hint: 'Money action' },
      { key: 'approve_payments',     label: 'Confirm collected payments', hint: 'Money action' },
      { key: 'clear_expenses',       label: 'Verify expense reports', hint: 'Checks, sends back or passes to an admin to clear' },
      { key: 'delete_parties',       label: 'Delete parties', hint: 'Destructive' },
    ],
  },
]

export const ALL_PERMISSIONS: Permission[] =
  PERMISSION_GROUPS.flatMap(g => g.items.map(i => i.key))

/**
 * What a brand-new sales manager gets before an admin adjusts anything:
 * full visibility, no money movement.
 */
export const DEFAULT_SALES_MANAGER_PERMISSIONS: PermissionMap = {
  view_parties: true,
  view_allocations: true,
  view_stock: true,
  view_products: true,
  view_credit: true,
  view_expenses: true,
  view_leave: true,
  view_reports: true,
  view_users: true,
  view_workspace: false,

  edit_parties: true,
  approve_leave: true,
  approve_sales_users: true,
  // Planning the week is the manager's job and nobody else's, so it is on by
  // default rather than something an admin has to remember to grant.
  assign_work: true,
  // So is sending the stock. Off by default, the work did not stop happening —
  // it moved to an admin, who then dispatched allocations a manager had already
  // decided on. That is not a control, it is a queue with one person in it.
  //
  // The line this draws: the manager moves goods, an admin confirms money.
  // mark_paid, approve_payments and clear_expenses stay off below, so nothing
  // here lets a manager declare that cash arrived.
  dispatch_allocations: true,

  manage_products: false,
  edit_stock: false,
  mark_paid: false,
  approve_payments: false,
  clear_expenses: false,
  delete_parties: false,
}

// ── Role predicates ──────────────────────────────────────────────────────────

/** Full, unrestricted access. Never gated by the permission map. */
export function isAdminRole(user?: AppUser | null): boolean {
  return user?.role === 'admin' || user?.role === 'super_admin'
}

export function isSuperAdmin(user?: AppUser | null): boolean {
  return user?.role === 'super_admin'
}

export function isSalesManager(user?: AppUser | null): boolean {
  return user?.role === 'sales_manager'
}

/** Anyone who lands on the AdminDashboard rather than a role-specific view. */
export function isManagement(user?: AppUser | null): boolean {
  return isAdminRole(user) || isSalesManager(user)
}

// ── The check ────────────────────────────────────────────────────────────────

export function can(user: AppUser | null | undefined, permission: Permission): boolean {
  if (!user || user.status !== 'approved') return false
  if (isAdminRole(user)) return true
  if (isSalesManager(user)) return user.permissions?.[permission] === true
  return false
}

/** True when the user holds at least one of the listed permissions. */
export function canAny(user: AppUser | null | undefined, permissions: Permission[]): boolean {
  return permissions.some(p => can(user, p))
}

/**
 * May this person open the team's attendance register?
 *
 * Whoever holds view_leave, and one case `can()` does not cover: an office
 * Staff account an admin has switched it on for in Users. That is the
 * accountant, who counts each person's days for the month's salaries. For
 * them it is the register and nothing else: read-only, with no approvals, no
 * holidays and no appeals, which all still go through `can()`.
 *
 * Mirrors seesAttendance in firestore.rules, which is the copy that decides.
 */
export function canViewAttendance(user: AppUser | null | undefined): boolean {
  if (can(user, 'view_leave')) return true
  // Pay is worked out from the same days, so whoever reads pay reads these.
  if (canViewPay(user)) return true
  return !!user && user.status === 'approved' && isOfficeStaff(user)
    && user.permissions?.view_leave === true
}

/**
 * May this office Staff account read the pay list: the salaries of staff and
 * managers, and what each month comes to after Loss of Pay?
 *
 * A second switch in Users, apart from the register's, because what people
 * are paid is a different order of thing from which days they came in. It is
 * what an admin reads and none of what an admin does: no setting a salary, no
 * locking a month, and never an admin's pay. Admins are not asked this; see
 * seesPayList. Mirrors seesPay in firestore.rules.
 */
export function canViewPay(user: AppUser | null | undefined): boolean {
  return !!user && user.status === 'approved' && isOfficeStaff(user)
    && user.permissions?.view_pay === true
}

/** Whoever the pay list shows money to: the admins, and an accountant with the switch. */
export function seesPayList(user: AppUser | null | undefined): boolean {
  return isAdminRole(user) || canViewPay(user)
}

/**
 * May this person sign off a claim or a leave record belonging to that one?
 *
 * Mirrors maySignOffFor in firestore.rules, which is the copy that decides.
 * This one exists so the screen does not offer a button the database is going
 * to refuse — an action that fails on click reads as a broken app, not as a
 * rule being enforced.
 *
 * Two things a permission alone would allow are refused. Nobody signs off
 * their own: a sales manager working a territory files the same expenses they
 * hold the power to clear. And nobody signs off a peer at their own level, so
 * managers cannot quietly clear each other. Both land on an admin.
 *
 * `ownerRole` is undefined on records filed before roles were stamped on them.
 * Those all predate managers having a field mode, so they belong to officers,
 * and treating them as such is correct rather than merely convenient.
 */
export function maySignOffFor(
  user: AppUser | null | undefined,
  permission: Permission,
  owner: { uid: string; role?: UserRoleKey; managerId?: string },
): boolean {
  if (!user) return false
  if (isAdminRole(user)) return true
  if (!can(user, permission)) return false
  if (owner.uid === user.uid) return false
  if (owner.role === 'sales_manager' || owner.role === 'admin' || owner.role === 'super_admin') return false
  return mayActFor(user, owner)
}

// ── Reporting lines ──────────────────────────────────────────────────────────

/** Roles that may be somebody's reporting manager. */
export const MANAGER_ROLES: UserRoleKey[] = ['sales_manager', 'admin', 'super_admin']

/**
 * Roles allowed as the named manager of a person in `role`.
 * Admins report to nobody. A sales manager always reports to the admins as a
 * group, so nobody is named for them either: both get an empty list.
 */
export function managerRolesFor(role: UserRoleKey): UserRoleKey[] {
  if (role === 'admin' || role === 'super_admin' || role === 'sales_manager') return []
  return MANAGER_ROLES
}

/** A sales manager reports to the admins as a group, never to one named person. */
export function reportsToAdmins(role: UserRoleKey): boolean {
  return role === 'sales_manager'
}

/** Is `viewer` this person's reporting manager (or an admin, who manages everyone)? */
export function managesUid(
  viewer: AppUser | null | undefined,
  owner: { uid: string; managerId?: string },
): boolean {
  if (!viewer) return false
  if (isAdminRole(viewer)) return true
  return isSalesManager(viewer) && owner.managerId === viewer.uid
}

/**
 * The reporting-line half of a sign-off. Mirrors mayActFor in firestore.rules.
 *
 * Admins act for everyone. Someone with a manager is acted for by that manager.
 * Someone with no manager yet keeps today's rule, where any manager holding the
 * permission may act. That fallback is what lets reporting lines be filled in
 * gradually without stalling anybody's expenses or leave.
 */
export function mayActFor(
  viewer: AppUser | null | undefined,
  owner: { uid: string; managerId?: string },
): boolean {
  if (!viewer) return false
  if (isAdminRole(viewer)) return true
  return !owner.managerId || owner.managerId === viewer.uid
}

// ── Labels ───────────────────────────────────────────────────────────────────

/**
 * The one place role names are spelled out for the UI.
 *
 * Four levels are shown: Super admin, Admin, Manager, Staff. Staff come in two
 * dashboards, Field (the field app) and Office (the work screen). The stored
 * values are unchanged, because rules, functions, the attendance sweep and old
 * records all read them: Manager is `sales_manager`, Staff · Field is
 * `offline_sales`, Staff · Office is `staff`. The three retired roles read as
 * Office, which is where they now land.
 */
export const ROLE_LABELS_PLAIN: Record<UserRoleKey, string> = {
  super_admin: 'Super admin',
  admin: 'Admin',
  sales_manager: 'Manager',
  offline_sales: 'Staff · Field',
  staff: 'Staff · Office',
  online_sales: 'Staff · Office',
  offline_marketing: 'Staff · Office',
  online_marketing: 'Staff · Office',
}

type UserRoleKey = AppUser['role']

/**
 * The tag shown on someone's own account: in the top bar, the field app's
 * header and Account. Admins and super admins see their role. Everyone else
 * sees what they do, their job title, and nothing if none is set yet; roles
 * are an admin's concern, shown on the Team screen.
 */
export function accountTag(user?: AppUser | null): string {
  if (!user) return ''
  if (isAdminRole(user)) return ROLE_LABELS_PLAIN[user.role]
  return user.designation ?? ''
}

/** Roles an admin may assign. super_admin is deliberately absent — bootstrap only. */
export const ASSIGNABLE_ROLES: UserRoleKey[] = ['admin', 'sales_manager', 'offline_sales', 'staff']

/** Roles a sales manager may assign when approving a signup: staff, either dashboard. */
export const MANAGER_ASSIGNABLE_ROLES: UserRoleKey[] = ['offline_sales', 'staff']

// ── Staff dashboards ─────────────────────────────────────────────────────────

/** Staff on the field app: punch-in, beats, visits, orders. */
export const FIELD_ROLES: UserRoleKey[] = ['offline_sales']

/**
 * Staff on the work screen. `staff` is the one to assign; the other three are
 * retired roles kept so old accounts and records still read correctly.
 */
export const OFFICE_ROLES: UserRoleKey[] = ['staff', 'online_sales', 'offline_marketing', 'online_marketing']

/** Retired roles: no longer offered, moved to `staff` from the Team screen. */
export const LEGACY_ROLES: UserRoleKey[] = ['online_sales', 'offline_marketing', 'online_marketing']

export type Dashboard = 'field' | 'office'

export function dashboardOf(role: UserRoleKey): Dashboard | null {
  if (FIELD_ROLES.includes(role)) return 'field'
  if (OFFICE_ROLES.includes(role)) return 'office'
  return null
}

export const isFieldStaff = (u?: { role: UserRoleKey } | null) => !!u && FIELD_ROLES.includes(u.role)
export const isOfficeStaff = (u?: { role: UserRoleKey } | null) => !!u && OFFICE_ROLES.includes(u.role)

/** The stored role for a level picked on the Team screen. */
export function roleFor(level: 'admin' | 'manager' | 'staff', dashboard: Dashboard = 'field'): UserRoleKey {
  if (level === 'admin') return 'admin'
  if (level === 'manager') return 'sales_manager'
  return dashboard === 'office' ? 'staff' : 'offline_sales'
}

/** The level a stored role shows as. */
export function levelOf(role: UserRoleKey): 'super_admin' | 'admin' | 'manager' | 'staff' {
  if (role === 'super_admin') return 'super_admin'
  if (role === 'admin') return 'admin'
  if (role === 'sales_manager') return 'manager'
  return 'staff'
}
