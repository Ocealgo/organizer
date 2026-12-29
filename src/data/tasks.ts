import { useEffect, useState } from 'react'
import { collection, doc, getDocs, query, where, writeBatch, increment, orderBy, deleteField, deleteDoc } from 'firebase/firestore'
import { ref as storageRef, uploadBytes, deleteObject, getDownloadURL } from 'firebase/storage'
import { db, storage } from '../firebase'
import { onSnapshot } from './live'
import { isAdminRole, isFieldStaff, isOfficeStaff } from '../auth/permissions'
import type { AppUser, Task, TaskStatus, TaskPriority, TaskHistory, TaskFile, TaskCheckItem, TaskKind, TaskRelationType } from '../types'
import { TASK_KIND_LABEL, MAX_MEETING_PEOPLE } from '../types'
import { doneDay, dueOf, doneOnFor } from './doneDate'
import { localDateStr } from '../utils/date'
import { plainText } from '../utils/plainText'

/**
 * Tasks: Office work, dated to the day it shows up on.
 *
 * Every change is one batch: the task, a history line saying who did what,
 * and the alert, so none of the three can land without the others.
 * Field staff have no tasks; the rules refuse them too.
 */

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: 'To do', in_progress: 'In progress', in_review: 'In review', blocked: 'Blocked', done: 'Done', closed: 'Closed',
}
export const STATUS_ORDER: TaskStatus[] = ['todo', 'in_progress', 'in_review', 'blocked', 'done', 'closed']
/** The statuses the person a task is for moves it between. Closed is their manager's. */
export const WORKER_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'in_review', 'blocked', 'done']

/**
 * Finished work: Done (the worker says so) or Closed (accepted). Every open,
 * overdue and achieved count uses this, so a manager who has not got round to
 * closing never makes somebody's work look unfinished.
 */
export const isFinished = (s: TaskStatus | { status: TaskStatus }) =>
  (typeof s === 'string' ? s : s.status) === 'done' || (typeof s === 'string' ? s : s.status) === 'closed'

/**
 * May `viewer` close or reopen work done by `assignee`? Their reporting
 * manager, or any admin. Never the person themself, unless they are an admin.
 * Mirrors mayCloseTask in firestore.rules.
 */
export function mayClose(viewer: AppUser | null | undefined, assignee: { uid: string; managerId?: string } | undefined, assigneeUid?: string): boolean {
  if (!viewer || viewer.status !== 'approved') return false
  if (isAdminRole(viewer)) return true
  const uid = assignee?.uid ?? assigneeUid
  return !!assignee && uid !== viewer.uid && assignee.managerId === viewer.uid
}

/**
 * The words for a status, for whoever is reading. Everyone reads Closed now:
 * office staff used to see it as Approved, which read like a second, separate
 * step from the one their manager takes.
 */
export function statusLabelFor(_viewer: { role: AppUser['role'] } | null | undefined, s: TaskStatus): string {
  return STATUS_LABEL[s]
}

// When it is due, when it was done, and whether that was on time.
export { dueOf, doneDay, enteredDay, enteredLater, onTime } from './doneDate'

/** Not finished, and its due day has gone. */
// A request's day is a wish, never a deadline: it is not overdue.
export const isOverdue = (t: Task, today: string) => !t.request && !isFinished(t) && dueOf(t) < today

/** On boards and lists: every task but a request nobody has accepted (pending, declined, withdrawn). */
export const isLive = (t: Pick<Task, 'request'>) => !t.request || t.request === 'accepted'

/** Where a task came from, for the Closed view. */
export type TaskSource = 'assigned' | 'self' | 'plan' | 'logged'
export const SOURCE_LABEL: Record<TaskSource, string> = {
  assigned: 'Assigned', self: 'Self-made', plan: 'Monthly plan', logged: 'Logged',
}
export function sourceOf(t: Task): TaskSource {
  if (t.logged) return 'logged'
  if (t.planId) return 'plan'
  return t.reporterUid === t.assigneeUid ? 'self' : 'assigned'
}

export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent',
}

/** Does this person have a Tasks tab at all? */
export const hasTasks = (u?: AppUser | null) => !!u && u.status === 'approved' && !isFieldStaff(u)

/** [assignee, reporter, assignee's manager]: exactly what the rules expect. */
export function viewersFor(assignee: Pick<AppUser, 'uid' | 'managerId'>, reporterUid: string, added: string[] = []): string[] {
  return [...new Set([assignee.uid, reporterUid, ...(assignee.managerId ? [assignee.managerId] : []), ...added])]
}

/** At most this many people brought in by one comment (firestore.rules bringsIn). */
export const MAX_BRING_IN = 3

/**
 * Whom `viewer` may bring onto a task by mentioning them in a comment. Mirrors
 * mayBringIn in firestore.rules: approved, not field staff, not themselves; a
 * sales manager brings in only an admin or someone of their own (or with no
 * manager), never another manager or another manager's people.
 */
export function mayBringIn(viewer: AppUser, u: AppUser): boolean {
  if (u.uid === viewer.uid || u.status !== 'approved' || isFieldStaff(u)) return false
  if (viewer.role !== 'sales_manager') return true
  if (u.role === 'admin' || u.role === 'super_admin') return true
  return u.role !== 'sales_manager' && (!u.managerId || u.managerId === viewer.uid)
}

/** Where a task opens: the path notifications carry, and a shared link's. */
export const taskPath = (id: string) => `/?go=tasks&task=${id}`
const url = taskPath

/**
 * Whether tasks offer Share: a super admin's switch on Settings, kept in
 * config/settings as taskSharing. On unless switched off. It hides the button
 * only; a link already sent still opens, as notifications' links do.
 */
export function useTaskSharing(): boolean {
  const [on, setOn] = useState(true)
  useEffect(() => onSnapshot(doc(db, 'config', 'settings'),
    snap => setOn(snap.data()?.taskSharing !== false), () => setOn(true)), [])
  return on
}

/** A task's link on the address it was shared from, so develop's opens develop. */
export const taskLink = (id: string) => `${window.location.origin}${taskPath(id)}`

/**
 * Shares a task's link: the phone's share sheet (WhatsApp and the rest) on a
 * touch screen, the clipboard on a computer. The text names the task, since a
 * link alone says nothing in a chat and the preview card shows only the app.
 * 'cancelled' is somebody closing the share sheet, which is not a failure.
 */
export async function shareTask(t: Pick<Task, 'id' | 'title'>, commentId?: string): Promise<'shared' | 'copied' | 'cancelled' | 'failed'> {
  const id = t.id ?? ''
  // A comment's link is its task's, plus which comment to scroll to.
  const link = commentId ? `${taskLink(id)}&comment=${encodeURIComponent(commentId)}` : taskLink(id)
  const text = `${commentId ? 'Comment on ' : ''}Task #${taskCode(id)} · ${t.title}`
  const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
  if (touch && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: text, text, url: link })
      return 'shared'
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return 'cancelled'
      // A share sheet that will not open falls back to copying.
    }
  }
  try {
    await navigator.clipboard.writeText(`${text}\n${link}`)
    return 'copied'
  } catch {
    // No clipboard permission (an older browser, an insecure page): the old way.
    const area = document.createElement('textarea')
    area.value = `${text}\n${link}`
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok ? 'copied' : 'failed'
  }
}

