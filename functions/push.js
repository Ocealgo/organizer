/**
 * Delivering the alerts the app already writes.
 *
 * Every event this app thinks is worth telling somebody about already writes
 * an `alerts` document, addressed with `toUid` for one person or
 * `toRole: 'admin_group'` for management: leave approved, a week of expenses
 * cleared or sent back, cash collected, a credit limit crossed, a day closed
 * automatically, a shop's pin moved.
 *
 * That collection was a notification queue with one delivery mechanism — a
 * bell inside the app, which only works when the app is already open, which is
 * exactly when nobody needs telling. This is the other half.
 *
 * Nothing here decides what is worth sending. The decision was made where the
 * alert was written, by code that knows what happened; this only finds the
 * device and hands it over. Adding a new kind of alert needs no change here.
 */
const { onDocumentCreated } = require('firebase-functions/v2/firestore')
const { onSchedule } = require('firebase-functions/v2/scheduler')
const { getFirestore } = require('firebase-admin/firestore')
const { getMessaging } = require('firebase-admin/messaging')

const REGION = 'asia-south1'

/**
 * Roles that receive anything addressed to the admin group.
 *
 * Must stay identical to `isManagement()` in src/auth/permissions.ts, which is
 * what the in-app bell uses. They disagreed once — this required a manager to
 * also hold view_reports — and the result was a manager who could see an alert
 * on their screen but never got it on their phone, with nothing anywhere
 * explaining the difference. One definition, or the channel decides who hears.
 */
const MANAGEMENT_ROLES = ['admin', 'super_admin', 'sales_manager']
/** `toRole: 'admins'`. Must match isAdminRole() in src/auth/permissions.ts. */
const ADMIN_ROLES = ['admin', 'super_admin']

/**
 * Every live token for a set of users.
 *
 * A person is not a device: one rep may have the Android app and an installed
 * web app on the same phone, or a new handset whose old token is still on
 * file. All of them get it; the dead ones are pruned when the send fails.
 */
async function tokensFor(db, uids) {
  if (uids.length === 0) return []
  const out = []
  // `in` takes at most thirty values, and a growing team will pass that.
  for (let i = 0; i < uids.length; i += 30) {
    const snap = await db.collection('push_tokens')
      .where('uid', 'in', uids.slice(i, i + 30))
      .get()
    snap.forEach(d => out.push(d.id))
  }
  return out
}

/** Who an alert is for, resolved to uids. */
async function recipientsFor(db, alert) {
  const uids = await addressed(db, alert)
  // The manager, on the admins' copy of a request they already have by name.
  // Same test as the bell (NotificationBell.tsx).
  return alert.exceptUid ? uids.filter(u => u !== alert.exceptUid) : uids
}

async function addressed(db, alert) {
  if (alert.toUid) return [alert.toUid]

  // Untagged means management, the same way the bell reads it — a forgotten
  // tag should reach fewer people rather than everybody. `everyone` is the
  // explicit opt-out of that.
  const wantsEveryone = alert.toRole === 'everyone'
  // `admins`: the admins' copy of something sent to one person's own manager.
  const roles = alert.toRole === 'admins' ? ADMIN_ROLES : MANAGEMENT_ROLES

  const users = await db.collection('users').where('status', '==', 'approved').get()
  // About one person: a sales manager hears only about their own team.
  // Mirrors canSee in src/data/team.ts.
  let about = null
  if (alert.aboutUid) {
    const snap = await db.doc(`users/${alert.aboutUid}`).get()
    about = snap.exists ? { uid: snap.id, ...snap.data() } : { uid: alert.aboutUid }
  }
  const managerSees = (mgrUid) => {
    if (!about) return true
    if (about.uid === mgrUid) return true
    if (about.role === 'admin' || about.role === 'super_admin') return true
    if (!about.role || about.role === 'sales_manager') return false
    return !about.managerId || about.managerId === mgrUid
  }
  const uids = []
  users.forEach(d => {
    const u = d.data()
    if (wantsEveryone) { uids.push(d.id); return }
    if (!roles.includes(u.role)) return
    if (u.role === 'sales_manager' && !managerSees(d.id)) return
    uids.push(d.id)
  })
  return uids
}

