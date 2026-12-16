import { useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent } from 'react'
/**
 * A text box that grows with what is typed, so all of it can be read before it is
 * saved (a comment, a task's description). Past half the screen it scrolls instead.
 */
export default function GrowingTextarea({ value, onChange, style, rows = 2, ...rest }: {
  value: string; onChange: (v: string) => void; style?: CSSProperties; rows?: number
  placeholder?: string; autoFocus?: boolean; 'aria-label'?: string; maxLength?: number
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`
  }, [value])
  return (
    <textarea ref={ref} rows={rows} value={value} onChange={e => onChange(e.target.value)} {...rest}
      style={{ ...style, resize: 'none', overflowY: 'auto', maxHeight: '50vh', minHeight: rows * 22 + 20, boxSizing: 'border-box' }} />
  )
}
