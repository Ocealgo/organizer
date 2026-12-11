import { useRef, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isAdminRole, isFieldStaff, ROLE_LABELS_PLAIN } from '../../auth/permissions'
import { canSee, type Team } from '../../data/team'
import { createTask, attachFiles, checkFiles, sizeLabel, FILE_ACCEPT, MAX_FILES, PRIORITY_LABEL, MAX_CHECKLIST, CHECKLIST_TEXT_MAX, daysBetween } from '../../data/tasks'
import { createSeries, repeatLabel, weekdayOf, WEEKDAYS_SHORT } from '../../data/taskSeries'
import { useTemplates, saveTemplate, deleteTemplate } from '../../data/taskTemplates'
import type { AppUser, TaskPriority, TaskRepeat } from '../../types'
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

/** Estimates on offer, in minutes. A day is eight hours. */
export const ESTIMATE_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'No estimate' },
  ...[[15, '15m'], [30, '30m'], [60, '1h'], [90, '1h 30m'], [120, '2h'], [180, '3h'], [240, '4h'], [360, '6h'],
    [480, '1 day (8h)'], [960, '2 days'], [1440, '3 days'], [2400, '1 week']]
    .map(([v, l]) => ({ value: String(v), label: String(l) })),
]

/**
 * A checklist being written: lines, each removable, and a box to add the
 * next (Enter adds it). Used by the new-task form and by repeating tasks.
 */
export function ChecklistLines({ lines, onChange, disabled }: {
  lines: string[]; onChange: (l: string[]) => void; disabled?: boolean
}) {
  const { t } = useTheme()
  const [next, setNext] = useState('')
  const add = () => {
    const v = next.trim().slice(0, CHECKLIST_TEXT_MAX)
    if (!v || lines.length >= MAX_CHECKLIST) return
    onChange([...lines, v]); setNext('')
  }
  return (
    <div data-testid="checklist-lines" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {lines.map((l, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, color: t.text,
          borderTop: `0.5px solid ${t.border}`, padding: '6px 0' }}>
          <span aria-hidden style={{ width: 16, height: 16, flexShrink: 0, borderRadius: 4, border: `0.5px solid ${t.border2}` }} />
          <span style={{ flex: 1, minWidth: 0 }}>{l}</span>
          <GhostButton ariaLabel={`Remove “${l}”`} disabled={disabled}
            onClick={() => onChange(lines.filter((_, j) => j !== i))}>✕</GhostButton>
        </div>
      ))}
      {lines.length < MAX_CHECKLIST && (
        <div style={{ display: 'flex', gap: 8 }}>
          <input value={next} onChange={e => setNext(e.target.value)} disabled={disabled} maxLength={CHECKLIST_TEXT_MAX}
            aria-label="Checklist line" placeholder={lines.length ? 'Next step' : 'e.g. Draft the copy'}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add() } }}
            style={{ ...inputStyle(t), flex: 1, width: 'auto' }} />
          <GhostButton disabled={disabled || !next.trim()} onClick={add}>Add step</GhostButton>
        </div>
      )}
    </div>
  )
}

type RepeatKind = 'none' | 'workday' | 'week' | 'month'

