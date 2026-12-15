import { useMemo, useState } from 'react'
import { useTheme } from '../../context/ThemeContext'
import { dueOf, isFinished, isOverdue, overdueLabel, PRIORITY_LABEL } from '../../data/tasks'
import type { Task } from '../../types'
import { GhostButton } from '../../components/ui'
import { localDateStr } from '../../utils/date'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const monthName = (m: string) =>
  new Date(m + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number)
  const d = new Date(y, mo - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
const longDay = (iso: string) =>
  new Date(iso + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })

/** Every day shown for a month: whole weeks, Monday first. */
function gridDays(month: string): string[] {
  const first = new Date(month + '-01T00:00:00')
  const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7))
  const [y, m] = month.split('-').map(Number)
  const last = new Date(y, m, 0)
  const end = new Date(last); end.setDate(last.getDate() + (6 - ((last.getDay() + 6) % 7)))
  const out: string[] = []
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) out.push(localDateStr(d))
  return out
}

/**
 * A month of tasks, each on the day it is due (its target date, or its own
 * day when it has none) — the day overdue is judged against, so a red mark
 * sits on the day the work was meant to be finished.
 *
 * On a wide screen a day lists up to three titles; on a phone it shows how
 * many and a mark when something is overdue. Either way, tapping a day lists
 * its tasks underneath.
 */
