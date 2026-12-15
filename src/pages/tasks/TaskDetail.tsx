import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { collection, doc } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isAdminRole } from '../../auth/permissions'
import type { Team } from '../../data/team'
import {
  STATUS_LABEL, WORKER_STATUSES, PRIORITY_LABEL, SOURCE_LABEL, isFinished, isOverdue, mayClose, sourceOf, statusLabelFor,
  moveTask, editTask, reassignTask, addComment, editComment, deleteComment, addLink, removeLink, hostOf, normaliseUrl,
  closeTask, reopenTask, toggleItem, addItems, removeItem, logTime, minutesLabel, overEstimate,
  checklistProgress, MAX_CHECKLIST, CHECKLIST_TEXT_MAX, taskCode, useFollowUps, kindLabel, mayDelete, deleteTask, isLive, answerRequest, withdrawRequest, REQUEST_LABEL, REQUEST_NOTE_MAX, mayBringIn, mentionsIn, MAX_BRING_IN, shareTask, useTaskSharing } from '../../data/tasks'
import { useSeries, stopSeries, repeatLabel } from '../../data/taskSeries'
import { useConfirm } from '../../hooks/useConfirm'
import type { Task, TaskCallBack, TaskComment, TaskHistory, TaskLink, TaskPriority } from '../../types'
import { PageHeader, Field, FormBox, GhostButton, PrimaryButton, Note, ChipGroup, Eyebrow, inputStyle } from '../../components/ui'
import DateInput from '../../components/DateInput'
import RichText from '../../components/RichText'
import CommentMenu from '../../components/CommentMenu'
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
  const [shared, setShared] = useState('')
  const { labels: allLabels } = useTaskLabels()
  /** The labels being picked, while changing them. */
  const [labelDraft, setLabelDraft] = useState<string[] | null>(null)
  /** Which comment's link was just copied, and the comment a link pointed at. */
  const [sharedComment, setSharedComment] = useState<{ id: string; text: string } | null>(null)
  const [flashComment, setFlashComment] = useState('')
  const [missingComment, setMissingComment] = useState(false)
  const [commentsLoaded, setCommentsLoaded] = useState(false)
  const sharing = useTaskSharing()
  const followUps = useFollowUps(appUser, task?.kind ? task.id : undefined)
  const [addingFollowUp, setAddingFollowUp] = useState(false)
  const [declining, setDeclining] = useState(false)
  const [declineNote, setDeclineNote] = useState('')
  /** The meeting a follow-up came from, for those who may read it (its manager, admins). */
  const [meetingOf, setMeetingOf] = useState<{ id: string; title: string } | null>(null)
  const meetingId = task?.followUpOf && appUser && (task.reporterUid === appUser.uid || isAdminRole(appUser))
    ? task.followUpOf : undefined
  useEffect(() => {
    setMeetingOf(null)
    if (!meetingId) return
    return onSnapshot(doc(db, 'tasks', meetingId),
      s => setMeetingOf(s.exists() ? { id: s.id, title: String(s.data().title ?? '') } : null), () => setMeetingOf(null))
  }, [meetingId])
  const [comments, setComments] = useState<TaskComment[]>([])
  const [history, setHistory] = useState<TaskHistory[]>([])
  const [links, setLinks] = useState<TaskLink[]>([])
  const [linkUrl, setLinkUrl] = useState('')
  const [linkLabel, setLinkLabel] = useState('')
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
  const [logMins, setLogMins] = useState<'' | '15' | '30' | '60' | '120'>('')
  const { modal, showConfirm, showDanger } = useConfirm()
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
  const canStopSeries = !!series?.active && (series.reporterUid === appUser.uid || closer)

  /** Marking Done with steps unticked is allowed, after asking. */
  const moveTo = async (s: Task['status']) => {
    if (s === 'done' && openItems > 0
      && !await showConfirm('Mark it done?', `${openItems} of ${items.length} checklist steps are not ticked.`, 'Mark done')) return
    await run(() => moveTask(appUser, task, s))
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

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await fn() } catch (e: any) {
      setError(e?.code === 'permission-denied' ? 'That change was refused.' : 'Could not save that. Try again.')
    } finally { setBusy(false) }
  }

  const describe = (h: TaskHistory) => {
    switch (h.action) {
      case 'created': return `created it for ${h.to}`
      case 'status': return `moved it from ${label(h.from as Task['status']) ?? h.from} to ${label(h.to as Task['status']) ?? h.to}`
      case 'assigned': return `gave it to ${h.to} (was ${h.from})`
      case 'edited': return `changed the ${h.to}`
      case 'commented': return 'commented'
      case 'comment_edited': return 'edited a comment'
      case 'comment_deleted': return h.to ? `deleted a comment by ${h.to}` : 'deleted a comment'
      case 'labels': return h.to ? `set the labels: ${h.to}` : 'took the labels off'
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

  return (
    <div data-testid="task-detail" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow={`Task #${taskCode(task.id)} · ${label(task.status)}`} title={task.title}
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
        right={sharing &&
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
            <GhostButton ariaLabel="Share a link to this task" onClick={async () => {
              const r = await shareTask(task)
              setShared(r === 'copied' ? 'Link copied' : r === 'failed' ? 'Could not copy the link' : '')
              if (r === 'copied') window.setTimeout(() => setShared(''), 2500)
            }}>Share</GhostButton>
            {shared && <span data-testid="task-share-status" role="status"
              style={{ fontSize: 12, color: t.text3 }}>{shared}</span>}
          </div>
        }
        onBack={onBack} />
      {/* The task's own area: everything about it sits in one bordered box,
          the same shape as its card on the board. */}
      <div data-testid="task-area" style={{ margin: '24px 20px', padding: '22px 20px',
        background: t.card, border: `1px solid ${t.cardBorder}`, borderRadius: 18, boxShadow: t.shadow,
        display: 'flex', flexDirection: 'column', gap: 28 }}>
        {locked && <Note tone="warn"><span data-testid="task-gate">{gateText}</span></Note>}
        {/* Before the day is started every control in here is off at once;
            files and links still open, being plain links. */}
        <fieldset disabled={locked} style={{ border: 'none', padding: 0, margin: 0, minWidth: 0,
          display: 'flex', flexDirection: 'column', gap: 28 }}>
        {task.notes && !editing && <div style={{ fontSize: 14, color: t.text2, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{task.notes}</div>}

        {(task.completedAt || closed || task.reopenCount) ? (
          <div data-testid="task-closing" style={{ fontSize: 13, color: t.text2, lineHeight: 1.6 }}>
            {task.completedAt ? <div>Done {stamp(task.completedAt)}</div> : null}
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
                <PrimaryButton disabled={busy} onClick={() => run(() => closeTask(appUser, task))}>Close</PrimaryButton>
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
                  <PrimaryButton disabled={busy || !reopenNote.trim()} onClick={() => run(async () => {
                    await reopenTask(appUser, task, reopenNote); setReopening(false); setReopenNote('')
                  })}>Reopen to In progress</PrimaryButton>
                  <GhostButton onClick={() => { setReopening(false); setReopenNote('') }}>Cancel</GhostButton>
                </div>
              </div>
            )}
          </div>
        )}

        {(taskLabels.length > 0 || (canLabel && allLabels.length > 0)) && (
          <div data-testid="task-label-section">
            <div style={{ marginBottom: 8 }}><Eyebrow>Labels</Eyebrow></div>
            {labelDraft ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <LabelPicker all={allLabels} value={labelDraft} onChange={setLabelDraft} />
                <div style={{ display: 'flex', gap: 8 }}>
                  <GhostButton disabled={busy} onClick={() => run(async () => {
                    await setTaskLabels(appUser, task, labelDraft, allLabels); setLabelDraft(null)
                  })}>Save labels</GhostButton>
                  <GhostButton onClick={() => setLabelDraft(null)}>Cancel</GhostButton>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                {taskLabels.length ? <LabelChips labels={taskLabels} size="normal" />
                  : <span style={{ fontSize: 13, color: t.text3 }}>None yet</span>}
                {canLabel && allLabels.length > 0 && (
                  <GhostButton onClick={() => setLabelDraft(taskLabels.map(l => l.id))}>
                    {taskLabels.length ? 'Change' : 'Add labels'}
                  </GhostButton>
                )}
              </div>
            )}
          </div>
        )}

        {(items.length > 0 || canCheck) && (
          <div data-testid="task-checklist">
            <div style={{ marginBottom: 8 }}><Eyebrow>Checklist{items.length ? ` · ${checklistProgress(task)}` : ''}</Eyebrow></div>
            {items.map(i => (
              <div key={i.id} style={{ display: 'flex', alignItems: 'center', gap: 10, borderTop: `0.5px solid ${t.border}`, minHeight: 44 }}>
                <button type="button" className="oc-action" role="checkbox" aria-checked={i.done}
                  aria-label={i.text} disabled={!canCheck || busy}
                  onClick={() => run(() => toggleItem(appUser, task, i.id))}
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
                  <GhostButton ariaLabel={`Remove “${i.text}”`} disabled={busy}
                    onClick={() => run(() => removeItem(appUser, task, i.id))}>✕</GhostButton>
                )}
              </div>
            ))}
            {canCheck && items.length < MAX_CHECKLIST && (
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <input value={step} onChange={e => setStep(e.target.value)} maxLength={CHECKLIST_TEXT_MAX}
                  aria-label="New checklist step" placeholder={items.length ? 'Add a step' : 'Break it into steps'}
                  onKeyDown={e => { if (e.key === 'Enter' && step.trim()) { e.preventDefault(); run(async () => { await addItems(appUser, task, [step]); setStep('') }) } }}
                  style={{ ...inputStyle(t), flex: 1, width: 'auto' }} />
                <GhostButton disabled={busy || !step.trim()}
                  onClick={() => run(async () => { await addItems(appUser, task, [step]); setStep('') })}>Add step</GhostButton>
              </div>
            )}
          </div>
        )}

        {(task.estimateMins || task.spentMins || (isAssignee && live)) && !task.logged ? (
          <div data-testid="task-time">
            <div style={{ marginBottom: 8 }}><Eyebrow>Time</Eyebrow></div>
            <div style={{ fontSize: 14, color: overEstimate(task) ? t.warn : t.text2 }}>
              {task.estimateMins ? `Estimated ${minutesLabel(task.estimateMins)}` : 'No estimate'}
              {' · '}
              {task.spentMins ? `${minutesLabel(task.spentMins)} spent` : 'nothing logged yet'}
              {overEstimate(task) ? ` · ${minutesLabel(task.spentMins! - task.estimateMins!)} over` : ''}
            </div>
            {task.assigneeUid === appUser.uid && !closed && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
                <ChipGroup value={logMins} onChange={setLogMins}
                  options={[{ id: '15' as const, label: '15m' }, { id: '30' as const, label: '30m' },
                    { id: '60' as const, label: '1h' }, { id: '120' as const, label: '2h' }]} />
                <GhostButton disabled={busy || !logMins} onClick={() => run(async () => {
                  await logTime(appUser, task, Number(logMins)); setLogMins('')
                })}>Log time</GhostButton>
              </div>
            )}
          </div>
        ) : null}

        {task.request && (
          <div data-testid="task-request" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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
                  <PrimaryButton disabled={busy || !declineNote.trim()} onClick={() => run(async () => {
                    await answerRequest(appUser, task, 'declined', declineNote); setDeclining(false); setDeclineNote('')
                  })}>Decline</PrimaryButton>
                  <GhostButton onClick={() => { setDeclining(false); setDeclineNote('') }}>Cancel</GhostButton>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 8 }}>
                <PrimaryButton disabled={busy} onClick={() => run(() => answerRequest(appUser, task, 'accepted'))}>Accept</PrimaryButton>
                <GhostButton disabled={busy} onClick={() => setDeclining(true)}>Decline</GhostButton>
              </div>
            ))}
            {task.request === 'pending' && isOwner && (
              <div>
                <GhostButton disabled={busy} onClick={async () => {
                  if (await showConfirm('Withdraw this request?', `${task.assigneeName} is told you no longer need it.`, 'Withdraw'))
                    await run(() => withdrawRequest(appUser, task))
                }}>Withdraw</GhostButton>
              </div>
            )}
          </div>
        )}

        {/* A call-back: who to call, and the way to log it. Logging the call
            is what closes it (or moves it, if they are still interested). */}
        {task.callBack && (
          <div data-testid="task-call-back" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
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

        {meetingOf && (
          <div data-testid="task-meeting-of" style={{ fontSize: 13, color: t.text2 }}>
            Follow-up to the meeting{' '}
            {onOpenTask ? (
              <button type="button" className="oc-action" onClick={() => onOpenTask(meetingOf.id)}
                style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: t.text, cursor: 'pointer',
                  textDecoration: 'underline', textDecorationColor: t.border2, textUnderlineOffset: 3 }}>
                “{meetingOf.title}”
              </button>
            ) : `“${meetingOf.title}”`}
          </div>
        )}

        {task.kind && (
          <div data-testid="task-followups">
            <div style={{ marginBottom: 10 }}><Eyebrow>{`Follow-ups · ${followUps.length}`}</Eyebrow></div>
            {followUps.map(f => (
              <button key={f.id} type="button" className="oc-row" disabled={!onOpenTask} onClick={() => onOpenTask?.(f.id!)}
                style={{ display: 'flex', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left',
                  background: 'none', border: 'none', borderTop: `0.5px solid ${t.border}`, padding: '9px 0',
                  cursor: onOpenTask ? 'pointer' : 'default', fontSize: 14, color: isFinished(f) ? t.text3 : t.text }}>
                <span style={{ textDecoration: isFinished(f) ? 'line-through' : 'none' }}>
                  {f.title}<span style={{ color: t.text3, fontSize: 12 }}>{` · ${f.assigneeUid === appUser.uid ? 'you' : f.assigneeName}`}</span>
                </span>
                <span style={{ fontSize: 13, color: t.text2, whiteSpace: 'nowrap' }}>{label(f.status)}</span>
              </button>
            ))}
            {followUps.length === 0 && !addingFollowUp && (
              <div style={{ fontSize: 13, color: t.text3, marginBottom: 8 }}>
                What has to happen because of it: each one is an ordinary task, for you or someone on your team.
              </div>
            )}
            {task.reporterUid === appUser.uid && (addingFollowUp ? (
              <div style={{ marginTop: 10 }}>
                <TaskForm team={team} followUpOf={task} defaultDate={localDateStr()}
                  onDone={() => setAddingFollowUp(false)} onCancel={() => setAddingFollowUp(false)} />
              </div>
            ) : (
              <div style={{ marginTop: 8 }}>
                <GhostButton onClick={() => setAddingFollowUp(true)}>Add follow-up</GhostButton>
              </div>
            ))}
          </div>
        )}

        {series && (
          <div data-testid="task-series" style={{ fontSize: 13, color: t.text2, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>
              {series.active ? `Repeats: ${repeatLabel(series.repeat)}${series.endDate ? `, until ${short(series.endDate)}` : ''}`
                : `Stopped repeating${series.stoppedByName ? ` (${series.stoppedByName})` : ''}`}
            </span>
            {canStopSeries && (
              <GhostButton disabled={busy} onClick={async () => {
                if (await showConfirm('Stop repeating?', 'No more of these are made. The ones already made stay.', 'Stop repeating')) {
                  await run(() => stopSeries(appUser, series))
                }
              }}>Stop repeating</GhostButton>
            )}
          </div>
        )}

        {canMove && (
          <div data-testid="move-to">
            <div style={{ marginBottom: 8 }}><Eyebrow>Move to</Eyebrow></div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {WORKER_STATUSES.filter(s => s !== task.status).map(s => (
                <GhostButton key={s} disabled={busy} onClick={() => moveTo(s)}>
                  {STATUS_LABEL[s]}
                </GhostButton>
              ))}
            </div>
          </div>
        )}

        {(canEdit || mayDelete(appUser, task)) && !editing && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {canEdit && (
              <GhostButton onClick={() => {
                setDraft({ title: task.title, date: task.date, targetDate: task.targetDate ?? '', priority: task.priority, notes: task.notes ?? '',
                  estimate: task.estimateMins ? String(task.estimateMins) : '' })
                setEditing(true)
              }}>Edit</GhostButton>
            )}
            {mayDelete(appUser, task) && (
              <GhostButton disabled={busy} onClick={async () => {
                const others = task.assigneeUid !== appUser.uid ? ` ${task.assigneeName.split(' ')[0]} is told it was deleted.` : ''
                if (!await showDanger('Delete this task?',
                  `“${task.title}” goes for good, with its comments, links and files. This cannot be undone.${others}`,
                  'Delete task')) return
                await run(async () => { await deleteTask(appUser, task); onBack() })
              }}>Delete</GhostButton>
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
            <Field label="Notes">
              <textarea rows={3} value={draft.notes} onChange={e => setDraft({ ...draft, notes: e.target.value })}
                style={{ ...inputStyle(t), resize: 'vertical', fontFamily: 'inherit' }} />
            </Field>
            {reassignTo.length > 0 && (
              <Field label="For">
                <CustomSelect value={task.assigneeUid}
                  onChange={uid => {
                    const to = uid === appUser.uid ? appUser : reassignTo.find(u => u.uid === uid)
                    if (to) run(() => reassignTask(appUser, task, to))
                  }}
                  options={[appUser, ...reassignTo.filter(u => u.uid !== appUser.uid)]
                    .map(u => ({ value: u.uid, label: u.uid === appUser.uid ? `${u.name} (you)` : u.name }))} />
              </Field>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <PrimaryButton disabled={busy || !draft.title.trim() || (!!draft.targetDate && draft.targetDate < draft.date)} onClick={() => run(async () => {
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

        <TaskFiles task={task} />

        <div data-testid="task-links">
          <div style={{ marginBottom: 10 }}><Eyebrow>Links · {links.length}</Eyebrow></div>
          {links.map(l => (
            <div key={l.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12,
              borderTop: `0.5px solid ${t.border}`, padding: '9px 0' }}>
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
                <GhostButton ariaLabel={`Remove link ${l.label || hostOf(l.url)}`} disabled={busy}
                  onClick={() => run(() => removeLink(appUser, task, l))}>Remove</GhostButton>
              )}
            </div>
          ))}
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <input value={linkUrl} onChange={e => setLinkUrl(e.target.value)} placeholder="Paste a link (Drive, Canva, the post…)"
              aria-label="Link" inputMode="url" style={{ ...inputStyle(t), flex: '2 1 220px', width: 'auto' }} />
            <input value={linkLabel} onChange={e => setLinkLabel(e.target.value)} placeholder="Name (optional)"
              aria-label="Link name" style={{ ...inputStyle(t), flex: '1 1 140px', width: 'auto' }} />
            <GhostButton disabled={busy || !linkUrl.trim()} onClick={() => run(async () => {
              const url = normaliseUrl(linkUrl)
              if (!url) { setError('That does not look like a web address.'); return }
              await addLink(appUser, task, url, linkLabel); setLinkUrl(''); setLinkLabel('')
            })}>Add link</GhostButton>
          </div>
        </div>

        <div data-testid="task-comments">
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
          {comments.map(c => {
            const mine = c.byUid === appUser.uid
            const edit = editingComment?.id === c.id ? editingComment : null
            const open = !!edit
            return (
              <div key={c.id} id={`comment-${c.id}`} data-testid="task-comment"
                data-highlighted={flashComment === c.id ? 'true' : undefined}
                style={{ borderTop: `0.5px solid ${t.border}`, padding: '10px 8px', margin: '0 -8px', borderRadius: 10,
                         background: flashComment === c.id ? t.bg3 : 'transparent', transition: 'background 0.6s' }}>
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
                        await run(() => deleteComment(appUser, task, c.id!, c.byName))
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
                        onClick={() => run(async () => {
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
          <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'flex-start' }}>
            <GrowingTextarea value={comment} onChange={setComment} aria-label="Comment"
              placeholder={mentionable.length || outsiders.length ? 'Write a comment — type @ to mention someone' : 'Write a comment'}
              style={{ ...inputStyle(t), fontFamily: 'inherit', flex: 1 }} />
            <GhostButton disabled={busy || !comment.trim() || joining.length > MAX_BRING_IN} onClick={() => run(async () => {
              // Cleared on the press, not when the server answers; put back if it fails.
              const text = comment
              setComment('')
              try { await addComment(appUser, task, text, mentionable, outsiders) }
              catch (e) { setComment(c => c || text); throw e }
            })}>Post</GhostButton>
          </div>
          </>)}
        </div>

        {modal}
        </fieldset>
        {/* History: folded away until asked for. Outside the fieldset, so it
            still opens before the day is started. */}
        <div data-testid="task-history">
          <button type="button" className="oc-action" onClick={() => setShowHistory(v => !v)} aria-expanded={showHistory}
            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', minHeight: 44, display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 12, color: t.text3 }}>{showHistory ? '▾' : '▸'}</span>
            <Eyebrow>{`History · ${history.length}`}</Eyebrow>
          </button>
          {showHistory && history.map(h => (
            <div key={h.id} style={{ fontSize: 13, color: t.text2, padding: '6px 0', borderTop: `0.5px solid ${t.border}` }}>
              <span style={{ color: t.text }}>{h.byName}</span> {describe(h)}
              <span style={{ color: t.text3 }}> · {when(h.at)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * A text box that grows with what is typed, so the whole comment can be read
 * before it is posted. Past half the screen it scrolls instead.
 */
function GrowingTextarea({ value, onChange, style, ...rest }: {
  value: string; onChange: (v: string) => void; style?: CSSProperties
  placeholder?: string; autoFocus?: boolean; 'aria-label'?: string
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`
  }, [value])
  return (
    <textarea ref={ref} rows={2} value={value} onChange={e => onChange(e.target.value)} {...rest}
      style={{ ...style, resize: 'none', overflowY: 'auto', maxHeight: '50vh', minHeight: 64, boxSizing: 'border-box' }} />
  )
}