function historyLine(batch: ReturnType<typeof writeBatch>, taskId: string, line: Omit<TaskHistory, 'id'>) {
  batch.set(doc(collection(db, 'tasks', taskId, 'history')), line)
}

function alertTo(batch: ReturnType<typeof writeBatch>, toUid: string, type: string, message: string, taskId: string) {
  batch.set(doc(collection(db, 'alerts')), {
    type, message, relatedId: taskId, toUid, url: url(taskId), read: false, createdAt: Date.now(),
  })
}

/** Most lines a checklist holds, and the longest line. Mirrored in firestore.rules. */
export const MAX_CHECKLIST = 20
export const CHECKLIST_TEXT_MAX = 200
/** The longest estimate: a working fortnight, in minutes. Mirrored in firestore.rules. */
export const MAX_ESTIMATE_MINS = 100 * 60

const newItemId = () => Math.random().toString(36).slice(2, 10)

/** Lines as typed, tidied into checklist items: blanks dropped, capped. */
export function checklistFrom(lines: string[]): TaskCheckItem[] {
  return lines.map(l => l.trim().slice(0, CHECKLIST_TEXT_MAX)).filter(Boolean).slice(0, MAX_CHECKLIST)
    .map(text => ({ id: newItemId(), text, done: false }))
}

/** "2/5", or '' with no checklist. */
export function checklistProgress(t: Pick<Task, 'checklist'>): string {
  const c = t.checklist ?? []
  return c.length ? `${c.filter(i => i.done).length}/${c.length}` : ''
}

export async function createTask(by: AppUser, assignee: AppUser, f: {
  title: string; date: string; priority: TaskPriority; notes?: string; targetDate?: string
  /** How many files are about to be attached, so the alert can say so. */
  files?: number
  checklist?: string[]
  estimateMins?: number
  /** For a repeating task's first day: a fixed id, so the nightly run cannot make it twice. */
  id?: string
  seriesId?: string
  /** A meeting or a day out with a rep: the manager's own, seen by them and admins only. */
  kind?: TaskKind
  withPeople?: { uid: string; name: string }[]
  party?: { id: string; name: string }
  /** Already happened: made straight as done. */
  done?: boolean
  /** A follow-up from this meeting. */
  followUpOf?: Pick<Task, 'id' | 'title'>
  /** Asking an admin: a pending request, with the day hoped for. */
  ask?: { neededBy?: string }
  /** Label ids, up to three. */
  labels?: string[]
  /** A sub-task of this one. */
  parentId?: string
}): Promise<string> {
  const ref = f.id ? doc(db, 'tasks', f.id) : doc(collection(db, 'tasks'))
  const now = Date.now()
  const batch = writeBatch(db)
  const checklist = checklistFrom(f.checklist ?? [])
  const task: Omit<Task, 'id'> = {
    title: f.title.trim(), date: f.date, status: 'todo', priority: f.priority,
    ...(f.notes?.trim() ? { notes: f.notes.trim() } : {}),
    ...(f.targetDate ? { targetDate: f.targetDate } : {}),
    ...(checklist.length ? { checklist } : {}),
    ...(f.labels?.length ? { labels: [...new Set(f.labels)].slice(0, 3) } : {}),
    ...(f.parentId ? { parentId: f.parentId } : {}),
    ...(f.estimateMins && f.estimateMins > 0 ? { estimateMins: Math.min(MAX_ESTIMATE_MINS, Math.round(f.estimateMins)) } : {}),
    ...(f.seriesId ? { seriesId: f.seriesId } : {}),
    ...(f.kind ? {
      kind: f.kind,
      withUids: (f.withPeople ?? []).map(p => p.uid).slice(0, MAX_MEETING_PEOPLE),
      withNames: (f.withPeople ?? []).map(p => p.name).slice(0, MAX_MEETING_PEOPLE),
      ...(f.party ? { partyId: f.party.id, partyName: f.party.name } : {}),
    } : {}),
    // Only the id: the person a follow-up is for does not learn the meeting's name.
    ...(f.followUpOf?.id ? { followUpOf: f.followUpOf.id } : {}),
    ...(f.done ? { status: 'done' as const, completedAt: now } : {}),
    ...(f.ask ? { request: 'pending' as const, ...(f.ask.neededBy ? { neededBy: f.ask.neededBy } : {}) } : {}),
    assigneeUid: assignee.uid, assigneeName: assignee.name,
    reporterUid: by.uid, reporterName: by.name,
    // A meeting is the manager's alone: not their own manager's to see.
    viewerUids: f.kind ? [by.uid] : viewersFor(assignee, by.uid),
    commentCount: 0, createdAt: now,
  }
  batch.set(ref, task)
  historyLine(batch, ref.id, { action: 'created', to: assignee.name, by: by.uid, byName: by.name, at: now })
  if (f.ask) {
    const when = f.ask.neededBy ? `, hoped for by ${f.ask.neededBy}` : ''
    alertTo(batch, assignee.uid, 'task_request', `${by.name} asks: ${task.title}${when}. Accept or decline it.`, ref.id)
  } else if (assignee.uid !== by.uid) {
    const withFiles = f.files ? ` · ${f.files} file${f.files === 1 ? '' : 's'}` : ''
    alertTo(batch, assignee.uid, 'task_assigned', `${by.name} gave you a task for ${f.date}: ${task.title}${withFiles}`, ref.id)
  }
  await batch.commit()
  return ref.id
}

/**
 * "Log what I did": something already done, written down so the day shows it.
 *
 * A task created as done, for and by the same person, marked `logged` so a
 * manager can tell it from planned or assigned work. The link, when there is
 * one, goes on in the same batch.
 */
export async function logWork(by: AppUser, f: {
  title: string; date: string; minutes?: number; url?: string
}): Promise<string> {
  const ref = doc(collection(db, 'tasks'))
  const now = Date.now()
  const batch = writeBatch(db)
  const task: Omit<Task, 'id'> = {
    title: f.title.trim(), date: f.date, status: 'done', priority: 'medium',
    logged: true,
    ...(f.minutes && f.minutes > 0 ? { minutes: Math.round(f.minutes) } : {}),
    assigneeUid: by.uid, assigneeName: by.name,
    reporterUid: by.uid, reporterName: by.name,
    viewerUids: viewersFor(by, by.uid),
    commentCount: 0, createdAt: now, completedAt: now,
  }
  batch.set(ref, task)
  historyLine(batch, ref.id, { action: 'created', to: by.name, by: by.uid, byName: by.name, at: now })
  if (f.url?.trim()) {
    batch.set(doc(collection(db, 'tasks', ref.id, 'links')), {
      url: f.url.trim(), byUid: by.uid, byName: by.name, at: now,
    })
  }
  await batch.commit()
  return ref.id
}

