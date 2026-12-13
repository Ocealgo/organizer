import { useEffect, useMemo, useState } from 'react'
import { collection, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import {
  AppUser, CallTarget, RemoteContact, callOutcomeText, ORDER_CHANNEL_LABEL,
} from '../../types'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useTeam, scopesFor, inScope, type Scope } from '../../data/team'
import {
  CallKind, CALL_KIND_LABEL, Funnel, emptyFunnel, addCall, hitRate, ofKind, owedCallBacks,
  hasTarget, progressOn, monthRecord, targetText, progressText, recordText, MonthRecord, PeriodProgress,
} from '../../data/callFunnel'
import { useCallTargets } from '../../data/callTargets'
import ScopePicker from '../../components/ScopePicker'
import DateInput from '../../components/DateInput'
import {
  PageHeader, ChipGroup, EmptyState, StatGrid, StatCard, Field, Eyebrow, ShowHide,
} from '../../components/ui'
import { localDateStr, localMonthStr } from '../../utils/date'

/** How far back a call-back can have been asked for and still be counted as owed. */
const OWED_LOOKBACK_DAYS = 120

const addDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return localDateStr(d) }

/** Who makes calls as part of the job, and so is listed even with none logged. */
const CALLER_ROLES: AppUser['role'][] = ['offline_sales', 'sales_manager']

/**
 * Calls: the funnel from calls made to orders, per person, against the call
 * targets set for them.
 *
 * Calls made counts every call and message, answered or not: the nine that
 * went nowhere are what the one that led somewhere is measured against.
 * Reached, interested and ordered follow from the result each call was
 * logged with. Call-backs owed are those still open today, whenever they
 * were asked for, attributed to whoever made the call that asked.
 *
 * Call targets are read here and set in Planner → Targets: daily, weekly or
 * monthly. A daily or weekly one reads as days or weeks met in the month.
 */
