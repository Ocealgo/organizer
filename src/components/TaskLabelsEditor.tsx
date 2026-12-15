import { useEffect, useState } from 'react'
import { useTheme } from '../context/ThemeContext'
import type { TaskLabel } from '../types'
import { useTaskLabels, saveTaskLabels, newLabelId, LABEL_COLORS, LABEL_NAME_MAX, MAX_LABEL_LIST, MAX_LABELS } from '../data/taskLabels'
import { GhostButton, PrimaryButton, inputStyle } from './ui'
import { LabelChip } from './TaskLabels'
import { useConfirm } from '../hooks/useConfirm'

/**
 * Settings → Task labels (super admin): the one list everybody labels tasks
 * from. A name and a colour each. Saved as a whole; a deleted label comes off
 * every task, a renamed one changes everywhere.
 */
export default function TaskLabelsEditor() {
  const { t } = useTheme()
  const { labels } = useTaskLabels()
  const [draft, setDraft] = useState<TaskLabel[] | null>(null)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const { modal, showDanger } = useConfirm()
  const list = draft ?? labels
  useEffect(() => { if (note) { const id = window.setTimeout(() => setNote(''), 3000); return () => window.clearTimeout(id) } }, [note])

  const edit = (fn: (l: TaskLabel[]) => TaskLabel[]) => setDraft(fn(list))
  const names = list.map(l => l.name.trim().toLowerCase())
  const dupe = names.some((n, i) => n && names.indexOf(n) !== i)
  const blank = list.some(l => !l.name.trim())
  const removed = labels.filter(l => !list.some(d => d.id === l.id))

  const save = async () => {
    if (removed.length && !await showDanger(
      removed.length === 1 ? `Delete “${removed[0].name}”?` : `Delete ${removed.length} labels?`,
      'They come off every task that has them. The tasks themselves stay as they are.', 'Delete and save')) return
    setSaving(true)
    try {
      await saveTaskLabels(list)
      setDraft(null)
      setNote('Saved. Everybody sees the change.')
    } catch {
      setNote('Could not save. Try again.')
    } finally { setSaving(false) }
  }

  return (
    <div data-testid="settings-task-labels" style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 640 }}>
      {modal}
      <div style={{ fontSize: 14, color: t.text3, lineHeight: 1.6 }}>
        Labels tell tasks apart: Design, Print, Social… Anybody on a task can put up to {MAX_LABELS} on it,
        and lists and boards filter by them. This is the one list everybody picks from.
      </div>
      {list.map((l, i) => (
        <div key={l.id} data-testid="label-row" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <input value={l.name} maxLength={LABEL_NAME_MAX} aria-label={`Label ${i + 1} name`}
            onChange={e => edit(ls => ls.map(x => x.id === l.id ? { ...x, name: e.target.value } : x))}
            style={{ ...inputStyle(t, { missing: !l.name.trim() }), width: 200 }} />
          <div role="radiogroup" aria-label={`Label ${i + 1} colour`} style={{ display: 'flex', gap: 6 }}>
            {Object.entries(LABEL_COLORS).map(([key, c]) => (
              <button key={key} type="button" role="radio" aria-checked={l.color === key} aria-label={c.name} title={c.name}
                onClick={() => edit(ls => ls.map(x => x.id === l.id ? { ...x, color: key } : x))}
                style={{ width: 22, height: 22, borderRadius: 11, background: c.hex, cursor: 'pointer', padding: 0,
                         border: l.color === key ? `2px solid ${t.text}` : '2px solid transparent',
                         boxShadow: l.color === key ? `0 0 0 2px ${t.card} inset` : 'none' }} />
            ))}
          </div>
          {l.name.trim() && <LabelChip label={l} />}
          <GhostButton ariaLabel={`Delete label ${l.name || i + 1}`}
            onClick={() => edit(ls => ls.filter(x => x.id !== l.id))}>Delete</GhostButton>
        </div>
      ))}
      {!list.length && <div style={{ fontSize: 13, color: t.text3 }}>No labels yet.</div>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <GhostButton disabled={list.length >= MAX_LABEL_LIST}
          onClick={() => edit(ls => [...ls, { id: newLabelId(), name: '', color: Object.keys(LABEL_COLORS)[ls.length % 8] }])}>
          Add a label
        </GhostButton>
        {draft && (
          <>
            <PrimaryButton disabled={saving || blank || dupe} onClick={save}>{saving ? 'Saving' : 'Save labels'}</PrimaryButton>
            <GhostButton onClick={() => setDraft(null)}>Cancel</GhostButton>
          </>
        )}
      </div>
      {(blank || dupe) && draft && (
        <div style={{ fontSize: 13, color: t.warn }}>{blank ? 'Give every label a name.' : 'Two labels have the same name.'}</div>
      )}
      {note && <div role="status" style={{ fontSize: 13, color: t.text3 }}>{note}</div>}
    </div>
  )
}
