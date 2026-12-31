import { useState, useEffect } from 'react'
import { collection, doc, updateDoc, query, where, writeBatch, deleteField, addDoc, getDoc, getDocs } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { onSnapshot } from '../../data/live'
import { db, functions } from '../../firebase'
import { AppUser, UserRole, Permission, PermissionMap, Designation, Task } from '../../types'
import { reassignTask, refreshTaskViewers, isFinished } from '../../data/tasks'
import CustomSelect from '../../components/CustomSelect'
import DateInput from '../../components/DateInput'
import { canSee } from '../../data/team'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useConfirm } from '../../hooks/useConfirm'
import { PageHeader, TabBar, EmptyState, GhostButton, Eyebrow } from '../../components/ui'
import { ScrollList } from '../../components/FilterBox'
import {
  ROLE_LABELS_PLAIN, ASSIGNABLE_ROLES, MANAGER_ASSIGNABLE_ROLES,
  PERMISSION_GROUPS, DEFAULT_SALES_MANAGER_PERMISSIONS,
  isAdminRole, managerRolesFor, reportsToAdmins,
  levelOf, roleFor, dashboardOf, isOfficeStaff, isFieldStaff, LEGACY_ROLES, type Dashboard,
} from '../../auth/permissions'

interface Props { onBack: () => void }

/** Somebody locked out, waiting for one of us to reset it. */
interface PasswordRequest {
  id: string
  uid: string
  name: string
  role: string
  managerId?: string
  requestedAt: number
}
type Tab = 'pending' | 'active' | 'deactivated'