/** "1h 30m", "45m". */
export function minutesLabel(m: number): string {
  const h = Math.floor(m / 60), r = Math.round(m % 60)
  return h ? `${h}h${r ? ` ${String(r).padStart(2, '0')}m` : ''}` : `${r}m`
}

/**
 * The person a task is for moves it between To do, In progress, In review,
 * Blocked and Done. Whoever set it hears when it goes to In review or Blocked
 * (the two that ask something of them), and on someone's own task Blocked
 * goes to their manager instead; not on Done, which the To close count
 * already shows, so a manager is not told about every finished task.
 *
 * `doneOn` is the day it was done, when marking it Done for an earlier one:
 * kept on the task and on the history line, beside when it was entered.
 */
export async function moveTask(by: AppUser, t: Task, status: TaskStatus, doneOn?: string) {
  if (t.status === status || status === 'closed' || t.status === 'closed') return
  const now = Date.now()
  const earlier = status === 'done' ? doneOnFor(doneOn, now) : null
  const batch = writeBatch(db)
  batch.update(doc(db, 'tasks', t.id!), {
    status, updatedAt: now,
    completedAt: status === 'done' ? now : null,
    // Moved out of Done, or done today: no earlier day is left behind.
    doneOn: earlier ?? deleteField(),
  })
  historyLine(batch, t.id!, { action: 'status', from: t.status, to: status, ...(earlier ? { doneOn: earlier } : {}), by: by.uid, byName: by.name, at: now })
  if (t.reporterUid !== by.uid && (status === 'in_review' || status === 'blocked')) {
    alertTo(batch, t.reporterUid, 'task_status', `${by.name} moved "${t.title}" to ${STATUS_LABEL[status]}`, t.id!)
  } else if (status === 'blocked' && t.reporterUid === by.uid && t.assigneeUid === by.uid) {
    // Their own task: nobody set it to hear about it, so whoever they report
    // to does (the admins, with no manager), as a blocker at the end of the day did.
    batch.set(doc(collection(db, 'alerts')), {
      type: 'task_status', message: `${by.name} is blocked on "${t.title}"`, relatedId: t.id!,
      ...(by.managerId ? { toUid: by.managerId } : { toRole: 'admin_group' }),
      url: url(t.id!), read: false, createdAt: now,
    })
  }
  await batch.commit()
}

/**
 * Correct the day Done work was done, until it is closed. When it was
 * entered never changes, and the history
 * keeps the day it was and the day it became.
 */
export async function changeDoneDay(by: AppUser, t: Task, day: string) {
  const was = doneDay(t)
  if (t.status !== 'done' || !t.completedAt || !was || day === was) return
  const now = Date.now()
  const batch = writeBatch(db)
  // The day it was entered needs no day of its own.
  batch.update(doc(db, 'tasks', t.id!), { doneOn: doneOnFor(day, t.completedAt) ?? deleteField(), updatedAt: now })
  historyLine(batch, t.id!, { action: 'done_date', from: was, to: day, by: by.uid, byName: by.name, at: now })
  await batch.commit()
}

function closeInto(batch: ReturnType<typeof writeBatch>, by: AppUser, t: Task, now: number) {
  batch.update(doc(db, 'tasks', t.id!), {
    status: 'closed', closedAt: now, closedByUid: by.uid, closedByName: by.name, updatedAt: now,
  })
  historyLine(batch, t.id!, { action: 'closed', from: 'done', to: 'closed', by: by.uid, byName: by.name, at: now })
  if (t.assigneeUid !== by.uid) {
    // Told to the person who did it: their manager closed it.
    alertTo(batch, t.assigneeUid, 'task_closed', `${by.name} closed "${t.title}"`, t.id!)
  }
}

/** Accept finished work: Done to Closed. Its manager or an admin. */
export async function closeTask(by: AppUser, t: Task) {
  if (t.status !== 'done') return
  const batch = writeBatch(db)
  closeInto(batch, by, t, Date.now())
  await batch.commit()
}

/**
 * Close many at once ("Close all shown"). Three writes per task, so batches of
 * 150 stay under Firestore's 500. Returns how many were closed.
 */
export async function closeTasks(by: AppUser, ts: Task[]): Promise<number> {
  const todo = ts.filter(x => x.status === 'done')
  for (let i = 0; i < todo.length; i += 150) {
    const batch = writeBatch(db)
    const now = Date.now()
    todo.slice(i, i + 150).forEach(x => closeInto(batch, by, x, now))
    await batch.commit()
  }
  return todo.length
}

/**
 * Send Done or Closed work back to In progress, saying why. Counted on the
 * task. The closing stamp goes, since it is not closed any more; so does the
 * Done time, which is set again when it is next marked Done.
 */
export async function reopenTask(by: AppUser, t: Task, note: string) {
  const why = note.trim().slice(0, 500)
  if (!why || (t.status !== 'done' && t.status !== 'closed')) return
  const now = Date.now()
  const batch = writeBatch(db)
  batch.update(doc(db, 'tasks', t.id!), {
    status: 'in_progress', reopenCount: (t.reopenCount ?? 0) + 1, lastReopenNote: why,
    completedAt: null, doneOn: deleteField(), closedAt: null, closedByUid: null, closedByName: null, updatedAt: now,
  })
  historyLine(batch, t.id!, { action: 'reopened', from: t.status, to: why, by: by.uid, byName: by.name, at: now })
  if (t.assigneeUid !== by.uid) {
    alertTo(batch, t.assigneeUid, 'task_reopened', `${by.name} reopened "${t.title}": ${why.slice(0, 160)}`, t.id!)
  }
  await batch.commit()
}

export async function editTask(by: AppUser, t: Task, patch: Partial<Pick<Task, 'title' | 'date' | 'priority' | 'notes'>> & { targetDate?: string | null; estimateMins?: number | null }) {
  const now = Date.now()
  const batch = writeBatch(db)
  // An emptied target date or estimate is removed, not stored blank.
  const write: Record<string, unknown> = { ...patch, updatedAt: now }
  if ('targetDate' in patch && !patch.targetDate) write.targetDate = deleteField()
  if ('estimateMins' in patch && !patch.estimateMins) write.estimateMins = deleteField()
  batch.update(doc(db, 'tasks', t.id!), write)
  const what = Object.keys(patch).join(', ')
  historyLine(batch, t.id!, { action: 'edited', to: what, by: by.uid, byName: by.name, at: now })
  await batch.commit()
}