/**
 * Send, and forget the devices that are gone.
 *
 * A token dies when somebody uninstalls, clears their browser, or — on iOS —
 * simply does not open the app for long enough that the system evicts its
 * storage. Left on file they are tried forever; the send result says which
 * ones failed for good, so those are deleted rather than retried tomorrow.
 */
async function sendTo(db, tokens, data) {
  if (tokens.length === 0) return { sent: 0, pruned: 0 }

  const messaging = getMessaging()
  let sent = 0
  let pruned = 0

  for (let i = 0; i < tokens.length; i += 500) {
    const batch = tokens.slice(i, i + 500)
    const res = await messaging.sendEachForMulticast({
      tokens: batch,
      // Data-only on purpose. A `notification` payload is shown by the browser
      // before the service worker runs, so a message carrying both appears
      // twice on some platforms. The worker composes it in one place.
      data,
      android: { priority: 'high' },
      webpush: {
        headers: { Urgency: 'high' },
        fcmOptions: { link: data.url || '/' },
      },
    })

    await Promise.all(res.responses.map(async (r, n) => {
      if (r.success) { sent++; return }
      const code = r.error && r.error.code
      if (code === 'messaging/registration-token-not-registered'
        || code === 'messaging/invalid-registration-token') {
        pruned++
        await db.collection('push_tokens').doc(batch[n]).delete().catch(() => {})
      }
    }))
  }
  return { sent, pruned }
}

/** One line, short enough to survive a notification shade. */
function titleFor(alert) {
  switch (alert.type) {
    case 'leave_approved': return 'Your leave'
    case 'leave_requested': return 'Leave to approve'
    case 'expense_submitted': return 'Expenses'
    case 'expense_unfiled': return 'Submit your expenses'
    case 'expense_verified': return 'Expenses to clear'
    case 'credit_settlement': return 'Cash collected'
    case 'duty_auto_closed': return 'A day was left open'
    case 'duty_not_started': return 'Start your day'
    case 'party_pin_moved': return 'A shop moved'
    case 'new_allocation': return 'New order'
    case 'new_party': return 'New outlet'
    case 'visit_share_requested': return 'A visit to share'
    case 'visit_log_submitted': return 'Visit log submitted'
    case 'team_changed': return 'Your team'
    case 'task_assigned': return 'New task'
    case 'task_status': return 'Task updated'
    case 'task_comment': return 'New comment'
    case 'task_closed': return 'Task closed'
    case 'task_reopened': return 'Task sent back'
    case 'task_mention': return 'You were mentioned'
    case 'task_due': return 'Due tomorrow'
    case 'task_deleted': return 'Task deleted'
    case 'task_unblocked': return 'Good to go'
    case 'task_request': return 'A request for you'
    case 'task_request_reply': return 'Your request was answered'
    case 'plan_submitted': return 'Plan to approve'
    case 'plan_returned': return 'Plan sent back'
    case 'plan_approved': return 'Plan approved'
    case 'month_submitted': return 'Month to close'
    case 'month_closed': return 'Month closed'
    case 'day_blocked': return 'Someone is blocked'
    default: return 'Ocealgo'
  }
}

exports.pushOnAlert = onDocumentCreated(
  { document: 'alerts/{alertId}', region: REGION },
  async (event) => {
    const alert = event.data && event.data.data()
    if (!alert || !alert.message) return

    const db = getFirestore()
    const uids = await recipientsFor(db, alert)
    if (uids.length === 0) return

    const tokens = await tokensFor(db, uids)
    const result = await sendTo(db, tokens, {
      title: titleFor(alert),
      body: String(alert.message).slice(0, 240),
      tag: `alert-${alert.type || 'general'}`,
      // Where tapping it should land. This was hardcoded to '/', which quietly
      // threw away the link every alert carried and dropped the reader on the
      // home screen — worst for the one that says "start your day or it is
      // marked absent", which then opens the screen without the button on it.
      // Relative paths only: a push is a link somebody taps without reading,
      // and this is not a place to let one point off-site.
      url: typeof alert.url === 'string' && alert.url.startsWith('/') ? alert.url : '/',
    })
    console.log(`[push] ${alert.type}: ${result.sent} sent, ${result.pruned} pruned`)
  },
)

