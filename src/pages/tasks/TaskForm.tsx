import { useEffect, useRef, useState } from 'react'
import { collection } from 'firebase/firestore'
import { db } from '../../firebase'
import { onSnapshot } from '../../data/live'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { isAdminRole, isFieldStaff, ROLE_LABELS_PLAIN } from '../../auth/permissions'
import { canSee, type Team } from '../../data/team'
import { createTask, attachFiles, checkFiles, sizeLabel, FILE_ACCEPT, MAX_FILES, PRIORITY_LABEL, MAX_CHECKLIST, CHECKLIST_TEXT_MAX, daysBetween, askableAdmins } from '../../data/tasks'
import { createSeries, repeatLabel, weekdayOf, WEEKDAYS_SHORT } from '../../data/taskSeries'
import { useTemplates, saveTemplate, deleteTemplate } from '../../data/taskTemplates'
import type { AppUser, Party, Task, TaskKind, TaskPriority, TaskRepeat } from '../../types'
import { TASK_KIND_LABEL, MAX_MEETING_PEOPLE } from '../../types'
import { Field, FormBox, GhostButton, PrimaryButton, Note, ChipGroup, inputStyle } from '../../components/ui'
import { useTaskLabels, MAX_LABELS } from '../../data/taskLabels'
import { LabelPicker } from '../../components/TaskLabels'
import GrowingTextarea from '../../components/GrowingTextarea'
import TaskPicker from '../../components/TaskPicker'
import DateInput from '../../components/DateInput'
import CustomSelect from '../../components/CustomSelect'
import { localDateStr } from '../../utils/date'
import { toast } from '../../components/Toast'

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
type FormKind = 'task' | TaskKind | 'ask'

/** The parties, read only while a meeting form needs them. */
function useParties(on: boolean) {
  const [parties, setParties] = useState<Party[]>([])
  useEffect(() => {
    if (!on) return
    return onSnapshot(collection(db, 'parties'),
      s => setParties(s.docs.map(d => ({ id: d.id, ...d.data() } as Party))
        .sort((a, b) => a.name.localeCompare(b.name))), () => setParties([]))
  }, [on])
  return parties
}

