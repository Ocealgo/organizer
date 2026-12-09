import { useEffect, useState } from 'react'
import { collection, doc, getDocs, query, where, writeBatch, increment } from 'firebase/firestore'
import { db } from '../firebase'
import { onSnapshot } from './live'
import { isAdminRole, isFieldStaff } from '../auth/permissions'
import type { AppUser, Task, TaskStatus, TaskPriority, TaskHistory } from '../types'

/**
 * Tasks: Office work, dated to the day it shows up on.
 *
 * Every change is one batch: the task, a history line saying who did what,
 * and the alert, so none of the three can land without the others.
 * Field staff have no tasks; the rules refuse them too.
 */

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: 'To do', in_progress: 'In progress', in_review: 'In review', blocked: 'Blocked', done: 'Done',
}
export const STATUS_ORDER: TaskStatus[] = ['todo', 'in_progress', 'in_review', 'blocked', 'done']
export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent',
}

/** Does this person have a Tasks tab at all? */
export const hasTasks = (u?: AppUser | null) => !!u && u.status === 'approved' && !isFieldStaff(u)

/** [assignee, reporter, assignee's manager]: exactly what the rules expect. */
export function viewersFor(assignee: Pick<AppUser, 'uid' | 'managerId'>, reporterUid: string): string[] {
  return [...new Set([assignee.uid, reporterUid, ...(assignee.managerId ? [assignee.managerId] : [])])]
}

const url = (id: string) => `/?go=tasks&task=${id}`

function historyLine(batch: ReturnType<typeof writeBatch>, taskId: string, line: Omit<TaskHistory, 'id'>) {
  batch.set(doc(collection(db, 'tasks', taskId, 'history')), line)
}

function alertTo(batch: ReturnType<typeof writeBatch>, toUid: string, type: string, message: string, taskId: string) {
  batch.set(doc(collection(db, 'alerts')), {
    type, message, relatedId: taskId, toUid, url: url(taskId), read: false, createdAt: Date.now(),
  })
}

export async function createTask(by: AppUser, assignee: AppUser, f: {
  title: string; date: string; priority: TaskPriority; notes?: string
}): Promise<string> {
  const ref = doc(collection(db, 'tasks'))
  const now = Date.now()
  const batch = writeBatch(db)
  const task: Omit<Task, 'id'> = {
    title: f.title.trim(), date: f.date, status: 'todo', priority: f.priority,
    ...(f.notes?.trim() ? { notes: f.notes.trim() } : {}),
    assigneeUid: assignee.uid, assigneeName: assignee.name,
    reporterUid: by.uid, reporterName: by.name,
    viewerUids: viewersFor(assignee, by.uid),
    commentCount: 0, createdAt: now,
  }
  batch.set(ref, task)
  historyLine(batch, ref.id, { action: 'created', to: assignee.name, by: by.uid, byName: by.name, at: now })
  if (assignee.uid !== by.uid) {
    alertTo(batch, assignee.uid, 'task_assigned', `${by.name} gave you a task for ${f.date}: ${task.title}`, ref.id)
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

export async function moveTask(by: AppUser, t: Task, status: TaskStatus) {
  if (t.status === status) return
  const now = Date.now()
  const batch = writeBatch(db)
  batch.update(doc(db, 'tasks', t.id!), {
    status, updatedAt: now,
    completedAt: status === 'done' ? now : null,
  })
  historyLine(batch, t.id!, { action: 'status', from: t.status, to: status, by: by.uid, byName: by.name, at: now })
  // Only the owner moves a task; tell the person it is for.
  if (t.assigneeUid !== by.uid) {
    alertTo(batch, t.assigneeUid, 'task_status', `${by.name} moved "${t.title}" to ${STATUS_LABEL[status]}`, t.id!)
  }
  await batch.commit()
}

export async function editTask(by: AppUser, t: Task, patch: Partial<Pick<Task, 'title' | 'date' | 'priority' | 'notes'>>) {
  const now = Date.now()
  const batch = writeBatch(db)
  batch.update(doc(db, 'tasks', t.id!), { ...patch, updatedAt: now })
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
    viewerUids: viewersFor(to, t.reporterUid), updatedAt: now,
  })
  historyLine(batch, t.id!, { action: 'assigned', from: t.assigneeName, to: to.name, by: by.uid, byName: by.name, at: now })
  if (to.uid !== by.uid) {
    alertTo(batch, to.uid, 'task_assigned', `${by.name} gave you a task for ${t.date}: ${t.title}`, t.id!)
  }
  await batch.commit()
}

export async function addComment(by: AppUser, t: Task, text: string) {
  const body = text.trim()
  if (!body) return
  const now = Date.now()
  const batch = writeBatch(db)
  batch.set(doc(collection(db, 'tasks', t.id!, 'comments')), { text: body, byUid: by.uid, byName: by.name, at: now })
  batch.update(doc(db, 'tasks', t.id!), { commentCount: increment(1), updatedAt: now })
  historyLine(batch, t.id!, { action: 'commented', by: by.uid, byName: by.name, at: now })
  for (const uid of new Set([t.assigneeUid, t.reporterUid])) {
    if (uid !== by.uid) alertTo(batch, uid, 'task_comment', `${by.name} on "${t.title}": ${body.slice(0, 120)}`, t.id!)
  }
  await batch.commit()
}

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
      setTasks(snap.docs.map(d => ({ id: d.id, ...d.data() } as Task)))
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
  const docs = snap.docs.map(d => ({ id: d.id, ...d.data() } as Task))
  for (let i = 0; i < docs.length; i += 400) {
    const batch = writeBatch(db)
    docs.slice(i, i + 400).forEach(t =>
      batch.update(doc(db, 'tasks', t.id!), { viewerUids: viewersFor(person, t.reporterUid) }))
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