export default function TaskCalendar({ tasks, month, onMonth, today, onOpen, showNames, earlierOverdue, onShowOverdue }: {
  /** Already narrowed to the people in view. Placed by due day; anything outside the month is ignored. */
  tasks: Task[]
  month: string
  onMonth: (m: string) => void
  today: string
  onOpen: (id: string) => void
  /** Whose task it is, when more than one person is in view. */
  showNames: boolean
  /** Overdue work due before this month, which the grid cannot show. */
  earlierOverdue: number
  onShowOverdue: () => void
}) {
  const { t } = useTheme()
  const [picked, setPicked] = useState<string | null>(null)
  const days = useMemo(() => gridDays(month), [month])

  const byDay = useMemo(() => {
    const m = new Map<string, Task[]>()
    for (const x of tasks) {
      const d = dueOf(x)
      if (!d.startsWith(month)) continue
      const list = m.get(d) ?? []
      list.push(x)
      m.set(d, list)
    }
    // Overdue first, then open, then finished; then by priority, then age.
    const rank = (x: Task) => (isOverdue(x, today) ? 0 : isFinished(x) ? 2 : 1)
    const prio = { urgent: 0, high: 1, medium: 2, low: 3 } as const
    m.forEach(list => list.sort((a, b) => rank(a) - rank(b) || prio[a.priority] - prio[b.priority] || a.createdAt - b.createdAt))
    return m
  }, [tasks, month, today])

  const inMonth = [...byDay.values()].flat()
  const done = inMonth.filter(isFinished).length
  const overdue = inMonth.filter(x => isOverdue(x, today)).length
  const selected = picked && picked.startsWith(month) ? picked : (today.startsWith(month) ? today : null)
  const selectedTasks = selected ? byDay.get(selected) ?? [] : []

  const chip = (x: Task) => {
    const late = isOverdue(x, today)
    const fin = isFinished(x)
    return (
      <button key={x.id} type="button" className="oc-action" data-overdue={late || undefined}
        onClick={e => { e.stopPropagation(); onOpen(x.id!) }}
        title={x.title}
        style={{ display: 'block', width: '100%', textAlign: 'left', border: 'none', cursor: 'pointer',
          background: late ? 'transparent' : 'transparent', padding: '1px 0', fontSize: 11.5, lineHeight: 1.35,
          color: late ? t.warn : fin ? t.text3 : t.text, textDecoration: fin ? 'line-through' : 'none',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {late ? '● ' : ''}{showNames ? `${x.assigneeName.split(' ')[0]}: ` : ''}{x.title}
      </button>
    )
  }

  return (
    <div data-testid="task-calendar" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <GhostButton ariaLabel="Previous month" onClick={() => onMonth(shiftMonth(month, -1))}>‹</GhostButton>
          <span data-testid="cal-month" style={{ fontSize: 15, fontWeight: 500, color: t.text, minWidth: 140, textAlign: 'center' }}>
            {monthName(month)}
          </span>
          <GhostButton ariaLabel="Next month" onClick={() => onMonth(shiftMonth(month, 1))}>›</GhostButton>
        </div>
        <span data-testid="cal-summary" style={{ fontSize: 13, color: t.text2 }}>
          {inMonth.length} task{inMonth.length === 1 ? '' : 's'} · {done} done
          {overdue ? <span style={{ color: t.warn }}> · {overdue} overdue</span> : ' · none overdue'}
        </span>
      </div>

      {earlierOverdue > 0 && (
        <button type="button" className="oc-action" data-testid="cal-earlier-overdue" onClick={onShowOverdue}
          style={{ alignSelf: 'flex-start', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 13, color: t.warn }}>
          {earlierOverdue} more overdue from before {monthName(month)} · see them
        </button>
      )}

      <div role="grid" aria-label={`Tasks in ${monthName(month)}`}
        style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', border: `0.5px solid ${t.border}`, borderRadius: 14, overflow: 'hidden' }}>
        {WEEKDAYS.map(w => (
          <div key={w} style={{ fontSize: 11, color: t.text3, padding: '6px 6px', borderBottom: `0.5px solid ${t.border}`, background: t.bg2 }}>{w}</div>
        ))}
        {days.map((d, i) => {
          const list = byDay.get(d) ?? []
          const ours = d.startsWith(month)
          const late = list.filter(x => isOverdue(x, today)).length
          const isToday = d === today
          const isPicked = d === selected
          return (
            <div key={d} role="gridcell" data-testid={`cal-${d}`} aria-selected={isPicked}
              onClick={() => ours && setPicked(d)}
              style={{ minHeight: 64, padding: '4px 5px', cursor: ours ? 'pointer' : 'default', minWidth: 0,
                borderTop: i >= 7 ? `0.5px solid ${t.border}` : 'none',
                borderLeft: i % 7 ? `0.5px solid ${t.border}` : 'none',
                background: isPicked ? t.tint : 'transparent', opacity: ours ? 1 : 0.35 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                <span style={{ fontSize: 12, fontWeight: isToday ? 600 : 400, color: isToday ? t.accent : t.text2 }}>
                  {Number(d.slice(8))}
                </span>
                {/* Phone: how many, and a mark when any is overdue. */}
                {ours && list.length > 0 && (
                  <span className="oc-sm-only" style={{ fontSize: 11, color: late ? t.warn : t.text3 }}>
                    {late ? '● ' : ''}{list.length}
                  </span>
                )}
              </div>
              {ours && (
                <div className="oc-md-up" style={{ marginTop: 2 }}>
                  {list.slice(0, 3).map(chip)}
                  {list.length > 3 && (
                    <span style={{ fontSize: 11, color: t.text3 }}>+{list.length - 3} more</span>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {selected && (
        <div data-testid="cal-day">
          <div style={{ fontSize: 13, color: t.text2, marginBottom: 6 }}>
            {longDay(selected)} · {selectedTasks.length ? `${selectedTasks.length} due` : 'nothing due'}
          </div>
          {selectedTasks.map(x => {
            const late = isOverdue(x, today)
            const fin = isFinished(x)
            return (
              <button key={x.id} type="button" className="oc-row" onClick={() => onOpen(x.id!)}
                style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none',
                  borderTop: `0.5px solid ${t.border}`, padding: '10px 0', cursor: 'pointer', minHeight: 44 }}>
                <span style={{ display: 'block', fontSize: 14, color: fin ? t.text3 : t.text, textDecoration: fin ? 'line-through' : 'none' }}>
                  {x.title}
                </span>
                <span style={{ display: 'block', fontSize: 12, color: late ? t.warn : t.text3, marginTop: 2 }}>
                  {[showNames ? x.assigneeName : '', late ? overdueLabel(x, today) : '',
                    x.priority !== 'medium' ? PRIORITY_LABEL[x.priority] : '',
                    x.targetDate && x.targetDate !== x.date ? `planned ${x.date}` : ''].filter(Boolean).join(' · ') || ' '}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
