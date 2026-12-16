import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTheme } from '../context/ThemeContext'
import { Icon } from './icons'

export interface MenuItem {
  label: string
  /** The accessible name, when the label alone is not enough ("Edit comment"). */
  aria?: string
  go: () => void
  /** Greyed out (before Start day, say), with `offWhy` on hover. */
  off?: boolean
  offWhy?: string
  danger?: boolean
  /** The current choice, when the menu picks one of several (a status): ticked, not pickable. */
  checked?: boolean
}

/**
 * A ⋯ button that opens a small box of actions: a comment's, a task's.
 * Only the items given are shown; with none, nothing is drawn.
 *
 * Built from plain elements, not <button>s, because the day lock disables
 * every button inside a task's fieldset: what stays allowed before Start day
 * (sharing a link) must still work, and the rest shows greyed out.
 */
export default function ActionMenu({ items, label, testId, trigger, disabled, disabledWhy }: {
  items: MenuItem[]; label: string; testId?: string
  /** What the button shows; ⋯ when not given. */
  trigger?: ReactNode
  /** The whole menu off (before Start day, say), with `disabledWhy` on hover. */
  disabled?: boolean; disabledWhy?: string
}) {
  const { t } = useTheme()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  if (!items.length) return null
  const press = (e: { key: string; preventDefault: () => void }, fn: () => void) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn() }
  }
  const pick = (it: MenuItem) => { if (it.off || it.checked) return; setOpen(false); it.go() }
  const toggle = () => { if (!disabled) setOpen(o => !o) }
  return (
    <div ref={box} data-testid={testId} style={{ position: 'relative' }}>
      <span role="button" tabIndex={disabled ? -1 : 0} className={trigger ? undefined : 'oc-action'} aria-label={label} aria-haspopup="menu"
        aria-expanded={open} aria-disabled={disabled || undefined} title={disabled ? disabledWhy : undefined}
        onClick={toggle} onKeyDown={e => press(e, toggle)}
        style={trigger
          ? { display: 'inline-flex', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.55 : 1 }
          : { display: 'inline-flex', padding: 6, margin: -4, borderRadius: 8, cursor: disabled ? 'not-allowed' : 'pointer',
              color: t.text2, background: open ? t.bg3 : 'transparent', opacity: disabled ? 0.4 : 1 }}>
        {trigger ?? <Icon name="more" size={20} stroke={2.6} />}
      </span>
      {open && (
        <div role="menu" aria-label={label} style={{
          position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 30, minWidth: 180, padding: 6,
          background: t.card, border: `1px solid ${t.cardBorder}`, borderRadius: 14, boxShadow: t.shadow,
          display: 'flex', flexDirection: 'column',
        }}>
          {items.map(it => (
            <span key={it.label} role="menuitem" tabIndex={it.off ? -1 : 0} aria-label={it.aria ?? it.label}
              aria-disabled={it.off || undefined} aria-current={it.checked || undefined} title={it.off ? it.offWhy : undefined}
              className="oc-menuitem"
              onClick={() => pick(it)} onKeyDown={e => press(e, () => pick(it))}
              style={{ padding: '10px 12px', borderRadius: 10, fontSize: 14, whiteSpace: 'nowrap',
                       color: it.danger ? t.danger : t.text, opacity: it.off ? 0.4 : 1,
                       fontWeight: it.checked ? 600 : 500, display: 'flex', justifyContent: 'space-between', gap: 16,
                       cursor: it.off ? 'not-allowed' : it.checked ? 'default' : 'pointer' }}>
              <span>{it.label}</span>{it.checked && <span aria-hidden>✓</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
