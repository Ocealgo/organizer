import { useEffect, useMemo, useState } from 'react'
import { collection, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import type { DutySession } from '../../types'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useTeam, scopesFor, inScope as scopeTest, type Scope } from '../../data/team'
import { useTasks, useClosedTasks, useTasksWithStatus, minutesLabel, SOURCE_LABEL, type TaskSource } from '../../data/tasks'
import { usePlansForMonth } from '../../data/plans'
import { reviewableStaff } from '../plans/PlanReview'
import { PageHeader, Eyebrow, ChipGroup, EmptyState, StatGrid, StatCard, Note } from '../../components/ui'
import PeriodPicker, { usePeriod } from '../../components/PeriodPicker'
import ScopePicker from '../../components/ScopePicker'
import LazyChart from '../../components/LazyChart'
import RankedBars, { type RankedRow } from '../../components/RankedBars'
import { localDateStr } from '../../utils/date'
import {
  headline, previousRange, changePct, overTime, perPerson, closingSpeed, bucketsOf, soFar, type PersonRow,
} from './officeInsights'

/** Office start/end-of-day records between two days. */
function useOfficeDays(from: string, to: string) {
  const [days, setDays] = useState<DutySession[]>([])
  useEffect(() => onSnapshot(
    query(collection(db, 'duty_sessions'), where('date', '>=', from), where('date', '<=', to)),
    snap => setDays(snap.docs.map(d => ({ id: d.id, ...d.data() } as DutySession)).filter(d => d.kind === 'office')),
  ), [from, to])
  return days
}

type RankBy = 'finished' | 'ontime' | 'overdue' | 'reopens' | 'logged' | 'plan'
const RANK_LABEL: Record<RankBy, string> = {
  finished: 'Finished', ontime: 'On time %', overdue: 'Overdue', reopens: 'Reopens', logged: 'Hours logged', plan: 'Plan %',
}

const monthEnd = (m: string) => { const [y, mm] = m.split('-').map(Number); return localDateStr(new Date(y, mm, 0)) }

/**
 * What the office got done, and how: work planned against work finished over
 * time, how much of it on time, who did what and where their work came from,
 * how fast managers close finished work, monthly plans against the calendar,
 * and what is in people's way.
 *
 * Reads only what is already recorded. My team is direct reports; admins can
 * pick Everyone. A month to start: a week is too short to show a trend.
 */
