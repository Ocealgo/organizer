import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useTheme } from '../../context/ThemeContext'
import { usePaged } from '../../components/Pager'
import { inputStyle } from '../../components/ui'
import { daysInMonth, weekOfMonth, lineKeyOf, linesFrom } from '../../data/plans'
import { localDateStr } from '../../utils/date'
import type { PlanRow } from '../../types'

const PAGE = 15

/**
 * A month of plan rows is long: an uploaded calendar plus daily stories is 40+
 * rows, more than anyone should scroll. This shows one week at a time (the
 * week of today in the current month, week 1 otherwise), narrows by line
 * (Stories, Carousel…) or by a word, and pages what is left, 15 at a time.
 *
 * Returns the bar to draw above the rows, the rows for this page (grouped by
 * week by the caller as before), and the pager to draw below.
 */
export function usePlanBrowse(rows: PlanRow[], month: string): {
  bar: ReactNode
  shown: PlanRow[]
  pager: ReactNode
  matching: number
} {
  const { t } = useTheme()
  const weeks = Math.ceil(daysInMonth(month) / 7)
  const today = localDateStr()
  const startWeek = today.startsWith(month) ? weekOfMonth(today) : 1
  const [week, setWeek] = useState<number | 'all'>(startWeek)
  const [line, setLine] = useState<string>('all')
  const [find, setFind] = useState('')
  useEffect(() => { setWeek(today.startsWith(month) ? weekOfMonth(today) : 1); setLine('all'); setFind('') }, [month]) // eslint-disable-line react-hooks/exhaustive-deps

  // Rows were just added (a task, a repeat, an upload): show everything so the
  // new ones are not hidden in another week.
  const [seen, setSeen] = useState(rows.length)
  useEffect(() => {
    if (rows.length > seen) { setWeek('all'); setLine('all'); setFind('') }
    setSeen(rows.length)
  }, [rows.length]) // eslint-disable-line react-hooks/exhaustive-deps

  const lines = useMemo(() => linesFrom(rows).filter(l => !l.key.startsWith('one-')), [rows])
  const perWeek = useMemo(() => Array.from({ length: weeks }, (_, i) => rows.filter(r => weekOfMonth(r.date) === i + 1).length), [rows, weeks])
  const q = find.trim().toLowerCase()
  const matching = useMemo(() => rows.filter(r =>
    (week === 'all' || weekOfMonth(r.date) === week)
    && (line === 'all' || (line === 'one' ? lineKeyOf(r).startsWith('one-') : lineKeyOf(r) === line))
    && (!q || r.title.toLowerCase().includes(q) || (r.duty ?? '').toLowerCase().includes(q) || (r.notes ?? '').toLowerCase().includes(q)),
  ), [rows, week, line, q])
  const { shown, pager } = usePaged(matching, PAGE)

  const chip = (on: boolean) => ({
    background: on ? t.tint : 'none', border: `0.5px solid ${on ? t.text2 : t.border}`, borderRadius: 99,
    padding: '5px 11px', fontSize: 12, color: on ? t.text : t.text3, cursor: 'pointer', whiteSpace: 'nowrap' as const, minHeight: 30,
  })
  const span = (w: number) => `${(w - 1) * 7 + 1}–${Math.min(w * 7, daysInMonth(month))}`
  const hasOneOffs = rows.some(r => lineKeyOf(r).startsWith('one-'))

  const bar = rows.length === 0 ? null : (
    <div data-testid="plan-browse" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="oc-scroll-x" style={{ display: 'flex', gap: 6 }} role="tablist" aria-label="Week">
        <button type="button" className="oc-action" role="tab" aria-selected={week === 'all'} onClick={() => setWeek('all')} style={chip(week === 'all')}>
          All · {rows.length}
        </button>
        {perWeek.map((n, i) => (
          <button key={i} type="button" className="oc-action" role="tab" aria-selected={week === i + 1}
            data-testid={`week-tab-${i + 1}`} onClick={() => setWeek(i + 1)} style={chip(week === i + 1)}>
            Week {i + 1} <span style={{ color: t.text3 }}>({span(i + 1)}) · {n}</span>
          </button>
        ))}
      </div>
      {(lines.length > 1 || (lines.length && hasOneOffs)) && (
        <div className="oc-scroll-x" style={{ display: 'flex', gap: 6 }} aria-label="Line">
          <button type="button" className="oc-action" onClick={() => setLine('all')} style={chip(line === 'all')}>All lines</button>
          {lines.map(l => (
            <button key={l.key} type="button" className="oc-action" onClick={() => setLine(line === l.key ? 'all' : l.key)} style={chip(line === l.key)}>
              {l.title} · {l.target}
            </button>
          ))}
          {hasOneOffs && (
            <button type="button" className="oc-action" onClick={() => setLine(line === 'one' ? 'all' : 'one')} style={chip(line === 'one')}>One-offs</button>
          )}
        </div>
      )}
      <input value={find} onChange={e => setFind(e.target.value)} placeholder="Find a task" aria-label="Find a task"
        style={{ ...inputStyle(t), padding: '8px 11px', fontSize: 14, maxWidth: 320 }} />
      <div style={{ fontSize: 12, color: t.text3 }}>
        {matching.length === rows.length ? `${rows.length} tasks` : `${matching.length} of ${rows.length} tasks shown`}
      </div>
    </div>
  )

  return { bar, shown, pager, matching: matching.length }
}