export default function UserManagement({ onBack }: Props) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const { modal, showConfirm, showDanger, showAlert } = useConfirm()
  const chipStyle = useChip()
  const [users, setUsers] = useState<AppUser[]>([])
  const [requests, setRequests] = useState<PasswordRequest[]>([])
  const [tab, setTab] = useState<Tab>('pending')
  const [updating, setUpdating] = useState<string | null>(null)
  const [designations, setDesignations] = useState<Designation[]>([])
  /** Active tab: everyone, or only people with no reporting manager yet. */
  const [onlyUnassigned, setOnlyUnassigned] = useState(false)

  // Admins manage everyone. A sales manager may only approve or reject a
  // pending signup, and only into the offline sales role — never create
  // admins, never change an existing user's role, never deactivate.
  const viewerIsAdmin = isAdminRole(appUser)
  const assignableRoles: UserRole[] = viewerIsAdmin ? ASSIGNABLE_ROLES : MANAGER_ASSIGNABLE_ROLES

  useEffect(() => {
    return onSnapshot(collection(db, 'users'), snap => {
      setUsers(snap.docs.map(d => ({ uid: d.id, ...d.data() } as AppUser)))
    })
  }, [])

  useEffect(() => {
    return onSnapshot(collection(db, 'designations'), snap => {
      setDesignations(snap.docs
        .map(d => ({ id: d.id, ...d.data() } as Designation))
        .sort((a, b) => a.name.localeCompare(b.name)))
    })
  }, [])

  /**
   * People who cannot sign in and have asked for help.
   *
   * The queue empties itself: a request is closed by the reset actually
   * happening, inside the same function that sets the password, so a row here
   * can never disagree with whether the work was done. Nobody ticks anything
   * off.
   */
  useEffect(() => {
    return onSnapshot(
      query(collection(db, 'password_requests'), where('status', '==', 'open')),
      snap => setRequests(snap.docs
        .map(d => ({ id: d.id, ...d.data() } as PasswordRequest))
        .sort((a, b) => a.requestedAt - b.requestedAt)),
      err => console.error('[UserManagement] password requests listener failed', err),
    )
  }, [])

  /**
   * Whose cards this viewer gets. A manager sees their own reportees and staff
   * nobody has been assigned to yet, and themselves; not other managers, the
   * admins, or anyone who reports to someone else. See canSee in data/team.ts.
   */
  const onMyTeam = (u: AppUser) => viewerIsAdmin
    || (canSee(appUser, u) && !isAdminRole(u))
  const pending     = users.filter(u => u.status === 'pending')
  const active      = users.filter(u => (u.status === 'approved' || u.status === 'rejected') && onMyTeam(u))
  /** People who need a reporting manager and have none. Admins report to nobody. */
  const needsManager = (u: AppUser) =>
    u.status === 'approved' && !u.managerId && managerRolesFor(u.role).length > 0
  const unassignedCount = active.filter(needsManager).length
  const activeShown = onlyUnassigned ? active.filter(needsManager) : active
  /** Approved people who may be somebody's manager. */
  const managers = users.filter(u => u.status === 'approved'
    && (u.role === 'sales_manager' || u.role === 'admin' || u.role === 'super_admin'))
  const reporteesOf = (uid: string) =>
    users.filter(u => u.managerId === uid && u.status !== 'deactivated')
  /** Accounts still on a retired role (online sales, marketing). */
  const onOldRoles = users.filter(u => LEGACY_ROLES.includes(u.role) && u.status !== 'rejected')

  /** Move everyone on a retired role to Staff · Office, which is where they already land. */
  const moveOldRoles = async () => {
    if (onOldRoles.length === 0) return
    if (!await showConfirm(
      `Move ${onOldRoles.length} ${onOldRoles.length === 1 ? 'person' : 'people'} to Staff · Office?`,
      `${onOldRoles.map(u => u.name).join(', ')}. They already see the work screen; this puts them on the current role so they can be managed like everyone else. Their past records are untouched.`,
      'Move them',
    )) return
    try {
      const batch = writeBatch(db)
      onOldRoles.forEach(u => batch.update(doc(db, 'users', u.uid), { role: 'staff' }))
      await batch.commit()
    } catch (e: any) {
      await showAlert('Could not move them', e?.message || 'Try again, or change each one on their card.')
    }
  }
  const deactivated = users.filter(u => u.status === 'deactivated' && onMyTeam(u))
  /** Lock-outs this viewer can do something about: the same people as their cards. */
  const shownRequests = requests.filter(r => viewerIsAdmin
    || onMyTeam({ uid: r.uid, role: r.role as UserRole, managerId: r.managerId } as AppUser))

  // Every write goes through here. Without it a rejected write fails silently
  // and the card just sits there, which is indistinguishable from "nothing
  // happened" — the failure has to be visible.
  const run = async (
    uid: string,
    what: string,
    payload: Record<string, unknown>,
    note?: string,
  ) => {
    setUpdating(uid)
    try {
      const batch = writeBatch(db)
      batch.update(doc(db, 'users', uid), payload)
      // Becoming an admin, or stopping, changes who may see their salary. In the
      // same write, so it is never left in view of the other admins.
      if (viewerIsAdmin && typeof payload.role === 'string') {
        const salary = await getDoc(doc(db, 'salaries', uid)).catch(() => null)
        const adminOnly = ['admin', 'super_admin'].includes(payload.role)
        if (salary?.exists() && salary.data().adminOnly !== adminOnly) batch.update(salary.ref, { adminOnly })
      }
      await batch.commit()
    } catch (e: any) {
      const denied = e?.code === 'permission-denied'
      // Report what was actually attempted — guessing at the cause from a bare
      // "permission denied" wastes more time than printing the facts.
      const detail = denied
        ? [
            'Firestore rejected the write.',
            `You are signed in as ${ROLE_LABELS_PLAIN[appUser!.role]}, status ${appUser!.status}.`,
            `Fields sent: ${Object.keys(payload).join(', ')}.`,
            note,
            'If the deployed rules are older than this build, deploy them again with npm run rules:deploy:dev',
          ].filter(Boolean).join('\n\n')
        : e?.message || 'Something went wrong. Please try again.'

      console.error(`[UserManagement] ${what} failed`, { code: e?.code, payload, error: e })
      await showAlert(`Could not ${what}`, detail)
    } finally {
      setUpdating(null)
    }
  }

  const approveUser = async (uid: string, role: UserRole, managerId?: string, designationId?: string) => {
    if (!assignableRoles.includes(role)) {
      await showAlert('That role is not yours to assign', `You cannot approve someone as ${ROLE_LABELS_PLAIN[role]}.`)
      return
    }
    // A manager who approves somebody becomes their manager. An admin picks.
    const mgrId = viewerIsAdmin ? managerId : appUser!.uid
    const mgr = mgrId ? users.find(u => u.uid === mgrId) : undefined
    const des = designationId ? designations.find(d => d.id === designationId) : undefined
    await run(uid, 'approve this account', {
      status: 'approved',
      role,
      approvedAt: Date.now(),
      approvedBy: appUser!.uid,
      approvedByName: appUser!.name,
      ...(mgr ? { managerId: mgr.uid, managerName: mgr.name } : {}),
      ...(des ? { designationId: des.id, designation: des.name } : {}),
      // A new sales manager starts with full visibility and no money actions.
      ...(role === 'sales_manager' ? { permissions: DEFAULT_SALES_MANAGER_PERMISSIONS } : {}),
    }, role === 'sales_manager'
      ? 'Approving as Manager also writes a permissions map. Rules deployed before the sales manager feature reject that field.'
      : undefined)
  }

  const rejectUser = async (uid: string) =>
    run(uid, 'turn down this request', { status: 'rejected' })

  // Deactivate instead of delete — keeps the Firebase Auth account intact
  const deactivateUser = async (uid: string, name: string) => {
    const team = reporteesOf(uid)
    const teamNote = team.length > 0
      ? `\n\n${team.length} ${team.length === 1 ? 'person reports' : 'people report'} to ${name}. `
        + 'They will have no manager until you pick a new one, and until then any manager can sign off for them.'
      : ''
    if (!await showDanger('Deactivate this account?', `${name} will not be able to log in. You can bring them back at any time.${teamNote}`, 'Deactivate')) return
    await run(uid, 'deactivate this account', { status: 'deactivated' })
    await releaseReportees(uid)
  }

  /**
   * Somebody stopped being a manager: the people under them become
   * unassigned rather than reporting to an account with no authority.
   */
  const releaseReportees = async (uid: string) => {
    const team = reporteesOf(uid)
    if (team.length === 0) return
    try {
      const batch = writeBatch(db)
      team.forEach(u => batch.update(doc(db, 'users', u.uid),
        { managerId: deleteField(), managerName: deleteField() }))
      await batch.commit()
      for (const u of team) await refreshTaskViewers({ uid: u.uid, managerId: undefined })
    } catch (e: any) {
      await showAlert('Could not move their team', e?.message || 'Pick a new manager for each of them by hand.')
    }
  }

  /** Set (or clear, with '') who somebody reports to. */
  const setManager = async (uid: string, managerId: string) => {
    const target = users.find(u => u.uid === uid)
    if (!target || (target.managerId ?? '') === managerId) return
    const mgr = users.find(u => u.uid === managerId)
    await run(uid, 'change who they report to', mgr
      ? { managerId: mgr.uid, managerName: mgr.name }
      : { managerId: deleteField(), managerName: deleteField() })
    // Their tasks follow the new line: the new manager sees them, the old one stops.
    try { await refreshTaskViewers({ uid, managerId: mgr?.uid }) } catch (e) {
      console.error('[UserManagement] could not update task viewers', e)
    }
    if (mgr && mgr.uid !== appUser!.uid) {
      try {
        await addDoc(collection(db, 'alerts'), {
          type: 'team_changed',
          message: `${target.name} now reports to you`,
          relatedId: target.uid, toUid: mgr.uid, read: false, createdAt: Date.now(),
        })
      } catch { /* the line is set; a missed alert is not worth an error */ }
    }
  }

  /** Set (or clear, with '') somebody's job title. */
  const setDesignation = async (uid: string, designationId: string) => {
    const des = designations.find(d => d.id === designationId)
    await run(uid, 'change their job title', des
      ? { designationId: des.id, designation: des.name }
      : { designationId: deleteField(), designation: deleteField() })
  }

  /** The day somebody joined: their leave is credited from that month. */
  const setJoinedOn = async (uid: string, joinedOn: string) =>
    run(uid, 'change the day they joined', { joinedOn })

  const reactivateUser = async (uid: string, role: UserRole) =>
    run(uid, 'bring this account back', {
      status: 'approved',
      role,
      ...(role === 'sales_manager' ? { permissions: DEFAULT_SALES_MANAGER_PERMISSIONS } : {}),
    })

  /**
   * Change what somebody is, once you have said you meant to.
   *
   * A role is a row of chips, and a row of chips is one mis-tap away from
   * turning a rep into an admin or stripping a manager of everything they use.
   * Nothing else on this screen changes what a person can reach with a single
   * click and no question asked.
   */
  const changeRole = async (uid: string, role: UserRole, current?: PermissionMap) => {
    const target = users.find(u => u.uid === uid)
    if (!target || target.role === role) return // the chip they are already on

    const losingAuthority = target.role === 'admin' || target.role === 'sales_manager'
    const wasManager = target.role === 'sales_manager'
    const gainingAdmin = role === 'admin' || role === 'super_admin'

    const switchingDashboard = levelOf(target.role) === 'staff' && levelOf(role) === 'staff'
    // Field staff have no tasks, so anything still open has to go to someone.
    const toField = isFieldStaff({ role }) && !isFieldStaff(target)
    let openTasks: Task[] = []
    if (toField) {
      try {
        const snap = await getDocs(query(collection(db, 'tasks'), where('assigneeUid', '==', uid)))
        openTasks = snap.docs.map(d => ({ id: d.id, ...d.data() } as Task)).filter(x => !isFinished(x))
      } catch { /* a manager cannot list them; they cannot change roles either */ }
    }
    const taskHeir = (target.managerId && users.find(u => u.uid === target.managerId)) || appUser!
    const detail = [
      `They are ${ROLE_LABELS_PLAIN[target.role]} now.`,
      switchingDashboard
        ? (role === 'staff'
            ? 'Their home screen changes from the field app to the work screen (monthly plan, tasks, leave).'
            : 'Their home screen changes to the field app (punch in, beats, visits, orders).')
        : '',
      gainingAdmin
        ? 'An admin can approve accounts, change roles and reset passwords.'
        : losingAuthority
          ? 'They lose the screens and approvals that came with their current role.'
          : 'They will see a different set of screens next time the app loads.',
      role === 'sales_manager' && (!current || !wasManager)
        ? 'They start on the default manager permissions, which you can tune afterwards.'
        : '',
      !wasManager && role !== 'sales_manager' && (current?.view_leave === true || current?.view_pay === true)
        ? 'They will no longer be able to open the attendance register or the salaries; switch them on again if they still need them.'
        : '',
      openTasks.length > 0
        ? `They have ${openTasks.length} open task${openTasks.length === 1 ? '' : 's'}; Field staff have no tasks, so ${openTasks.length === 1 ? 'it goes' : 'they go'} to ${taskHeir.uid === appUser!.uid ? 'you' : taskHeir.name}.`
        : '',
      !(role === 'sales_manager' || role === 'admin' || role === 'super_admin') && reporteesOf(uid).length > 0
        ? `${reporteesOf(uid).length} ${reporteesOf(uid).length === 1 ? 'person reports' : 'people report'} to them; they will have no manager until you pick a new one.`
        : '',
    ].filter(Boolean).join(' ')

    const ask = (losingAuthority || gainingAdmin) ? showDanger : showConfirm
    const ok = await ask(
      switchingDashboard
        ? `Move ${target.name} to the ${role === 'staff' ? 'Office' : 'Field'} dashboard?`
        : `Make ${target.name} ${ROLE_LABELS_PLAIN[role]}?`,
      detail,
      switchingDashboard ? 'Move' : 'Change role',
    )
    if (!ok) return

    // Hand over their open tasks before the move, while they can still hold them.
    for (const task of openTasks) {
      try { await reassignTask(appUser!, task, taskHeir) } catch (e: any) {
        await showAlert('Could not hand over a task', `"${task.title}": ${e?.message || 'try again'}. The role was not changed.`)
        return
      }
    }

    // Their reporting line has to stay valid for the new role: admins report
    // to nobody, and a sales manager only to an admin.
    const currentMgr = target.managerId ? users.find(u => u.uid === target.managerId) : undefined
    const lineStillValid = !!currentMgr && managerRolesFor(role).includes(currentMgr.role)
    await run(uid, 'change this role', {
      role,
      // Seed defaults the first time someone becomes a manager; keep any
      // existing tuning if they already had a permission map.
      ...(role === 'sales_manager' && (!current || !wasManager) ? { permissions: DEFAULT_SALES_MANAGER_PERMISSIONS } : {}),
      // A switch belongs to the role it was given under. Left behind, a
      // manager's "Leave Tracker" would open the attendance register for them
      // as office staff without anybody having decided that.
      ...(role !== 'sales_manager' && current ? { permissions: deleteField() } : {}),
      ...(target.managerId && !lineStillValid ? { managerId: deleteField(), managerName: deleteField() } : {}),
    })
    // Someone who is no longer a manager of any kind keeps no team.
    const stillManages = role === 'sales_manager' || role === 'admin' || role === 'super_admin'
    if (!stillManages) await releaseReportees(uid)
  }

  const setPermission = async (uid: string, current: PermissionMap, key: Permission, value: boolean) =>
    run(uid, 'change that permission', { permissions: { ...current, [key]: value } })

  /**
   * Grant the defaults this account never received.
   *
   * A manager's permission map is a snapshot of the defaults as they stood on
   * the day they were approved, and nothing tops it up afterwards. So every
   * permission added to the app after that date is silently absent — the
   * feature is on by default for new managers and invisible to the ones who
   * have been here longest, with nothing on screen saying why.
   *
   * Deliberately a button rather than a write on render. Permissions are not
   * something a screen should hand out because somebody opened it.
   */
  const applyNewDefaults = async (uid: string, current: PermissionMap, keys: Permission[]) =>
    run(uid, 'apply the new defaults', {
      permissions: {
        ...current,
        ...Object.fromEntries(keys.map(k => [k, true])),
      },
    })

  /**
   * Reset somebody's password and show what to read them.
   *
   * The password comes back once and is never stored anywhere this screen can
   * fetch again — reopening the Team list will not show it a second time. So
   * the alert has to be treated as the only copy, which is also the reason it
   * says so out loud rather than trusting whoever is reading to realise.
   */
  const resetPassword = async (uid: string, name: string) => {
    const ok = await showDanger(
      `Reset ${name}'s password?`,
      'Their current password stops working immediately. You will be shown a temporary '
      + 'one to read to them, and they will be asked to choose their own the next time '
      + 'they sign in.',
      'Reset it',
    )
    if (!ok) return

    setUpdating(uid)
    try {
      const call = httpsCallable<{ uid: string }, { password: string; name: string }>(
        functions, 'adminResetPassword',
      )
      const { data } = await call({ uid })
      await showAlert(
        `Read this to ${data.name || name}:  ${data.password}`,
        'This is the only time it is shown. If you lose it before they sign in, reset '
        + 'again for a new one.',
      )
    } catch (e: any) {
      await showAlert(
        'Could not reset that password',
        e?.message || 'Something went wrong. Try again.',
      )
    } finally {
      setUpdating(null)
    }
  }

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      {/* Waiting on somebody here. Above the tabs because it is the only thing
          on this screen where a person is currently unable to work. */}
      {shownRequests.length > 0 && (
        <div style={{ padding: '16px 20px 0' }}>
          <div style={{ background: t.card, borderRadius: 18, boxShadow: t.shadow, border: `1px solid ${t.cardBorder}`, padding: '13px 15px' }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: t.warn }}>
              {shownRequests.length === 1
                ? 'Somebody cannot sign in'
                : `${shownRequests.length} people cannot sign in`}
            </div>
            {shownRequests.map(r => (
              <div key={r.id} style={{ fontSize: 13, color: t.text3, marginTop: 4, lineHeight: 1.5 }}>
                {r.name || 'Somebody'} · {ROLE_LABELS_PLAIN[r.role as keyof typeof ROLE_LABELS_PLAIN] ?? r.role}
                {' · asked '}
                {new Date(r.requestedAt).toLocaleString('en-IN',
                  { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </div>
            ))}
            <div style={{ fontSize: 12, color: t.text3, marginTop: 8, lineHeight: 1.6 }}>
              Find them below and reset their password. This clears itself once you do,
              for everybody who can see it.
            </div>
          </div>
        </div>
      )}

      {viewerIsAdmin && onOldRoles.length > 0 && (
        <div style={{ padding: '16px 20px 0' }} data-testid="old-roles">
          <div style={{ background: t.card, borderRadius: 18, boxShadow: t.shadow, border: `1px solid ${t.cardBorder}`, padding: '13px 15px' }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: t.text }}>
              {onOldRoles.length} {onOldRoles.length === 1 ? 'person is' : 'people are'} on an old role
            </div>
            <div style={{ fontSize: 13, color: t.text3, marginTop: 4, lineHeight: 1.5 }}>
              Online sales and marketing are now Staff · Office. {onOldRoles.map(u => u.name).join(', ')}.
            </div>
            <div style={{ marginTop: 10 }}>
              <GhostButton onClick={moveOldRoles}>Move them to Office</GhostButton>
            </div>
          </div>
        </div>
      )}

      <PageHeader
        eyebrow={viewerIsAdmin ? 'Admin' : 'Manager'}
        title="People"
        subtitle={viewerIsAdmin
          ? 'Accounts are deactivated rather than deleted, so the same email can be brought back later.'
          : 'You can approve or reject new signups as Field or Office staff. Role changes and deactivation stay with an admin.'}
        onBack={onBack}
        divider={false}
      />

      <TabBar
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'pending', label: `Pending (${pending.length})` },
          { id: 'active', label: `Active (${active.length})` },
          { id: 'deactivated', label: `Deactivated (${deactivated.length})` },
        ]}
      />

      {/* Rows carry their own top hairline, so the list has no gap — the
          rules run continuously the way they do on the dashboard. */}
      <div style={{ padding: '24px 20px 48px' }}>

        {tab === 'pending' && (
          pending.length === 0 ? (
            <EmptyState title="Nobody is waiting"
              body="New signups appear here for you to approve or turn down." />
          ) : (
            <ScrollList count={pending.length} label="signups" height={720}>
            <div className="oc-list-flush" style={{ borderBottom: `0.5px solid ${t.border}` }}>
              {pending.map(u => (
                <PendingCard key={u.uid} user={u} updating={updating} roles={assignableRoles}
                  viewerIsAdmin={viewerIsAdmin} managers={managers} designations={designations}
                  onApprove={approveUser} onReject={rejectUser} />
              ))}
            </div>
            </ScrollList>
          )
        )}

        {tab === 'active' && (
          active.length === 0 ? (
            <EmptyState title="No active accounts yet"
              body="Once you approve a signup, the account shows up here." />
          ) : (<>
            {viewerIsAdmin && (unassignedCount > 0 || onlyUnassigned) && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 16 }}>
                <button className="oc-action" onClick={() => setOnlyUnassigned(false)} style={chipStyle(!onlyUnassigned)}>
                  Everyone
                </button>
                <button className="oc-action" onClick={() => setOnlyUnassigned(true)} style={chipStyle(onlyUnassigned)}>
                  No manager ({unassignedCount})
                </button>
              </div>
            )}
            <ScrollList count={activeShown.length} label="accounts" height={720}>
            <div className="oc-list-flush" style={{ borderBottom: `0.5px solid ${t.border}` }}>
              {activeShown.map(u => (
                <UserCard key={u.uid} user={u} updating={updating}
                  currentUser={appUser!}
                  viewerIsAdmin={viewerIsAdmin}
                  roles={assignableRoles}
                  managers={managers}
                  designations={designations}
                  reporteeCount={reporteesOf(u.uid).length}
                  onManagerChange={setManager}
                  onDesignationChange={setDesignation}
                  onJoinedOnChange={setJoinedOn}
                  onDeactivate={deactivateUser}
                  onResetPassword={resetPassword}
                  onRoleChange={changeRole}
                  onPermissionChange={setPermission}
                  onApplyNewDefaults={applyNewDefaults} />
              ))}
            </div>
            </ScrollList>
          </>)
        )}

        {tab === 'deactivated' && (
          deactivated.length === 0 ? (
            <EmptyState title="Nobody has been deactivated"
              body="Accounts you switch off are kept here so you can bring them back." />
          ) : (
            <ScrollList count={deactivated.length} label="accounts" height={720}>
            <div className="oc-list-flush" style={{ borderBottom: `0.5px solid ${t.border}` }}>
              {deactivated.map(u => (
                <DeactivatedCard key={u.uid} user={u} updating={updating}
                  roles={assignableRoles}
                  // Bringing an admin back is the same authority as switching
                  // one off, so it sits with the same person.
                  canReactivate={viewerIsAdmin
                    && (u.role !== 'admin' || appUser?.role === 'super_admin')}
                  onReactivate={reactivateUser} />
              ))}
            </div>
            </ScrollList>
          )
        )}
      </div>
      {modal}
    </div>
  )
}