/**
 * The end-of-day nudge, sent rather than scheduled.
 *
 * The Android build sets a local notification at punch-in and needs none of
 * this. A web app cannot — there is no API that fires at six in the evening
 * with the app closed — so the server watches instead, which also means it
 * reaches somebody whose phone was off when they punched in.
 *
 * Runs on the hour in local time. `REMINDER_HOUR` in src/device/notify.ts is
 * the same eighteen; if one moves, move both.
 */
exports.endOfDayReminder = onSchedule(
  { schedule: '0 18 * * *', timeZone: 'Asia/Kolkata', region: REGION },
  async () => {
    const db = getFirestore()
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

    const open = await db.collection('duty_sessions')
      .where('date', '==', today)
      .where('status', '==', 'active')
      .get()
    if (open.empty) { console.log('[push] nobody still on duty'); return }

    // Field days and office days get their own words: an office worker has no
    // meter to read, and their "end day" is on the work screen.
    const isOffice = d => d.data().kind === 'office'
    const field = [...new Set(open.docs.filter(d => !isOffice(d)).map(d => d.data().uid).filter(Boolean))]
    const office = [...new Set(open.docs.filter(isOffice).map(d => d.data().uid).filter(Boolean))]
    const r1 = await sendTo(db, await tokensFor(db, field), {
      title: 'End your day',
      body: 'You are still punched in. Record your closing meter reading before you finish.',
      tag: 'end-of-day',
      // Straight to the closing form, for the same reason: a notification that
      // names one job should open the screen that does it.
      url: '/?go=duty',
    })
    const r2 = await sendTo(db, await tokensFor(db, office), {
      title: 'End your day',
      body: 'You are still clocked in. End your day on the work screen when you finish.',
      tag: 'end-of-day',
      url: '/?go=today',
    })
    console.log(`[push] end of day: ${field.length} field + ${office.length} office still on, ${r1.sent + r2.sent} sent`)
  },
)

/**
 * Monday's nudge to file last week's expenses.
 *
 * Logging a claim never sends it anywhere — only Submit does — and reps took
 * the one for the other: weeks of claims sat in drafts that no manager's list
 * showed. So once a week, everybody with a finished week that still has money
 * in it and has not been submitted (or was sent back) is told, by name of
 * week and amount, through an ordinary alert: it lands in their bell and on
 * their phone through pushOnAlert, and tapping it opens their expenses.
 *
 * Monday morning because a week is filed after it ends. Same test as
 * `unfiledPastWeeks` in src/data/expenses.ts; if one changes, change both.
 */
exports.expenseFilingReminder = onSchedule(
  { schedule: '7 10 * * 1', timeZone: 'Asia/Kolkata', region: REGION },
  async () => {
    const db = getFirestore()
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    // Monday of this week; this runs on Mondays, but a manual run any day works too.
    const d = new Date(today + 'T00:00:00Z')
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
    const thisWeek = d.toISOString().slice(0, 10)

    const open = await db.collection('expense_reports')
      .where('status', 'in', ['draft', 'rejected'])
      .get()

    const byUser = new Map()
    open.forEach(doc => {
      const r = doc.data()
      if (!r.userId || !(r.weekStart < thisWeek) || !((r.totalAmount || 0) > 0)) return
      const list = byUser.get(r.userId) || []
      list.push({ id: doc.id, ...r })
      byUser.set(r.userId, list)
    })
    if (byUser.size === 0) { console.log('[expenses] every past week is submitted'); return }

    let told = 0
    for (const [uid, weeks] of byUser) {
      // Only people who can still sign in; a deactivated rep's drafts are
      // the office's business now, not a notification to nobody.
      const user = await db.doc(`users/${uid}`).get()
      if (!user.exists || user.data().status !== 'approved') continue

      const total = Math.round(weeks.reduce((n, w) => n + (w.totalAmount || 0), 0) * 100) / 100
      await db.collection('alerts').add({
        type: 'expense_unfiled',
        message: `${weeks.length} week${weeks.length > 1 ? 's' : ''} of expenses (₹${total.toLocaleString('en-IN')}) `
          + 'not submitted yet, so your manager cannot clear them. Open Expense reports → Reports, '
          + 'tap each week marked Not submitted and press Submit.',
        relatedId: weeks[0].id,
        toUid: uid,
        url: '/?go=expenses',
        read: false,
        createdAt: Date.now(),
      })
      told++
    }
    console.log(`[expenses] reminded ${told} of ${byUser.size} people with unsubmitted weeks`)
  },
)