export default function TaskForm({ team, defaultDate, defaultAssignee, onDone, onCancel, followUpOf, parentOf }: {
  team: Team
  defaultDate?: string
  defaultAssignee?: string
  onDone: (id: string) => void
  onCancel: () => void
  /** Making a follow-up of this task (or meeting): an ordinary task, linked back to it. */
  followUpOf?: Task
  /** Making a sub-task of this task: its own person, day and status, counted on the parent. */
  parentOf?: Task
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const templates = useTemplates(appUser)
  // A follow-up of an ordinary task starts from it: its name, and its labels.
  const fromTask = followUpOf && !followUpOf.kind ? followUpOf : undefined
  const [title, setTitle] = useState(fromTask ? `Follow-up: ${fromTask.title}`.slice(0, 300) : '')
  /** Picked on the form ("Follow-up of"), when it was not opened from a task. */
  const [pickedOrigin, setPickedOrigin] = useState<Task | null>(null)
  const origin = followUpOf ?? pickedOrigin ?? undefined
  const [date, setDate] = useState(defaultDate || localDateStr())
  const [targetDate, setTargetDate] = useState('')
  const [priority, setPriority] = useState<TaskPriority>('medium')
  const [notes, setNotes] = useState('')
  const [assignee, setAssignee] = useState(defaultAssignee || appUser?.uid || '')
  const [checklist, setChecklist] = useState<string[]>([])
  const [estimate, setEstimate] = useState('')
  const [labels, setLabels] = useState<string[]>(fromTask?.labels ?? parentOf?.labels ?? [])
  const { labels: allLabels } = useTaskLabels()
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
  /** What saving is doing right now ("Adding the task", "Uploading files: 1 of 2"). */
  const [progress, setProgress] = useState('')
  /** Saving has taken a while: say so, so it does not look stuck. */
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!saving) { setSlow(false); setProgress(''); return }
    const timer = window.setTimeout(() => setSlow(true), 6000)
    return () => window.clearTimeout(timer)
  }, [saving])
  const uploading = { onFile: (n: number, of: number) => setProgress(of === 1 ? 'Uploading the file' : `Uploading files: ${n} of ${of}`) }
  const [error, setError] = useState('')
  /** Saved, but a file did not make it: the task stands, so it is not saved again. */
  const [savedWithGaps, setSavedWithGaps] = useState<string | null>(null)
  // A meeting or a day out with a rep: a sales manager's own, never a follow-up.
  const [kind, setKind] = useState<FormKind>('task')
  const [withUids, setWithUids] = useState<string[]>([])
  const [partyId, setPartyId] = useState('')
  const [happened, setHappened] = useState(false)
  const offersKinds = appUser?.role === 'sales_manager' && !followUpOf && !parentOf
  const meeting = offersKinds && (kind === 'meeting' || kind === 'joint_field')
  /** Asking an admin: a request they accept or decline, not a task given to them. */
  const asking = offersKinds && kind === 'ask'
  const [askOf, setAskOf] = useState('')
  const [neededBy, setNeededBy] = useState('')
  const parties = useParties(meeting && kind === 'meeting')
  if (!appUser) return null

  /**
   * Who can be named: only the people who report to this manager — for a day
   * out, their field staff; for a meeting, anyone of theirs, field or office.
   * Not people with no manager set, other managers' people, or admins.
   * Naming someone shows them nothing — the meeting stays the manager's.
   */
  const nameable = team.approved
    .filter(u => u.uid !== appUser.uid && u.managerId === appUser.uid
      && (kind === 'joint_field' ? isFieldStaff(u) : u.role !== 'admin' && u.role !== 'super_admin'))
    .sort((a, b) => a.name.localeCompare(b.name))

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
  // The person picked to start with may not be one this person can give work to
  // (a follow-up of someone else's task): then it starts as their own.
  useEffect(() => {
    if (appUser && assignee && !people.some(p => p.uid === assignee)) setAssignee(appUser.uid)
  }, [appUser, assignee, team]) // eslint-disable-line react-hooks/exhaustive-deps
  const admins = askableAdmins(appUser, team.approved)
  const save = async () => {
    setError('')
    if (asking) {
      if (!title.trim()) return setError('Say what you are asking for.')
      const admin = admins.find(a => a.uid === askOf)
      if (!admin) return setError('Pick the admin you are asking.')
      setSaving(true); setProgress(`Sending the request to ${admin.name.split(' ')[0]}`)
      try {
        const id = await createTask(appUser, admin, {
          title, date: localDateStr(), priority: 'medium', notes, checklist, files: files.length,
          ask: { neededBy: neededBy || undefined },
        })
        if (files.length) {
          const { failed } = await attachFiles(appUser,
            { id, title: title.trim(), assigneeUid: admin.uid, reporterUid: appUser.uid }, files, { notify: false, ...uploading })
          if (failed.length) {
            setSavedWithGaps(`Sent, but ${failed.join(', ')} did not upload. Open it and attach ${failed.length === 1 ? 'it' : 'them'} again.`)
            return
          }
        }
        toast(`Request sent to ${admin.name}`)
        onDone(id)
      } catch {
        setError('Could not send it. Try again.')
      } finally { setSaving(false) }
      return
    }
    if (!title.trim()) return setError(meeting ? 'Say what it was.' : 'Say what the task is.')
    if (meeting) {
      const named = withUids.map(uid => nameable.find(u => u.uid === uid)).filter((u): u is AppUser => !!u)
      if (kind === 'joint_field' && named.length !== 1) return setError('Pick the rep you are out with.')
      const party = parties.find(p => p.id === partyId)
      const what = TASK_KIND_LABEL[kind as TaskKind].toLowerCase()
      setSaving(true); setProgress(`Saving the ${what}`)
      try {
        const id = await createTask(appUser, appUser, {
          title, date, priority, notes, checklist, files: files.length,
          kind: kind as TaskKind, done: happened,
          withPeople: named.map(u => ({ uid: u.uid, name: u.name })),
          party: kind === 'meeting' && party ? { id: party.id!, name: party.name } : undefined,
        })
        if (files.length) {
          const { failed } = await attachFiles(appUser,
            { id, title: title.trim(), assigneeUid: appUser.uid, reporterUid: appUser.uid }, files, { notify: false, ...uploading })
          if (failed.length) {
            setSavedWithGaps(`Saved, but ${failed.join(', ')} did not upload. Open it and attach ${failed.length === 1 ? 'it' : 'them'} again.`)
            return
          }
        }
        toast(`${what.replace(/^./, c => c.toUpperCase())} saved: “${title.trim()}”`)
        onDone(id)
      } catch {
        setError('Could not save it. Try again.')
      } finally { setSaving(false) }
      return
    }
    const who = people.find(p => p.uid === assignee)
    if (!who) return setError('Pick who it is for.')
    if (targetDate && targetDate < date) return setError('The target date cannot be before the day it starts.')
    if (endDate && endDate < date) return setError('It cannot stop repeating before it starts.')
    if (asTemplate && !templateName.trim()) return setError('Give the template a name.')
    const noun = parentOf ? 'Sub-task' : origin ? 'Follow-up' : 'Task'
    const forWhom = who.uid === appUser.uid ? 'for you' : `for ${who.name}`
    setSaving(true); setProgress(repeatRule() ? 'Setting up the repeat' : `Adding the ${noun.toLowerCase()}`)
    try {
      const estimateMins = Number(estimate) || undefined
      if (asTemplate) {
        await saveTemplate(appUser, { name: templateName, title, notes, priority, checklist, estimateMins })
      }
      const rule = repeatRule()
      if (rule) {
        const { firstTaskId } = await createSeries(appUser, who, {
          title, notes, priority, checklist, estimateMins, labels, repeat: rule, startDate: date,
          endDate: endDate || undefined,
          targetOffset: targetDate ? daysBetween(date, targetDate) : undefined,
        }, localDateStr())
        toast(`Repeating ${forWhom}: “${title.trim()}”`)
        onDone(firstTaskId ?? '')
        return
      }
      const id = await createTask(appUser, who, {
        title, date, priority, notes, targetDate: targetDate || undefined, files: files.length, checklist, estimateMins,
        followUpOf: origin, labels, parentId: parentOf?.id,
      })
      if (files.length) {
        // The task exists first: storage.rules checks a file against its task.
        const { failed } = await attachFiles(appUser,
          { id, title: title.trim(), assigneeUid: who.uid, reporterUid: appUser.uid }, files, { notify: false, ...uploading })
        if (failed.length) {
          setSavedWithGaps(`The task is saved, but ${failed.join(', ')} did not upload. Open the task and attach ${failed.length === 1 ? 'it' : 'them'} again.`)
          return
        }
      }
      toast(`${noun} added ${forWhom}: “${title.trim()}”`)
      onDone(id)
    } catch (e: any) {
      setError(e?.code === 'permission-denied'
        ? 'That task was refused. You can only give tasks to yourself and to your own team.'
        : 'Could not save it. Try again.')
    } finally { setSaving(false) }
  }

  /** Neither a meeting nor a request: the fields of an ordinary task. */
  const plain = !meeting && !asking
  const repeating = plain && repeat !== 'none'
  const rule = plain ? repeatRule() : null

  return (
    <FormBox title={parentOf ? `Sub-task of “${parentOf.title}”` : followUpOf ? `Follow-up to “${followUpOf.title}”` : asking ? 'Ask an admin'
      : meeting ? `New ${TASK_KIND_LABEL[kind as TaskKind].toLowerCase()}` : 'New task'}
      sub={asking ? 'A request, not an order: the admin you ask accepts it, and it becomes their task, or declines it with a reason.'
        : meeting ? 'Yours: seen by you and the admins only, not by the people you name.'
        : people.length > 1 ? 'For you or someone on your team. It shows up on the day you pick.' : 'It shows up on the day you pick.'}>
    <div data-testid="task-form" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {offersKinds && (
        <Field label="Type">
          <div data-testid="task-kind">
            <ChipGroup value={kind} onChange={(k: FormKind) => { setKind(k); setWithUids([]); setPartyId(''); setError('') }}
              options={[{ id: 'task' as const, label: 'Task' }, { id: 'meeting' as const, label: TASK_KIND_LABEL.meeting },
                { id: 'joint_field' as const, label: TASK_KIND_LABEL.joint_field },
                ...(admins.length ? [{ id: 'ask' as const, label: 'Ask an admin' }] : [])]} />
          </div>
        </Field>
      )}
      {plain && templates.length > 0 && (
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
      {asking && (
        <Field label="Who you are asking">
          <div data-testid="task-ask-of">
            <CustomSelect value={askOf} onChange={setAskOf} placeholder="Pick an admin"
              options={admins.map(a => ({ value: a.uid, label: a.name, sub: ROLE_LABELS_PLAIN[a.role] }))} />
          </div>
        </Field>
      )}
      <Field label={asking ? 'What you need' : meeting ? 'What is it' : 'Task'}>
        <input value={title} onChange={e => setTitle(e.target.value)} autoFocus
          placeholder={kind === 'meeting' && meeting ? 'e.g. Team review' : kind === 'joint_field' && meeting ? 'e.g. Beach Road beat' : 'e.g. Design the Diwali poster'}
          style={inputStyle(t)} />
      </Field>
      {meeting && (
        <div data-testid="task-meeting" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Field label={kind === 'joint_field' ? 'Who you are out with' : `Who is there (optional) · ${withUids.length}`}
            note={nameable.length === 0
              ? (kind === 'joint_field' ? 'No field staff report to you yet. An admin sets who reports to whom.' : 'Nobody reports to you yet. An admin sets who reports to whom.')
              : kind === 'joint_field' ? 'One of the reps who report to you.' : `Up to ${MAX_MEETING_PEOPLE}, from the people who report to you. They are named on it; it is not shown to them.`}>
            {kind === 'joint_field' ? (
              <CustomSelect value={withUids[0] ?? ''} onChange={(uid: string) => setWithUids(uid ? [uid] : [])}
                placeholder="Pick a rep"
                options={nameable.map(u => ({ value: u.uid, label: u.name, sub: u.designation || ROLE_LABELS_PLAIN[u.role] }))} />
            ) : (
              <CustomSelect values={withUids} value="" onChange={() => {}} placeholder="Choose people"
                onToggle={(uid: string) => setWithUids(prev => prev.includes(uid) ? prev.filter(x => x !== uid)
                  : prev.length >= MAX_MEETING_PEOPLE ? prev : [...prev, uid])}
                options={nameable.map(u => ({ value: u.uid, label: u.name, sub: u.designation || ROLE_LABELS_PLAIN[u.role] }))} />
            )}
          </Field>
          {kind === 'meeting' && (
            <Field label="With a distributor or retailer (optional)">
              <CustomSelect value={partyId} onChange={setPartyId} placeholder="Nobody in particular"
                options={[{ value: '', label: 'Nobody in particular' },
                  ...parties.map(p => ({ value: p.id!, label: p.name, sub: p.place }))]} />
            </Field>
          )}
          <label data-testid="task-happened" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, color: t.text2, cursor: 'pointer', minHeight: 32 }}>
            <input type="checkbox" checked={happened} onChange={e => setHappened(e.target.checked)}
              style={{ width: 16, height: 16, accentColor: t.text2 }} />
            It already happened — save it as done
          </label>
        </div>
      )}
      <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', alignItems: 'start' }}>
        {asking ? (
          <Field label="Needed by (optional)" note="What you hope for. The admin is not held to it.">
            <DateInput type="date" value={neededBy} onChange={setNeededBy} min={localDateStr()} ariaLabel="Needed by" />
          </Field>
        ) : (
        <Field label={repeating ? 'Starts' : 'Day'}>
          <DateInput type="date" value={date} onChange={setDate} />
        </Field>
        )}
        {plain && (
        <Field label="Target date (optional)" note={repeating ? 'For the first one; each later one keeps the same gap.' : 'When it has to be finished by.'}>
          <DateInput type="date" value={targetDate} onChange={setTargetDate} min={date} ariaLabel="Target date" />
        </Field>
        )}
        {plain && people.length > 1 && (
          <Field label="For">
            <CustomSelect value={assignee} onChange={setAssignee}
              options={people.map(p => ({
                value: p.uid,
                label: p.uid === appUser.uid ? `${p.name} (you)` : p.name,
                sub: p.designation || ROLE_LABELS_PLAIN[p.role],
              }))} />
          </Field>
        )}
        {plain && (
        <Field label="Estimate (optional)" note="How long you expect it to take.">
          <div data-testid="task-estimate">
            <CustomSelect value={estimate} onChange={setEstimate} options={ESTIMATE_OPTIONS} />
          </div>
        </Field>
        )}
      </div>
      {plain && allLabels.length > 0 && (
        <Field label={`Labels (optional) · up to ${MAX_LABELS}`}>
          <LabelPicker all={allLabels} value={labels} onChange={setLabels} />
        </Field>
      )}
      {plain && !followUpOf && !parentOf && (
        <Field label="Follow-up of (optional)" note="Work that comes out of another task: it links back to it.">
          <TaskPicker picked={pickedOrigin} onPick={setPickedOrigin} label="Follow-up of" />
        </Field>
      )}
      {plain && !origin && !parentOf && (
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
                    style={{ minWidth: 44, padding: '8px 10px', borderRadius: 12, fontSize: 13, cursor: 'pointer',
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
      )}
      {plain && (
      <Field label="Priority">
        <ChipGroup value={priority} onChange={setPriority}
          options={(['low', 'medium', 'high', 'urgent'] as TaskPriority[]).map(p => ({ id: p, label: PRIORITY_LABEL[p] }))} />
      </Field>
      )}
      <Field label="Description (optional)" note={meeting ? 'The agenda, or what came of it.' : 'What it is about. **bold**, *italic* and - lists show formatted.'}>
        <GrowingTextarea value={notes} onChange={setNotes} rows={3} aria-label="Description"
          style={{ ...inputStyle(t), fontFamily: 'inherit' }} />
      </Field>
      <Field label="Checklist (optional)" note={meeting ? 'Things to get ready, up to ' + MAX_CHECKLIST + '.' : `Steps to tick off, up to ${MAX_CHECKLIST}.`}>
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
      {plain && (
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
      )}
      {error && <Note tone="warn">{error}</Note>}
      {savedWithGaps ? (
        <>
          <Note tone="warn">{savedWithGaps}</Note>
          <div><PrimaryButton onClick={() => onDone('')}>Done</PrimaryButton></div>
        </>
      ) : (
        <div style={{ display: 'flex', gap: 8 }}>
          <PrimaryButton onClick={save} disabled={saving}>
            {saving ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <span className="oc-spin" aria-hidden />{`${progress || 'Saving'}…`}
              </span> : repeating ? 'Start repeating'
              : asking ? 'Send request' : meeting ? `Add ${TASK_KIND_LABEL[kind as TaskKind].toLowerCase()}` : parentOf ? 'Add sub-task' : followUpOf ? 'Add follow-up' : 'Add task'}
          </PrimaryButton>
          <GhostButton onClick={onCancel}>Cancel</GhostButton>
        </div>
      )}
      {saving && slow && (
        <div data-testid="task-form-slow" role="status" style={{ fontSize: 13, color: t.text2, lineHeight: 1.5 }}>
          Still working: the connection is slow. Keep this open; it finishes on its own.
        </div>
      )}
    </div>
    </FormBox>
  )
}