export async function reassignTask(by: AppUser, t: Task, to: AppUser) {
  if (to.uid === t.assigneeUid) return
  const now = Date.now()
  const batch = writeBatch(db)
  batch.update(doc(db, 'tasks', t.id!), {
    assigneeUid: to.uid, assigneeName: to.name,
    viewerUids: viewersFor(to, t.reporterUid, t.addedUids), updatedAt: now,
  })
  historyLine(batch, t.id!, { action: 'assigned', from: t.assigneeName, to: to.name, by: by.uid, byName: by.name, at: now })
  if (to.uid !== by.uid) {
    alertTo(batch, to.uid, 'task_assigned', `${by.name} gave you a task for ${t.date}: ${t.title}`, t.id!)
  }
  await batch.commit()
}

/**
 * Who in a comment was named with @: anyone on the task, written as "@Name"
 * (their full name as the app knows it). Longest names first, so "@Sana Staff"
 * is not taken for a "@Sana".
 */
export function mentionsIn(text: string, people: { uid: string; name: string }[]): string[] {
  const found = new Set<string>()
  let rest = text.toLowerCase()
  for (const p of [...people].sort((a, b) => b.name.length - a.name.length)) {
    const tag = '@' + p.name.toLowerCase()
    if (rest.includes(tag)) { found.add(p.uid); rest = rest.split(tag).join(' ') }
  }
  return [...found]
}

/**
 * A comment. Whoever was named with @ is told they were mentioned; the
 * assignee and reporter, if not named, hear about the comment as before.
 * `people` is who may be named: the task's viewers, and `outsiders` whom the
 * writer may bring in — naming one of those adds them to the task (not on a
 * meeting), up to MAX_BRING_IN a comment.
 */
export async function addComment(by: AppUser, t: Task, text: string, people: { uid: string; name: string }[] = [],
  outsiders: { uid: string; name: string }[] = []) {
  const body = text.trim()
  if (!body) return
  const now = Date.now()
  const batch = writeBatch(db)
  const pool = [...people.filter(p => t.viewerUids.includes(p.uid)), ...(t.kind ? [] : outsiders.filter(p => !t.viewerUids.includes(p.uid)))]
  const mentions = mentionsIn(body, pool).filter(uid => uid !== by.uid)
  const newcomers = mentions.filter(uid => !t.viewerUids.includes(uid))
  if (newcomers.length > MAX_BRING_IN) throw new Error(`Bring in at most ${MAX_BRING_IN} new people in one comment.`)
  batch.set(doc(collection(db, 'tasks', t.id!, 'comments')), {
    text: body, byUid: by.uid, byName: by.name, at: now, ...(mentions.length ? { mentions } : {}),
  })
  batch.update(doc(db, 'tasks', t.id!), {
    commentCount: increment(1), updatedAt: now,
    ...(newcomers.length ? { addedUids: [...(t.addedUids ?? []), ...newcomers], viewerUids: [...t.viewerUids, ...newcomers] } : {}),
  })
  historyLine(batch, t.id!, { action: 'commented', by: by.uid, byName: by.name, at: now })
  if (newcomers.length) {
    const names = newcomers.map(uid => pool.find(p => p.uid === uid)?.name ?? uid).join(', ')
    historyLine(batch, t.id!, { action: 'shared', to: names, by: by.uid, byName: by.name, at: now })
  }
  for (const uid of mentions) {
    alertTo(batch, uid, 'task_mention', newcomers.includes(uid)
      ? `${by.name} added you to "${t.title}": ${plainText(body).slice(0, 120)}`
      : `${by.name} mentioned you on "${t.title}": ${plainText(body).slice(0, 120)}`, t.id!)
  }
  for (const uid of new Set([t.assigneeUid, t.reporterUid])) {
    if (uid !== by.uid && !mentions.includes(uid)) {
      alertTo(batch, uid, 'task_comment', `${by.name} on "${t.title}": ${plainText(body).slice(0, 120)}`, t.id!)
    }
  }
  await batch.commit()
}

/**
 * Delete a comment: its writer, or an admin. The task's comment count goes
 * down with it. Alerts already sent stay sent.
 */
export async function deleteComment(by: AppUser, t: Task, commentId: string, writerName: string) {
  const now = Date.now()
  const batch = writeBatch(db)
  batch.delete(doc(db, 'tasks', t.id!, 'comments', commentId))
  batch.update(doc(db, 'tasks', t.id!), { commentCount: increment(-1), updatedAt: now })
  // History keeps that it happened and whose it was, not what it said.
  historyLine(batch, t.id!, { action: 'comment_deleted', ...(writerName !== by.name ? { to: writerName } : {}), by: by.uid, byName: by.name, at: now })
  await batch.commit()
}

/**
 * Change the text of one's own comment. Only the text changes (the rules allow
 * nothing else): it is marked edited, and nobody is told again, so a name
 * added with @ in an edit does not alert or bring anyone in.
 */
export async function editComment(by: AppUser, taskId: string, commentId: string, text: string) {
  const body = text.trim()
  if (!body) throw new Error('A comment cannot be empty.')
  if (!by.uid) throw new Error('Sign in again.')
  const now = Date.now()
  const batch = writeBatch(db)
  batch.update(doc(db, 'tasks', taskId, 'comments', commentId), { text: body, editedAt: now })
  historyLine(batch, taskId, { action: 'comment_edited', by: by.uid, byName: by.name, at: now })
  await batch.commit()
}

/**
 * Save a task's whole checklist. Ticks are not written to history (the line
 * itself says who ticked it); adding or removing lines is, once.
 */
export async function saveChecklist(by: AppUser, t: Task, items: TaskCheckItem[], what?: string) {
  const now = Date.now()
  const batch = writeBatch(db)
  batch.update(doc(db, 'tasks', t.id!), {
    checklist: items.slice(0, MAX_CHECKLIST).map(i => ({
      id: i.id, text: i.text.trim().slice(0, CHECKLIST_TEXT_MAX), done: i.done,
      ...(i.done && i.doneByName ? { doneByName: i.doneByName } : {}),
      ...(i.done && i.doneAt ? { doneAt: i.doneAt } : {}),
    })),
    updatedAt: now,
  })
  if (what) historyLine(batch, t.id!, { action: 'checklist', to: what, by: by.uid, byName: by.name, at: now })
  await batch.commit()
}

export function toggleItem(by: AppUser, t: Task, itemId: string) {
  const now = Date.now()
  return saveChecklist(by, t, (t.checklist ?? []).map(i => i.id !== itemId ? i
    : i.done ? { id: i.id, text: i.text, done: false } : { ...i, done: true, doneByName: by.name, doneAt: now }))
}

export function addItems(by: AppUser, t: Task, lines: string[]) {
  const fresh = checklistFrom(lines).slice(0, MAX_CHECKLIST - (t.checklist?.length ?? 0))
  if (!fresh.length) return Promise.resolve()
  return saveChecklist(by, t, [...(t.checklist ?? []), ...fresh],
    `added ${fresh.length === 1 ? `“${fresh[0].text}”` : `${fresh.length} lines`} to the checklist`)
}

