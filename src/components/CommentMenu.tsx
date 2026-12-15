import { useEffect, useRef, useState } from 'react'
import { useTheme } from '../context/ThemeContext'
import { Icon } from './icons'
/**
 * A comment's ⋯ menu: Edit, Share, Delete, whichever this person may use.
 *
 * Built from plain elements, not <button>s, because the day lock disables
 * every button in the task's fieldset: Share (only a link) stays usable before
 * Start day, while Edit and Delete show greyed out there.
 */
export default function CommentMenu({ locked, onEdit, onShare, onDelete }: {
  locked: boolean
  onEdit?: () => void; onShare?: () => void; onDelete?: () => void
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
  const items = [
    onEdit && { label: 'Edit', aria: 'Edit comment', go: onEdit, off: locked, color: t.text },
    onShare && { label: 'Share link', aria: 'Share a link to this comment', go: onShare, off: false, color: t.text },
    onDelete && { label: 'Delete', aria: 'Delete comment', go: onDelete, off: locked, color: t.danger },
  ].filter(Boolean) as { label: string; aria: string; go: () => void; off: boolean; color: string }[]
  if (!items.length) return null
  const press = (e: { key: string; preventDefault: () => void }, fn: () => void) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn() }
  }
  return (
    <div ref={box} style={{ position: 'relative' }}>
      <span role="button" tabIndex={0} className="oc-action" aria-label="Comment actions" aria-haspopup="menu"
        aria-expanded={open} onClick={() => setOpen(o => !o)} onKeyDown={e => press(e, () => setOpen(o => !o))}
        style={{ display: 'inline-flex', padding: 6, margin: -4, borderRadius: 8, cursor: 'pointer',
                 color: t.text2, background: open ? t.bg3 : 'transparent' }}>
        <Icon name="more" size={20} stroke={2.6} />
      </span>
      {open && (
        <div role="menu" aria-label="Comment actions" style={{
          position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, minWidth: 168, padding: 6,
          background: t.card, border: `1px solid ${t.cardBorder}`, borderRadius: 14, boxShadow: t.shadow,
          display: 'flex', flexDirection: 'column',
        }}>
          {items.map(it => (
            <span key={it.label} role="menuitem" tabIndex={it.off ? -1 : 0} aria-label={it.aria}
              aria-disabled={it.off || undefined} title={it.off ? 'Start your day first' : undefined}
              className="oc-menuitem"
              onClick={() => { if (it.off) return; setOpen(false); it.go() }}
              onKeyDown={e => press(e, () => { if (it.off) return; setOpen(false); it.go() })}
              style={{ padding: '10px 12px', borderRadius: 10, fontSize: 14, fontWeight: 500,
                       color: it.color, opacity: it.off ? 0.4 : 1, cursor: it.off ? 'not-allowed' : 'pointer' }}>
              {it.label}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