export default function TaskForm({ team, defaultDate, defaultAssignee, onDone, onCancel }: {
  team: Team
  defaultDate?: string
  defaultAssignee?: string
  onDone: (id: string) => void
  onCancel: () => void
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const templates = useTemplates(appUser)
  const [title, setTitle] = useState('')
  const [date, setDate] = useState(defaultDate || localDateStr())
  const [targetDate, setTargetDate] = useState('')
  const [priority, setPriority] = useState<TaskPriority>('medium')
  const [notes, setNotes] = useState('')
  const [assignee, setAssignee] = useState(defaultAssignee || appUser?.uid || '')
  const [checklist, setChecklist] = useState<string[]>([])
  const [estimate, setEstimate] = useState('')
  const [repeat, setRepeat] = useState<RepeatKind>('none')
  const [weekdays, setWeekdays] = useState<number[]>([])
  const [endDate, setEndDate] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [asTemplate, setAsTemplate] = useState(false)
  const [templateName, setTemplateName] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [fileProblems, setFileProblems] = useState<string[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  /** Saved, but a file did not make it: the task stands, so it is not saved again. */
  const [savedWithGaps, setSavedWithGaps] = useState<string | null>(null)
  if (!appUser) return null

  const pickFiles = (list: FileList | null) => {
    if (!list?.length) return
    const { ok, problems } = checkFiles(Array.from(list), MAX_FILES - files.length)
    setFiles(f => [...f, ...ok]); setFileProblems(problems)
    if (fileInput.current) fileInput.current.value = ''
  }

  /** Fill the form from a template; the day, who it is for and files stay as they are. */
  const applyTemplate = (id: string) => {
    setTemplateId(id)
    const tpl = templates.find(x => x.id === id)
    if (!tpl) return
    setTitle(tpl.title); setNotes(tpl.notes ?? ''); setPriority(tpl.priority)
    setChecklist(tpl.checklist ?? []); setEstimate(tpl.estimateMins ? String(tpl.estimateMins) : '')
  }

  const repeatRule = (): TaskRepeat | null =>
    repeat === 'workday' ? { every: 'workday' }
    : repeat === 'week' ? { every: 'week', weekdays: weekdays.length ? weekdays : [weekdayOf(date)] }
    : repeat === 'month' ? { every: 'month', monthDay: Number(date.slice(8, 10)) }
    : null

  const people = [appUser, ...assignableFor(appUser, team)]
  const save = async () => {
    setError('')
    if (!title.trim()) return setError('Say what the task is.')
    const who = people.find(p => p.uid === assignee)
    if (!who) return setError('Pick who it is for.')
    if (targetDate && targetDate < date) return setError('The target date cannot be before the day it starts.')
    if (endDate && endDate < date) return setError('It cannot stop repeating before it starts.')
    if (asTemplate && !templateName.trim()) return setError('Give the template a name.')
    setSaving(true)
    try {
      const estimateMins = Number(estimate) || undefined
      if (asTemplate) {
        await saveTemplate(appUser, { name: templateName, title, notes, priority, checklist, estimateMins })
      }
      const rule = repeatRule()
      if (rule) {
        const { firstTaskId } = await createSeries(appUser, who, {
          title, notes, priority, checklist, estimateMins, repeat: rule, startDate: date,
          endDate: endDate || undefined,
          targetOffset: targetDate ? daysBetween(date, targetDate) : undefined,
        }, localDateStr())
        onDone(firstTaskId ?? '')
        return
      }
      const id = await createTask(appUser, who, {
        title, date, priority, notes, targetDate: targetDate || undefined, files: files.length, checklist, estimateMins,
      })
      if (files.length) {
        // The task exists first: storage.rules checks a file against its task.
        const { failed } = await attachFiles(appUser,
          { id, title: title.trim(), assigneeUid: who.uid, reporterUid: appUser.uid }, files, { notify: false })
        if (failed.length) {
          setSavedWithGaps(`The task is saved, but ${failed.join(', ')} did not upload. Open the task and attach ${failed.length === 1 ? 'it' : 'them'} again.`)
          return
        }
      }
      onDone(id)
    } catch (e: any) {
      setError(e?.code === 'permission-denied'
        ? 'That task was refused. You can only give tasks to yourself and to your own team.'
        : 'Could not save it. Try again.')
    } finally { setSaving(false) }
  }

  const repeating = repeat !== 'none'
  const rule = repeatRule()

  return (
    <FormBox title="New task"
      sub={people.length > 1 ? 'For you or someone on your team. It shows up on the day you pick.' : 'It shows up on the day you pick.'}>
    <div data-testid="task-form" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {templates.length > 0 && (
        <Field label="Start from a template (optional)">
          <div data-testid="task-template" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 240px' }}>
              <CustomSelect value={templateId} onChange={applyTemplate} placeholder="Pick a template"
                options={templates.map(x => ({ value: x.id!, label: x.name,
                  sub: [x.title, x.checklist?.length ? `${x.checklist.length} steps` : ''].filter(Boolean).join(' · ') }))} />
            </div>
            {templateId && (
              <GhostButton onClick={async () => { await deleteTemplate(templateId); setTemplateId('') }}>
                Delete template
              </GhostButton>
            )}
          </div>
        </Field>
      )}
      <Field label="Task">
        <input value={title} onChange={e => setTitle(e.target.value)} autoFocus
          placeholder="e.g. Design the Diwali poster" style={inputStyle(t)} />
      </Field>
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', alignItems: 'start' }}>
        <Field label={repeating ? 'Starts' : 'Day'}>
          <DateInput type="date" value={date} onChange={setDate} />
        </Field>
        <Field label="Target date (optional)" note={repeating ? 'For the first one; each later one keeps the same gap.' : 'When it has to be finished by.'}>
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
        <Field label="Estimate (optional)" note="How long you expect it to take.">
          <div data-testid="task-estimate">
            <CustomSelect value={estimate} onChange={setEstimate} options={ESTIMATE_OPTIONS} />
          </div>
        </Field>
      </div>
      <Field label="Repeat">
        <div data-testid="task-repeat" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <ChipGroup value={repeat} onChange={setRepeat}
            options={[{ id: 'none' as const, label: 'Does not repeat' }, { id: 'workday' as const, label: 'Every working day' },
              { id: 'week' as const, label: 'Weekly' }, { id: 'month' as const, label: 'Monthly' }]} />
          {repeat === 'week' && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {[1, 2, 3, 4, 5, 6, 0].map(d => {
                const on = weekdays.length ? weekdays.includes(d) : d === weekdayOf(date)
                return (
                  <button key={d} type="button" className="oc-action" aria-pressed={on}
                    onClick={() => {
                      const base = weekdays.length ? weekdays : [weekdayOf(date)]
                      const next = on ? base.filter(x => x !== d) : [...base, d]
                      setWeekdays(next.length ? next : base)
                    }}
                    style={{ minWidth: 44, padding: '8px 10px', borderRadius: 6, fontSize: 13, cursor: 'pointer',
                      background: on ? t.tint : 'none', border: `0.5px solid ${on ? t.text2 : t.border2}`,
                      color: on ? t.text : t.text2, fontWeight: on ? 500 : 400 }}>
                    {WEEKDAYS_SHORT[d]}
                  </button>
                )
              })}
            </div>
          )}
          {rule && (
            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', alignItems: 'start' }}>
              <Note>{repeatLabel(rule)}. A new task appears on each of those days, made just after midnight.</Note>
              <Field label="Stop repeating after (optional)">
                <DateInput type="date" value={endDate} onChange={setEndDate} min={date} ariaLabel="Stop repeating after" />
              </Field>
            </div>
          )}
        </div>
      </Field>
      <Field label="Priority">
        <ChipGroup value={priority} onChange={setPriority}
          options={(['low', 'medium', 'high', 'urgent'] as TaskPriority[]).map(p => ({ id: p, label: PRIORITY_LABEL[p] }))} />
      </Field>
      <Field label="Notes (optional)">
        <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3}
          style={{ ...inputStyle(t), resize: 'vertical', fontFamily: 'inherit' }} />
      </Field>
      <Field label="Checklist (optional)" note={`Steps to tick off, up to ${MAX_CHECKLIST}.`}>
        <ChecklistLines lines={checklist} onChange={setChecklist} disabled={saving} />
      </Field>
      {!repeating && (
      <Field label="Files (optional)" note="Pictures, PDF, Excel, Word, PowerPoint. Up to 15 MB each.">
        <div data-testid="task-form-files" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {files.map((f, i) => (
            <div key={i + f.name} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, color: t.text }}>
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
              <span style={{ color: t.text3, fontSize: 12 }}>{sizeLabel(f.size)}</span>
              <GhostButton ariaLabel={`Remove ${f.name}`} disabled={saving}
                onClick={() => setFiles(list => list.filter((_, j) => j !== i))}>✕</GhostButton>
            </div>
          ))}
          <input ref={fileInput} type="file" multiple accept={FILE_ACCEPT} aria-label="Attach files"
            data-testid="task-form-file-input" style={{ display: 'none' }}
            onChange={e => pickFiles(e.target.files)} />
          <div>
            <GhostButton disabled={saving || files.length >= MAX_FILES} onClick={() => fileInput.current?.click()}>
              {files.length ? 'Attach more' : 'Attach files'}
            </GhostButton>
          </div>
          {fileProblems.length > 0 && <Note tone="warn">{fileProblems.join(' · ')}</Note>}
        </div>
      </Field>
      )}
      <div data-testid="save-as-template" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: t.text2, cursor: 'pointer', minHeight: 32 }}>
          <input type="checkbox" checked={asTemplate} onChange={e => setAsTemplate(e.target.checked)}
            style={{ width: 16, height: 16, accentColor: t.text2 }} />
          Also save as a template
        </label>
        {asTemplate && (
          <input value={templateName} onChange={e => setTemplateName(e.target.value)} maxLength={100}
            aria-label="Template name" placeholder={title.trim() ? `e.g. ${title.trim().slice(0, 40)}` : 'Template name'}
            style={inputStyle(t, { missing: !templateName.trim() })} />
        )}
      </div>
      {error && <Note tone="warn">{error}</Note>}
      {savedWithGaps ? (
        <>
          <Note tone="warn">{savedWithGaps}</Note>
          <div><PrimaryButton onClick={() => onDone('')}>Done</PrimaryButton></div>
        </>
      ) : (
        <div style={{ display: 'flex', gap: 8 }}>
          <PrimaryButton onClick={save} disabled={saving}>
            {saving ? (files.length ? 'Saving and uploading' : 'Saving') : repeating ? 'Start repeating' : 'Add task'}
          </PrimaryButton>
          <GhostButton onClick={onCancel}>Cancel</GhostButton>
        </div>
      )}
    </div>
    </FormBox>
  )
}