export function removeItem(by: AppUser, t: Task, itemId: string) {
  const gone = (t.checklist ?? []).find(i => i.id === itemId)
  return saveChecklist(by, t, (t.checklist ?? []).filter(i => i.id !== itemId),
    gone ? `removed “${gone.text}” from the checklist` : undefined)
}

/**
 * Time put in, added to what the task already has. The person it is for logs
 * it, from the task or at the end of the day.
 */
export async function logTime(by: AppUser, t: Task, minutes: number) {
  const m = Math.round(minutes)
  if (!(m > 0)) return
  const now = Date.now()
  const batch = writeBatch(db)
  batch.update(doc(db, 'tasks', t.id!), { spentMins: Math.min(100000, (t.spentMins ?? 0) + m), updatedAt: now })
  historyLine(batch, t.id!, { action: 'time', to: minutesLabel(m), by: by.uid, byName: by.name, at: now })
  await batch.commit()
}

/** "est 2h · 1h 30m spent", or '' when neither is known. */
export function timeLabel(t: Pick<Task, 'estimateMins' | 'spentMins'>): string {
  return [t.estimateMins ? `est ${minutesLabel(t.estimateMins)}` : '',
    t.spentMins ? `${minutesLabel(t.spentMins)} spent` : ''].filter(Boolean).join(' · ')
}

/** Spent more than estimated. */
export const overEstimate = (t: Pick<Task, 'estimateMins' | 'spentMins'>) =>
  !!t.estimateMins && (t.spentMins ?? 0) > t.estimateMins

/**
 * Tasks dated from..to (inclusive) that this viewer may see. Admins get every
 * task in the range; everyone else, the ones they are on (as assignee,
 * reporter, or the assignee's manager), which is what the rules allow.
 */
export function useTasks(viewer: AppUser | null | undefined, from: string, to: string) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loaded, setLoaded] = useState(false)
  const admin = isAdminRole(viewer)
  useEffect(() => {
    if (!viewer) return
    setLoaded(false)
    const base = collection(db, 'tasks')
    const q = admin
      ? query(base, where('date', '>=', from), where('date', '<=', to))
      : query(base, where('viewerUids', 'array-contains', viewer.uid), where('date', '>=', from), where('date', '<=', to))
    return onSnapshot(q, snap => {
      setTasks(snap.docs.map(d => ({ id: d.id, ...d.data() } as Task)).filter(isLive))
      setLoaded(true)
    })
  }, [viewer?.uid, admin, from, to])
  return { tasks, loaded }
}

/**
 * Every task with one status, whatever its day: Done ones for the To close
 * list. Admins read them all; anyone else, the ones they are on.
 */
/** Not finished yet: what can be late, and what carries forward to the next day. */
export const OPEN_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'in_review', 'blocked']

/**
 * Every unfinished task the viewer can see, whatever day it is on.
 *
 * The period screens ask for tasks by their day, so work left over from an
 * earlier week fell out of every view the moment the week changed: an
 * overdue task was only ever red inside the range somebody happened to pick.
 * This is the query that does not depend on a range: the work screen's
 * "Still open from earlier", the Overdue filter and the calendar read it.
 * Uses the same (viewerUids, status) index as useTasksWithStatus.
 */
export function useOpenTasks(viewer: AppUser | null | undefined) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loaded, setLoaded] = useState(false)
  const admin = isAdminRole(viewer)
  useEffect(() => {
    if (!viewer) return
    setLoaded(false)
    const base = collection(db, 'tasks')
    const q = admin
      ? query(base, where('status', 'in', OPEN_STATUSES))
      : query(base, where('viewerUids', 'array-contains', viewer.uid), where('status', 'in', OPEN_STATUSES))
    return onSnapshot(q, snap => {
      setTasks(snap.docs.map(d => ({ id: d.id, ...d.data() } as Task)).filter(isLive))
      setLoaded(true)
    })
  }, [viewer?.uid, admin])
  return { tasks, loaded }
}

/** Whole days from one YYYY-MM-DD to another (positive when `to` is later). */
export const daysBetween = (from: string, to: string) =>
  Math.round((new Date(to + 'T00:00:00').getTime() - new Date(from + 'T00:00:00').getTime()) / 86400000)

/** "overdue 3 days", "overdue 1 day". */
export const overdueLabel = (t: Task, today: string) => {
  const n = daysBetween(dueOf(t), today)
  return `overdue ${n} day${n === 1 ? '' : 's'}`
}

export function useTasksWithStatus(viewer: AppUser | null | undefined, status: TaskStatus) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loaded, setLoaded] = useState(false)
  const admin = isAdminRole(viewer)
  useEffect(() => {
    if (!viewer) return
    setLoaded(false)
    const base = collection(db, 'tasks')
    const q = admin
      ? query(base, where('status', '==', status))
      : query(base, where('viewerUids', 'array-contains', viewer.uid), where('status', '==', status))
    return onSnapshot(q, snap => {
      setTasks(snap.docs.map(d => ({ id: d.id, ...d.data() } as Task)).filter(isLive))
      setLoaded(true)
    })
  }, [viewer?.uid, admin, status])
  return { tasks, loaded }
}

/** How far back the board and list reach for finished work. */
/**
 * A short code that tells two tasks apart when their names are the same:
 * six characters hashed (FNV-1a) from the whole document id, so it never
 * changes and needs no counter. Hashed rather than cut from the id because
 * a repeating task's ids all begin with the same series id.
 */
export function taskCode(id = ''): string {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(36).toUpperCase().padStart(6, '0').slice(-6)
}

/** Whether a task matches what was typed in the search box: its name or its code. */
export function matchesSearch(x: { id?: string; title: string; withNames?: string[] }, q: string): boolean {
  const s = q.trim().toLowerCase().replace(/^#/, '')
  return !s || x.title.toLowerCase().includes(s) || taskCode(x.id).toLowerCase().startsWith(s)
    || (x.withNames ?? []).some(n => n.toLowerCase().includes(s))
}

export const RECENT_DAYS = 14

/**
 * Work finished (Done or Closed) since `since` (YYYY-MM-DD), whatever day it
 * was planned for: the board's Done and Closed columns. Without a limit those
 * columns only ever grow. Reopening clears completedAt, so anything here is
 * finished now. Index: (viewerUids CONTAINS, completedAt).
 */
export function useRecentlyFinished(viewer: AppUser | null | undefined, since: string) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loaded, setLoaded] = useState(false)
  const admin = isAdminRole(viewer)
  useEffect(() => {
    if (!viewer) return
    setLoaded(false)
    const start = new Date(since + 'T00:00:00').getTime()
    const base = collection(db, 'tasks')
    const q = admin
      ? query(base, where('completedAt', '>=', start))
      : query(base, where('viewerUids', 'array-contains', viewer.uid), where('completedAt', '>=', start))
    return onSnapshot(q, snap => {
      setTasks(snap.docs.map(d => ({ id: d.id, ...d.data() } as Task)).filter(x => isLive(x) && isFinished(x)))
      setLoaded(true)
    })
  }, [viewer?.uid, admin, since])
  return { tasks, loaded }
}

