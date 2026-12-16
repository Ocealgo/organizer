/**
 * Keeps tasks that point at each other in step. Done here, on the server,
 * because the person changing one task is often not allowed to write the
 * other (it is somebody else's work, or one they cannot even open).
 *
 *   - Sub-tasks: a task with `parentId` is one of its parent's sub-tasks. The
 *     parent carries how many it has and how many are finished (subTotal,
 *     subDone), so its card can say "3/5" without reading them all.
 *
 *   - Links between tasks (`relations`, a list of { id, type }): related,
 *     blocked_by, blocks. A link is written on one task by the app; the other
 *     end is written here, so both show it. Taking a link off one end takes
 *     it off the other.
 *
 *   - Blocked: a task newly linked as blocked by unfinished work moves to
 *     Blocked. Its `openBlockers` counts the unfinished tasks it waits on
 *     (its card says "waiting on"). When one of those is done, the person the
 *     waiting task is for is told it can go ahead; its status is theirs to move.
 *
 * Every write here is idempotent: the second end of a link already holds the
 * link when its own trigger runs, so nothing bounces back and forth.
 */
const { onDocumentWritten } = require('firebase-functions/v2/firestore')
const { getFirestore } = require('firebase-admin/firestore')

const REGION = 'asia-south1'
const FINISHED = ['done', 'closed']
const WORKING = ['todo', 'in_progress', 'in_review']
const INVERSE = { related: 'related', blocked_by: 'blocks', blocks: 'blocked_by' }

const rels = d => (Array.isArray(d?.relations) ? d.relations : []).filter(r => r && typeof r.id === 'string' && INVERSE[r.type])
const key = r => `${r.type}:${r.id}`
/** A task's short code, as the app shows it (data/tasks.ts taskCode). */
function code(id = '') {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(36).toUpperCase().padStart(6, '0').slice(-6)
}

/** Recount a parent's sub-tasks. */
async function recountParent(db, parentId) {
  const parent = db.doc(`tasks/${parentId}`)
  if (!(await parent.get()).exists) return
  const subs = await db.collection('tasks').where('parentId', '==', parentId).get()
  const done = subs.docs.filter(d => FINISHED.includes(d.data().status)).length
  await parent.update({ subTotal: subs.size, subDone: done })
}

/** How many unfinished tasks this one waits on. */
async function countBlockers(db, task) {
  const ids = rels(task).filter(r => r.type === 'blocked_by').map(r => r.id)
  let open = 0
  for (const id of ids) {
    const b = await db.doc(`tasks/${id}`).get()
    if (b.exists && !FINISHED.includes(b.data().status)) open++
  }
  return open
}

/** Put (or take off) the other end of one link. */
async function mirror(db, fromId, r, add) {
  const other = db.doc(`tasks/${r.id}`)
  const snap = await other.get()
  if (!snap.exists) return
  const back = { id: fromId, type: INVERSE[r.type] }
  const has = rels(snap.data()).some(x => key(x) === key(back))
  if (add && !has) await other.update({ relations: [...rels(snap.data()), back] })
  if (!add && has) await other.update({ relations: rels(snap.data()).filter(x => key(x) !== key(back)) })
}

/** One task written: everything that follows from it. Exported for the tests. */
async function taskWritten(db, id, before, after) {
  // ── Sub-tasks: the parent's counts.
  const parents = new Set([before?.parentId, after?.parentId].filter(Boolean))
  const statusMoved = (before?.status ?? null) !== (after?.status ?? null)
  if (statusMoved || before?.parentId !== after?.parentId) {
    for (const p of parents) await recountParent(db, p)
  }
  if (!after) {
    // Deleted: take it off the far end of every link it had.
    for (const r of rels(before)) await mirror(db, id, r, false)
    return
  }

  // ── Links: mirror what was added or taken off.
  const was = new Map(rels(before).map(r => [key(r), r]))
  const now = new Map(rels(after).map(r => [key(r), r]))
  const added = [...now.values()].filter(r => !was.has(key(r)))
  const removed = [...was.values()].filter(r => !now.has(key(r)))
  for (const r of added) await mirror(db, id, r, true)
  for (const r of removed) await mirror(db, id, r, false)

  const ref = db.doc(`tasks/${id}`)
  const at = Date.now()

  // ── This task's own blockers: count them; a new one moves it to Blocked.
  if (added.length || removed.length) {
    const open = await countBlockers(db, after)
    const patch = {}
    if ((after.openBlockers ?? 0) !== open) patch.openBlockers = open
    const newBlock = added.some(r => r.type === 'blocked_by')
    if (newBlock && open > 0 && WORKING.includes(after.status)) {
      patch.status = 'blocked'
      patch.updatedAt = at
      await ref.collection('history').add({
        action: 'status', from: after.status, to: 'blocked', by: 'system', byName: 'Linked as blocked', at,
      })
    }
    if (Object.keys(patch).length) await ref.update(patch)
  }

  // ── Finished (or reopened): the tasks waiting on this one.
  const finishedNow = FINISHED.includes(after.status) && !FINISHED.includes(before?.status)
  const reopened = !FINISHED.includes(after.status) && FINISHED.includes(before?.status)
  if (finishedNow || reopened) {
    for (const r of rels(after).filter(x => x.type === 'blocks')) {
      const w = db.doc(`tasks/${r.id}`)
      const snap = await w.get()
      if (!snap.exists) continue
      const waiting = snap.data()
      const open = await countBlockers(db, waiting)
      if ((waiting.openBlockers ?? 0) !== open) await w.update({ openBlockers: open })
      if (finishedNow && !FINISHED.includes(waiting.status)) {
        const rest = open > 0 ? ` It still waits on ${open} more.` : ''
        await db.collection('alerts').add({
          type: 'task_unblocked', toUid: waiting.assigneeUid, relatedId: r.id,
          message: `#${code(id)} “${after.title}” is done: “${waiting.title}” was waiting on it.${rest}`,
          url: `/?go=tasks&task=${r.id}`, read: false, createdAt: at,
        })
      }
    }
  }
}

exports.taskLinks = onDocumentWritten(
  { document: 'tasks/{id}', region: REGION },
  async event => {
    const before = event.data?.before?.exists ? event.data.before.data() : null
    const after = event.data?.after?.exists ? event.data.after.data() : null
    // Nothing that concerns links or sub-tasks changed: done early, cheaply.
    const touches = d => d && (d.parentId || rels(d).length)
    if (!touches(before) && !touches(after)) return
    try { await taskWritten(getFirestore(), event.params.id, before, after) }
    catch (e) { console.error('task links', event.params.id, e.message) }
  },
)

// Not deployed as a function (it is not wrapped): for the tests only.
exports._taskLinks = { taskWritten }