export default function CallsReport({ onBack }: { onBack: () => void }) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const team = useTeam()
  const today = localDateStr()

  const [month, setMonth] = useState(localMonthStr())
  const [kind, setKind] = useState<CallKind>('all')
  const scopes = scopesFor(appUser)
  const [scope, setScope] = useState<Scope>(scopes.includes('everyone') ? 'everyone' : 'team')
  const [open, setOpen] = useState<string | null>(null)

  const [y, m] = month.split('-').map(Number)
  const from = `${month}-01`
  const to = localDateStr(new Date(y, m, 0))
  // Back far enough to see the interested call behind a call-back still owed.
  const loadFrom = addDays(today < from ? today : from, -OWED_LOOKBACK_DAYS)
  const loadTo = to > today ? to : today

  const [calls, setCalls] = useState<RemoteContact[]>([])
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    setLoading(true)
    return onSnapshot(
      query(collection(db, 'remote_contacts'), where('date', '>=', loadFrom), where('date', '<=', loadTo)),
      snap => { setCalls(snap.docs.map(d => ({ id: d.id, ...d.data() } as RemoteContact))); setLoading(false) },
      () => setLoading(false),
    )
  }, [loadFrom, loadTo])

  const { targets: allTargets, working } = useCallTargets(month)
  const targets = allTargets.filter(hasTarget)

  const test = inScope(appUser, team, scope)
  const visible = calls.filter(c => test(c.uid) && ofKind(c, kind))
  const inMonth = visible.filter(c => c.date >= from && c.date <= to)
  const owed = owedCallBacks(visible)

  // Everyone in scope who makes calls, and anyone else in scope who logged one.
  const people = useMemo(() => {
    const ids = new Set<string>()
    for (const u of team.approved) if (CALLER_ROLES.includes(u.role) && test(u.uid)) ids.add(u.uid)
    for (const c of inMonth) ids.add(c.uid)
    for (const tg of targets) if (test(tg.uid)) ids.add(tg.uid)
    return [...ids]
      .map(uid => team.byUid.get(uid) ?? ({ uid, name: inMonth.find(c => c.uid === uid)?.name ?? 'Unknown', role: 'offline_sales' } as AppUser))
      .sort((a, b) => a.name.localeCompare(b.name))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [team, inMonth, targets, scope])

  const rows = people.map(u => {
    const f: Funnel = emptyFunnel()
    const mine = inMonth.filter(c => c.uid === u.uid).sort((a, b) => b.at - a.at)
    for (const c of mine) addCall(f, c)
    const theirOwed = owed.filter(o => o.uid === u.uid)
    return {
      u, f, mine,
      owed: theirOwed.length,
      overdue: theirOwed.filter(o => o.date < today).length,
      owedList: theirOwed.sort((a, b) => a.date.localeCompare(b.date)),
      target: targets.find(tg => tg.uid === u.uid),
    }
  }).map(r => {
    const tg = r.target
    return {
      ...r,
      // Where they stand now (only in the current month), and the month's record.
      progress: tg && month === today.slice(0, 7) ? progressOn(tg, calls, today, today) : null,
      record: tg && month <= today.slice(0, 7) ? monthRecord(tg, calls, month, today, working) : null,
    }
  })
  const total = emptyFunnel()
  for (const c of inMonth) addCall(total, c)
  const owedTotal = owed.length
  const overdueTotal = owed.filter(o => o.date < today).length
  const rate = hitRate(total)
  const monthName = month === localMonthStr() ? 'this month'
    : new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow="Reports" title="Calls" onBack={onBack}
        subtitle="Calls made to orders, per person, against the targets set for them. Every call counts, answered or not." />

      <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 980 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-end' }}>
          <div style={{ width: 180 }}>
            <Field label="Month">
              <DateInput type="month" value={month} onChange={v => v && setMonth(v)} ariaLabel="Month" />
            </Field>
          </div>
          {scopes.length > 1 && <ScopePicker scopes={scopes} value={scope} onChange={setScope} />}
          <ChipGroup value={kind} onChange={setKind}
            options={(Object.keys(CALL_KIND_LABEL) as CallKind[]).map(k => ({ id: k, label: CALL_KIND_LABEL[k] }))} />
        </div>

        <div data-testid="calls-totals">
          <StatGrid>
            <StatCard value={loading ? '—' : total.calls} label="Calls made"
              explain={`Every call and message logged ${monthName}, answered or not.`} />
            <StatCard value={loading ? '—' : total.reached} label="Reached"
              context={total.calls ? `${Math.round((total.reached / total.calls) * 100)}% of calls` : undefined}
              explain="Calls where somebody was spoken to." />
            <StatCard value={loading ? '—' : total.interested} label="Interested"
              explain="Calls that ended with a call-back day set." />
            <StatCard value={loading ? '—' : owedTotal} label="Call-backs owed"
              context={overdueTotal ? `${overdueTotal} overdue` : 'none overdue'}
              explain="Open today, whenever they were asked for: an interested call not yet followed by one that settled it." />
            <StatCard value={loading ? '—' : total.ordered} label="Ordered"
              context={rate !== null ? `${rate}% of calls` : undefined}
              explain="Calls that ended in an order booked." />
          </StatGrid>
        </div>

        <div>
          <div style={{ marginBottom: 10 }}><Eyebrow>{`By person · ${monthName}`}</Eyebrow></div>
          {rows.length === 0 ? (
            <EmptyState title="Nobody to show" body="Nobody in this view makes calls, and no calls were logged." />
          ) : (
            <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
              {rows.map(r => (
                <PersonRow key={r.u.uid} row={r} viewer={appUser}
                  open={open === r.u.uid} onToggle={() => setOpen(open === r.u.uid ? null : r.u.uid)} today={today} />
              ))}
            </div>
          )}
        </div>

        <div style={{ fontSize: 12, color: t.text3, lineHeight: 1.6, maxWidth: 620 }}>
          Call targets are set in Planner → Targets. A target counts every call, whatever the
          filter above. A call has nothing behind it but the caller’s word, so these are kept apart from
          visits and never counted as coverage. A call to a lead that ordered and became a
          shop counts as a lead’s.
        </div>
      </div>
    </div>
  )
}

