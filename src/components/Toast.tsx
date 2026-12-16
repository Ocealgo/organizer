import { useEffect, useState } from 'react'
import { useTheme } from '../context/ThemeContext'

/**
 * One short message at the bottom of the screen: what a press is doing
 * ("Saving labels…") and then what it did ("Labels saved"), or why it failed.
 * One at a time; a new one replaces the last. Mounted once (App), so it
 * outlives the screen that raised it, as after deleting a task.
 */
export type ToastTone = 'busy' | 'ok' | 'warn'
type Shown = { id: number; text: string; tone: ToastTone }

let current: Shown | null = null
let listener: ((s: Shown | null) => void) | null = null
let seq = 0

function show(s: Shown | null) { current = s; listener?.(s) }

/** Show a message. A busy one stays until replaced; the others go by themselves. Returns its id. */
export function toast(text: string, tone: ToastTone = 'ok'): number {
  const id = ++seq
  show({ id, text, tone })
  if (tone !== 'busy') window.setTimeout(() => { if (current?.id === id) show(null) }, tone === 'warn' ? 5000 : 2600)
  return id
}

/** Change a busy message in place (only if it is still the one showing). */
export function retoast(id: number, text: string) {
  if (current?.id === id) show({ ...current, text })
}

export function ToastHost() {
  const { t } = useTheme()
  const [s, setS] = useState<Shown | null>(current)
  useEffect(() => { listener = setS; return () => { listener = null } }, [])
  return (
    <div className="oc-toast" role="status" aria-live="polite" data-testid="toast">
      {s && (
        <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 18px', borderRadius: 14,
          background: t.text, color: t.bg, fontSize: 14, fontWeight: 500, boxShadow: t.shadow, maxWidth: 'min(520px, 92vw)',
          animation: 'fadeIn .18s ease-out' }}>
          {s.tone === 'busy' && <span className="oc-spin" aria-hidden />}
          {s.tone === 'ok' && <span aria-hidden style={{ fontWeight: 700 }}>✓</span>}
          {s.tone === 'warn' && <span aria-hidden style={{ fontWeight: 700, color: t.warn }}>!</span>}
          <span>{s.text}</span>
        </div>
      )}
    </div>
  )
}