/**
 * Tasks closed between two days (inclusive, local), whatever day they were
 * planned for: the Closed view and its totals.
 */
export function useClosedTasks(viewer: AppUser | null | undefined, from: string, to: string) {
  const [tasks, setTasks] = useState<Task[]>([])
  const [loaded, setLoaded] = useState(false)
  const admin = isAdminRole(viewer)
  useEffect(() => {
    if (!viewer) return
    setLoaded(false)
    const start = new Date(from + 'T00:00:00').getTime()
    const end = new Date(to + 'T00:00:00').getTime() + 86400000 - 1
    const base = collection(db, 'tasks')
    const q = admin
      ? query(base, where('closedAt', '>=', start), where('closedAt', '<=', end), orderBy('closedAt'))
      : query(base, where('viewerUids', 'array-contains', viewer.uid),
          where('closedAt', '>=', start), where('closedAt', '<=', end), orderBy('closedAt'))
    return onSnapshot(q, snap => {
      // closedAt is cleared on reopen, so anything here is closed now.
      setTasks(snap.docs.map(d => ({ id: d.id, ...d.data() } as Task)).filter(x => isLive(x) && x.status === 'closed'))
      setLoaded(true)
    })
  }, [viewer?.uid, admin, from, to])
  return { tasks, loaded }
}

/**
 * After somebody's manager changes, their tasks' viewer lists still name the
 * old one. Rewrite them so the new manager sees the work and the old one stops.
 * Admin only (the rules let an admin edit any task); call it after the user
 * document has the new managerId, which the rules check against.
 */
export async function refreshTaskViewers(person: Pick<AppUser, 'uid' | 'managerId'>) {
  const snap = await getDocs(query(collection(db, 'tasks'), where('assigneeUid', '==', person.uid)))
  // A meeting stays the manager's alone whoever manages them.
  const docs = snap.docs.map(d => ({ id: d.id, ...d.data() } as Task)).filter(t => !t.kind)
  for (let i = 0; i < docs.length; i += 400) {
    const batch = writeBatch(db)
    docs.slice(i, i + 400).forEach(t =>
      batch.update(doc(db, 'tasks', t.id!), { viewerUids: viewersFor(person, t.reporterUid, t.addedUids) }))
    await batch.commit()
  }
  // Repeating tasks carry the same list, for the tasks they will make.
  const series = await getDocs(query(collection(db, 'task_series'), where('assigneeUid', '==', person.uid)))
  if (!series.empty) {
    const batch = writeBatch(db)
    series.docs.forEach(d => batch.update(d.ref, { viewerUids: viewersFor(person, d.data().reporterUid) }))
    await batch.commit()
  }
}

/** "drive.google.com" from a full address, for showing a link with no label. */
export const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url } }