// ── shared bits ──────────────────────────────────────────────────────────────
function useChip() {
  const { t } = useTheme()
  return (active: boolean) => ({
    background: 'none',
    border: `0.5px solid ${active ? t.text2 : t.border}`,
    borderRadius: 99,
    padding: '6px 13px',
    fontSize: 12,
    fontWeight: 400 as const,
    color: active ? t.text : t.text3,
    cursor: 'pointer',
    whiteSpace: 'nowrap' as const,
  })
}

function CardShell({ children, testId }: { children: React.ReactNode; testId?: string }) {
  const { t } = useTheme()
  return (
    <div data-testid={testId} style={{ borderTop: `0.5px solid ${t.border}`, padding: '18px 0' }}>{children}</div>
  )
}

function Identity({ user, note }: { user: AppUser; note?: string }) {
  const { t } = useTheme()
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>{user.name}</div>
      <div style={{ fontSize: 13, color: t.text3, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {user.email}
      </div>
      {note && <div style={{ fontSize: 13, color: t.text3, marginTop: 2 }}>{note}</div>}
    </div>
  )
}

// ── PENDING ──────────────────────────────────────────────────────────────────
function PendingCard({ user, updating, roles, viewerIsAdmin, managers, designations, onApprove, onReject }: {
  user: AppUser; updating: string | null; roles: UserRole[]
  viewerIsAdmin: boolean; managers: AppUser[]; designations: Designation[]
  onApprove: (uid: string, role: UserRole, managerId?: string, designationId?: string) => void
  onReject: (uid: string) => void
}) {
  const { t } = useTheme()
  const chip = useChip()
  const [role, setRole] = useState<UserRole>(roles.includes('offline_sales') ? 'offline_sales' : roles[0])
  const [managerId, setManagerId] = useState('')
  const [designationId, setDesignationId] = useState('')
  const isUpdating = updating === user.uid
  const managerChoices = managers.filter(m => managerRolesFor(role).includes(m.role))
  // A manager picked for one role may not be allowed for the next.
  const pickedManager = managerChoices.some(m => m.uid === managerId) ? managerId : ''

  return (
    <CardShell testId={`pending-${user.uid}`}>
      <Identity user={user} note="Waiting for approval" />

      <div style={{ marginTop: 14 }}>
        <RolePicker label="Give them the role of" value={role} roles={roles} onPick={setRole} />
        {role === 'sales_manager' && (
          <div style={{ marginTop: 10, fontSize: 13, color: t.text3, lineHeight: 1.5 }}>
            Starts with full visibility and no money actions. Fine-tune their access
            on their card in the Active tab.
          </div>
        )}
      </div>

      {viewerIsAdmin ? (
        <ReportingFields role={role}
          managerId={pickedManager} managers={managerChoices} onManager={setManagerId}
          designationId={designationId} designations={designations} onDesignation={setDesignationId} />
      ) : (
        <div style={{ marginTop: 10, fontSize: 13, color: t.text3, lineHeight: 1.5 }}>
          They will report to you.
        </div>
      )}

      <div className="oc-wrap" style={{ gap: 8, marginTop: 16 }}>
        <GhostButton onClick={() => onApprove(user.uid, role, pickedManager || undefined, designationId || undefined)} disabled={isUpdating}>
          Approve
        </GhostButton>
        <GhostButton onClick={() => onReject(user.uid)} disabled={isUpdating}>
          Turn down
        </GhostButton>
      </div>
    </CardShell>
  )
}

// ── PERMISSION EDITOR ────────────────────────────────────────────────────────
function PermissionEditor({ user, onChange, onApplyNewDefaults }: {
  user: AppUser
  onChange: (uid: string, current: PermissionMap, key: Permission, value: boolean) => void
  onApplyNewDefaults: (uid: string, current: PermissionMap, keys: Permission[]) => void
}) {
  const { t } = useTheme()
  const [open, setOpen] = useState(false)
  const perms = user.permissions ?? {}
  const all = PERMISSION_GROUPS.flatMap(g => g.items)
  const granted = all.filter(i => perms[i.key] === true).length

  /**
   * Defaults that are on for a new manager and simply absent here.
   *
   * Absent, not off. Somebody who unticked a permission has an explicit
   * `false` and is left alone — the only thing this catches is a key that did
   * not exist yet when the account was set up. Defaults that are off are
   * ignored, because granting them would change nothing and listing them would
   * be noise.
   */
  const missingDefaults = all
    .map(i => i.key)
    .filter(k => DEFAULT_SALES_MANAGER_PERMISSIONS[k] === true && !(k in perms))
  const missingLabels = all
    .filter(i => missingDefaults.includes(i.key))
    .map(i => i.label)

  return (
    <div style={{ marginTop: 14 }}>
      <button className="oc-action" onClick={() => setOpen(o => !o)}
        style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.text2, cursor: 'pointer' }}>
        {open ? 'Hide' : 'Show'} permissions ({granted} of {all.length})
      </button>

      {missingDefaults.length > 0 && (
        <div style={{
          marginTop: 10, background: t.bg3, borderRadius: 14, padding: '11px 13px',
          fontSize: 13, color: t.text2, lineHeight: 1.55,
        }}>
          <strong style={{ color: t.text, fontWeight: 500 }}>
            {missingDefaults.length} permission{missingDefaults.length > 1 ? 's were' : ' was'} added
            since this account was set up
          </strong>
          {' — '}{missingLabels.join(', ')}. New managers get {missingDefaults.length > 1 ? 'them' : 'it'} by
          default; this account predates {missingDefaults.length > 1 ? 'them' : 'it'}.
          <div style={{ marginTop: 9 }}>
            <button className="oc-action" onClick={() => onApplyNewDefaults(user.uid, perms, missingDefaults)}
              style={{
                background: 'none', border: `0.5px solid ${t.border2}`, borderRadius: 12,
                padding: '8px 13px', fontSize: 13, color: t.text, cursor: 'pointer', minHeight: 44,
              }}>
              Grant {missingDefaults.length > 1 ? 'them' : 'it'}
            </button>
          </div>
        </div>
      )}

      {open && (
        <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 18 }}>
          {PERMISSION_GROUPS.map(group => (
            <div key={group.title}>
              <div style={{ marginBottom: 8 }}><Eyebrow>{group.title}</Eyebrow></div>
              <div>
                {group.items.map(item => {
                  const on = perms[item.key] === true
                  return (
                    <button key={item.key} className="oc-row"
                      onClick={() => onChange(user.uid, perms, item.key, !on)}
                      aria-pressed={on}
                      style={{
                        display: 'flex', alignItems: 'flex-start', gap: 12, width: '100%',
                        textAlign: 'left', background: 'none', border: 'none',
                        borderTop: `0.5px solid ${t.border}`, padding: '11px 6px', cursor: 'pointer',
                      }}>
                      <span style={{
                        width: 30, height: 18, borderRadius: 99, flexShrink: 0, marginTop: 1,
                        position: 'relative',
                        background: on ? t.text2 : 'transparent',
                        border: `0.5px solid ${on ? t.text2 : t.border2}`,
                      }}>
                        <span style={{
                          position: 'absolute', top: 2, left: on ? 13 : 2,
                          width: 12, height: 12, borderRadius: '50%',
                          background: on ? t.bg : t.text3,
                        }} />
                      </span>
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: 'block', fontSize: 14, fontWeight: 400, color: on ? t.text : t.text3 }}>
                          {item.label}
                        </span>
                        {item.hint && (
                          <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                            {item.hint}
                          </span>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── OFFICE STAFF SWITCHES ────────────────────────────────────────────────────
/**
 * One thing an office Staff account can be let into, read-only: the
 * attendance register, or the salaries.
 *
 * Both are for the accountant, who prepares the month's salaries. They are per
 * person rather than tied to the job title, so a title can be renamed or
 * shared without handing either to anybody by accident.
 */
function StaffSwitch({ testId, title, hint, on, disabled, onToggle }: {
  testId: string; title: string; hint: string
  on: boolean; disabled?: boolean; onToggle: (on: boolean) => void
}) {
  const { t } = useTheme()
  return (
    <button className="oc-row" data-testid={testId} aria-pressed={on} disabled={disabled}
      onClick={() => onToggle(!on)}
      style={{
        display: 'flex', alignItems: 'flex-start', gap: 12, width: '100%', marginTop: 14,
        textAlign: 'left', background: 'none', border: 'none',
        borderTop: `0.5px solid ${t.border}`, padding: '11px 6px', cursor: disabled ? 'default' : 'pointer',
      }}>
      <span style={{
        width: 30, height: 18, borderRadius: 99, flexShrink: 0, marginTop: 1, position: 'relative',
        background: on ? t.text2 : 'transparent', border: `0.5px solid ${on ? t.text2 : t.border2}`,
      }}>
        <span style={{
          position: 'absolute', top: 2, left: on ? 13 : 2, width: 12, height: 12, borderRadius: '50%',
          background: on ? t.bg : t.text3,
        }} />
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 14, fontWeight: 400, color: on ? t.text : t.text3 }}>
          {title}
        </span>
        <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
          {hint}
        </span>
      </span>
    </button>
  )
}

// ── ACTIVE ───────────────────────────────────────────────────────────────────
function UserCard({ user, updating, currentUser, viewerIsAdmin, roles, managers, designations, reporteeCount, onManagerChange, onDesignationChange, onJoinedOnChange, onDeactivate, onResetPassword, onRoleChange, onPermissionChange, onApplyNewDefaults }: {
  user: AppUser; updating: string | null; currentUser: AppUser
  viewerIsAdmin: boolean; roles: UserRole[]
  managers: AppUser[]; designations: Designation[]; reporteeCount: number
  onManagerChange: (uid: string, managerId: string) => void
  onDesignationChange: (uid: string, designationId: string) => void
  onJoinedOnChange: (uid: string, joinedOn: string) => void
  onDeactivate: (uid: string, name: string) => void
  onResetPassword: (uid: string, name: string) => void
  onRoleChange: (uid: string, role: UserRole, current?: PermissionMap) => void
  onPermissionChange: (uid: string, current: PermissionMap, key: Permission, value: boolean) => void
  onApplyNewDefaults: (uid: string, current: PermissionMap, keys: Permission[]) => void
}) {
  const { t } = useTheme()
  const chip = useChip()
  const isSuper = user.role === 'super_admin'
  const isUpdating = updating === user.uid
  const viewerIsSuper = currentUser.role === 'super_admin'

  // An admin's account is a super admin's business, not another admin's. One
  // admin able to switch off their peers can remove everyone in a position to
  // undo it, so that reach stops a level above the people it applies to.
  const targetIsAdmin = user.role === 'admin'
  const canTouchTarget = !isSuper && (!targetIsAdmin || viewerIsSuper)

  const canDeactivate = viewerIsAdmin && canTouchTarget && currentUser.uid !== user.uid
  const canEditRole = viewerIsAdmin && canTouchTarget && user.status === 'approved'

  // Mirrors MAY_RESET in functions/index.js, which is the copy that decides.
  // This one only decides whether to draw a button; a browser saying it is an
  // admin proves nothing, so the function checks again against the database.
  const canReset =
    canTouchTarget
    && currentUser.uid !== user.uid
    && user.status === 'approved'
    && (viewerIsAdmin
        || (currentUser.role === 'sales_manager'
            && (user.managerId
                ? user.managerId === currentUser.uid
                  && !['sales_manager', 'admin', 'super_admin'].includes(user.role)
                : (isFieldStaff(user) || isOfficeStaff(user)))))

  // Admins report to nobody; everyone else has a line (a sales manager's is
  // fixed: the admins) and may carry a job title.
  const canEditLine = viewerIsAdmin && canTouchTarget && user.status === 'approved'
    && !isAdminRole(user)
  const lineNote = [
    user.designation,
    reportsToAdmins(user.role)
      ? 'Reports to admins'
      : managerRolesFor(user.role).length > 0
        ? (user.managerName ? `Reports to ${user.managerName}` : 'No manager yet')
        : '',
    reporteeCount > 0 ? `${reporteeCount} report${reporteeCount === 1 ? 's' : ''} to them` : '',
  ].filter(Boolean).join(' · ')

  return (
    <CardShell testId={`user-${user.uid}`}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 }}>
        <Identity user={user}
          note={`${ROLE_LABELS_PLAIN[user.role]}${user.status === 'rejected' ? ' · turned down' : ''}`} />
        <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
          {canReset && (
            <GhostButton onClick={() => onResetPassword(user.uid, user.name)} disabled={isUpdating}>
              Reset password
            </GhostButton>
          )}
          {canDeactivate && (
            <GhostButton onClick={() => onDeactivate(user.uid, user.name)} disabled={isUpdating}>
              Deactivate
            </GhostButton>
          )}
        </div>
      </div>
      {lineNote && (
        <div style={{ fontSize: 13, color: t.text3, marginTop: 6 }}>{lineNote}</div>
      )}
      {user.mustChangePassword && (
        <div style={{ fontSize: 13, color: t.text3, marginTop: 10 }}>
          Password was reset{user.passwordResetByName ? ` by ${user.passwordResetByName}` : ''}.
          Waiting for them to choose their own.
        </div>
      )}

      {canEditRole && (
        <div style={{ marginTop: 14 }}>
          <RolePicker label="Role" value={user.role} roles={roles} disabled={isUpdating}
            onPick={r => onRoleChange(user.uid, r, user.permissions)} />
        </div>
      )}

      {canEditLine && (
        <ReportingFields role={user.role}
          managerId={user.managerId ?? ''}
          managers={managers.filter(m => m.uid !== user.uid && managerRolesFor(user.role).includes(m.role))}
          onManager={id => onManagerChange(user.uid, id)}
          designationId={user.designationId ?? ''} designations={designations}
          onDesignation={id => onDesignationChange(user.uid, id)} />
      )}
      {canEditLine && <JoinedOn value={user.joinedOn ?? ''} onSave={d => onJoinedOnChange(user.uid, d)} />}

      {isSuper && (
        <div style={{ fontSize: 13, color: t.text3, marginTop: 10 }}>
          The super admin account cannot be changed from here.
        </div>
      )}

      {targetIsAdmin && !viewerIsSuper && (
        <div style={{ fontSize: 13, color: t.text3, marginTop: 10 }}>
          Only a super admin can change another admin's account.
        </div>
      )}

      {/* Only admins tune a manager's access — a manager cannot edit their own */}
      {viewerIsAdmin && user.role === 'sales_manager' && user.status === 'approved' && (
        <PermissionEditor user={user} onChange={onPermissionChange}
          onApplyNewDefaults={onApplyNewDefaults} />
      )}

      {/* The one switch an office Staff account can hold: the register, to read. */}
      {viewerIsAdmin && isOfficeStaff(user) && user.status === 'approved' && (
        <>
          <StaffSwitch testId="register-switch" title="View attendance register"
            hint="Everyone's present days, leave and absences, to read and download. For preparing salaries. Cannot approve or change anything."
            on={user.permissions?.view_leave === true} disabled={isUpdating}
            onToggle={on => onPermissionChange(user.uid, user.permissions ?? {}, 'view_leave', on)} />
          <StaffSwitch testId="pay-switch" title="View salaries"
            hint="What staff and managers are paid, their Loss of Pay and each month's total, to read and download. Also opens the attendance register. Cannot set a salary or lock a month, and never sees an admin's pay."
            on={user.permissions?.view_pay === true} disabled={isUpdating}
            onToggle={on => onPermissionChange(user.uid, user.permissions ?? {}, 'view_pay', on)} />
        </>
      )}
    </CardShell>
  )
}

// ── ROLE PICKER ──────────────────────────────────────────────────────────────
/**
 * Role as two choices: the level (Admin, Manager, Staff), and for Staff which
 * dashboard (Field or Office). `roles` are the stored roles this viewer may
 * assign; only the levels and dashboards they cover are offered.
 */
function RolePicker({ label, value, roles, onPick, disabled }: {
  label: string; value: UserRole; roles: UserRole[]
  onPick: (role: UserRole) => void; disabled?: boolean
}) {
  const { t } = useTheme()
  const chip = useChip()
  const level = levelOf(value)
  const LEVELS: { id: 'admin' | 'manager' | 'staff'; label: string }[] = [
    { id: 'admin', label: 'Admin' },
    { id: 'manager', label: 'Manager' },
    { id: 'staff', label: 'Staff' },
  ]
  const levels = LEVELS.filter(l => roles.some(r => levelOf(r) === l.id))
  const dashboards: { id: Dashboard; label: string; hint: string }[] = ([
    { id: 'field', label: 'Field', hint: 'Field app: punch in, beats, shop visits, orders and expenses.' },
    { id: 'office', label: 'Office', hint: 'Work screen: monthly plan, task board and leave. No field visits.' },
  ] as const).filter(d => roles.includes(roleFor('staff', d.id)))
  const dash = dashboardOf(value)

  const pickLevel = (l: 'admin' | 'manager' | 'staff') => {
    if (l === level) return
    // Staff keeps the dashboard they had; otherwise the first one on offer.
    onPick(roleFor(l, l === 'staff' ? (dash ?? dashboards[0]?.id ?? 'field') : 'field'))
  }

  return (
    <div data-testid="role-picker">
      <div style={{ marginBottom: 8 }}><Eyebrow>{label}</Eyebrow></div>
      {value === 'super_admin' ? (
        <div style={{ fontSize: 14, color: t.text2 }}>Super admin</div>
      ) : (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {levels.map(l => (
            <button key={l.id} className="oc-action" disabled={disabled}
              aria-pressed={level === l.id} onClick={() => pickLevel(l.id)} style={chip(level === l.id)}>
              {l.label}
            </button>
          ))}
        </div>
      )}
      {level === 'staff' && dashboards.length > 0 && (
        <div style={{ marginTop: 12 }} data-testid="dashboard-picker">
          <div style={{ marginBottom: 8 }}><Eyebrow>Dashboard</Eyebrow></div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {dashboards.map(d => (
              <button key={d.id} className="oc-action" disabled={disabled}
                aria-pressed={dash === d.id && value === roleFor('staff', d.id)}
                onClick={() => { if (value !== roleFor('staff', d.id)) onPick(roleFor('staff', d.id)) }}
                style={chip(dash === d.id)}>
                {d.label}
              </button>
            ))}
          </div>
          <div style={{ marginTop: 8, fontSize: 13, color: t.text3, lineHeight: 1.5 }}>
            {LEGACY_ROLES.includes(value)
              ? 'On an old role. Pick Office to move them onto the current one.'
              : dashboards.find(d => d.id === dash)?.hint}
          </div>
        </div>
      )}
    </div>
  )
}

// ── REPORTING LINE ───────────────────────────────────────────────────────────
/** "Reports to" and "Job title" pickers, shared by the pending and active cards. */
function ReportingFields({ role, managerId, managers, onManager, designationId, designations, onDesignation }: {
  role: UserRole
  managerId: string; managers: AppUser[]; onManager: (uid: string) => void
  designationId: string; designations: Designation[]; onDesignation: (id: string) => void
}) {
  const { t } = useTheme()
  if (role === 'admin' || role === 'super_admin') return null
  const desChoices = designations.filter(d => d.active || d.id === designationId)
  return (
    <div style={{ marginTop: 14, display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
      <div data-testid="reports-to">
        <div style={{ marginBottom: 8 }}><Eyebrow>Reports to</Eyebrow></div>
        {reportsToAdmins(role) ? (
          // Fixed for a sales manager: there is nobody to pick.
          <div style={{ fontSize: 14, color: t.text2, padding: '12px 0', lineHeight: 1.5 }}>
            Admins
          </div>
        ) : (
          <CustomSelect value={managerId} onChange={onManager} placeholder="No manager yet"
            options={[
              { value: '', label: 'No manager yet' },
              ...managers
                .slice().sort((a, b) => a.name.localeCompare(b.name))
                .map(m => ({ value: m.uid, label: m.name, sub: ROLE_LABELS_PLAIN[m.role] })),
            ]} />
        )}
      </div>
      <div data-testid="job-title">
        <div style={{ marginBottom: 8 }}><Eyebrow>Job title</Eyebrow></div>
        {desChoices.length === 0 ? (
          <div style={{ fontSize: 13, color: t.text3, lineHeight: 1.5 }}>
            No job titles yet. Add them under Job titles on the dashboard.
          </div>
        ) : (
          <CustomSelect value={designationId} onChange={onDesignation} placeholder="None"
            options={[
              { value: '', label: 'None' },
              ...desChoices.map(d => ({ value: d.id!, label: d.name })),
            ]} />
        )}
      </div>
    </div>
  )
}

// ── JOINING DATE ─────────────────────────────────────────────────────────────
/** Saved once a whole date is in: typing a year passes through years like 0002. */
function JoinedOn({ value, onSave }: { value: string; onSave: (date: string) => void }) {
  const { t } = useTheme()
  const [date, setDate] = useState(value)
  useEffect(() => setDate(value), [value])
  const change = (d: string) => {
    setDate(d)
    if (d >= '2000-01-01' && d < '2100-01-01' && d !== value) onSave(d)
  }
  return (
    <div data-testid="joined-on" style={{ marginTop: 14, maxWidth: 260 }}>
      <div style={{ marginBottom: 8 }}><Eyebrow>Joined on</Eyebrow></div>
      <DateInput type="date" value={date} onChange={change} ariaLabel="Joined on" />
      <div style={{ fontSize: 12.5, color: t.text3, marginTop: 6 }}>
        {value ? 'Leave is credited from this month.' : 'Not set: leave is credited from the month the account was made.'}
      </div>
    </div>
  )
}

// ── DEACTIVATED ──────────────────────────────────────────────────────────────
function DeactivatedCard({ user, updating, roles, canReactivate, onReactivate }: {
  user: AppUser; updating: string | null; roles: UserRole[]; canReactivate: boolean
  onReactivate: (uid: string, role: UserRole) => void
}) {
  const { t } = useTheme()
  const chip = useChip()
  const [role, setRole] = useState<UserRole>(
    roles.includes(user.role) ? user.role
      : (isOfficeStaff(user) && roles.includes('staff')) ? 'staff'
      : (roles.includes('offline_sales') ? 'offline_sales' : roles[0]),
  )
  const isUpdating = updating === user.uid

  return (
    <CardShell>
      <Identity user={user} note="Deactivated" />

      {canReactivate ? (
        <>
          <div style={{ marginTop: 14 }}>
            <RolePicker label="Bring back as" value={role} roles={roles} onPick={setRole} />
          </div>
          <div style={{ marginTop: 16 }}>
            <GhostButton onClick={() => onReactivate(user.uid, role)} disabled={isUpdating}>
              {isUpdating ? 'Bringing back…' : 'Bring this account back'}
            </GhostButton>
          </div>
        </>
      ) : (
        <div style={{ fontSize: 13, color: t.text3, marginTop: 10 }}>
          Only an admin can bring an account back.
        </div>
      )}
    </CardShell>
  )
}
