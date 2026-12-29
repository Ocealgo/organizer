import { useEffect, useRef, useState } from 'react'
import { collection, collectionGroup, getDoc, query, where, doc, setDoc, type DocumentReference } from 'firebase/firestore'
import { localDateStr } from '../utils/date'
import { db } from '../firebase'
import { onSnapshot } from './live'
import type { AppUser, TaskStatus, TaskKind } from '../types'
import { TASK_KIND_LABEL } from '../types'
import { STATUS_LABEL } from './tasks'

/**
 * What somebody did on one day, read from the history lines they wrote:
 * tasks (tasks/{id}/history) and monthly plans (monthly_plans/{id}/history).
 * Nothing is copied: the list is read live, so it is always what happened,
 * and only lines stamped on that day count.
 *
 * Index: collection group `history` on (by, at). firestore.rules lets
 * anyone read the history lines they wrote themselves, and an admin any.
 */
export interface DayAction {
  id: string
  kind: 'task' | 'plan'
  parentId: string
  /** The task's title, or "Rahul's December plan". */
  title: string
  /** Who the task is for, or whose plan it is. */
  forName?: string
  forUid?: string
  /** A meeting or a day out with a rep, rather than an ordinary task. */
  taskKind?: TaskKind
  action: string
  /** The local day it happened on, YYYY-MM-DD. */
  date: string
  from?: string
  to?: string
  /** Marked Done for an earlier day: that day. */
  doneOn?: string
  note?: string
  at: number
}

const dayBounds = (date: string) => {
  const start = new Date(date + 'T00:00:00').getTime()
  return { start, end: start + 86400000 - 1 }
}

const shortDay = (iso: string) =>
  new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