/** A web address as typed, made whole: "canva.com/x" → "https://canva.com/x". Null if it is not one. */
export function normaliseUrl(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null
  const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`
  try { const u = new URL(withScheme); return u.hostname.includes('.') ? u.toString() : null } catch { return null }
}

export async function addLink(by: AppUser, t: Task, url: string, label?: string) {
  const now = Date.now()
  const batch = writeBatch(db)
  batch.set(doc(collection(db, 'tasks', t.id!, 'links')), {
    url, ...(label?.trim() ? { label: label.trim().slice(0, 120) } : {}), byUid: by.uid, byName: by.name, at: now,
  })
  historyLine(batch, t.id!, { action: 'linked', to: label?.trim() || hostOf(url), by: by.uid, byName: by.name, at: now })
  for (const uid of new Set([t.assigneeUid, t.reporterUid])) {
    if (uid !== by.uid) alertTo(batch, uid, 'task_comment', `${by.name} added a link to "${t.title}": ${label?.trim() || hostOf(url)}`, t.id!)
  }
  await batch.commit()
}

export async function removeLink(by: AppUser, t: Task, link: { id?: string; url: string; label?: string }) {
  const batch = writeBatch(db)
  batch.delete(doc(db, 'tasks', t.id!, 'links', link.id!))
  historyLine(batch, t.id!, { action: 'unlinked', to: link.label || hostOf(link.url), by: by.uid, byName: by.name, at: Date.now() })
  await batch.commit()
}

// ── Files ────────────────────────────────────────────────────────────────────
/**
 * Reference files on a task: a brief, a picture of what is wanted, a sheet of
 * figures. Who may see them is exactly who may see the task — storage.rules
 * reads the task's viewerUids — so a file is never wider than its task.
 *
 * Each file goes to Storage first and is recorded after, so a failed upload
 * leaves nothing on the task that points at nothing. The type is decided from
 * the extension, not from what the browser says: Windows calls a CSV an Excel
 * file and phones often send a HEIC photo with no type at all.
 */
export const MAX_FILE_BYTES = 15 * 1024 * 1024
export const MAX_FILES = 10

const FILE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  heic: 'image/heic', heif: 'image/heif',
  pdf: 'application/pdf',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
}
/** For `<input accept>`. Kept in step with storage.rules by being the same list. */
export const FILE_ACCEPT = Object.keys(FILE_TYPES).map(e => '.' + e).join(',')

const extOf = (name: string) => (name.split('.').pop() || '').toLowerCase()
export const fileTypeOf = (name: string): string | null => FILE_TYPES[extOf(name)] ?? null
export const isImageFile = (f: Pick<TaskFile, 'contentType'>) => f.contentType.startsWith('image/')

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * Sort picked files into those that can go and why the rest cannot. `room` is
 * how many more the task can take.
 */
export function checkFiles(files: File[], room: number): { ok: File[]; problems: string[] } {
  const ok: File[] = []
  const problems: string[] = []
  for (const file of files) {
    if (!fileTypeOf(file.name)) problems.push(`${file.name}: not a picture, PDF, Excel, Word, PowerPoint or text file`)
    else if (file.size > MAX_FILE_BYTES) problems.push(`${file.name}: ${sizeLabel(file.size)}, the limit is 15 MB`)
    else if (file.size === 0) problems.push(`${file.name}: the file is empty`)
    else if (ok.length >= room) problems.push(`${file.name}: a task takes ${MAX_FILES} files at most`)
    else ok.push(file)
  }
  return { ok, problems }
}

/** A name Storage and every OS will accept, keeping the extension. */
function safeName(name: string): string {
  const clean = name.replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '')
  return clean.length > 120 ? clean.slice(clean.length - 120) : clean || 'file'
}

/**
 * Upload files to a task and record them. Returns what failed, by name, so the
 * screen can say so; what worked is recorded even when something else did not.
 * `notify` is off when the files come with a new task, whose own alert already
 * says how many there are.
 */
/** Why an upload failed, in words a person can act on, with the code for whoever looks into it. */
function uploadProblem(e: unknown): string {
  const code = String((e as { code?: string })?.code ?? '')
  if (code === 'storage/unauthorized') return 'not allowed — the task may have changed hands, or the files list is full'
  if (code === 'storage/canceled') return 'cancelled'
  if (code === 'storage/retry-limit-exceeded' || !navigator.onLine) return 'the connection dropped'
  if (code === 'storage/quota-exceeded') return 'storage is full'
  return code ? `storage said ${code.replace('storage/', '')}` : 'unknown error'
}

export async function attachFiles(
  by: AppUser,
  t: Pick<Task, 'id' | 'title' | 'assigneeUid' | 'reporterUid'>,
  files: File[],
  opts: { notify: boolean; onFile?: (n: number, of: number) => void } = { notify: true },
): Promise<{ attached: number; failed: string[] }> {
  const done: { ref: ReturnType<typeof doc>; data: Omit<TaskFile, 'id'> }[] = []
  const failed: string[] = []
  for (const [i, file] of files.entries()) {
    opts.onFile?.(i + 1, files.length)
    const contentType = fileTypeOf(file.name)
    if (!contentType) { failed.push(file.name); continue }
    const ref = doc(collection(db, 'tasks', t.id!, 'files'))
    const path = `tasks/${t.id}/${ref.id}/${safeName(file.name)}`
    try {
      await uploadBytes(storageRef(storage, path), file, { contentType, customMetadata: { byUid: by.uid } })
      done.push({ ref, data: {
        name: file.name.slice(0, 200), path, size: file.size, contentType,
        byUid: by.uid, byName: by.name, at: Date.now(),
      } })
    } catch (e) {
      console.error('[tasks] upload failed', file.name, e)
      failed.push(`${file.name} (${uploadProblem(e)})`)
    }
  }
  if (done.length) {
    const batch = writeBatch(db)
    for (const d of done) {
      batch.set(d.ref, d.data)
      historyLine(batch, t.id!, { action: 'attached', to: d.data.name, by: by.uid, byName: by.name, at: d.data.at })
    }
    if (opts.notify) {
      const what = done.length === 1 ? done[0].data.name : `${done.length} files`
      for (const uid of new Set([t.assigneeUid, t.reporterUid])) {
        if (uid !== by.uid) alertTo(batch, uid, 'task_comment', `${by.name} attached ${what} to "${t.title}"`, t.id!)
      }
    }
    await batch.commit()
  }
  return { attached: done.length, failed }
}

/** Remove a file: the bytes, then the record. Already gone from Storage is fine. */
export async function removeFile(by: AppUser, t: Task, f: TaskFile) {
  try {
    await deleteObject(storageRef(storage, f.path))
  } catch (e: any) {
    if (e?.code !== 'storage/object-not-found') throw e
  }
  const batch = writeBatch(db)
  batch.delete(doc(db, 'tasks', t.id!, 'files', f.id!))
  historyLine(batch, t.id!, { action: 'detached', to: f.name, by: by.uid, byName: by.name, at: Date.now() })
  await batch.commit()
}

/** A task's files, oldest first, each with a URL to open it once one is to hand. */
export function useTaskFiles(taskId: string) {
  const [files, setFiles] = useState<(TaskFile & { url?: string })[]>([])
  useEffect(() => onSnapshot(collection(db, 'tasks', taskId, 'files'), snap => {
    const list = snap.docs.map(d => ({ id: d.id, ...d.data() } as TaskFile)).sort((a, b) => a.at - b.at)
    setFiles(prev => list.map(f => ({ ...f, url: prev.find(p => p.id === f.id)?.url })))
    // URLs carry a token and are fetched, not stored. Opened from a plain link
    // rather than window.open after an await, which phones block as a popup.
    list.forEach(f => getDownloadURL(storageRef(storage, f.path))
      .then(url => setFiles(cur => cur.map(c => c.id === f.id ? { ...c, url } : c)))
      .catch(() => { /* gone, or not ours to read: the row stays without a link */ }))
  }), [taskId])
  return files
}

/** "Meeting · with Ravi, Priya · at Sri Traders", or '' for an ordinary task. */
export function kindLabel(t: Pick<Task, 'kind' | 'withNames' | 'partyName'>): string {
  if (!t.kind) return ''
  const names = t.withNames ?? []
  const firsts = names.map(n => n.split(' ')[0])
  return [
    TASK_KIND_LABEL[t.kind],
    firsts.length ? `with ${firsts.length > 3 ? `${firsts.slice(0, 3).join(', ')} +${firsts.length - 3}` : firsts.join(', ')}` : '',
    t.partyName ? `at ${t.partyName}` : '',
  ].filter(Boolean).join(' · ')
}

/**
 * The follow-ups made from a meeting. A manager asks for the ones they can
 * see (they set every one, so they are a viewer); an admin asks for all.
 * Index: (followUpOf, viewerUids CONTAINS).
 */
/**
 * A task's sub-tasks that this person can see. Admins see them all.
 * Index: (parentId, viewerUids CONTAINS).
 */
export function useSubTasks(viewer: AppUser | null | undefined, parentId: string | undefined) {
  const [tasks, setTasks] = useState<Task[]>([])
  useEffect(() => {
    setTasks([])
    if (!viewer || !parentId) return
    const base = collection(db, 'tasks')
    const q = isAdminRole(viewer)
      ? query(base, where('parentId', '==', parentId))
      : query(base, where('parentId', '==', parentId), where('viewerUids', 'array-contains', viewer.uid))
    return onSnapshot(q, s => setTasks(s.docs.map(d => ({ id: d.id, ...d.data() } as Task))
      .sort((a, b) => a.createdAt - b.createdAt)), () => setTasks([]))
  }, [viewer, parentId])
  return tasks
}

/**
 * Another task, at a glance, for showing a link to it: its name and status if
 * this person may open it (the rules decide), 'hidden' if not, null while
 * loading or without an id.
 */
export type TaskGlance = { id: string; title: string; status: TaskStatus; assigneeName: string; meeting: boolean }
export function useTaskGlance(id: string | undefined): TaskGlance | 'hidden' | null {
  const [g, setG] = useState<TaskGlance | 'hidden' | null>(null)
  useEffect(() => {
    setG(null)
    if (!id) return
    return onSnapshot(doc(db, 'tasks', id), s => {
      if (!s.exists()) return setG('hidden')
      const d = s.data()
      setG({ id: s.id, title: String(d.title ?? ''), status: d.status, assigneeName: String(d.assigneeName ?? ''), meeting: !!d.kind })
    }, () => setG('hidden'))
  }, [id])
  return g
}

export const MAX_RELATIONS = 10
export const RELATION_LABEL: Record<TaskRelationType, string> = {
  related: 'Related to', blocked_by: 'Blocked by', blocks: 'Blocks',
}

/**
 * Link this task to another (or take a link off). Only this end is written
 * here; the server writes the other end, and moves a task newly blocked by
 * unfinished work to Blocked (functions/taskLinks.js).
 */
export async function setRelation(by: AppUser, t: Task, other: Pick<Task, 'id' | 'title'>, type: TaskRelationType, add: boolean) {
  const now = Date.now()
  const current = (t.relations ?? []).filter(r => r.id !== other.id || r.type !== type)
  // One link between two tasks: a new kind replaces the old one.
  const kept = add ? current.filter(r => r.id !== other.id) : current
  const next = add ? [...kept, { id: other.id!, type }] : kept
  if (add && next.length > MAX_RELATIONS) throw new Error(`At most ${MAX_RELATIONS} links on a task.`)
  if (add && other.id === t.id) throw new Error('A task cannot be linked to itself.')
  const batch = writeBatch(db)
  batch.update(doc(db, 'tasks', t.id!), { relations: next, updatedAt: now })
  historyLine(batch, t.id!, {
    action: add ? 'related' : 'unrelated', to: `${RELATION_LABEL[type].toLowerCase()} #${taskCode(other.id)}`,
    by: by.uid, byName: by.name, at: now,
  })
  await batch.commit()
}

