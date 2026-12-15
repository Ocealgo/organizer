import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTheme } from '../../context/ThemeContext'
import type { Task, TaskStatus } from '../../types'

/**
 * The board: one column per status, cards dragged between them.
 *
 * Dragging works with a mouse straight away and with a finger after a short
 * press, so a swipe still scrolls the page on a phone. While a card is held,
 * every column it may not go to is marked, and the one under the pointer says
 * why. `whyNot` mirrors the rules: a null answer means the drop is allowed.
 *
 * Wider than the screen, the board scrolls sideways; the ‹ › buttons appear
 * only then, so nobody has to guess there are more columns to the right.
 */
export default function TaskBoard({ cols, tasks, label, count, card, whyNot, onDrop }: {
  cols: TaskStatus[]
  tasks: Task[]
  label: (s: TaskStatus) => string
  count: (s: TaskStatus) => number
  card: (x: Task) => ReactNode
  /** Why `x` may not go to `s`, or null if it may. */
  whyNot: (x: Task, s: TaskStatus) => string | null
  onDrop: (x: Task, s: TaskStatus) => void
}) {
  const { t } = useTheme()
  const scroller = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ left: false, right: false })
  const [drag, setDrag] = useState<{ task: Task; x: number; y: number; over: TaskStatus | null } | null>(null)
  const dragRef = useRef(drag)
  dragRef.current = drag
  /** A drag just ended on this card: its click must not open the task. */
  const swallowClick = useRef(false)

  // Which arrows are worth showing: only when there is more to see that way.
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const update = () => setEdges({
      left: el.scrollLeft > 2,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2,
    })
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => { el.removeEventListener('scroll', update); ro.disconnect() }
  }, [cols.length])

  const step = (dir: -1 | 1) => {
    const el = scroller.current
    if (el) el.scrollBy({ left: dir * Math.max(212, el.clientWidth * 0.6), behavior: 'smooth' })
  }

  const columnAt = (x: number, y: number): TaskStatus | null => {
    const hit = document.elementFromPoint(x, y)?.closest('[data-col]') as HTMLElement | null
    return (hit?.dataset.col as TaskStatus) ?? null
  }

  /** Mouse: drag after a few pixels. Finger or pen: after holding still briefly. */
  const startPress = (e: React.PointerEvent, task: Task) => {
    if (e.button !== 0 || task.status === 'closed') return
    const touch = e.pointerType !== 'mouse'
    const sx = e.clientX, sy = e.clientY
    let started = false
    let timer: number | undefined

    const begin = (x: number, y: number) => {
      started = true
      setDrag({ task, x, y, over: columnAt(x, y) })
      if (touch && navigator.vibrate) navigator.vibrate(15)
    }
    const move = (ev: PointerEvent) => {
      if (!started) {
        const far = Math.hypot(ev.clientX - sx, ev.clientY - sy)
        if (touch) { if (far > 10) cleanup() ; return }
        if (far > 6) begin(ev.clientX, ev.clientY)
        return
      }
      // Near either edge of the board, keep scrolling it.
      const el = scroller.current
      if (el) {
        const r = el.getBoundingClientRect()
        if (ev.clientX < r.left + 48) el.scrollLeft -= 14
        else if (ev.clientX > r.right - 48) el.scrollLeft += 14
      }
      setDrag(d => d && { ...d, x: ev.clientX, y: ev.clientY, over: columnAt(ev.clientX, ev.clientY) })
    }
    // Once a finger drag has begun, the page must not scroll under it.
    const holdPage = (ev: TouchEvent) => { if (started) ev.preventDefault() }
    const up = () => {
      const d = dragRef.current
      if (started && d) {
        swallowClick.current = true
        window.setTimeout(() => { swallowClick.current = false }, 0)
        if (d.over && d.over !== d.task.status && whyNot(d.task, d.over) === null) onDrop(d.task, d.over)
      }
      cleanup()
    }
    const cleanup = () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cleanup)
      window.removeEventListener('touchmove', holdPage)
      setDrag(null)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cleanup)
    window.addEventListener('touchmove', holdPage, { passive: false })
    if (touch) timer = window.setTimeout(() => begin(sx, sy), 350)
  }

  const arrow = (dir: -1 | 1, on: boolean) => (
    <button type="button" className="oc-action" aria-label={dir < 0 ? 'Scroll board left' : 'Scroll board right'}
      data-testid={dir < 0 ? 'board-left' : 'board-right'} disabled={!on} onClick={() => step(dir)}
      style={{ width: 36, height: 36, borderRadius: 18, border: `0.5px solid ${t.border2}`, background: t.bg,
        color: on ? t.text : t.text3, opacity: on ? 1 : 0.4, cursor: on ? 'pointer' : 'default', padding: 0 }}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden style={{ display: 'block', margin: 'auto' }}>
        <path d={dir < 0 ? 'M10 3 5 8l5 5' : 'M6 3l5 5-5 5'} fill="none" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  )

  return (
    <div data-testid="task-board-wrap" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {(edges.left || edges.right) && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 12, color: t.text3, marginRight: 4 }}>More columns</span>
          {arrow(-1, edges.left)}
          {arrow(1, edges.right)}
        </div>
      )}
      <div ref={scroller} className="oc-scroll-x" data-testid="task-board"
        // A fixed height: the board stays put on the page and each column
        // scrolls its own cards, so a long To do never pushes the rest away.
        style={{ display: 'grid', gridTemplateColumns: `repeat(${cols.length}, minmax(200px, 1fr))`, gap: 12,
          height: 'clamp(360px, calc(var(--oc-screen, 100vh) - 260px), 760px)',
          userSelect: drag ? 'none' : undefined }}>
        {cols.map(s => {
          const why = drag && s !== drag.task.status ? whyNot(drag.task, s) : null
          const hovered = drag?.over === s
          const allowed = drag && s !== drag.task.status && why === null
          return (
            <div key={s} data-col={s} data-testid={`task-col-${s}`} data-blocked={why ? 'true' : undefined}
              style={{ background: why ? `color-mix(in srgb, ${t.warn} 8%, ${t.bg3})` : t.bg3, borderRadius: 18,
                padding: '10px 12px', minHeight: 0, position: 'relative',
                display: 'flex', flexDirection: 'column',
                outline: hovered ? (why ? `1.5px dashed ${t.warn}` : `1.5px solid ${t.text2}`)
                  : allowed ? `1px dashed ${t.border2}` : 'none',
                opacity: why && !hovered ? 0.6 : 1, transition: 'opacity .12s' }}>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: why ? t.warn : t.text, marginBottom: 4, display: 'flex', gap: 6, padding: '2px 2px 0' }}>
                {why && <span aria-hidden>⊘</span>}
                <span>{label(s)} · {count(s)}</span>
              </div>
              {hovered && why && (
                <div data-testid="drop-refused" role="status"
                  style={{ fontSize: 12, color: t.warn, padding: '6px 0 8px', lineHeight: 1.4 }}>
                  Can’t move here — {why}
                </div>
              )}
              <div data-testid={`task-col-scroll-${s}`} style={{ flex: 1, minHeight: 0, overflowY: 'auto',
                overscrollBehavior: 'contain', margin: '0 -4px', padding: '0 4px 4px' }}>
              {tasks.filter(x => x.status === s).sort((a, b) => a.date.localeCompare(b.date)).map(x => (
                <div key={x.id} data-testid={`card-${x.id}`} className="oc-card"
                  onPointerDown={e => startPress(e, x)}
                  onClickCapture={e => { if (swallowClick.current) { e.stopPropagation(); e.preventDefault() } }}
                  onContextMenu={e => { if (dragRef.current) e.preventDefault() }}
                  style={{ opacity: drag?.task.id === x.id ? 0.35 : 1,
                    border: `1px solid ${drag?.task.id === x.id ? t.text2 : t.cardBorder}`,
                    borderRadius: 14, background: t.card, boxShadow: t.shadow, marginTop: 8, overflow: 'hidden',
                    cursor: x.status === 'closed' ? undefined : drag ? 'grabbing' : 'grab',
                    WebkitTouchCallout: 'none' } as React.CSSProperties}>
                  {card(x)}
                </div>
              ))}
              </div>
            </div>
          )
        })}
      </div>

      {/* The card under the pointer while it is carried. */}
      {drag && (
        <div aria-hidden style={{ position: 'fixed', left: drag.x + 10, top: drag.y + 10, zIndex: 1000, pointerEvents: 'none',
          maxWidth: 240, padding: '8px 12px', borderRadius: 12, background: t.card, color: t.text, fontSize: 13,
          border: `0.5px solid ${drag.over && drag.over !== drag.task.status && whyNot(drag.task, drag.over) ? t.warn : t.border2}`,
          boxShadow: '0 6px 20px rgba(0,0,0,.25)' }}>
          {drag.over && drag.over !== drag.task.status && whyNot(drag.task, drag.over) ? '⊘ ' : ''}{drag.task.title}
        </div>
      )}
    </div>
  )
}
