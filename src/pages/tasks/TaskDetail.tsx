import { useEffect, useRef, useState } from 'react'
import { collection, doc } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isAdminRole, isFieldStaff } from '../../auth/permissions'
import type { Team } from '../../data/team'
import {
  STATUS_LABEL, WORKER_STATUSES, PRIORITY_LABEL, SOURCE_LABEL, isFinished, isOverdue, mayClose, sourceOf, statusLabelFor,
  useSubTasks, useTaskGlance, setRelation, RELATION_LABEL, MAX_RELATIONS,
  doneDay, enteredLater, changeDoneDay, moveTask, editTask, reassignTask, addComment, editComment, deleteComment, removeLink, hostOf,
  closeTask, reopenTask, toggleItem, addItems, removeItem, logTime, minutesLabel, overEstimate,
  type TaskGlance, checklistProgress, MAX_CHECKLIST, CHECKLIST_TEXT_MAX, taskCode, useFollowUps, kindLabel, mayDelete, deleteTask, isLive, answerRequest, withdrawRequest, REQUEST_LABEL, REQUEST_NOTE_MAX, mayBringIn, mentionsIn, MAX_BRING_IN, shareTask, useTaskSharing } from '../../data/tasks'
import { useSeries, stopSeries, repeatLabel } from '../../data/taskSeries'
import { useConfirm } from '../../hooks/useConfirm'
import { useDonePrompt } from '../../hooks/useDonePrompt'
import type { Task, TaskCallBack, TaskComment, TaskHistory, TaskLink, TaskPriority, TaskRelation, TaskRelationType } from '../../types'
import { PageHeader, Field, FormBox, GhostButton, IconButton, panelStyle, PrimaryButton, Note, ChipGroup, Eyebrow, inputStyle } from '../../components/ui'
import DateInput from '../../components/DateInput'
import RichText from '../../components/RichText'
import GrowingTextarea from '../../components/GrowingTextarea'
import CommentMenu from '../../components/CommentMenu'
import ActionMenu, { type MenuItem } from '../../components/ActionMenu'
import { Icon } from '../../components/icons'
import { toast, retoast } from '../../components/Toast'
import TaskPicker from '../../components/TaskPicker'
import { LabelChips, LabelPicker } from '../../components/TaskLabels'
import { useTaskLabels, labelsOf, setTaskLabels } from '../../data/taskLabels'
import { takeLinkedComment } from '../../utils/commentLink'
import CustomSelect from '../../components/CustomSelect'
import TaskForm, { assignableFor, ESTIMATE_OPTIONS } from './TaskForm'
import { useTaskGate } from '../../data/taskGate'
import TaskFiles from './TaskFiles'
import { localDateStr } from '../../utils/date'

