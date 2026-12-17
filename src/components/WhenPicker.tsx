import { useMemo, useState } from 'react'
import { useTheme } from '../context/ThemeContext'
import { localDateStr, localMonthStr, isSunday } from '../utils/date'
import DateInput from './DateInput'
import DayPicker, { HolidayNote } from './DayPicker'
import WeekPicker from './WeekPicker'
import { Eyebrow } from './ui'

/**
 * One choice of dates for a screen with several views of the same days.
 *
 * Monitor field reps shows Field activity, End of day and a Report over the
 * same window, so the window is picked once, above the tabs, and moving
 * between tabs keeps it. A week is Monday to Sunday everywhere: a rep who
 * worked a Sunday is part of that week, and targets are set a day at a time,
 * so a Sunday with none changes nothing that is measured against them.
 */

export type WhenMode = 'day' | 'week' | 'month' | 'custom'

export interface When {
  mode: WhenMode
  day: string
  /** The Monday of the chosen week. */
  week: string
  /** YYYY-MM. */
  month: string
  from: string
  to: string
}

export function mondayOf(d: string): string {
  const x = new Date(d + 'T00:00:00')
  x.setDate(x.getDate() - (x.getDay() === 0 ? 6 : x.getDay() - 1))
  return localDateStr(x)
}

export function addDays(d: string, n: number): string {
  const x = new Date(d + 'T00:00:00')
  x.setDate(x.getDate() + n)
  return localDateStr(x)
}

export function lastDayOfMonth(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return localDateStr(new Date(y, m, 0))
}

/** The first and last day the choice covers, in order. */
export function rangeOf(w: When): { from: string; to: string } {
  if (w.mode === 'day') return { from: w.day, to: w.day }
  if (w.mode === 'week') return { from: w.week, to: addDays(w.week, 6) }
  if (w.mode === 'month') return { from: `${w.month}-01`, to: lastDayOfMonth(w.month) }
  return w.from <= w.to ? { from: w.from, to: w.to } : { from: w.to, to: w.from }
}

/**
 * The state behind a WhenPicker, and the range it comes to.
 *
 * Opens on a single day: the last one that could have been worked, not
 * literally today — opened on a Sunday, every figure would be empty by
 * definition and the screen would look broken one day in seven.
 */
export function useWhen() {
  const [when, setWhen] = useState<When>(() => {
    const today = localDateStr()
    let day = today
    while (isSunday(day)) day = addDays(day, -1)
    return {
      mode: 'day', day, week: mondayOf(today), month: localMonthStr(),
      from: addDays(today, -6), to: today,
    }
  })
  const set = (p: Partial<When>) => setWhen(w => ({ ...w, ...p }))
  const range = useMemo(() => rangeOf(when), [when])
  return { when, set, range }
}

const LABEL: Record<WhenMode, string> = {
  day: 'A day', week: 'A week', month: 'A month', custom: 'A range',
}

export default function WhenPicker({ when, set, note }: {
  when: When
  set: (p: Partial<When>) => void
  /** A line under the picker, such as what the dates apply to. */
  note?: string
}) {
  const { t } = useTheme()
  const range = rangeOf(when)
  const chip = (active: boolean) => ({
    background: 'none',
    border: `0.5px solid ${active ? t.text2 : t.border}`,
    borderRadius: 99, padding: '6px 13px', fontSize: 12, fontWeight: 400 as const,
    color: active ? t.text : t.text3, cursor: 'pointer', whiteSpace: 'nowrap' as const,
  })

  return (
    <div data-testid="when-picker">
      <div style={{ marginBottom: 8 }}><Eyebrow>When</Eyebrow></div>
      <div className="oc-wrap" style={{ gap: 6, alignItems: 'center' }}>
        {(['day', 'week', 'month', 'custom'] as WhenMode[]).map(m => (
          <button key={m} className="oc-action" onClick={() => set({ mode: m })}
            aria-pressed={when.mode === m} style={chip(when.mode === m)}>
            {LABEL[m]}
          </button>
        ))}
        <div style={{ flex: '1 1 300px', display: 'flex', gap: 10, minWidth: 0 }}>
          {when.mode === 'day' && (
            <div style={{ flex: 1, minWidth: 140 }}>
              <DayPicker value={when.day} onChange={day => set({ day })} ariaLabel="Day" />
            </div>
          )}
          {when.mode === 'week' && (
            <div style={{ flex: 1, minWidth: 140 }}>
              <WeekPicker value={when.week} onChange={week => set({ week })} days={7} ariaLabel="Week" />
            </div>
          )}
          {when.mode === 'month' && (
            <div style={{ flex: 1, minWidth: 140 }}>
              <DateInput type="month" value={when.month} onChange={month => set({ month })} ariaLabel="Month" />
            </div>
          )}
          {when.mode === 'custom' && (
            <>
              <div style={{ flex: 1, minWidth: 130 }}>
                <DayPicker value={when.from} onChange={from => set({ from })} ariaLabel="From" />
              </div>
              <div style={{ flex: 1, minWidth: 130 }}>
                <DayPicker value={when.to} onChange={to => set({ to })} ariaLabel="To" />
              </div>
            </>
          )}
        </div>
      </div>
      {(when.mode === 'month' || when.mode === 'custom') && <HolidayNote from={range.from} to={range.to} />}
      {note && <div style={{ fontSize: 12, color: t.text3, marginTop: 6 }}>{note}</div>}
    </div>
  )
}
