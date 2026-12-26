import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useTheme } from '../context/ThemeContext'
import { useDayActions, summarise, useDayNote, saveDayNote, DAY_NOTE_MAX, type DayLine } from '../data/dayActions'
import { GhostButton, inputStyle } from './ui'

/**
 * "From your tasks": what this person did on `date`, filled in from the
 * history their actions left on tasks and plans. Only that day's actions.
 * Long lines fold after three items; tapping a task opens it when the screen
 * can (`onOpenTask`).
 */
export default function DayActions({ date, onOpenTask, compact, uid, listUpTo }: {
  date: string
  /** Someone else's day, for an admin reading it; the signed-in person's otherwise. */
  uid?: string
  onOpenTask?: (taskId: string) => void
  /** Smaller type, for inside the end-of-day sheet. */
  compact?: boolean
  /** At most this many lines (Marked done, Created…) in view, the rest scrolled to — for a long day in a small space. */
  listUpTo?: number
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const who = uid ?? appUser?.uid
  const { actions, loaded, error } = useDayActions(who, date)
  if (!appUser || !loaded) return null
  if (error) return <div style={{ fontSize: 13, color: t.text3 }}>Could not read the day's tasks.</div>
  return <DayLinesView lines={summarise(actions, { uid: who! })} onOpenTask={onOpenTask} compact={compact} listUpTo={listUpTo}
    empty={uid ? 'Nothing done on tasks this day.'
      : 'Nothing done on tasks this day yet. Whatever you create, move, finish, close or comment on shows here by itself.'} />
}

/** A day's summary lines, as DayActions draws them; `empty` when there are none (nothing if not given). */
export function DayLinesView({ lines, onOpenTask, compact, empty, listUpTo }: {
  lines: DayLine[]
  onOpenTask?: (taskId: string) => void
  compact?: boolean
  empty?: string
  /**
   * At most this many lines in view, the rest scrolled to inside the list, so
   * a busy day stays the same height. Each line still folds after three items.
   */
  listUpTo?: number
}) {
  const { t } = useTheme()
  const [open, setOpen] = useState<Set<string>>(new Set())
  const size = compact ? 13 : 14
  /** The height of the first `listUpTo` lines, measured, since a line's height depends on its items. */
  const box = useRef<HTMLDivElement>(null)
  const [cap, setCap] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!listUpTo || !el || el.children.length <= listUpTo) { setCap(null); return }
    const last = el.children[listUpTo - 1] as HTMLElement
    setCap(last.offsetTop + last.offsetHeight)
  }, [listUpTo, lines, open])
  /** Lines still below what is in view: counted as it scrolls, so the hint is never out of date. */
  const [below, setBelow] = useState(0)
  const countBelow = () => {
    const el = box.current
    if (!el) return
    const edge = el.scrollTop + el.clientHeight + 1
    setBelow(Array.from(el.children).filter(c => (c as HTMLElement).offsetTop + (c as HTMLElement).offsetHeight > edge).length)
  }
  useLayoutEffect(countBelow, [cap, lines, open])
  if (!lines.length) {
    return empty ? (
      <div data-testid="day-actions" style={{ fontSize: 13, color: t.text3, lineHeight: 1.6 }}>{empty}</div>
    ) : null
  }
  const scrolls = !!listUpTo && lines.length > listUpTo
  const list = (
    <div data-testid="day-actions" ref={box} tabIndex={scrolls ? 0 : undefined} onScroll={scrolls ? countBelow : undefined}
      aria-label={scrolls ? `What you worked on, ${lines.length} kinds of work` : undefined}
      style={{ display: 'flex', flexDirection: 'column', position: 'relative',
        ...(scrolls && cap ? { maxHeight: cap, overflowY: 'auto' as const, overscrollBehavior: 'contain' as const,
          borderBottom: `0.5px dashed ${t.border}` } : {}) }}>
      {lines.map(l => {
        const folded = l.items.length > 3 && !open.has(l.key)
        const items = folded ? l.items.slice(0, 3) : l.items
        return (
          <div key={l.key} data-testid={`day-line-${l.key}`}
            style={{ borderTop: `0.5px solid ${t.border}`, padding: compact ? '7px 0' : '10px 0', fontSize: size, lineHeight: 1.55 }}>
            <span style={{ color: t.text, fontWeight: 500 }}>{l.label}</span>
            <span style={{ color: t.text3 }}> · {l.items.length}</span>
            <div style={{ color: t.text2 }}>
              {items.map((i, n) => (
                <span key={i.id + i.text}>
                  {n > 0 && <span style={{ color: t.text3 }}> · </span>}
                  {onOpenTask && i.kind === 'task' ? (
                    <button type="button" className="oc-action" onClick={() => onOpenTask(i.id)}
                      style={{ background: 'none', border: 'none', padding: 0, font: 'inherit', color: t.text2,
                        cursor: 'pointer', textAlign: 'left', textDecoration: 'underline', textDecorationColor: t.border2,
                        textUnderlineOffset: 3 }}>
                      {i.text}
                    </button>
                  ) : i.text}
                </span>
              ))}
              {folded && (
                <button type="button" className="oc-action"
                  onClick={() => setOpen(s => new Set(s).add(l.key))}
                  style={{ background: 'none', border: 'none', padding: '0 0 0 6px', font: 'inherit', color: t.text3, cursor: 'pointer' }}>
                  and {l.items.length - 3} more
                </button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
  if (!scrolls) return list
  // A line can end cleanly at the bottom edge, so say when there is more
  // below it; how many is counted as it scrolls, and at the end it says so.
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {list}
      <span data-testid="day-actions-more" aria-live="polite" style={{ fontSize: 12, color: t.text3 }}>
        {below > 0 ? `Scroll for ${below} more` : `All ${lines.length} shown`}
      </span>
    </div>
  )
}

/**
 * A note on the day, beside the list: what the tasks do not show. Saved per
 * person and day; the box follows whichever day is picked.
 */
export function DayNoteBox({ date }: { date: string }) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const saved = useDayNote(appUser?.uid, date)
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  // Another day picked: start from that day's saved note.
  useEffect(() => { setDraft(null); setMsg('') }, [date])
  if (!appUser || saved === null) return null
  const text = draft ?? saved
  const changed = text.trim() !== saved.trim()
  const save = async () => {
    setBusy(true); setMsg('')
    try { await saveDayNote(appUser, date, text); setDraft(null); setMsg('Saved') }
    catch { setMsg('Could not save it. Try again.') }
    finally { setBusy(false) }
  }
  return (
    <div data-testid="day-note" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <textarea rows={3} value={text} maxLength={DAY_NOTE_MAX} aria-label="Additional note on the day"
        onChange={e => { setDraft(e.target.value); setMsg('') }}
        // Saved on leaving the box too, so a note typed just before ending
        // the day is not lost to a missed Save tap.
        onBlur={() => { if (changed && !busy) void save() }}
        placeholder="Anything the list above does not show — e.g. most of the afternoon went on the distributor dispute"
        style={{ ...inputStyle(t), resize: 'vertical', lineHeight: 1.5, fontFamily: 'inherit' }} />
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <GhostButton disabled={busy || !changed} onClick={save}>{busy ? 'Saving' : 'Save note'}</GhostButton>
        {msg && <span style={{ fontSize: 13, color: msg === 'Saved' ? t.text3 : t.warn }}>{msg}</span>}
      </div>
    </div>
  )
}

/** Someone's note on a day, read only, for an admin; nothing when there is none. */
export function DayNoteView({ uid, date, empty }: { uid: string; date: string; empty?: string }) {
  const { t } = useTheme()
  const note = useDayNote(uid, date)
  if (!note) return empty && note === '' ? <div style={{ fontSize: 13, color: t.text3 }}>{empty}</div> : null
  return (
    <div data-testid="day-note-view" style={{ fontSize: 13, color: t.text2, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
      <span style={{ color: t.text3 }}>Note · </span>{note}
    </div>
  )
}