export default function OfficeReport({ onBack, onOpenPerson }: {
  onBack: () => void
  onOpenPerson: (uid: string) => void
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const team = useTeam()
  const today = localDateStr()
  const period = usePeriod('month')
  // Read up to today, and against the same number of days just before.
  const r = soFar(period.range, today)
  const before = previousRange(r)
  const days = Math.round((new Date(r.to + 'T00:00:00').getTime() - new Date(r.from + 'T00:00:00').getTime()) / 86400000) + 1
  const scopes = scopesFor(appUser, { mine: false })
  const [scope, setScope] = useState<Scope>('team')
  const [rankBy, setRankBy] = useState<RankBy>('finished')

  const { tasks: allNow, loaded } = useTasks(appUser, r.from, r.to)
  const { tasks: allBefore } = useTasks(appUser, before.from, before.to)
  const { tasks: closedNow } = useClosedTasks(appUser, r.from, r.to)
  const { tasks: doneNow } = useTasksWithStatus(appUser, 'done')
  const daysNowAll = useOfficeDays(r.from, r.to)
  const daysBeforeAll = useOfficeDays(before.from, before.to)
  const plans = usePlansForMonth(appUser, period.month)
  const { tasks: monthTasks } = useTasks(appUser, `${period.month}-01`, monthEnd(period.month))

  const people = useMemo(() => {
    if (!appUser) return []
    const test = scopeTest(appUser, team, scope)
    return reviewableStaff(appUser, team.approved).filter(u => test(u.uid)).sort((a, b) => a.name.localeCompare(b.name))
  }, [appUser, team, scope])
  const ids = useMemo(() => new Set(people.map(u => u.uid)), [people])
  const mineT = <T extends { assigneeUid: string }>(xs: T[]) => xs.filter(x => ids.has(x.assigneeUid))
  const mineD = (xs: DutySession[]) => xs.filter(x => ids.has(x.uid))

  const tasksNow = mineT(allNow)
  const daysNow = mineD(daysNowAll)
  const now = headline(tasksNow, daysNow, today)
  const was = headline(mineT(allBefore), mineD(daysBeforeAll), today)
  const waiting = mineT(doneNow).length
  // Drawn over the whole period picked, stopping at today.
  const series = overTime(tasksNow, daysNow, period.range, today)
  /** Same rule as bucketsOf: days up to two weeks, weeks beyond. */
  const daily = bucketsOf(period.range).every(b => b.from === b.to)
  const rows = perPerson(people, tasksNow, daysNow, today, plans, monthTasks)
  const closers = closingSpeed(mineT(closedNow))
  const sources = (Object.keys(SOURCE_LABEL) as TaskSource[]).map(s => ({
    id: s, label: SOURCE_LABEL[s], value: rows.reduce((n, p) => n + p.sources[s], 0),
  }))
  const blockerList = daysNow.filter(d => d.blockers?.trim()).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6)

  const vs = (a: number, b: number, unit = '') => {
    const c = changePct(a, b)
    const span = `the ${days === 1 ? 'day' : `${days} days`} before`
    return c === null ? `nothing in ${span}` : `${c === 0 ? 'level with' : `${c > 0 ? 'up' : 'down'} ${Math.abs(c)}% on`} ${b}${unit} in ${span}`
  }
  const hours = (m: number) => m ? minutesLabel(m) : '0'
  const short = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })

  const value = (p: PersonRow): number => {
    switch (rankBy) {
      case 'finished': return p.finished
      case 'ontime': return p.onTimePct ?? 0
      case 'overdue': return p.overdue
      case 'reopens': return p.reopens
      case 'logged': return Math.round((p.loggedMinutes / 60) * 10) / 10
      case 'plan': return p.plan && p.plan.total ? Math.round((p.plan.done / p.plan.total) * 100) : 0
    }
  }
  const ranked: RankedRow[] = rows
    .filter(p => rankBy !== 'plan' || p.plan)
    .map(p => ({
      id: p.uid, label: p.name, value: value(p),
      detail: rankBy === 'plan' && p.plan
        ? `${p.plan.done} of ${p.plan.total} done · ${p.plan.dueByToday} due by today`
        : `${p.finished} of ${p.planned} planned finished · ${p.onTimePct ?? '—'}% on time · ${p.overdue} overdue`,
    }))
  const rankFormat = (n: number) => rankBy === 'ontime' || rankBy === 'plan' ? `${n}%` : rankBy === 'logged' ? `${n} h` : String(n)

  const cell = { padding: '9px 10px 9px 0', borderBottom: `0.5px solid ${t.border}`, whiteSpace: 'nowrap' as const }
  const section = (label: string, sub?: string) => (
    <div style={{ marginBottom: 10 }}>
      <Eyebrow>{label}</Eyebrow>
      {sub && <div style={{ fontSize: 12, color: t.text3, marginTop: 4 }}>{sub}</div>}
    </div>
  )

  return (
    <div data-testid="office-report" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow="Reports" title="Office work report"
        subtitle={`${period.label}${period.range.to > today && period.range.from <= today ? ', so far' : ''} · what got done, on time or not, and what is in the way`} onBack={onBack} />
      <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 30, maxWidth: 1000 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <ScopePicker scopes={scopes} value={scope} onChange={setScope} testId="office-report-scope" />
          <PeriodPicker p={period} testId="office-report-period" />
        </div>

        {people.length === 0 ? (
          <EmptyState title="No office staff to show"
            body={scope === 'team' ? 'Office staff who report to you appear here.' : 'Office staff appear here.'} />
        ) : !loaded ? null : (
          <>
            {/* 1. Headline */}
            <div data-testid="office-headline">
              <StatGrid>
                <StatCard value={`${now.finished} / ${now.planned}`} label="Finished" context={vs(now.finished, was.finished)}
                  explain="Planned tasks in the period that are Done or Closed. Logged work is counted separately." />
                <StatCard value={now.onTimePct === null ? '—' : `${now.onTimePct}%`} label="On time"
                  context={was.onTimePct === null ? `nothing in the ${days} days before` : `${was.onTimePct}% in the ${days} days before`}
                  explain="Of finished planned work, the share done by its target date, or by its day when it has none." />
                <StatCard value={now.overdue} label="Overdue now" context="Planned before today, not finished" />
                <StatCard value={waiting} label="Waiting to close" context="Done, not closed yet" />
                <StatCard value={now.reopened} label="Reopened" context="Sent back at least once" />
                <StatCard value={hours(now.loggedMinutes)} label="Logged" context={vs(Math.round(now.loggedMinutes / 60), Math.round(was.loggedMinutes / 60), ' h')} />
                <StatCard value={now.daysPresent} label="Days present" context={vs(now.daysPresent, was.daysPresent)} />
                <StatCard value={now.blockers} label="Blockers" context="Days someone wrote one" />
              </StatGrid>
            </div>

            {/* 2. Planned against finished */}
            <div data-testid="office-throughput">
              {section('Planned and finished', `Of the work planned for each ${daily ? 'day' : 'week'}, how much is finished`)}
              <LazyChart data={series.map(p => ({ label: p.label, current: p.finished, previous: p.planned }))}
                unit="tasks" currentLabel="Finished" previousLabel="Planned" previousDashed />
            </div>

            {/* 3. On time */}
            <div data-testid="office-ontime">
              {section('On time', 'Share of finished work done by its planned day')}
              <LazyChart data={series.map(p => ({ label: p.label, current: p.onTimePct }))}
                unit="" format={n => `${n}%`} currentLabel="On time" previousLabel="" height={180} />
            </div>

            {/* 4. People, ranked */}
            <div data-testid="office-ranked">
              {section('People', 'Hover or tab to a bar for the detail; the table below has every figure')}
              <div style={{ marginBottom: 12 }}>
                <ChipGroup value={rankBy} onChange={setRankBy}
                  options={(Object.keys(RANK_LABEL) as RankBy[]).map(k => ({ id: k, label: RANK_LABEL[k] }))} />
              </div>
              <RankedBars rows={ranked} format={rankFormat}
                emptyText={rankBy === 'plan' ? 'Nobody has an approved plan this month.' : 'Nothing recorded in this period.'} />
            </div>

            {/* The table: every figure, and the way into a person's tasks. */}
            <div className="oc-scroll-x">
              <table data-testid="office-report-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14, minWidth: 900 }}>
                <thead>
                  <tr style={{ color: t.text3, fontSize: 12, textAlign: 'left' }}>
                    {['Person', 'Finished', 'On time', 'Overdue', 'Reopens', 'Logged', 'Days in',
                      'Plan', 'Assigned', 'Self-made', 'From plan', 'Logged work'].map(h => (
                      <th key={h} style={{ fontWeight: 400, padding: '8px 10px 8px 0', borderBottom: `0.5px solid ${t.border}` }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(p => (
                    <tr key={p.uid} data-testid={`office-report-row-${p.uid}`} className="oc-row" style={{ cursor: 'pointer' }}
                      onClick={() => onOpenPerson(p.uid)}>
                      <td style={{ ...cell, color: t.text }}>{p.name}</td>
                      <td style={{ ...cell, color: t.text }}>{p.finished} / {p.planned}</td>
                      <td style={{ ...cell, color: t.text2 }}>{p.onTimePct === null ? '—' : `${p.onTimePct}%`}</td>
                      <td style={{ ...cell, color: p.overdue ? t.warn : t.text3 }}>{p.overdue}</td>
                      <td style={{ ...cell, color: p.reopens ? t.warn : t.text3 }}>{p.reopens}</td>
                      <td style={{ ...cell, color: t.text2 }}>{p.loggedMinutes ? minutesLabel(p.loggedMinutes) : '—'}</td>
                      <td style={{ ...cell, color: t.text2 }}>{p.daysPresent}</td>
                      <td style={{ ...cell, color: p.plan && p.plan.done < p.plan.dueByToday ? t.warn : t.text2 }}>
                        {p.plan ? `${p.plan.done} / ${p.plan.total}` : '—'}
                        {p.plan && <div style={{ fontSize: 12, color: t.text3 }}>{p.plan.dueByToday} due by today</div>}
                      </td>
                      <td style={{ ...cell, color: t.text2 }}>{p.sources.assigned}</td>
                      <td style={{ ...cell, color: t.text2 }}>{p.sources.self}</td>
                      <td style={{ ...cell, color: t.text2 }}>{p.sources.plan}</td>
                      <td style={{ ...cell, color: t.text2 }}>{p.sources.logged}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* 5. Where work comes from */}
            <div data-testid="office-sources">
              {section('Where the work comes from', 'Given by a manager, planned by themselves, from the monthly plan, or logged after doing it')}
              <RankedBars rows={sources} emptyText="No tasks in this period." />
            </div>

            {/* 6. Closing speed */}
            <div data-testid="office-closing">
              {section('Closing speed', 'Average days from Done to Closed, for work closed in the period, by who closed it')}
              {closers.length === 0
                ? <div style={{ fontSize: 13, color: t.text3 }}>Nothing closed in this period.</div>
                // All closed the day they were done: no bar has any length,
                // and that is the best case, so it is said rather than hidden.
                : closers.every(c => c.avgDays === 0)
                ? <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
                    {closers.map(c => (
                      <div key={c.uid} style={{ borderTop: `0.5px solid ${t.border}`, padding: '9px 0', fontSize: 14, color: t.text }}>
                        {c.name} <span style={{ color: t.text3 }}>· {c.closed} closed, each on the day it was done</span>
                      </div>
                    ))}
                  </div>
                : <RankedBars rows={closers.map(c => ({ id: c.uid, label: c.name, value: c.avgDays,
                    detail: `${c.closed} closed · ${c.avgDays} days on average` }))}
                    format={n => `${n} d`} />}
            </div>

            {/* 7. Blockers */}
            <div data-testid="office-blockers">
              {section('Blockers', 'Days someone wrote what was in their way when ending the day')}
              <LazyChart data={series.map(p => ({ label: p.label, current: p.blockers }))}
                unit="blockers" currentLabel="Blockers" previousLabel="" height={150} />
              {blockerList.length > 0 && (
                <div style={{ marginTop: 12, borderBottom: `0.5px solid ${t.border}` }}>
                  {blockerList.map(d => (
                    <div key={d.id} style={{ borderTop: `0.5px solid ${t.border}`, padding: '9px 0', fontSize: 14 }}>
                      <span style={{ color: t.text }}>{d.name}</span>
                      <span style={{ color: t.text3 }}> · {short(d.date)}</span>
                      <div style={{ color: t.text2, marginTop: 2, lineHeight: 1.5 }}>{d.blockers}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {plans.length === 0 && (
              <Note>Nobody in view has a monthly plan for {new Date(period.month + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long' })}. Everything above works without one.</Note>
            )}
          </>
        )}
      </div>
    </div>
  )
}
