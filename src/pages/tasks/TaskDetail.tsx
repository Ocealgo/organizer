import { useEffect, useState } from 'react'
import { collection, doc } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isAdminRole } from '../../auth/permissions'
import type { Team } from '../../data/team'
import {
  STATUS_LABEL, WORKER_STATUSES, PRIORITY_LABEL, SOURCE_LABEL, isFinished, isOverdue, mayClose, sourceOf, statusLabelFor,
  moveTask, editTask, reassignTask, addComment, addLink, removeLink, hostOf, normaliseUrl,
  closeTask, reopenTask,
} from '../../data/tasks'
import type { Task, TaskComment, TaskHistory, TaskLink, TaskPriority } from '../../types'
import { PageHeader, Field, FormBox, GhostButton, PrimaryButton, Note, ChipGroup, Eyebrow, inputStyle } from '../../components/ui'
import DateInput from '../../components/DateInput'
import CustomSelect from '../../components/CustomSelect'
import { assignableFor } from './TaskForm'
import TaskFiles from './TaskFiles'
import { localDateStr } from '../../utils/date'

const when = (at: number) => new Date(at).toLocaleString('en-IN',
  { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export default function TaskDetail({ id, team, onBack }: { id: string; team: Team; onBack: () => void }) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const [task, setTask] = useState<Task | null>(null)
  const [missing, setMissing] = useState(false)
  const [comments, setComments] = useState<TaskComment[]>([])
  const [history, setHistory] = useState<TaskHistory[]>([])
  const [links, setLinks] = useState<TaskLink[]>([])
  const [linkUrl, setLinkUrl] = useState('')
  const [linkLabel, setLinkLabel] = useState('')
  const [comment, setComment] = useState('')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState({ title: '', date: '', targetDate: '', priority: 'medium' as TaskPriority, notes: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reopening, setReopening] = useState(false)
  const [reopenNote, setReopenNote] = useState('')

  useEffect(() => onSnapshot(doc(db, 'tasks', id), snap => {
    if (!snap.exists()) { setMissing(true); return }
    setTask({ id: snap.id, ...snap.data() } as Task)
  }), [id])
  useEffect(() => onSnapshot(collection(db, 'tasks', id, 'comments'), snap =>
    setComments(snap.docs.map(d => ({ id: d.id, ...d.data() } as TaskComment)).sort((a, b) => a.at - b.at))), [id])
  useEffect(() => onSnapshot(collection(db, 'tasks', id, 'links'), snap =>
    setLinks(snap.docs.map(d => ({ id: d.id, ...d.data() } as TaskLink)).sort((a, b) => a.at - b.at))), [id])
  useEffect(() => onSnapshot(collection(db, 'tasks', id, 'history'), snap =>
    setHistory(snap.docs.map(d => ({ id: d.id, ...d.data() } as TaskHistory)).sort((a, b) => b.at - a.at))), [id])

  if (!appUser) return null
  if (missing) return (
    <div style={{ padding: 20 }}>
      <PageHeader eyebrow="Task" title="Not found" subtitle="It was deleted, or it is not one you can see." onBack={onBack} />
    </div>
  )
  if (!task) return null

  // Mirrors firestore.rules. The person it is for moves it (To do … Done);
  // whoever set it edits it; their manager or an admin closes and reopens it.
  // Closed is read-only apart from comments, links, files and reopening.
  const isOwner = task.reporterUid === appUser.uid
  const closed = task.status === 'closed'
  const canEdit = isOwner && !closed
  const canMove = task.assigneeUid === appUser.uid && !closed
  const closer = mayClose(appUser, team.byUid.get(task.assigneeUid), task.assigneeUid)
  const canClose = closer && task.status === 'done'
  const canReopen = closer && isFinished(task)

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
      case 'linked': return `added a link: ${h.to}`
      case 'unlinked': return `removed a link: ${h.to}`
      case 'attached': return `attached ${h.to}`
      case 'detached': return `removed the file ${h.to}`
      case 'closed': return approved ? 'approved it' : 'closed it'
      case 'reopened': return `reopened it: “${h.to}”`
    }
  }

  const reassignTo = assignableFor(appUser, team)
  const overdue = isOverdue(task, localDateStr())
  /** Office staff read Closed as Approved: their manager accepting the work. */
  const approved = statusLabelFor(appUser, 'closed') === 'Approved'
  const label = (s: Task['status']) => statusLabelFor(appUser, s)
  const short = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
  const stamp = (at?: number | null) => at ? when(at) : ''

  return (
    <div data-testid="task-detail" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow={`Task · ${label(task.status)}`} title={task.title}
        subtitle={[
          task.date + (task.targetDate ? ` · target ${short(task.targetDate)}` : '') + (overdue ? ' · overdue' : ''),
          PRIORITY_LABEL[task.priority],
          `for ${task.assigneeName}`,
          task.reporterUid !== task.assigneeUid ? `set by ${task.reporterName}` : '',
          SOURCE_LABEL[sourceOf(task)],
        ].filter(Boolean).join(' · ')}
        onBack={onBack} />
      <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: 28, maxWidth: 720 }}>
        {task.notes && !editing && <div style={{ fontSize: 14, color: t.text2, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{task.notes}</div>}

        {(task.completedAt || closed || task.reopenCount) ? (
          <div data-testid="task-closing" style={{ fontSize: 13, color: t.text2, lineHeight: 1.6 }}>
            {task.completedAt ? <div>Done {stamp(task.completedAt)}</div> : null}
            {closed && <div>{approved ? 'Approved' : 'Closed'} by {task.closedByName} · {stamp(task.closedAt)}</div>}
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

        {canMove && (
          <div data-testid="move-to">
            <div style={{ marginBottom: 8 }}><Eyebrow>Move to</Eyebrow></div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {WORKER_STATUSES.filter(s => s !== task.status).map(s => (
                <GhostButton key={s} disabled={busy} onClick={() => run(() => moveTask(appUser, task, s))}>
                  {STATUS_LABEL[s]}
                </GhostButton>
              ))}
            </div>
          </div>
        )}

        {canEdit && !editing && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <GhostButton onClick={() => {
              setDraft({ title: task.title, date: task.date, targetDate: task.targetDate ?? '', priority: task.priority, notes: task.notes ?? '' })
              setEditing(true)
            }}>Edit</GhostButton>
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
                if (Object.keys(patch).length) await editTask(appUser, task, patch)
                setEditing(false)
              })}>Save</PrimaryButton>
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
          <div style={{ marginBottom: 10 }}><Eyebrow>Comments · {comments.length}</Eyebrow></div>
          {comments.map(c => (
            <div key={c.id} style={{ borderTop: `0.5px solid ${t.border}`, padding: '10px 0' }}>
              <div style={{ fontSize: 12, color: t.text3 }}>{c.byName} · {when(c.at)}</div>
              <div style={{ fontSize: 14, color: t.text, marginTop: 3, whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{c.text}</div>
            </div>
          ))}
          <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'flex-start' }}>
            <textarea value={comment} onChange={e => setComment(e.target.value)} rows={2}
              placeholder="Write a comment" style={{ ...inputStyle(t), resize: 'vertical', fontFamily: 'inherit', flex: 1 }} />
            <GhostButton disabled={busy || !comment.trim()} onClick={() => run(async () => {
              await addComment(appUser, task, comment); setComment('')
            })}>Post</GhostButton>
          </div>
        </div>

        <div data-testid="task-history">
          <div style={{ marginBottom: 10 }}><Eyebrow>History</Eyebrow></div>
          {history.map(h => (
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
