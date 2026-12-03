import { useMemo, useState } from 'react'
import { ChipGroup, Field } from './ui'
import DateInput from './DateInput'
import DayPicker from './DayPicker'
import WeekPicker from './WeekPicker'
import { localDateStr, localMonthStr } from '../utils/date'

export type PeriodKind = 'day' | 'week' | 'month' | 'custom'

const addDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return localDateStr(d) }
export const mondayOf = (s: string) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return localDateStr(d) }

/**
 * A stretch of time: a day, a week or a month (today, this week, this month
 * to start, and any other one picked), or a custom range. `range` is
 * inclusive YYYY-MM-DD; `month` is the month it starts in; `label` names it.
 */
export function usePeriod(initial: PeriodKind = 'day') {
  const today = localDateStr()
  const [kind, setKind] = useState<PeriodKind>(initial)
  const [day, setDay] = useState(today)
  const [week, setWeek] = useState(mondayOf(today))
  const [month, setMonth] = useState(localMonthStr())
  const [from, setFrom] = useState(addDays(today, -6))
  const [to, setTo] = useState(today)

  const range = useMemo(() => {
    if (kind === 'day') return { from: day, to: day }
    if (kind === 'week') return { from: week, to: addDays(week, 6) }
    if (kind === 'month') {
      const [y, m] = month.split('-').map(Number)
      return { from: `${month}-01`, to: localDateStr(new Date(y, m, 0)) }
    }
    return from <= to ? { from, to } : { from: to, to: from }
  }, [kind, day, week, month, from, to])

  const short = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
  const label = kind === 'day'
    ? (day === today ? 'Today' : new Date(day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }))
    : kind === 'week' ? (week === mondayOf(today) ? 'This week' : `Week of ${short(week)}`)
    : kind === 'month' ? (month === localMonthStr() ? 'This month' : new Date(month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }))
    : `${short(range.from)} – ${short(range.to)}`

  return {
    kind, setKind, day, setDay, week, setWeek, month: kind === 'month' ? month : range.from.slice(0, 7),
    monthPicked: month, setMonth, from, setFrom, to, setTo, range, label,
  }
}

export type Period = ReturnType<typeof usePeriod>

/** The chips and the picker for the chosen kind. */
export default function PeriodPicker({ p, testId }: { p: Period; testId?: string }) {
  return (
    <div data-testid={testId} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <ChipGroup value={p.kind} onChange={p.setKind}
        options={[{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'custom', label: 'Custom' }]} />
      {p.kind === 'day' && <div style={{ maxWidth: 360 }}><DayPicker value={p.day} onChange={p.setDay} ariaLabel="Day" /></div>}
      {p.kind === 'week' && <div style={{ maxWidth: 420 }}><WeekPicker value={p.week} onChange={p.setWeek} ariaLabel="Week" /></div>}
      {p.kind === 'month' && <div data-testid="period-month" style={{ maxWidth: 220 }}><DateInput type="month" value={p.monthPicked} onChange={p.setMonth} ariaLabel="Month" /></div>}
      {p.kind === 'custom' && (
        <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', maxWidth: 420 }}>
          <Field label="From"><DateInput type="date" value={p.from} onChange={p.setFrom} /></Field>
          <Field label="To"><DateInput type="date" value={p.to} onChange={p.setTo} /></Field>
        </div>
      )}
    </div>
  )
}
