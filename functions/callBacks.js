/**
 * Call-back tasks, made from the calls people log.
 *
 * A call that ends "interested, call them back on <day>" becomes a task on
 * that day, so the follow-up is not left to memory. Whose task:
 *
 *   - a rep's call goes to the rep's manager. Reps hold no tasks, and the
 *     manager is the one who sees the call-back through, by calling or by
 *     sending the rep. A rep with no manager makes no task: the lead still
 *     shows its call-back day on the calls screen.
 *   - anybody else's call (a manager's, an admin's) goes to themselves.
 *
 * One open call-back per lead (or per shop). Another "interested" call moves
 * the open one to the new day rather than adding a second, so the board does
 * not fill up with the same number. Any other call that reaches them (an
 * order, a no, not a fit) or finds a wrong number closes it: the call is the
 * proof it was done. No answer and busy leave it open, still owed.
 *
 * Made here, on the server, because reps cannot create tasks under the rules,
 * and a rep's call is exactly the one that has to make a task for somebody
 * else. The task carries `callBackKey` so the next call can find it.
 */
const { onDocumentCreated } = require('firebase-functions/v2/firestore')
const { getFirestore } = require('firebase-admin/firestore')

const REGION = 'asia-south1'
const OPEN = ['todo', 'in_progress', 'in_review', 'blocked']
const FIELD_ROLES = ['offline_sales']

const RESULT_TEXT = {
  ordered: 'ordered',
  not_interested: 'said no',
  not_a_fit: 'not a fit',
  wrong_number: 'wrong number',
  interested: 'interested',
}

/** Who holds the call-back for this caller, or null for nobody. */
async function holderFor(db, caller) {
  if (!caller) return null
  if (!FIELD_ROLES.includes(caller.role)) return caller
  if (!caller.managerId) return null
  const m = await db.doc(`users/${caller.managerId}`).get()
  if (!m.exists) return null
  const manager = { uid: m.id, ...m.data() }
  return manager.status === 'approved' && !FIELD_ROLES.includes(manager.role) ? manager : null
}

/** [assignee, reporter, assignee's manager], as the app writes it. */
function viewers(assignee, reporterUid) {
  return [...new Set([assignee.uid, reporterUid, ...(assignee.managerId ? [assignee.managerId] : [])])]
}

/** Act on one newly logged call. Exported for the tests. */
async function callBackFor(db, contactId, c) {
  const key = c.leadId ? `lead_${c.leadId}` : c.partyId ? `party_${c.partyId}` : null
  if (!key || !c.result) return 'skipped'
  if (c.result === 'no_answer' || c.result === 'busy') return 'still owed'

  const snap = await db.collection('tasks').where('callBackKey', '==', key).get()
  const live = snap.docs.filter(d => OPEN.includes(d.data().status))
  const now = Date.now()

  // Interested again: move the open one, if there is one.
  if (c.result === 'interested' && live.length) {
    const [keep] = live
    const batch = db.batch()
    batch.update(keep.ref, { date: c.followUpDate, 'callBack.contactId': contactId, updatedAt: now })
    batch.set(keep.ref.collection('history').doc(), {
      action: 'edited', to: `call back moved to ${c.followUpDate} after ${c.name}’s call`,
      by: c.uid, byName: c.name, at: now,
    })
    await batch.commit()
    return 'moved'
  }

  // Anything else that settles it closes whatever is open.
  if (c.result !== 'interested') {
    if (!live.length) return 'nothing open'
    const batch = db.batch()
    for (const d of live) {
      batch.update(d.ref, {
        status: 'closed', completedAt: now, closedAt: now,
        closedByUid: c.uid, closedByName: `${c.name}, by logging the call`, updatedAt: now,
      })
      batch.set(d.ref.collection('history').doc(), {
        action: 'closed', from: d.data().status,
        to: `closed: ${RESULT_TEXT[c.result] ?? c.result} on ${c.name}’s call`,
        by: c.uid, byName: c.name, at: now,
      })
    }
    await batch.commit()
    return 'closed'
  }

  // Interested, nothing open: a new call-back for whoever holds it.
  const callerDoc = await db.doc(`users/${c.uid}`).get()
  const caller = callerDoc.exists ? { uid: callerDoc.id, ...callerDoc.data() } : null
  const holder = await holderFor(db, caller)
  if (!holder) return 'nobody to hold it'

  const src = c.leadId
    ? await db.doc(`leads/${c.leadId}`).get()
    : await db.doc(`parties/${c.partyId}`).get()
  const s = src.exists ? src.data() : {}
  const phone = s.phone || ''
  const area = s.area || s.place || ''

  const said = [
    `${c.name} spoke to ${c.contactPerson ? `${c.contactPerson} at ` : ''}${c.partyName} on ${c.date}: interested.`,
    c.remarks ? `“${c.remarks}”` : '',
    [phone, area].filter(Boolean).join(' · '),
  ].filter(Boolean).join('\n')

  // One id per call, written with create(): a trigger delivered twice
  // cannot make the same call-back twice.
  const ref = db.doc(`tasks/callback_${contactId}`)
  const batch = db.batch()
  batch.create(ref, {
    title: `Call back ${c.partyName}`,
    notes: said,
    date: c.followUpDate,
    status: 'todo',
    priority: 'medium',
    assigneeUid: holder.uid, assigneeName: holder.name,
    reporterUid: c.uid, reporterName: c.name,
    viewerUids: viewers(holder, c.uid),
    callBackKey: key,
    callBack: {
      ...(c.leadId ? { leadId: c.leadId } : {}),
      ...(c.partyId ? { partyId: c.partyId } : {}),
      name: c.partyName,
      ...(phone ? { phone } : {}),
      ...(area ? { area } : {}),
      fromUid: c.uid, fromName: c.name,
      contactId,
    },
    commentCount: 0,
    createdAt: now,
  })
  batch.set(ref.collection('history').doc(), {
    action: 'created', to: holder.name, by: c.uid, byName: c.name, at: now,
  })
  // Somebody else's call landing on a manager's board is worth telling them.
  if (holder.uid !== c.uid) {
    batch.set(db.collection('alerts').doc(), {
      type: 'call_back', toUid: holder.uid, aboutUid: c.uid, relatedId: ref.id,
      message: `${c.name}’s call: ${c.partyName} wants a call back on ${c.followUpDate}`,
      url: `/?go=tasks&task=${ref.id}`, read: false, createdAt: now,
    })
  }
  await batch.commit()
  return 'created'
}

exports.callBackTasks = onDocumentCreated(
  { document: 'remote_contacts/{contactId}', region: REGION },
  async event => {
    const c = event.data?.data()
    // `seeded`: written by the sandbox seed, which replays callBackFor itself,
    // in order. Left to this trigger, hundreds of calls written at once would
    // be handled out of order. Nothing in the app writes it.
    if (!c || c.seeded) return
    try { await callBackFor(getFirestore(), event.params.contactId, c) }
    catch (e) {
      // ALREADY_EXISTS: made on an earlier delivery of this same call.
      if (e.code !== 6) console.error('call-back task', event.params.contactId, e.message)
    }
  },
)

// Not deployed as a function (it is not wrapped): for the tests only.
exports._callBacks = { callBackFor }