const monthName = (m: string) =>
  new Date(m + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long' })

export function useDayActions(uid: string | undefined, date: string) {
  return useActionsBetween(uid, date, date)
}

/** Every action by `uid` from the start of `from` to the end of `to`, each with its day. */
export function useActionsBetween(uid: string | undefined, from: string, to: string) {
  const [actions, setActions] = useState<DayAction[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Task and plan documents, fetched once each: a day touches the same few again and again. */
  const parents = useRef(new Map<string, Promise<Record<string, any> | null>>())

  useEffect(() => {
    if (!uid) return
    setLoaded(false); setError(null)
    const start = dayBounds(from).start
    const end = dayBounds(to).end
    const q = query(collectionGroup(db, 'history'),
      where('by', '==', uid), where('at', '>=', start), where('at', '<=', end))
    let alive = true
    const parent = (ref: DocumentReference) => {
      if (!parents.current.has(ref.path)) {
        parents.current.set(ref.path, getDoc(ref).then(s => s.exists() ? s.data() : null).catch(() => null))
      }
      return parents.current.get(ref.path)!
    }
    const unsub = onSnapshot(q, async snap => {
      const rows = await Promise.all(snap.docs.map(async d => {
        const p = d.ref.parent.parent
        if (!p) return null
        const kind = p.parent.id === 'tasks' ? 'task' : p.parent.id === 'monthly_plans' ? 'plan' : null
        if (!kind) return null
        const data = await parent(p)
        const h = d.data()
        // Made by the nightly schedule, not by them; or a task since deleted.
        if (h.auto || (kind === 'task' && !data)) return null
        const title = kind === 'task'
          ? (data?.title ?? 'A task')
          : data ? `${data.uid === uid ? 'your' : `${String(data.name ?? '').split(' ')[0]}'s`} ${monthName(data.month)} plan` : 'a plan'
        return {
          id: d.id, kind, parentId: p.id, title,
          forName: kind === 'task' ? data?.assigneeName : data?.name,
          forUid: kind === 'task' ? data?.assigneeUid : data?.uid,
          ...(kind === 'task' && data?.kind ? { taskKind: data.kind as TaskKind } : {}),
          action: h.action, date: localDateStr(new Date(h.at)), from: h.from, to: h.to, doneOn: h.doneOn, note: h.note, at: h.at,
        } as DayAction
      }))
      if (!alive) return
      setActions(rows.filter((r): r is DayAction => !!r).sort((a, b) => a.at - b.at))
      setLoaded(true)
    }, e => { if (alive) { setError(e.message); setLoaded(true) } })
    return () => { alive = false; unsub() }
  }, [uid, from, to])

  return { actions, loaded, error }
}

/** One line of the summary: "Moved to In progress", and the tasks it applies to. */
export interface DayLine {
  key: string
  label: string
  items: { id: string; kind: 'task' | 'plan'; text: string }[]
}

/**
 * The day's actions, grouped by what was done rather than listed by time, so
 * a long day reads as a handful of lines. Each task appears once per line.
 */
export function summarise(actions: DayAction[], me: Pick<AppUser, 'uid'>): DayLine[] {
  const lines = new Map<string, DayLine>()
  const add = (key: string, label: string, a: DayAction, text: string) => {
    const line = lines.get(key) ?? { key, label, items: [] }
    if (!line.items.some(i => i.id === a.parentId && i.text === text)) line.items.push({ id: a.parentId, kind: a.kind, text })
    lines.set(key, line)
  }
  const forWhom = (a: DayAction) => a.forUid && a.forUid !== me.uid && a.forName ? ` for ${a.forName.split(' ')[0]}` : ''
  const quoted = (a: DayAction) => `“${a.title}”`

  for (const a of actions) {
    if (a.kind === 'plan') {
      const what: Record<string, string> = {
        submitted: 'Sent for approval', approved: 'Approved', returned: 'Sent back', trimmed: 'Trimmed',
        month_submitted: 'Submitted the month', month_returned: 'Sent the month back', closed: 'Closed the month',
      }
      add(`plan_${a.action}`, `Plans · ${what[a.action] ?? a.action}`, a, a.title)
      continue
    }
    switch (a.action) {
      case 'created':
        if (a.taskKind) add('meeting', 'Meetings and days out', a, `${TASK_KIND_LABEL[a.taskKind]}: ${quoted(a)}`)
        else add('created', 'Created', a, quoted(a) + forWhom(a))
        break
      case 'status': {
        const to = a.to as TaskStatus
        add(`status_${to}`, to === 'done' ? 'Marked done' : `Moved to ${STATUS_LABEL[to] ?? to}`, a,
          quoted(a) + forWhom(a) + (a.doneOn ? `, done on ${shortDay(a.doneOn)}` : ''))
        break
      }
      case 'closed': add('closed', 'Closed', a, quoted(a) + forWhom(a)); break
      case 'reopened': add('reopened', 'Reopened', a, `${quoted(a)}${a.to ? `: ${a.to}` : ''}`); break
      case 'commented': add('commented', 'Commented on', a, quoted(a)); break
      case 'time': add('time', 'Logged time', a, `${a.to} on ${quoted(a)}`); break
      case 'checklist': add('checklist', 'Changed checklists', a, quoted(a)); break
      case 'assigned': add('assigned', 'Handed over', a, `${quoted(a)} to ${a.to}`); break
      case 'done_date': add('done_date', 'Changed the done date', a, `${quoted(a)}${a.to ? ` to ${shortDay(a.to)}` : ''}`); break
      case 'edited': add('edited', 'Edited', a, quoted(a)); break
      case 'linked': case 'attached': add('added', 'Added links or files to', a, quoted(a)); break
      case 'unlinked': case 'detached': add('removed', 'Removed links or files from', a, quoted(a)); break
      case 'request': {
        const what: Record<string, string> = { accepted: 'Accepted requests', declined: 'Declined requests', withdrawn: 'Withdrew requests' }
        if (a.to && what[a.to]) add(`request_${a.to}`, what[a.to], a, quoted(a))
        break
      }
    }
  }
  // Most telling first: what was finished and closed, then started, then the rest.
  const order = ['meeting', 'status_done', 'closed', 'reopened', 'created', 'status_in_progress', 'status_in_review', 'status_blocked',
    'status_todo', 'request_accepted', 'request_declined', 'request_withdrawn', 'time', 'assigned', 'commented', 'checklist', 'done_date', 'edited', 'added', 'removed']
  const rank = (k: string) => { const i = order.indexOf(k); return i < 0 ? (k.startsWith('plan_') ? order.length + 1 : order.length) : i }
  return [...lines.values()].sort((a, b) => rank(a.key) - rank(b.key))
}

// ── A note on the day ────────────────────────────────────────────────────────
/** day_notes/{uid}_{date}: what the day's list cannot show, in their words. */
export const DAY_NOTE_MAX = 2000

export function useDayNote(uid: string | undefined, date: string) {
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    if (!uid) return
    setNote(null)
    return onSnapshot(doc(db, 'day_notes', `${uid}_${date}`),
      s => setNote(s.exists() ? String(s.data().note ?? '') : ''), () => setNote(''))
  }, [uid, date])
  return note
}

export const saveDayNote = (me: AppUser, date: string, note: string) =>
  setDoc(doc(db, 'day_notes', `${me.uid}_${date}`), {
    uid: me.uid, name: me.name, date, note: note.trim().slice(0, DAY_NOTE_MAX), updatedAt: Date.now(),
  })

/**
 * Someone's day notes between two dates, by day. Their own only (the rules
 * let a person read the notes with their uid). Index: (uid, date).
 */
export function useDayNotesBetween(uid: string | undefined, from: string, to: string) {
  const [notes, setNotes] = useState<Map<string, string>>(new Map())
  useEffect(() => {
    if (!uid) return
    return onSnapshot(query(collection(db, 'day_notes'), where('uid', '==', uid),
      where('date', '>=', from), where('date', '<=', to)),
    s => setNotes(new Map(s.docs.map(d => [String(d.data().date), String(d.data().note ?? '')] as [string, string])
      .filter(([, n]) => n.trim()))), () => setNotes(new Map()))
  }, [uid, from, to])
  return notes
}