interface Row {
  u: AppUser
  f: Funnel
  mine: RemoteContact[]
  owed: number
  overdue: number
  owedList: ReturnType<typeof owedCallBacks>
  target?: CallTarget
  progress: PeriodProgress | null
  record: MonthRecord | null
}

function PersonRow({ row, viewer, open, onToggle, today }: {
  row: Row; viewer: AppUser | null; open: boolean; onToggle: () => void; today: string
}) {
  const { t } = useTheme()
  const { u, f, target } = row
  const rate = hitRate(f)
  const short = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

  return (
    <div data-testid={`calls-row-${u.uid}`} style={{ borderTop: `0.5px solid ${t.border}`, padding: '14px 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 15, fontWeight: 500, color: t.text }}>
          {u.name}{viewer?.uid === u.uid ? ' (you)' : ''}
        </span>
        <ShowHide open={open} onToggle={onToggle} what="calls" />
      </div>
      <div data-testid="calls-figures" style={{ fontSize: 13, color: t.text2, marginTop: 6, lineHeight: 1.7 }}>
        <span>Calls {f.calls}</span>
        {' · '}<span>reached {f.reached}</span>
        {' · '}<span>interested {f.interested}</span>
        {' · '}<span style={{ color: row.overdue ? t.warn : undefined }}>
          call-backs {row.owed}{row.overdue ? ` (${row.overdue} overdue)` : ''}
        </span>
        {' · '}<span>ordered {f.ordered}</span>
        {rate !== null ? ` · ${rate}% hit rate` : ''}
      </div>
      <div data-testid="calls-target" style={{ fontSize: 12, color: t.text3, marginTop: 2, lineHeight: 1.6 }}>
        {target
          ? ['Target ' + targetText(target), row.progress ? progressText(row.progress) : '',
             // A monthly target in the current month already reads as "this month" above.
             row.record && !(row.record.period === 'month' && row.progress) ? (row.record.period === 'month'
               ? `${row.record.calls} / ${target.calls || '–'} calls · ${row.record.ordered} / ${target.orders || '–'} orders`
               : recordText(row.record)) : '',
             `set by ${target.setByName}`].filter(Boolean).join(' · ')
          : 'No call target'}
      </div>

      {open && (
        <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 18 }}>

          {row.owedList.length > 0 && (
            <div>
              <div style={{ marginBottom: 6 }}><Eyebrow>Call-backs owed</Eyebrow></div>
              {row.owedList.map(o => (
                <div key={o.key} style={{ fontSize: 13, color: o.date < today ? t.warn : t.text, padding: '4px 0' }}>
                  {o.partyName}{o.lead ? ' · lead' : ''} — {o.date < today ? 'was due' : 'due'} {short(o.date)}
                </div>
              ))}
            </div>
          )}

          <div>
            <div style={{ marginBottom: 6 }}><Eyebrow>{`Calls this month · ${row.mine.length}`}</Eyebrow></div>
            {row.mine.length === 0 ? (
              <div style={{ fontSize: 13, color: t.text3 }}>None logged.</div>
            ) : row.mine.map(c => (
              <div key={c.id} style={{ borderTop: `0.5px solid ${t.border}`, padding: '8px 0', fontSize: 13 }}>
                <div style={{ color: t.text }}>
                  {c.partyName}{c.leadId && !c.partyId ? ' · lead' : ''}
                  <span style={{ color: t.text3 }}> · {short(c.date)} · {ORDER_CHANNEL_LABEL[c.channel]}</span>
                </div>
                <div style={{ color: t.text2, marginTop: 2 }}>{callOutcomeText(c)}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
