import { useEffect, useState } from 'react'
import { collection, doc } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isAdminRole } from '../../auth/permissions'
import type { Team } from '../../data/team'
import {
  STATUS_LABEL, STATUS_ORDER, PRIORITY_LABEL,
  moveTask, editTask, reassignTask, addComment,
} from '../../data/tasks'
import type { Task, TaskComment, TaskHistory, TaskPriority } from '../../types'
import { PageHeader, Field, GhostButton, PrimaryButton, Note, ChipGroup, Eyebrow, inputStyle } from '../../components/ui'
import DateInput from '../../components/DateInput'
import CustomSelect from '../../components/CustomSelect'
import { assignableFor } from './TaskForm'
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
  const [comment, setComment] = useState('')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState({ title: '', date: '', priority: 'medium' as TaskPriority, notes: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => onSnapshot(doc(db, 'tasks', id), snap => {
    if (!snap.exists()) { setMissing(true); return }
    setTask({ id: snap.id, ...snap.data() } as Task)
  }), [id])
  useEffect(() => onSnapshot(collection(db, 'tasks', id, 'comments'), snap =>
    setComments(snap.docs.map(d => ({ id: d.id, ...d.data() } as TaskComment)).sort((a, b) => a.at - b.at))), [id])
  useEffect(() => onSnapshot(collection(db, 'tasks', id, 'history'), snap =>
    setHistory(snap.docs.map(d => ({ id: d.id, ...d.data() } as TaskHistory)).sort((a, b) => b.at - a.at))), [id])

  if (!appUser) return null
  if (missing) return (
    <div style={{ padding: 20 }}>
      <PageHeader eyebrow="Task" title="Not found" subtitle="It was deleted, or it is not one you can see." onBack={onBack} />
    </div>
  )
  if (!task) return null

  // Mirrors firestore.rules: the assignee moves it; whoever set it, the
  // assignee's manager or an admin may change everything.
  const isAssignee = task.assigneeUid === appUser.uid
  const canEdit = task.reporterUid === appUser.uid || isAdminRole(appUser)
    || (appUser.role === 'sales_manager' && team.byUid.get(task.assigneeUid)?.managerId === appUser.uid)
  const canMove = isAssignee || canEdit

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await fn() } catch (e: any) {
      setError(e?.code === 'permission-denied' ? 'That change was refused.' : 'Could not save that. Try again.')
    } finally { setBusy(false) }
  }

  const describe = (h: TaskHistory) => {
    switch (h.action) {
      case 'created': return `created it for ${h.to}`
      case 'status': return `moved it from ${STATUS_LABEL[h.from as Task['status']] ?? h.from} to ${STATUS_LABEL[h.to as Task['status']] ?? h.to}`
      case 'assigned': return `gave it to ${h.to} (was ${h.from})`
      case 'edited': return `changed the ${h.to}`
      case 'commented': return 'commented'
    }
  }

  const reassignTo = assignableFor(appUser, team)
  const overdue = task.status !== 'done' && task.date < localDateStr()

  return (
    <div data-testid="task-detail" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow={`Task · ${STATUS_LABEL[task.status]}`} title={task.title}
        subtitle={[
          task.date + (overdue ? ' · overdue' : ''),
          PRIORITY_LABEL[task.priority],
          `for ${task.assigneeName}`,
          task.reporterUid !== task.assigneeUid ? `set by ${task.reporterName}` : '',
        ].filter(Boolean).join(' · ')}
        onBack={onBack} />
      <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: 28, maxWidth: 720 }}>
        {task.notes && !editing && <div style={{ fontSize: 14, color: t.text2, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{task.notes}</div>}

        {canMove && (
          <div data-testid="move-to">
            <div style={{ marginBottom: 8 }}><Eyebrow>Move to</Eyebrow></div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {STATUS_ORDER.filter(s => s !== task.status).map(s => (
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
              setDraft({ title: task.title, date: task.date, priority: task.priority, notes: task.notes ?? '' })
              setEditing(true)
            }}>Edit</GhostButton>
          </div>
        )}

        {editing && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Field label="Task"><input value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} style={inputStyle(t)} /></Field>
            <Field label="Day"><DateInput type="date" value={draft.date} onChange={v => setDraft({ ...draft, date: v })} /></Field>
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
              <PrimaryButton disabled={busy || !draft.title.trim()} onClick={() => run(async () => {
                const patch: Record<string, unknown> = {}
                if (draft.title.trim() !== task.title) patch.title = draft.title.trim()
                if (draft.date !== task.date) patch.date = draft.date
                if (draft.priority !== task.priority) patch.priority = draft.priority
                if (draft.notes.trim() !== (task.notes ?? '')) patch.notes = draft.notes.trim()
                if (Object.keys(patch).length) await editTask(appUser, task, patch)
                setEditing(false)
              })}>Save</PrimaryButton>
              <GhostButton onClick={() => setEditing(false)}>Cancel</GhostButton>
            </div>
          </div>
        )}

        {error && <Note tone="warn">{error}</Note>}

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