export function useFollowUps(viewer: AppUser | null | undefined, meetingId: string | undefined) {
  const [tasks, setTasks] = useState<Task[]>([])
  useEffect(() => {
    if (!viewer || !meetingId) return
    const base = collection(db, 'tasks')
    const q = isAdminRole(viewer)
      ? query(base, where('followUpOf', '==', meetingId))
      : query(base, where('followUpOf', '==', meetingId), where('viewerUids', 'array-contains', viewer.uid))
    return onSnapshot(q, s => setTasks(s.docs.map(d => ({ id: d.id, ...d.data() } as Task))
      .sort((a, b) => a.createdAt - b.createdAt)), () => setTasks([]))
  }, [viewer, meetingId])
  return tasks
}

/** Every manager's meetings and days out between two dates, for an admin. Index: (kind, date). */
export function useMeetingTasks(enabled: boolean, from: string, to: string) {
  const [tasks, setTasks] = useState<Task[]>([])
  useEffect(() => {
    if (!enabled) { setTasks([]); return }
    return onSnapshot(query(collection(db, 'tasks'), where('kind', 'in', ['meeting', 'joint_field']),
      where('date', '>=', from), where('date', '<=', to)),
    s => setTasks(s.docs.map(d => ({ id: d.id, ...d.data() } as Task))), () => setTasks([]))
  }, [enabled, from, to])
  return tasks
}

/** Whether this person may delete the task: whoever set it, until it is closed (never a request: it is withdrawn); an admin, always. */
export const mayDelete = (viewer: AppUser, t: Pick<Task, 'reporterUid' | 'status' | 'request'>) =>
  isAdminRole(viewer) || (t.reporterUid === viewer.uid && t.status !== 'closed' && !t.request)

/**
 * Delete a task for good. Its files go first, from Storage and from the list,
 * while the task still exists for the rules to check against; then the task.
 * Comments, links and history stay behind unread — every read of them goes
 * through the task. The person it was for is told, unless that is you.
 */
export async function deleteTask(by: AppUser, t: Task) {
  const files = await getDocs(collection(db, 'tasks', t.id!, 'files'))
  for (const f of files.docs) {
    await deleteObject(storageRef(storage, String(f.data().path))).catch(() => {})
    await deleteDoc(f.ref).catch(() => {})
  }
  const batch = writeBatch(db)
  batch.delete(doc(db, 'tasks', t.id!))
  if (t.assigneeUid !== by.uid) {
    batch.set(doc(collection(db, 'alerts')), {
      type: 'task_deleted', message: `${by.name} deleted the task “${t.title}”`, relatedId: t.id,
      toUid: t.assigneeUid, url: '/?go=tasks', read: false, createdAt: Date.now(),
    })
  }
  await batch.commit()
}

/** The admins and super admins a manager may ask. */
export function askableAdmins(viewer: AppUser | null | undefined, people: AppUser[]): AppUser[] {
  if (viewer?.role !== 'sales_manager') return []
  return people.filter(u => u.status === 'approved' && (u.role === 'admin' || u.role === 'super_admin'))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export const REQUEST_NOTE_MAX = 500

/** The admin asked accepts (it becomes their task) or declines (with a reason). The manager is told. */
export async function answerRequest(by: AppUser, t: Task, answer: 'accepted' | 'declined', note?: string) {
  const now = Date.now()
  const batch = writeBatch(db)
  const reason = (note ?? '').trim().slice(0, REQUEST_NOTE_MAX)
  batch.update(doc(db, 'tasks', t.id!), {
    request: answer, requestAt: now, updatedAt: now, ...(answer === 'declined' ? { requestNote: reason } : {}),
  })
  historyLine(batch, t.id!, { action: 'request', to: answer, ...(reason ? { from: reason } : {}), by: by.uid, byName: by.name, at: now })
  alertTo(batch, t.reporterUid, 'task_request_reply', answer === 'accepted'
    ? `${by.name} accepted your request: ${t.title}`
    : `${by.name} declined your request: ${t.title} — ${reason}`, t.id!)
  await batch.commit()
}

/** The manager takes back a request nobody has answered yet. The admin is told. */
export async function withdrawRequest(by: AppUser, t: Task) {
  const now = Date.now()
  const batch = writeBatch(db)
  batch.update(doc(db, 'tasks', t.id!), { request: 'withdrawn', requestAt: now, updatedAt: now })
  historyLine(batch, t.id!, { action: 'request', to: 'withdrawn', by: by.uid, byName: by.name, at: now })
  alertTo(batch, t.assigneeUid, 'task_request', `${by.name} withdrew the request: ${t.title}`, t.id!)
  await batch.commit()
}

/**
 * Requests: for an admin, the ones waiting on them; for a manager, every one
 * they made, in any state. Index: (viewerUids CONTAINS, request).
 */
export function useRequests(viewer: AppUser | null | undefined) {
  const [tasks, setTasks] = useState<Task[]>([])
  useEffect(() => {
    if (!viewer || !(viewer.role === 'sales_manager' || isAdminRole(viewer))) { setTasks([]); return }
    const q = query(collection(db, 'tasks'), where('viewerUids', 'array-contains', viewer.uid),
      where('request', 'in', ['pending', 'accepted', 'declined', 'withdrawn']))
    return onSnapshot(q, s => setTasks(s.docs.map(d => ({ id: d.id, ...d.data() } as Task))
      .filter(x => isAdminRole(viewer) ? x.assigneeUid === viewer.uid && x.request === 'pending' : x.reporterUid === viewer.uid)
      .sort((a, b) => b.createdAt - a.createdAt)), () => setTasks([]))
  }, [viewer])
  return tasks
}

export const REQUEST_LABEL: Record<NonNullable<Task['request']>, string> = {
  pending: 'Waiting for an answer', accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn',
}