const when = (at: number) => new Date(at).toLocaleString('en-IN',
  { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export default function TaskDetail({ id, team, onBack, onOpenTask, onLogCall }: {
  id: string; team: Team; onBack: () => void
  /** Log the call a call-back asks for. Absent where calls cannot be logged. */
  onLogCall?: (c: TaskCallBack) => void
  /** Open another task (a meeting's follow-up) in this one's place. */
  onOpenTask?: (id: string) => void
}) {
  const { appUser } = useAuth()
  const { locked, text: gateText } = useTaskGate(appUser)
  const { t } = useTheme()
  const [task, setTask] = useState<Task | null>(null)
  /** Gone: deleted. Closed off: there, but not one this person may read. */
  const [missing, setMissing] = useState<'' | 'gone' | 'closed_off'>('')
  const { labels: allLabels } = useTaskLabels()
  /** The labels being picked, while changing them. */
  const [labelDraft, setLabelDraft] = useState<string[] | null>(null)
  /** Which comment's link was just copied, and the comment a link pointed at. */
  const [sharedComment, setSharedComment] = useState<{ id: string; text: string } | null>(null)
  const [flashComment, setFlashComment] = useState('')
  const [missingComment, setMissingComment] = useState(false)
  const [commentsLoaded, setCommentsLoaded] = useState(false)
  const sharing = useTaskSharing()
  const followUps = useFollowUps(appUser, task?.id)
  const [addingFollowUp, setAddingFollowUp] = useState(false)
  // Sub-tasks (one level: a sub-task has none) and the parent of a sub-task.
  const subTasks = useSubTasks(appUser, task && !task.parentId ? task.id : undefined)
  const [addingSub, setAddingSub] = useState(false)
  const parent = useTaskGlance(task?.parentId)
  // Linking to another task.
  const [linking, setLinking] = useState(false)
  const [linkType, setLinkType] = useState<TaskRelationType>('related')
  const [linkPick, setLinkPick] = useState<Task | null>(null)
  const [declining, setDeclining] = useState(false)
  const [declineNote, setDeclineNote] = useState('')
  /** The task a follow-up came from: its number only, if not shared with this person. */
  const origin = useTaskGlance(task?.followUpOf)
  const [comments, setComments] = useState<TaskComment[]>([])
  const [history, setHistory] = useState<TaskHistory[]>([])
  const [links, setLinks] = useState<TaskLink[]>([])
  const [comment, setComment] = useState('')
  /** The comment being edited, and its text so far. */
  const [editingComment, setEditingComment] = useState<{ id: string; text: string } | null>(null)
  const [editing, setEditing] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  // Comments fold away like History; the choice is kept on this device.
  const [showComments, setShowComments] = useState(() => {
    try { return localStorage.getItem('oc-comments-hidden') !== '1' } catch { return true }
  })
  const toggleComments = () => setShowComments(v => {
    try { localStorage.setItem('oc-comments-hidden', v ? '1' : '0') } catch { /* private mode */ }
    return !v
  })
  const [draft, setDraft] = useState({ title: '', date: '', targetDate: '', priority: 'medium' as TaskPriority, notes: '', estimate: '' })
  const [step, setStep] = useState('')
  /** A checklist started from ⋯ (the section shows only once it has steps, or while starting one). */
  const [checklistOpen, setChecklistOpen] = useState(false)
  /** The comment box, opened by Add comment (and kept open while it holds a draft). */
  const [composing, setComposing] = useState(false)
  /**
   * The task's header (number, title, its line, status, ⋯) stays in view while
   * the task scrolls, just under the app's own top bar: its height is measured,
   * since it differs by screen and by the phone's notch.
   */
  const [barTop, setBarTop] = useState(0)
  const [stuck, setStuck] = useState(false)
  useEffect(() => {
    const bar = document.querySelector('header.oc-safe-top') as HTMLElement | null
    const measure = () => setBarTop(bar ? bar.getBoundingClientRect().height : 0)
    measure()
    const ro = bar && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (bar) ro?.observe(bar)
    const onScroll = () => setStuck(window.scrollY > 8)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => { ro?.disconnect(); window.removeEventListener('scroll', onScroll) }
  }, [])
  /** Opens the file picker of the Files section, which stays hidden until there are files. */
  const openFilePicker = useRef<(() => void) | null>(null)
  const [logMins, setLogMins] = useState<'' | '15' | '30' | '60' | '120'>('')
  /** Logging time, opened from ⋯. */
  const [timeOpen, setTimeOpen] = useState(false)
  const { modal, showConfirm, showDanger } = useConfirm()
  const { doneModal, askDone, askDoneDay } = useDonePrompt()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reopening, setReopening] = useState(false)
  const [reopenNote, setReopenNote] = useState('')

  const series = useSeries(task?.seriesId)
  // A shared link can reach somebody the task is not shared with: the rules
  // refuse the read, which must say so rather than leave a blank screen.
  useEffect(() => onSnapshot(doc(db, 'tasks', id), snap => {
    if (!snap.exists()) { setMissing('gone'); return }
    setMissing('')
    setTask({ id: snap.id, ...snap.data() } as Task)
  }, () => setMissing('closed_off')), [id])
  useEffect(() => {
    setCommentsLoaded(false)
    return onSnapshot(collection(db, 'tasks', id, 'comments'), snap => {
      setComments(snap.docs.map(d => ({ id: d.id, ...d.data() } as TaskComment)).sort((a, b) => a.at - b.at))
      setCommentsLoaded(true)
    })
  }, [id])
  // A comment's link (…&task=<id>&comment=<c>, read when the app started):
  // once the task and its comments are in, open the comments, scroll to that
  // one and light it up for a moment.
  const linkedComment = useRef<string | null>(null)
  useEffect(() => {
    // Kept if already taken: an effect can run twice (React's dev check, a remount).
    const c = takeLinkedComment(id)
    if (c) linkedComment.current = c
  }, [id])
  const taskReady = !!task
  useEffect(() => {
    const want = linkedComment.current
    if (!want || !commentsLoaded || !taskReady) return
    linkedComment.current = null
    setShowComments(true)
    if (!comments.some(c => c.id === want)) { setMissingComment(true); return }
    setFlashComment(want)
    // Wait for it to be drawn (the comments may have just been unfolded), then scroll.
    let tries = 0
    const seek = () => {
      const el = document.getElementById(`comment-${want}`)
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      else if (++tries < 120) requestAnimationFrame(seek)
    }
    requestAnimationFrame(seek)
    window.setTimeout(() => setFlashComment(f => f === want ? '' : f), 3500)
  }, [commentsLoaded, taskReady, comments])
  useEffect(() => onSnapshot(collection(db, 'tasks', id, 'links'), snap =>
    setLinks(snap.docs.map(d => ({ id: d.id, ...d.data() } as TaskLink)).sort((a, b) => a.at - b.at))), [id])
  useEffect(() => onSnapshot(collection(db, 'tasks', id, 'history'), snap =>
    setHistory(snap.docs.map(d => ({ id: d.id, ...d.data() } as TaskHistory)).sort((a, b) => b.at - a.at))), [id])

  if (!appUser) return null
  if (missing) return (
    <div data-testid="task-missing" style={{ padding: 20 }}>
      {/* The rules refuse a deleted task's read too (they check its people), so
          to everyone but an admin "deleted" and "not yours" look the same. */}
      <PageHeader eyebrow="Task" title={missing === 'gone' ? 'Not found' : 'Can’t open this task'}
        subtitle={missing === 'gone'
          ? 'It was deleted, or the link is not a whole one.'
          : 'It isn’t shared with you, or it was deleted. Ask whoever sent the link to add you: mentioning you in a comment on the task does that.'}
        onBack={onBack} />
    </div>
  )
  if (!task) return null

  // Mirrors firestore.rules. The person it is for moves it (To do … Done);
  // whoever set it edits it; their manager or an admin closes and reopens it.
  // Closed is read-only apart from comments, links, files and reopening.
  const isOwner = task.reporterUid === appUser.uid
  const closed = task.status === 'closed'
  // A request: the manager who asked never edits it; once accepted it is the
  // admin's, who edits and moves it like their own. Pending, declined or
  // withdrawn, nobody works it.
  const live = isLive(task)
  const isAssignee = task.assigneeUid === appUser.uid
  const canEdit = !closed && (task.request ? task.request === 'accepted' && isAssignee : isOwner)
  const canMove = isAssignee && !closed && live
  const closer = mayClose(appUser, team.byUid.get(task.assigneeUid), task.assigneeUid)
  const canClose = closer && task.status === 'done'
  const canReopen = closer && isFinished(task)
  // The checklist: ticked and added to by the person it is for, whoever set
  // it, and whoever closes their work (firestore.rules says the same).
  const canCheck = !closed && live && (isAssignee || (isOwner && !task.request) || closer)
  const items = task.checklist ?? []
  const openItems = items.filter(i => !i.done).length
  // Labels: the same people as the checklist (firestore.rules).
  const canLabel = !closed && live && (isAssignee || isOwner || closer)
  const taskLabels = labelsOf(task, allLabels)
  // A follow-up: anyone on the task who makes tasks at all. A meeting's, only
  // its manager (it is theirs alone).
  const mayFollowUp = !isFieldStaff(appUser) && !task.request && (task.kind ? isOwner : true)
  // Sub-tasks: under an ordinary task that is not one itself, by anyone on it who makes tasks.
  const mayAddSub = !isFieldStaff(appUser) && !task.parentId && !task.kind && !task.request && !closed && live
  const openSubs = Math.max(0, (task.subTotal ?? 0) - (task.subDone ?? 0))
  const subsWarning = openSubs > 0 ? `${openSubs} sub-task${openSubs === 1 ? ' is' : 's are'} still open.` : ''
  // Links to other tasks: the same people as labels and the checklist.
  const canRelate = !closed && live && (isAssignee || isOwner || closer)
  const relations = task.relations ?? []
  const canStopSeries = !!series?.active && (series.reporterUid === appUser.uid || closer)

  /**
   * Marking Done always asks first, with the day it was done. Steps or
   * sub-tasks still open are said above the date, and allowed.
   */
  const moveTo = async (s: Task['status']) => {
    let doneOn: string | null = null
    if (s === 'done') {
      doneOn = await askDone(task, [
        openItems > 0 ? `${openItems} of ${items.length} checklist steps are not ticked.` : '',
        subsWarning,
      ].filter(Boolean).join('\n') || undefined)
      if (!doneOn) return
    }
    await act(`Moving it to ${STATUS_LABEL[s]}`, `Moved to ${STATUS_LABEL[s]}`)(() => moveTask(appUser, task, s, doneOn ?? undefined))
  }
  /** People who may be named with @: everyone on the task but the writer. */
  const mentionable = task.viewerUids.filter(u => u !== appUser.uid)
    .map(uid => ({ uid, name: team.byUid.get(uid)?.name ?? (uid === task.assigneeUid ? task.assigneeName : uid === task.reporterUid ? task.reporterName : '') }))
    .filter(p => p.name)
  /**
   * People not on the task whom this writer may bring in by naming them: it
   * adds them to the task. Never on a meeting or a day out.
   */
  const outsiders = task.kind ? [] : team.approved
    .filter(u => !task.viewerUids.includes(u.uid) && mayBringIn(appUser, u))
    .map(u => ({ uid: u.uid, name: u.name }))
  const outsiderIds = new Set(outsiders.map(p => p.uid))
  /** Who posting this draft would add to the task. */
  const joining = mentionsIn(comment, outsiders)
  const addedNames = (task.addedUids ?? []).map(uid => team.byUid.get(uid)?.name).filter(Boolean)
  /** The half-typed "@Sa" at the end of the comment, if any, and who it could be. */
  const atMatch = /(^|\s)@([^@\n]{0,30})$/.exec(comment)
  const suggestions = atMatch
    ? [...mentionable, ...outsiders].filter(p => p.name.toLowerCase().startsWith(atMatch[2].toLowerCase()) && p.name.toLowerCase() !== atMatch[2].toLowerCase())
    : []
  const pickMention = (name: string) =>
    setComment(c => c.replace(/@([^@\n]{0,30})$/, `@${name} `))
  /** A comment's text with each @Name of someone on the task picked out. */
  const withMentions = (text: string) => {
    const names = [...mentionable.map(p => p.name), ...outsiders.map(p => p.name), appUser.name].sort((a, b) => b.length - a.length)
    if (!names.length) return text
    const esc = names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const parts = text.split(new RegExp(`(@(?:${esc.join('|')}))`, 'gi'))
    return parts.map((p, i) => i % 2 ? <span key={i} style={{ color: t.text, fontWeight: 500 }}>{p}</span> : p)
  }

  const run = async (fn: () => Promise<void>, say?: { doing: string; done: string }): Promise<boolean> => {
    setBusy(true); setError('')
    const id = toast(`${say?.doing ?? 'Saving'}…`, 'busy')
    // A slow connection: say so, rather than look stuck.
    const slow = window.setTimeout(() => retoast(id, `Still ${(say?.doing ?? 'saving').replace(/^./, c => c.toLowerCase())}… the connection is slow`), 5000)
    try { await fn(); toast(say?.done ?? 'Saved', 'ok'); return true } catch (e: any) {
      const msg = e?.code === 'permission-denied' ? 'That change was refused.' : 'Could not save that. Try again.'
      setError(msg); toast(msg, 'warn')
      return false
    } finally { window.clearTimeout(slow); setBusy(false) }
  }
  /** `act('Saving labels', 'Labels saved')(fn)`: run, with what it is doing shown. */
  const act = (doing: string, done: string) => (fn: () => Promise<void>) => run(fn, { doing, done })

  const describe = (h: TaskHistory) => {
    switch (h.action) {
      case 'created': return `created it for ${h.to}`
      case 'status': return `moved it from ${label(h.from as Task['status']) ?? h.from} to ${label(h.to as Task['status']) ?? h.to}${h.doneOn ? `, done on ${short(h.doneOn)}` : ''}`
      case 'done_date': return `changed the done date from ${short(h.from!)} to ${short(h.to!)}`
      case 'assigned': return `gave it to ${h.to} (was ${h.from})`
      case 'edited': return `changed the ${h.to}`
      case 'commented': return 'commented'
      case 'comment_edited': return 'edited a comment'
      case 'comment_deleted': return h.to ? `deleted a comment by ${h.to}` : 'deleted a comment'
      case 'labels': return h.to ? `set the labels: ${h.to}` : 'took the labels off'
      case 'related': return `linked it: ${h.to}`
      case 'unrelated': return `took a link off: ${h.to}`
      case 'linked': return `added a link: ${h.to}`
      case 'unlinked': return `removed a link: ${h.to}`
      case 'attached': return `attached ${h.to}`
      case 'detached': return `removed the file ${h.to}`
      case 'closed': return 'closed it'
      case 'reopened': return `reopened it: “${h.to}”`
      case 'checklist': return h.to ?? 'changed the checklist'
      case 'time': return `logged ${h.to}`
      case 'request': return h.to === 'withdrawn' ? 'withdrew the request' : `${h.to} the request${h.from ? `: “${h.from}”` : ''}`
      case 'shared': return `added ${h.to} to it`
    }
  }

  const reassignTo = assignableFor(appUser, team)
  const overdue = isOverdue(task, localDateStr())
  const label = (s: Task['status']) => statusLabelFor(appUser, s)
  const short = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
  const stamp = (at?: number | null) => at ? when(at) : ''

  /** Open one of the forms under Linked tasks (only one at a time) and bring it into view. */
  const openForm = (f: 'followup' | 'sub' | 'link') => {
    setAddingFollowUp(f === 'followup'); setAddingSub(f === 'sub'); setLinking(f === 'link')
    if (f !== 'link') { setLinkPick(null); setLinkType('related') }
    window.setTimeout(() => document.querySelector('[data-testid="task-linked-form"]')
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60)
  }
  const startEdit = () => {
    setDraft({ title: task.title, date: task.date, targetDate: task.targetDate ?? '', priority: task.priority, notes: task.notes ?? '',
      estimate: task.estimateMins ? String(task.estimateMins) : '' })
    setEditing(true)
    window.setTimeout(() => document.querySelector('[data-testid="task-edit"]')
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
  }
  const lockedWhy = 'Start your day first'
  /** Open the comment box: unfolds the comments if folded, and brings it into view. */
  const startComment = () => {
    if (!showComments) {
      setShowComments(true)
      try { localStorage.setItem('oc-comments-hidden', '0') } catch { /* private mode */ }
    }
    setComposing(true)
    window.setTimeout(() => document.querySelector('[data-testid="task-comments"]')
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60)
  }
  const mayLogTime = isAssignee && !closed && !task.logged
  /** Why this person cannot change the status (shown on hover), or '' if they can. */
  const statusWhy = canMove ? ''
    : closed ? (closer ? 'Closed. Reopen it to change the status.' : 'Closed. Only a manager or admin can reopen it.')
    : task.request && !live ? (task.request === 'pending' ? `Waiting for ${task.assigneeName} to accept it.` : `This request was ${task.request}.`)
    : !isAssignee ? `Only ${task.assigneeName} changes the status: it is their task.`
    : ''
  /** The status, by ⋯: a pill for everyone; a dropdown for the one who moves it. */
  const statusPill = (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '9px 14px', borderRadius: 999,
      border: `1px solid ${t.border2}`, fontSize: 14, fontWeight: 600, whiteSpace: 'nowrap',
      color: task.status === 'blocked' ? t.warn : t.text }}>
      <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, flexShrink: 0,
        background: task.status === 'blocked' ? t.warn : isFinished(task) ? t.text3 : task.status === 'todo' ? t.border2 : t.text }} />
      {label(task.status)}
      {canMove && <span aria-hidden style={{ fontSize: 11, color: t.text3 }}>▾</span>}
    </span>
  )
  const menu: MenuItem[] = []
  if (sharing) menu.push({ label: 'Share link', aria: 'Share a link to this task', go: async () => {
    const r = await shareTask(task)
    if (r === 'copied') toast('Link copied')
    else if (r === 'failed') toast('Could not copy the link', 'warn')
  } })
  menu.push({ label: 'Add comment', go: startComment, off: locked, offWhy: lockedWhy })
  if (canEdit && !editing) menu.push({ label: 'Edit', aria: 'Edit task', go: startEdit, off: locked, offWhy: lockedWhy })
  const scrollTo = (id: string) => window.setTimeout(() => document.querySelector(`[data-testid="${id}"]`)
    ?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60)
  if (canLabel && allLabels.length > 0 && !labelDraft)
    menu.push({ label: taskLabels.length ? 'Change labels' : 'Add labels', off: locked, offWhy: lockedWhy,
      go: () => { setLabelDraft(taskLabels.map(l => l.id)); scrollTo('task-label-section') } })
  if (canCheck && !checklistOpen)
    menu.push({ label: items.length ? 'Add a step' : 'Add checklist', go: () => { setChecklistOpen(true); scrollTo('task-checklist') },
      off: locked || items.length >= MAX_CHECKLIST, offWhy: locked ? lockedWhy : `Up to ${MAX_CHECKLIST} steps` })
  menu.push({ label: 'Attach files', go: () => openFilePicker.current?.(), off: locked, offWhy: lockedWhy })
  if (mayLogTime && !timeOpen)
    menu.push({ label: 'Log time', go: () => { setTimeOpen(true); scrollTo('task-time') }, off: locked, offWhy: lockedWhy })
  if (mayFollowUp) menu.push({ label: task.kind ? 'Add follow-up' : 'Create follow-up', go: () => openForm('followup'), off: locked, offWhy: lockedWhy })
  if (mayAddSub) menu.push({ label: 'Add sub-task', go: () => openForm('sub'), off: locked, offWhy: lockedWhy })
  if (canRelate && !task.kind) menu.push({ label: 'Link a task', go: () => openForm('link'),
    off: locked || relations.length >= MAX_RELATIONS, offWhy: locked ? lockedWhy : `Up to ${MAX_RELATIONS} links` })
  if (mayDelete(appUser, task)) menu.push({ label: 'Delete', aria: 'Delete task', danger: true, off: locked || busy, offWhy: lockedWhy,
    go: async () => {
      const others = task.assigneeUid !== appUser.uid ? ` ${task.assigneeName.split(' ')[0]} is told it was deleted.` : ''
      if (!await showDanger('Delete this task?',
        `“${task.title}” goes for good, with its comments, links and files. This cannot be undone.${others}`,
        'Delete task')) return
      await act('Deleting the task', 'Task deleted')(async () => { await deleteTask(appUser, task); onBack() })
    } })

  // Linked tasks: each group shows only when it has something in it.
  const byType = (k: TaskRelationType) => relations.filter(r => r.type === k)
  const hiddenSubs = Math.max(0, (task.subTotal ?? 0) - subTasks.length)
  const anyLinked = !!origin || !!parent || subTasks.length > 0 || hiddenSubs > 0 || followUps.length > 0 || relations.length > 0
  const linkedCount = (origin ? 1 : 0) + (parent ? 1 : 0) + Math.max(subTasks.length, task.subTotal ?? 0) + followUps.length + relations.length
  const formOpen = (addingFollowUp && mayFollowUp) || (addingSub && mayAddSub) || (linking && canRelate)
  const unlink = (r: TaskRelation) => canRelate
    ? () => act('Taking the link off', 'Link taken off')(() => setRelation(appUser, task, { id: r.id, title: '' }, r.type, false)) : undefined
  const taskRow = (f: Task) => (
    <button key={f.id} type="button" className="oc-row" disabled={!onOpenTask} onClick={() => onOpenTask?.(f.id!)}
      style={{ display: 'flex', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left',
        background: 'none', border: 'none', padding: '7px 0',
        cursor: onOpenTask ? 'pointer' : 'default', fontSize: 14, color: isFinished(f) ? t.text3 : t.text }}>
      <span style={{ textDecoration: isFinished(f) ? 'line-through' : 'none' }}>
        {f.title}<span style={{ color: t.text3, fontSize: 12 }}>{` · #${taskCode(f.id!)} · ${f.assigneeUid === appUser.uid ? 'you' : f.assigneeName}`}</span>
      </span>
      <span style={{ fontSize: 13, color: t.text2, whiteSpace: 'nowrap' }}>{label(f.status)}</span>
    </button>
  )

  return (
    <div data-testid="task-detail" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <div data-testid="task-header" style={{ position: 'sticky', top: barTop, zIndex: 40, background: t.bg,
        paddingBottom: 10, borderBottom: `1px solid ${stuck ? t.border : 'transparent'}`, transition: 'border-color .2s' }}>
      <PageHeader eyebrow={`Task #${taskCode(task.id)}`} title={task.title}
        subtitle={task.kind ? [task.date, kindLabel(task)].join(' · ') : task.request ? [
          `request from ${task.reporterName} to ${task.assigneeName}`,
          task.neededBy ? `hoped for by ${short(task.neededBy)}` : '',
          REQUEST_LABEL[task.request].toLowerCase(),
        ].filter(Boolean).join(' · ') : [
          task.date + (task.targetDate ? ` · target ${short(task.targetDate)}` : '') + (overdue ? ' · overdue' : ''),
          PRIORITY_LABEL[task.priority],
          `for ${task.assigneeName}`,
          task.reporterUid !== task.assigneeUid ? `set by ${task.reporterName}` : '',
          SOURCE_LABEL[sourceOf(task)],
          task.seriesId ? 'repeats' : '',
        ].filter(Boolean).join(' · ')}
        right={
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <div data-testid="task-status-control">
                {canMove ? (
                  <ActionMenu label={`Status: ${label(task.status)}`} trigger={statusPill}
                    disabled={locked || busy} disabledWhy={locked ? lockedWhy : undefined}
                    items={WORKER_STATUSES.map(st => ({ label: STATUS_LABEL[st], checked: st === task.status, go: () => moveTo(st) }))} />
                ) : (
                  <span aria-label={`Status: ${label(task.status)}. ${statusWhy}`} title={statusWhy}
                    style={{ cursor: 'help' }}>{statusPill}</span>
                )}
              </div>
              <ActionMenu items={menu} label="Task actions" testId="task-menu" />
            </div>
          </div>
        }
        onBack={onBack} />
      </div>
      {/* The task's own area: everything about it sits in one bordered box,
          the same shape as its card on the board. */}
      <div data-testid="task-area" style={{ margin: '14px 20px 24px', padding: '22px 20px',
        background: t.card, border: `1px solid ${t.cardBorder}`, borderRadius: 18, boxShadow: t.shadow,
        display: 'flex', flexDirection: 'column', gap: 26 }}>
        {locked && <Note tone="warn"><span data-testid="task-gate">{gateText}</span></Note>}
        {/* Before the day is started every control in here is off at once;
            files and links still open, being plain links. */}
        <fieldset disabled={locked} className="oc-task-sections" style={{ border: 'none', padding: 0, margin: 0, minWidth: 0,
          display: 'flex', flexDirection: 'column', gap: 26 }}>
        {task.notes && !editing && <div data-testid="task-description" style={{ fontSize: 14, color: t.text2, lineHeight: 1.6, overflowWrap: 'anywhere' }}><RichText text={task.notes} /></div>}

        {(task.completedAt || closed || task.reopenCount) ? (
          <div data-testid="task-closing" style={{ ...panelStyle(t), fontSize: 13, color: t.text2, lineHeight: 1.6 }}>
            {task.completedAt ? <div>Done {enteredLater(task) ? `${short(doneDay(task)!)} · entered ${stamp(task.completedAt)}` : stamp(task.completedAt)}
              {canMove && task.status === 'done' && (
                <> · <button type="button" className="oc-action" onClick={async () => {
                  const day = await askDoneDay(task)
                  if (day) await act('Saving the date', 'Date saved')(() => changeDoneDay(appUser, task, day))
                }} style={{ background: 'none', border: 'none', padding: '6px 0', font: 'inherit', color: t.text,
                  textDecoration: 'underline', cursor: 'pointer' }}>Change date</button></>
              )}
            </div> : null}
            {closed && <div>Closed by {task.closedByName} · {stamp(task.closedAt)}</div>}
            {task.reopenCount ? (
              <div style={{ color: t.warn }}>
                Reopened {task.reopenCount} time{task.reopenCount === 1 ? '' : 's'}
                {task.lastReopenNote ? ` · last time: “${task.lastReopenNote}”` : ''}
              </div>
            ) : null}
          </div>
        ) : null}

        {(canClose || canReopen) && (
          <div data-testid="close-reopen" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {canClose && (
                <PrimaryButton disabled={busy} onClick={async () => {
                  if (subsWarning && !await showConfirm('Close it?', `${subsWarning} Close this one anyway?`, 'Close anyway')) return
                  await act('Closing it', 'Closed')(() => closeTask(appUser, task))
                }}>Close</PrimaryButton>
              )}
              {canReopen && !reopening && (
                <GhostButton disabled={busy} onClick={() => setReopening(true)}>Reopen</GhostButton>
              )}
            </div>
            {reopening && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <Field label="Why is it going back?" hint="They see this. Required.">
                  <textarea rows={2} value={reopenNote} maxLength={500} onChange={e => setReopenNote(e.target.value)}
                    aria-label="Why is it going back"
                    style={{ ...inputStyle(t, { missing: !reopenNote.trim() }), resize: 'vertical', fontFamily: 'inherit' }} />
                </Field>
                <div style={{ display: 'flex', gap: 8 }}>
                  <PrimaryButton disabled={busy || !reopenNote.trim()} onClick={() => act('Reopening it', 'Reopened: back to In progress')(async () => {
                    await reopenTask(appUser, task, reopenNote); setReopening(false); setReopenNote('')
                  })}>Reopen to In progress</PrimaryButton>
                  <GhostButton onClick={() => { setReopening(false); setReopenNote('') }}>Cancel</GhostButton>
                </div>
              </div>
            )}
          </div>
        )}

        {(taskLabels.length > 0 || (labelDraft && canLabel)) && (
          <div data-testid="task-label-section" style={panelStyle(t)}>
            <div style={{ marginBottom: 8 }}><Eyebrow>Labels</Eyebrow></div>
            {labelDraft ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <LabelPicker all={allLabels} value={labelDraft} onChange={setLabelDraft} />
                <div style={{ display: 'flex', gap: 8 }}>
                  <GhostButton disabled={busy} onClick={() => act('Saving labels', 'Labels saved')(async () => {
                    await setTaskLabels(appUser, task, labelDraft, allLabels); setLabelDraft(null)
                  })}>Save labels</GhostButton>
                  <GhostButton onClick={() => setLabelDraft(null)}>Cancel</GhostButton>
                </div>
              </div>
            ) : (
              <LabelChips labels={taskLabels} size="normal" />
            )}
          </div>
        )}

        {(items.length > 0 || (checklistOpen && canCheck)) && (
          <div data-testid="task-checklist" style={panelStyle(t)}>
            <div style={{ marginBottom: 8 }}><Eyebrow>Checklist{items.length ? ` · ${checklistProgress(task)}` : ''}</Eyebrow></div>
            {items.map((i, n) => (
              <div key={i.id} style={{ display: 'flex', alignItems: 'center', gap: 10, borderTop: n ? `0.5px solid ${t.border}` : 'none', minHeight: 44, padding: '4px 0' }}>
                <button type="button" className="oc-action" role="checkbox" aria-checked={i.done}
                  aria-label={i.text} disabled={!canCheck || busy}
                  onClick={() => act('Saving the checklist', 'Checklist updated')(() => toggleItem(appUser, task, i.id))}
                  style={{ width: 22, height: 22, flexShrink: 0, borderRadius: 5, padding: 0, fontSize: 13, lineHeight: '20px',
                    cursor: canCheck ? 'pointer' : 'default', color: t.bg,
                    border: `0.5px solid ${i.done ? t.text2 : t.border2}`, background: i.done ? t.text2 : 'transparent' }}>
                  {i.done ? '✓' : ''}
                </button>
                <span style={{ flex: 1, minWidth: 0, padding: '8px 0' }}>
                  <span style={{ display: 'block', fontSize: 14, color: i.done ? t.text3 : t.text,
                    textDecoration: i.done ? 'line-through' : 'none' }}>{i.text}</span>
                  {i.done && i.doneByName && (
                    <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                      {i.doneByName}{i.doneAt ? ` · ${when(i.doneAt)}` : ''}
                    </span>
                  )}
                </span>
                {canCheck && (
                  <IconButton ariaLabel={`Remove “${i.text}”`} disabled={busy}
                    onClick={() => act('Removing the step', 'Step removed')(() => removeItem(appUser, task, i.id))}>✕</IconButton>
                )}
              </div>
            ))}
            {checklistOpen && canCheck && items.length < MAX_CHECKLIST && (
              <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <input value={step} onChange={e => setStep(e.target.value)} maxLength={CHECKLIST_TEXT_MAX}
                  autoFocus
                  onKeyUp={e => { if (e.key === 'Escape') { setChecklistOpen(false); setStep('') } }}
                  aria-label="New checklist step" placeholder={items.length ? 'Add a step' : 'Break it into steps'}
                  onKeyDown={e => { if (e.key === 'Enter' && step.trim()) { e.preventDefault(); act('Adding the step', 'Step added')(async () => { await addItems(appUser, task, [step]); setStep('') }) } }}
                  style={{ ...inputStyle(t), flex: '1 1 220px', width: 'auto' }} />
                <GhostButton disabled={busy || !step.trim()}
                  onClick={() => act('Adding the step', 'Step added')(async () => { await addItems(appUser, task, [step]); setStep('') })}>Add step</GhostButton>
                <GhostButton onClick={() => { setChecklistOpen(false); setStep('') }}>{items.length ? 'Done' : 'Cancel'}</GhostButton>
              </div>
            )}
          </div>
        )}

        {(task.estimateMins || task.spentMins || (timeOpen && mayLogTime)) && !task.logged ? (
          <div data-testid="task-time" style={panelStyle(t)}>
            <div style={{ marginBottom: 8 }}><Eyebrow>Time</Eyebrow></div>
            <div style={{ fontSize: 14, color: overEstimate(task) ? t.warn : t.text2 }}>
              {task.estimateMins ? `Estimated ${minutesLabel(task.estimateMins)}` : 'No estimate'}
              {' · '}
              {task.spentMins ? `${minutesLabel(task.spentMins)} spent` : 'nothing logged yet'}
              {overEstimate(task) ? ` · ${minutesLabel(task.spentMins! - task.estimateMins!)} over` : ''}
            </div>
            {timeOpen && mayLogTime && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
                <ChipGroup value={logMins} onChange={setLogMins}
                  options={[{ id: '15' as const, label: '15m' }, { id: '30' as const, label: '30m' },
                    { id: '60' as const, label: '1h' }, { id: '120' as const, label: '2h' }]} />
                <GhostButton disabled={busy || !logMins} onClick={() => act('Logging time', 'Time logged')(async () => {
                  await logTime(appUser, task, Number(logMins)); setLogMins(''); setTimeOpen(false)
                })}>Log time</GhostButton>
                <GhostButton onClick={() => { setTimeOpen(false); setLogMins('') }}>Cancel</GhostButton>
              </div>
            )}
          </div>
        ) : null}

        {task.request && (
          <div data-testid="task-request" style={{ ...panelStyle(t), display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Note tone={task.request === 'declined' ? 'warn' : 'plain'}>
              {task.request === 'pending'
                ? (isAssignee
                  ? `${task.reporterName} is asking you for this. Accept it and it becomes your task; decline it and say why.`
                  : `Waiting for ${task.assigneeName} to accept or decline it.`)
                : task.request === 'accepted' ? isAssignee ? `You accepted it${task.requestAt ? ` on ${when(task.requestAt)}` : ''}. It is your task now.` : `${task.assigneeName} accepted it${task.requestAt ? ` on ${when(task.requestAt)}` : ''}. It is their task now.`
                : task.request === 'declined' ? `${task.assigneeName} declined it: ${task.requestNote ?? ''}`
                : task.reporterUid === appUser.uid ? 'You withdrew it.' : `${task.reporterName} withdrew it.`}
            </Note>
            {task.request === 'pending' && isAssignee && (declining ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <textarea rows={2} value={declineNote} maxLength={REQUEST_NOTE_MAX} aria-label="Why you are declining"
                  onChange={e => setDeclineNote(e.target.value)} placeholder="Why you are declining — the manager sees this"
                  style={{ ...inputStyle(t), resize: 'vertical', fontFamily: 'inherit' }} />
                <div style={{ display: 'flex', gap: 8 }}>
                  <PrimaryButton disabled={busy || !declineNote.trim()} onClick={() => act('Declining', 'Request declined')(async () => {
                    await answerRequest(appUser, task, 'declined', declineNote); setDeclining(false); setDeclineNote('')
                  })}>Decline</PrimaryButton>
                  <GhostButton onClick={() => { setDeclining(false); setDeclineNote('') }}>Cancel</GhostButton>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 8 }}>
                <PrimaryButton disabled={busy} onClick={() => act('Accepting', 'Accepted: it is your task now')(() => answerRequest(appUser, task, 'accepted'))}>Accept</PrimaryButton>
                <GhostButton disabled={busy} onClick={() => setDeclining(true)}>Decline</GhostButton>
              </div>
            ))}
            {task.request === 'pending' && isOwner && (
              <div>
                <GhostButton disabled={busy} onClick={async () => {
                  if (await showConfirm('Withdraw this request?', `${task.assigneeName} is told you no longer need it.`, 'Withdraw'))
                    await act('Withdrawing', 'Request withdrawn')(() => withdrawRequest(appUser, task))
                }}>Withdraw</GhostButton>
              </div>
            )}
          </div>
        )}

        {/* A call-back: who to call, and the way to log it. Logging the call
            is what closes it (or moves it, if they are still interested). */}
        {task.callBack && (
          <div data-testid="task-call-back" style={{ ...panelStyle(t), display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Eyebrow>Call back</Eyebrow>
            <div style={{ fontSize: 14, color: t.text, lineHeight: 1.6 }}>
              {task.callBack.name}
              {task.callBack.phone && (
                <> · <a href={`tel:${task.callBack.phone}`} style={{ color: t.text }}>{task.callBack.phone}</a></>
              )}
              {task.callBack.area ? ` · ${task.callBack.area}` : ''}
              <div style={{ fontSize: 13, color: t.text3 }}>
                From {task.callBack.fromUid === appUser.uid ? 'your call' : `${task.callBack.fromName}’s call`}
                {task.callBack.leadId ? ' · a lead, not in Network yet' : ''}
              </div>
            </div>
            {onLogCall && task.assigneeUid === appUser.uid && !isFinished(task) && (
              <div>
                <PrimaryButton disabled={locked} onClick={() => onLogCall(task.callBack!)}>Log the call</PrimaryButton>
                <div style={{ fontSize: 12, color: t.text3, marginTop: 8, lineHeight: 1.6 }}>
                  {locked
                    ? 'Start your day first.'
                    : 'Logging it closes this, or moves it to the new day if they are still interested.'}
                </div>
              </div>
            )}
          </div>
        )}

        {series && (
          <div data-testid="task-series" style={{ ...panelStyle(t), fontSize: 13, color: t.text2, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>
              {series.active ? `Repeats: ${repeatLabel(series.repeat)}${series.endDate ? `, until ${short(series.endDate)}` : ''}`
                : `Stopped repeating${series.stoppedByName ? ` (${series.stoppedByName})` : ''}`}
            </span>
            {canStopSeries && (
              <GhostButton disabled={busy} onClick={async () => {
                if (await showConfirm('Stop repeating?', 'No more of these are made. The ones already made stay.', 'Stop repeating')) {
                  await act('Stopping the repeat', 'Stopped repeating')(() => stopSeries(appUser, series))
                }
              }}>Stop repeating</GhostButton>
            )}
          </div>
        )}

        {(anyLinked || formOpen) && (
          // Its own panel, tinted and lifted off the task's card, so every group
          // and any form opened here plainly belongs to Linked tasks.
          <div data-testid="task-relations" style={panelStyle(t)}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Icon name="link" size={15} stroke={2.2} />
              <Eyebrow>{linkedCount ? `Linked tasks · ${linkedCount}` : 'Linked tasks'}</Eyebrow>
            </div>
            {byType('blocked_by').length > 0 && (
              <LinkGroup title="Blocked by" testId="task-blocked-by">
                {(task.openBlockers ?? 0) > 0 && (
                  <div data-testid="task-waiting" style={{ margin: '4px 0 8px' }}>
                    <Note tone="warn">{`Waiting on ${task.openBlockers} unfinished task${task.openBlockers === 1 ? '' : 's'}. Its person is told when it is done.`}</Note>
                  </div>
                )}
                {byType('blocked_by').map(r => <RelatedRow key={r.id} rel={r} locked={locked} onOpenTask={onOpenTask} onRemove={unlink(r)} />)}
              </LinkGroup>
            )}
            {byType('blocks').length > 0 && (
              <LinkGroup title="Blocks" testId="task-blocks">
                {byType('blocks').map(r => <RelatedRow key={r.id} rel={r} locked={locked} onOpenTask={onOpenTask} onRemove={unlink(r)} />)}
              </LinkGroup>
            )}
            {parent && (
              <LinkGroup title="Sub-task of" testId="task-parent">
                <GlanceRow id={task.parentId!} glance={parent} onOpenTask={onOpenTask} />
              </LinkGroup>
            )}
            {(subTasks.length > 0 || hiddenSubs > 0) && (
              <LinkGroup testId="task-subtasks"
                title={`Sub-tasks · ${task.subDone ?? subTasks.filter(isFinished).length} of ${task.subTotal ?? subTasks.length} done`}>
                {subTasks.map(taskRow)}
                {hiddenSubs > 0 && (
                  <div style={{ fontSize: 13, color: t.text3, padding: '6px 0' }}>{`+${hiddenSubs} not shared with you`}</div>
                )}
              </LinkGroup>
            )}
            {origin && (
              <LinkGroup title={origin !== 'hidden' && origin.meeting ? 'Follow-up to the meeting' : 'Follow-up of'} testId="task-followup-of">
                <GlanceRow id={task.followUpOf!} glance={origin} onOpenTask={onOpenTask} />
              </LinkGroup>
            )}
            {followUps.length > 0 && (
              <LinkGroup title={`Follow-ups · ${followUps.length}`} testId="task-followups">
                {followUps.map(taskRow)}
              </LinkGroup>
            )}
            {byType('related').length > 0 && (
              <LinkGroup title="Related to" testId="task-related">
                {byType('related').map(r => <RelatedRow key={r.id} rel={r} locked={locked} onOpenTask={onOpenTask} onRemove={unlink(r)} />)}
              </LinkGroup>
            )}

            {formOpen && (
              <div data-testid="task-linked-form" className="oc-framed" style={{ marginTop: 16 }}>
                {addingFollowUp && mayFollowUp && (
                  <TaskForm team={team} followUpOf={task} defaultDate={localDateStr()}
                    defaultAssignee={task.kind ? undefined : task.assigneeUid}
                    onDone={() => setAddingFollowUp(false)} onCancel={() => setAddingFollowUp(false)} />
                )}
                {addingSub && mayAddSub && (
                  <TaskForm team={team} parentOf={task} defaultDate={localDateStr()} defaultAssignee={task.assigneeUid}
                    onDone={() => setAddingSub(false)} onCancel={() => setAddingSub(false)} />
                )}
                {linking && canRelate && (
                  <FormBox title="Link a task" sub="Both tasks show the link. Only people on the other task see what it is." testId="task-link-form">
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      <ChipGroup value={linkType} onChange={setLinkType}
                        options={(['related', 'blocked_by', 'blocks'] as TaskRelationType[]).map(k => ({ id: k, label: RELATION_LABEL[k] }))} />
                      <TaskPicker picked={linkPick} onPick={setLinkPick} label="Task to link"
                        exclude={[task.id!, ...relations.map(r => r.id)]} />
                      {linkType === 'blocked_by' && (
                        <div style={{ fontSize: 13, color: t.text3 }}>If that task is not finished, this one moves to Blocked.</div>
                      )}
                      <div style={{ display: 'flex', gap: 8 }}>
                        <GhostButton disabled={busy || !linkPick || relations.length >= MAX_RELATIONS} onClick={() => act('Linking', 'Linked')(async () => {
                          await setRelation(appUser, task, linkPick!, linkType, true)
                          setLinking(false); setLinkPick(null); setLinkType('related')
                        })}>Link</GhostButton>
                        <GhostButton onClick={() => { setLinking(false); setLinkPick(null) }}>Cancel</GhostButton>
                      </div>
                    </div>
                  </FormBox>
                )}
              </div>
            )}
          </div>
        )}

        {editing && (
          <FormBox title="Edit task" sub="Only you can change these, as the one who set it." testId="task-edit">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Field label="Task"><input value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} style={inputStyle(t)} /></Field>
            <Field label="Day"><DateInput type="date" value={draft.date} onChange={v => setDraft({ ...draft, date: v })} /></Field>
            <Field label="Target date (optional)" note="When it has to be finished by.">
              <DateInput type="date" value={draft.targetDate} min={draft.date} ariaLabel="Target date"
                onChange={v => setDraft({ ...draft, targetDate: v })} />
            </Field>
            <Field label="Priority">
              <ChipGroup value={draft.priority} onChange={p => setDraft({ ...draft, priority: p })}
                options={(['low', 'medium', 'high', 'urgent'] as TaskPriority[]).map(p => ({ id: p, label: PRIORITY_LABEL[p] }))} />
            </Field>
            <Field label="Estimate">
              <CustomSelect value={draft.estimate} onChange={v => setDraft({ ...draft, estimate: v })}
                options={ESTIMATE_OPTIONS.some(o => o.value === draft.estimate) ? ESTIMATE_OPTIONS
                  : [...ESTIMATE_OPTIONS, { value: draft.estimate, label: minutesLabel(Number(draft.estimate)) }]} />
            </Field>
            <Field label="Description">
              <GrowingTextarea value={draft.notes} onChange={v => setDraft({ ...draft, notes: v })} aria-label="Description"
                rows={3} style={{ ...inputStyle(t), fontFamily: 'inherit' }} />
            </Field>
            {reassignTo.length > 0 && (
              <Field label="For">
                <CustomSelect value={task.assigneeUid}
                  onChange={uid => {
                    const to = uid === appUser.uid ? appUser : reassignTo.find(u => u.uid === uid)
                    if (to) act('Handing it over', 'Handed over')(() => reassignTask(appUser, task, to))
                  }}
                  options={[appUser, ...reassignTo.filter(u => u.uid !== appUser.uid)]
                    .map(u => ({ value: u.uid, label: u.uid === appUser.uid ? `${u.name} (you)` : u.name }))} />
              </Field>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <PrimaryButton disabled={busy || !draft.title.trim() || (!!draft.targetDate && draft.targetDate < draft.date)} onClick={() => act('Saving your changes', 'Changes saved')(async () => {
                const patch: Record<string, unknown> = {}
                if (draft.title.trim() !== task.title) patch.title = draft.title.trim()
                if (draft.date !== task.date) patch.date = draft.date
                if (draft.targetDate !== (task.targetDate ?? '')) patch.targetDate = draft.targetDate || null
                if (draft.priority !== task.priority) patch.priority = draft.priority
                if (draft.notes.trim() !== (task.notes ?? '')) patch.notes = draft.notes.trim()
                if ((Number(draft.estimate) || 0) !== (task.estimateMins ?? 0)) patch.estimateMins = Number(draft.estimate) || null
                if (Object.keys(patch).length) await editTask(appUser, task, patch)
                setEditing(false)
              })}>Update</PrimaryButton>
              <GhostButton onClick={() => setEditing(false)}>Cancel</GhostButton>
            </div>
          </div>
          </FormBox>
        )}

        {error && <Note tone="warn">{error}</Note>}

        <TaskFiles task={task} openPicker={openFilePicker} />

        {/* Web links are no longer added here (paste them in the description or a
            comment, where they open); ones added before still show. */}
        {links.length > 0 && <div data-testid="task-links" style={panelStyle(t)}>
          <div style={{ marginBottom: 10 }}><Eyebrow>Links · {links.length}</Eyebrow></div>
          {links.map((l, n) => (
            <div key={l.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12,
              borderTop: n ? `0.5px solid ${t.border}` : 'none', padding: '9px 0' }}>
              <span style={{ minWidth: 0 }}>
                <a href={l.url} target="_blank" rel="noopener noreferrer"
                  style={{ display: 'block', fontSize: 14, color: t.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {l.label || hostOf(l.url)}
                </a>
                <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                  {hostOf(l.url)} · {l.byName} · {when(l.at)}
                </span>
              </span>
              {(l.byUid === appUser.uid || isOwner || isAdminRole(appUser)) && (
                <IconButton ariaLabel={`Remove link ${l.label || hostOf(l.url)}`} disabled={busy}
                  onClick={() => act('Removing the link', 'Link removed')(() => removeLink(appUser, task, l))}>✕</IconButton>
              )}
            </div>
          ))}
        </div>}

        {(comments.length > 0 || composing || !!comment || missingComment) && <div data-testid="task-comments" style={panelStyle(t)}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {/* Not a <button>: the day lock disables every button in this fieldset,
              and showing or hiding comments is reading, which stays open. */}
          <div role="button" tabIndex={0} className="oc-action" aria-expanded={showComments}
            aria-label={showComments ? 'Hide comments' : 'Show comments'}
            onClick={toggleComments}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleComments() } }}
            style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 44, cursor: 'pointer',
                     marginBottom: showComments ? 2 : 0, width: 'fit-content' }}>
            <span style={{ fontSize: 12, color: t.text3 }}>{showComments ? '▾' : '▸'}</span>
            <Eyebrow>{`Comments · ${comments.length}`}</Eyebrow>
          </div>
          {/* A quick way in, beside the heading; ⋯ → Add comment does the same. */}
          {!(composing || comment) && (
            <IconButton ariaLabel="Add comment" onClick={startComment}>＋</IconButton>
          )}
          </div>
          {showComments && (<>
          {missingComment && (
            <div data-testid="comment-missing" style={{ marginBottom: 10 }}>
              <Note tone="plain">The comment that link pointed at has been deleted.</Note>
            </div>
          )}
          {addedNames.length > 0 && (
            <div data-testid="task-added" style={{ fontSize: 13, color: t.text2, marginBottom: 10 }}>
              Also on it, by a mention: {addedNames.join(', ')}
            </div>
          )}
          {comments.map((c, n) => {
            const mine = c.byUid === appUser.uid
            const edit = editingComment?.id === c.id ? editingComment : null
            const open = !!edit
            return (
              <div key={c.id} id={`comment-${c.id}`} data-testid="task-comment"
                data-highlighted={flashComment === c.id ? 'true' : undefined}
                // Each comment hangs off its own small bar, inside the Comments bar.
                style={{ borderLeft: `2px solid ${flashComment === c.id ? t.border2 : t.bg3}`, padding: '6px 8px 6px 14px',
                         margin: `${n ? 12 : 6}px 0 0 4px`, borderRadius: '0 10px 10px 0',
                         background: flashComment === c.id ? t.bg3 : 'transparent', transition: 'background 0.6s, border-color 0.6s' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: t.text3 }}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    {c.byName} · {when(c.at)}{c.editedAt ? ' · edited' : ''}
                  </span>
                  {sharedComment?.id === c.id && (
                    <span role="status" data-testid="comment-share-status" style={{ color: t.text3 }}>{sharedComment?.text}</span>
                  )}
                  {!open && c.id && (
                    <CommentMenu
                      locked={locked}
                      onEdit={mine ? () => setEditingComment({ id: c.id!, text: c.text }) : undefined}
                      onShare={sharing ? async () => {
                        const r = await shareTask(task, c.id)
                        const text = r === 'copied' ? 'Link copied' : r === 'failed' ? 'Could not copy the link' : ''
                        setSharedComment(text ? { id: c.id!, text } : null)
                        if (text) window.setTimeout(() => setSharedComment(s => s?.id === c.id ? null : s), 2500)
                      } : undefined}
                      // Its writer, or an admin keeping the thread clean.
                      onDelete={mine || isAdminRole(appUser) ? async () => {
                        if (!await showDanger('Delete this comment?',
                          mine ? 'It goes for good. This cannot be undone.'
                               : `${c.byName}’s comment goes for good. This cannot be undone.`,
                          'Delete comment')) return
                        await act('Deleting the comment', 'Comment deleted')(() => deleteComment(appUser, task, c.id!, c.byName))
                      } : undefined} />
                  )}
                </div>
                {edit ? (
                  <div style={{ marginTop: 6 }}>
                    <GrowingTextarea value={edit.text} autoFocus aria-label="Edit comment text"
                      onChange={v => setEditingComment({ id: c.id!, text: v })}
                      style={{ ...inputStyle(t), fontFamily: 'inherit', width: '100%' }} />
                    <div style={{ display: 'flex', gap: 8, marginTop: 8, justifyContent: 'flex-end' }}>
                      <GhostButton onClick={() => setEditingComment(null)}>Cancel</GhostButton>
                      <GhostButton disabled={busy || !edit.text.trim() || edit.text.trim() === c.text}
                        onClick={() => act('Saving the comment', 'Comment saved')(async () => {
                          await editComment(appUser, task.id!, c.id!, edit.text); setEditingComment(null)
                        })}>Save</GhostButton>
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: 14, color: t.text2, marginTop: 3, lineHeight: 1.5, overflowWrap: 'anywhere' }}>
                    <RichText text={c.text} decorate={withMentions} />
                  </div>
                )}
              </div>
            )
          })}
          {suggestions.length > 0 && (
            <div data-testid="mention-suggestions" role="listbox" aria-label="People on this task"
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
              {suggestions.map(p => (
                <GhostButton key={p.uid} onClick={() => pickMention(p.name)}>
                  {`@${p.name}${outsiderIds.has(p.uid) ? ' · not on it yet' : ''}`}
                </GhostButton>
              ))}
            </div>
          )}
          {joining.length > 0 && (
            <div data-testid="mention-joining" style={{ marginTop: 10 }}>
              <Note tone={joining.length > MAX_BRING_IN ? 'warn' : 'plain'}>
                {joining.length > MAX_BRING_IN
                  ? `You can add at most ${MAX_BRING_IN} new people in one comment.`
                  : `Posting adds ${joining.map(uid => outsiders.find(p => p.uid === uid)?.name).join(', ')} to this task: they can open it, read it and comment, and are told.`}
              </Note>
            </div>
          )}
          {composing || comment ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 16 }}>
              <GrowingTextarea value={comment} onChange={setComment} aria-label="Comment" autoFocus
                onKeyDown={e => { if (e.key === 'Escape' && !comment.trim()) setComposing(false) }}
                placeholder={mentionable.length || outsiders.length ? 'Write a comment — type @ to mention someone' : 'Write a comment'}
                style={{ ...inputStyle(t), fontFamily: 'inherit' }} />
              <div style={{ display: 'flex', gap: 8 }}>
                <GhostButton disabled={busy || !comment.trim() || joining.length > MAX_BRING_IN} onClick={() => act('Posting', 'Comment posted')(async () => {
                  // Cleared and closed on the press, not when the server answers; put back if it fails.
                  const text = comment
                  setComment(''); setComposing(false)
                  try { await addComment(appUser, task, text, mentionable, outsiders) }
                  catch (e) { setComment(c => c || text); throw e }
                })}>Post</GhostButton>
                <GhostButton onClick={() => { setComment(''); setComposing(false) }}>Cancel</GhostButton>
              </div>
            </div>
          ) : null}
          </>)}
        </div>}

        {modal}
        {doneModal}
        </fieldset>
        {/* History: folded away until asked for. Outside the fieldset, so it
            still opens before the day is started. */}
        <div data-testid="task-history" style={panelStyle(t)}>
          <button type="button" className="oc-action" onClick={() => setShowHistory(v => !v)} aria-expanded={showHistory}
            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', minHeight: 44, display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 12, color: t.text3 }}>{showHistory ? '▾' : '▸'}</span>
            <Eyebrow>{`History · ${history.length}`}</Eyebrow>
          </button>
          {showHistory && history.map((h, n) => (
            <div key={h.id} style={{ fontSize: 13, color: t.text2, padding: '6px 0', borderTop: n ? `0.5px solid ${t.border}` : 'none' }}>
              <span style={{ color: t.text }}>{h.byName}</span> {describe(h)}
              <span style={{ color: t.text3 }}> · {when(h.at)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** A group under Linked tasks: a small heading and its rows. */
function LinkGroup({ title, testId, children }: { title: string; testId: string; children: React.ReactNode }) {
  const { t } = useTheme()
  return (
    <div data-testid={testId} style={{ marginTop: 12 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: t.text3, marginBottom: 4 }}>{title}</div>
      {children}
    </div>
  )
}

/** Another task at a glance: its title if this person may open it, else only its number. */
function GlanceRow({ id, glance: g, onOpenTask, menu }: {
  id: string; glance: TaskGlance | 'hidden' | null; onOpenTask?: (id: string) => void; menu?: React.ReactNode
}) {
  const { t } = useTheme()
  const hidden = g === 'hidden'
  const finished = g && g !== 'hidden' && isFinished({ status: g.status } as Task)
  return (
    <div data-testid="task-relation" style={{ display: 'flex', alignItems: 'center', gap: 10,
      padding: '8px 0', fontSize: 14 }}>
      {hidden || !g ? (
        <span style={{ flex: 1, color: t.text3 }}>{`#${taskCode(id)}`}{hidden ? ' · not shared with you' : ''}</span>
      ) : (
        <button type="button" className="oc-action" disabled={!onOpenTask} onClick={() => onOpenTask?.(g.id)}
          style={{ flex: 1, minWidth: 0, textAlign: 'left', background: 'none', border: 'none', padding: 0, font: 'inherit',
                   color: finished ? t.text3 : t.text, cursor: onOpenTask ? 'pointer' : 'default',
                   textDecoration: finished ? 'line-through' : 'none' }}>
          {g.title}<span style={{ color: t.text3, fontSize: 12 }}>{` · #${taskCode(g.id)} · ${g.assigneeName}`}</span>
        </button>
      )}
      {g && g !== 'hidden' && <span style={{ fontSize: 13, color: t.text2, whiteSpace: 'nowrap' }}>{STATUS_LABEL[g.status]}</span>}
      {menu}
    </div>
  )
}

/** A link made by hand (related, blocked by, blocks), with its own ⋯ to unlink it. */
function RelatedRow({ rel, locked, onOpenTask, onRemove }: {
  rel: TaskRelation; locked: boolean; onOpenTask?: (id: string) => void; onRemove?: () => void
}) {
  const g = useTaskGlance(rel.id)
  const code = taskCode(rel.id)
  return (
    <GlanceRow id={rel.id} glance={g} onOpenTask={onOpenTask}
      menu={onRemove && <ActionMenu label={`Link actions #${code}`}
        items={[{ label: 'Unlink', aria: `Unlink #${code}`, go: onRemove, off: locked, offWhy: 'Start your day first', danger: true }]} />} />
  )
}
