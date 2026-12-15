/**
 * Two scheduled jobs for tasks.
 *
 * makeRepeatingTasks — just after midnight IST, every active repeating task
 * (task_series) that comes round today gets today's task. Its id is
 * `${seriesId}_${date}` and it is written with create(), so a second run, or
 * the app having made the first day already, can never produce a duplicate.
 *
 * remindDueTomorrow — at 09:00 IST, whoever has an unfinished task whose
 * target date is tomorrow is told once. The alert's id is fixed per task and
 * day for the same reason.
 *
 * `occursOn` mirrors src/data/taskSeries.ts: change both together.
 */
const { onSchedule } = require('firebase-functions/v2/scheduler')
const { getFirestore } = require('firebase-admin/firestore')

const REGION = 'asia-south1'
const TZ = 'Asia/Kolkata'
const OPEN = ['todo', 'in_progress', 'in_review', 'blocked']

/** Today in IST, YYYY-MM-DD. */
function istDate() {
  return new Date().toLocaleDateString('en-CA', { timeZone: TZ })
}

function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

/** 0 = Sunday, from the calendar date alone. */
function weekdayOf(date) {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

function lastDayOfMonth(date) {
  const [y, m] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

function occursOn(r, date) {
  if (!r || !r.every) return false
  const wd = weekdayOf(date)
  if (r.every === 'workday') return wd !== 0
  if (r.every === 'week') return Array.isArray(r.weekdays) && r.weekdays.includes(wd)
  if (r.every === 'month') return Number(date.slice(8, 10)) === Math.min(Number(r.monthDay), lastDayOfMonth(date))
  return false
}

const newItemId = () => Math.random().toString(36).slice(2, 10)

/** The task a series makes on `date`, as the app would have made it. */
function taskFor(s, seriesId, date, now) {
  const lines = Array.isArray(s.checklist) ? s.checklist.slice(0, 20) : []
  return {
    title: s.title, date, status: 'todo', priority: s.priority || 'medium',
    ...(s.notes ? { notes: s.notes } : {}),
    ...(s.targetOffset > 0 ? { targetDate: addDays(date, s.targetOffset) } : {}),
    ...(lines.length ? { checklist: lines.map(text => ({ id: newItemId(), text, done: false })) } : {}),
    ...(s.estimateMins > 0 ? { estimateMins: s.estimateMins } : {}),
    ...(Array.isArray(s.labels) && s.labels.length ? { labels: s.labels.slice(0, 3) } : {}),
    seriesId,
    assigneeUid: s.assigneeUid, assigneeName: s.assigneeName,
    reporterUid: s.reporterUid, reporterName: s.reporterName,
    viewerUids: s.viewerUids,
    commentCount: 0, createdAt: now,
  }
}

/** Make today's tasks. Exported for the tests; the schedule calls it. */
async function makeRepeatingTasksFor(db, date) {
  const snap = await db.collection('task_series').where('active', '==', true).get()
  let made = 0
  for (const d of snap.docs) {
    const s = d.data()
    if (s.startDate > date || (s.endDate && s.endDate < date) || !occursOn(s.repeat, date)) continue
    // Somebody who has since left, or moved to the field, gets no more work.
    const person = await db.doc(`users/${s.assigneeUid}`).get()
    if (!person.exists || person.data().status !== 'approved' || person.data().role === 'offline_sales') continue
    const now = Date.now()
    const ref = db.doc(`tasks/${d.id}_${date}`)
    try {
      const batch = db.batch()
      batch.create(ref, taskFor(s, d.id, date, now))
      batch.set(ref.collection('history').doc(), {
        // `auto`: made by the schedule, not by a person, so it is left out
        // of "From your tasks" for whoever set the series up.
        action: 'created', to: s.assigneeName, by: s.reporterUid, byName: `${s.reporterName} (repeats)`, at: now, auto: true,
      })
      await batch.commit()
      made++
    } catch (e) {
      // ALREADY_EXISTS: made already today. Anything else is worth a log line.
      if (e.code !== 6) console.error('repeating task', d.id, date, e.message)
    }
  }
  return made
}

/** Tell people about tomorrow's target dates. Exported for the tests. */
async function remindDueTomorrowFor(db, today) {
  const tomorrow = addDays(today, 1)
  const snap = await db.collection('tasks').where('targetDate', '==', tomorrow).get()
  let sent = 0
  for (const d of snap.docs) {
    const t = d.data()
    if (!OPEN.includes(t.status)) continue
    try {
      await db.doc(`alerts/due_${d.id}_${tomorrow}`).create({
        type: 'task_due', toUid: t.assigneeUid, relatedId: d.id,
        message: `"${t.title}" is due tomorrow`,
        url: `/?go=tasks&task=${d.id}`, read: false, createdAt: Date.now(),
      })
      sent++
    } catch (e) {
      if (e.code !== 6) console.error('due reminder', d.id, e.message)
    }
  }
  return sent
}

exports.makeRepeatingTasks = onSchedule(
  { schedule: '5 0 * * *', timeZone: TZ, region: REGION },
  async () => { await makeRepeatingTasksFor(getFirestore(), istDate()) },
)

exports.remindDueTomorrow = onSchedule(
  { schedule: '0 9 * * *', timeZone: TZ, region: REGION },
  async () => { await remindDueTomorrowFor(getFirestore(), istDate()) },
)

// Not deployed as functions (they are not wrapped): for the tests only.
exports._taskJobs = { makeRepeatingTasksFor, remindDueTomorrowFor, occursOn }
