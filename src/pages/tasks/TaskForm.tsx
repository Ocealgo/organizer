import { useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isAdminRole, isFieldStaff, ROLE_LABELS_PLAIN } from '../../auth/permissions'
import { canSee, type Team } from '../../data/team'
import { createTask, PRIORITY_LABEL } from '../../data/tasks'
import type { AppUser, TaskPriority } from '../../types'
import { Field, FormBox, GhostButton, PrimaryButton, Note, ChipGroup, inputStyle } from '../../components/ui'
import DateInput from '../../components/DateInput'
import CustomSelect from '../../components/CustomSelect'
import { localDateStr } from '../../utils/date'

/**
 * Who this person may give a task to: themselves; a manager also their own
 * Office reportees and unassigned Office staff; an admin anyone who is not
 * Field staff. Mirrors mayAssignTask in firestore.rules.
 */
export function assignableFor(viewer: AppUser, team: Team): AppUser[] {
  const others = team.approved.filter(u => u.uid !== viewer.uid && !isFieldStaff(u))
  if (isAdminRole(viewer)) return others
  if (viewer.role === 'sales_manager') {
    return others.filter(u => canSee(viewer, u)
      && u.role !== 'admin' && u.role !== 'super_admin' && u.role !== 'sales_manager')
  }
  return []
}

export default function TaskForm({ team, defaultDate, defaultAssignee, onDone, onCancel }: {
  team: Team
  defaultDate?: string
  defaultAssignee?: string
  onDone: (id: string) => void
  onCancel: () => void
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const [title, setTitle] = useState('')
  const [date, setDate] = useState(defaultDate || localDateStr())
  const [targetDate, setTargetDate] = useState('')
  const [priority, setPriority] = useState<TaskPriority>('medium')
  const [notes, setNotes] = useState('')
  const [assignee, setAssignee] = useState(defaultAssignee || appUser?.uid || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  if (!appUser) return null

  const people = [appUser, ...assignableFor(appUser, team)]
  const save = async () => {
    setError('')
    if (!title.trim()) return setError('Say what the task is.')
    const who = people.find(p => p.uid === assignee)
    if (!who) return setError('Pick who it is for.')
    if (targetDate && targetDate < date) return setError('The target date cannot be before the day it starts.')
    setSaving(true)
    try {
      onDone(await createTask(appUser, who, { title, date, priority, notes, targetDate: targetDate || undefined }))
    } catch (e: any) {
      setError(e?.code === 'permission-denied'
        ? 'That task was refused. You can only give tasks to yourself and to your own team.'
        : 'Could not save it. Try again.')
    } finally { setSaving(false) }
  }

  return (
    <FormBox title="New task"
      sub={people.length > 1 ? 'For you or someone on your team. It shows up on the day you pick.' : 'It shows up on the day you pick.'}>
    <div data-testid="task-form" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <Field label="Task">
        <input value={title} onChange={e => setTitle(e.target.value)} autoFocus
          placeholder="e.g. Design the Diwali poster" style={inputStyle(t)} />
      </Field>
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', alignItems: 'start' }}>
        <Field label="Day">
          <DateInput type="date" value={date} onChange={setDate} />
        </Field>
        <Field label="Target date (optional)" note="When it has to be finished by.">
          <DateInput type="date" value={targetDate} onChange={setTargetDate} min={date} ariaLabel="Target date" />
        </Field>
        {people.length > 1 && (
          <Field label="For">
            <CustomSelect value={assignee} onChange={setAssignee}
              options={people.map(p => ({
                value: p.uid,
                label: p.uid === appUser.uid ? `${p.name} (you)` : p.name,
                sub: p.designation || ROLE_LABELS_PLAIN[p.role],
              }))} />
          </Field>
        )}
      </div>
      <Field label="Priority">
        <ChipGroup value={priority} onChange={setPriority}
          options={(['low', 'medium', 'high', 'urgent'] as TaskPriority[]).map(p => ({ id: p, label: PRIORITY_LABEL[p] }))} />
      </Field>
      <Field label="Notes (optional)">
        <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3}
          style={{ ...inputStyle(t), resize: 'vertical', fontFamily: 'inherit' }} />
      </Field>
      {error && <Note tone="warn">{error}</Note>}
      <div style={{ display: 'flex', gap: 8 }}>
        <PrimaryButton onClick={save} disabled={saving}>{saving ? 'Saving' : 'Add task'}</PrimaryButton>
        <GhostButton onClick={onCancel}>Cancel</GhostButton>
      </div>
    </div>
    </FormBox>
  )
}
