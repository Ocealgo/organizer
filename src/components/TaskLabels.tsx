import type { TaskLabel } from '../types'
import { useTheme } from '../context/ThemeContext'
import { labelHex, MAX_LABELS } from '../data/taskLabels'

/** One label as a small coloured chip. */
export function LabelChip({ label, size = 'small' }: { label: TaskLabel; size?: 'small' | 'normal' }) {
  const hex = labelHex(label.color)
  return (
    <span data-testid="task-label" style={{
      display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
      fontSize: size === 'small' ? 11 : 12, fontWeight: 600, lineHeight: 1.2,
      padding: size === 'small' ? '2px 7px' : '3px 9px', borderRadius: 999,
      color: hex, background: `${hex}1a`, border: `1px solid ${hex}40`,
    }}>
      <span aria-hidden style={{ width: 6, height: 6, borderRadius: 3, background: hex, flexShrink: 0 }} />
      {label.name}
    </span>
  )
}

/** A task's labels in a row; nothing at all when it has none. */
export function LabelChips({ labels, size }: { labels: TaskLabel[]; size?: 'small' | 'normal' }) {
  if (!labels.length) return null
  return (
    <span data-testid="task-labels" style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }}>
      {labels.map(l => <LabelChip key={l.id} label={l} size={size} />)}
    </span>
  )
}

/**
 * Pick up to three labels from the list: each a chip that toggles. Once three
 * are picked the rest wait until one is taken off.
 */
export function LabelPicker({ all, value, onChange, disabled }: {
  all: TaskLabel[]; value: string[]; onChange: (ids: string[]) => void; disabled?: boolean
}) {
  const { t } = useTheme()
  const full = value.length >= MAX_LABELS
  return (
    <div data-testid="label-picker" role="group" aria-label="Labels" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {all.map(l => {
        const on = value.includes(l.id)
        const hex = labelHex(l.color)
        const off = disabled || (!on && full)
        return (
          <button key={l.id} type="button" aria-pressed={on} disabled={off}
            title={!on && full ? `Up to ${MAX_LABELS} labels` : undefined}
            onClick={() => onChange(on ? value.filter(id => id !== l.id) : [...value, l.id])}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 34,
              padding: '5px 12px', borderRadius: 999, fontSize: 13, fontWeight: 600,
              cursor: off ? 'not-allowed' : 'pointer', opacity: off && !on ? 0.45 : 1,
              color: on ? '#fff' : hex, background: on ? hex : `${hex}14`,
              border: `1px solid ${on ? hex : `${hex}55`}`,
            }}>
            <span aria-hidden style={{ width: 7, height: 7, borderRadius: 4, background: on ? '#fff' : hex }} />
            {l.name}
          </button>
        )
      })}
      {!all.length && <span style={{ fontSize: 13, color: t.text3 }}>No labels yet. A super admin adds them on Settings.</span>}
    </div>
  )
}
