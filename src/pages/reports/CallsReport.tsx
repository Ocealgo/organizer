import { useEffect, useMemo, useState } from 'react'
import { collection, query, where, doc, setDoc, deleteDoc } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import {
  AppUser, CallTarget, RemoteContact, callTargetId, callOutcomeText, ORDER_CHANNEL_LABEL,
} from '../../types'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useTeam, scopesFor, inScope, type Scope } from '../../data/team'
import { isAdminRole } from '../../auth/permissions'
import {
  CallKind, CALL_KIND_LABEL, Funnel, emptyFunnel, addCall, hitRate, ofKind, owedCallBacks,
} from '../../data/callFunnel'
import ScopePicker from '../../components/ScopePicker'
import DateInput from '../../components/DateInput'
import {
  PageHeader, ChipGroup, EmptyState, StatGrid, StatCard, Field, Eyebrow,
  GhostButton, PrimaryButton, ShowHide, inputStyle,
} from '../../components/ui'
import { localDateStr, localMonthStr } from '../../utils/date'

/** How far back a call-back can have been asked for and still be counted as owed. */
const OWED_LOOKBACK_DAYS = 120

const addDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return localDateStr(d) }

/** Who makes calls as part of the job, and so is listed even with none logged. */
const CALLER_ROLES: AppUser['role'][] = ['offline_sales', 'sales_manager']

/**
 * May this viewer set this person's call target? An admin, for anyone but
 * themselves; a manager who plans work, for the people who report to them.
 * The same as the rules on call_targets.
 */
export function maySetCallTarget(viewer: AppUser | null | undefined, person: AppUser): boolean {
  if (!viewer || person.uid === viewer.uid) return false
  if (isAdminRole(viewer)) return true
  return viewer.role === 'sales_manager'
    && viewer.permissions?.assign_work === true
    && person.managerId === viewer.uid
}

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
 * Targets are set here: by a manager for their own reps, by an admin for
 * managers (or anyone). They show only here, never on a rep's home.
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

  const [targets, setTargets] = useState<CallTarget[]>([])
  useEffect(() => onSnapshot(
    query(collection(db, 'call_targets'), where('month', '==', month)),
    snap => setTargets(snap.docs.map(d => ({ id: d.id, ...d.data() } as CallTarget))),
    () => setTargets([]),
  ), [month])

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
                <PersonRow key={r.u.uid} row={r} viewer={appUser} month={month}
                  open={open === r.u.uid} onToggle={() => setOpen(open === r.u.uid ? null : r.u.uid)} today={today} />
              ))}
            </div>
          )}
        </div>

        <div style={{ fontSize: 12, color: t.text3, lineHeight: 1.6, maxWidth: 620 }}>
          A call has nothing behind it but the caller’s word, so these are kept apart from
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
}

function PersonRow({ row, viewer, month, open, onToggle, today }: {
  row: Row; viewer: AppUser | null; month: string; open: boolean; onToggle: () => void; today: string
}) {
  const { t } = useTheme()
  const { u, f, target } = row
  const canSet = maySetCallTarget(viewer, u)
  const rate = hitRate(f)
  const against = (n: number, of?: number) => of ? `${n} / ${of}` : `${n}`
  const short = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

  return (
    <div data-testid={`calls-row-${u.uid}`} style={{ borderTop: `0.5px solid ${t.border}`, padding: '14px 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 15, fontWeight: 500, color: t.text }}>
          {u.name}{viewer?.uid === u.uid ? ' (you)' : ''}
        </span>
        <ShowHide open={open} onToggle={onToggle} what={canSet ? 'calls and target' : 'calls'} />
      </div>
      <div data-testid="calls-figures" style={{ fontSize: 13, color: t.text2, marginTop: 6, lineHeight: 1.7 }}>
        <span>Calls {against(f.calls, target?.calls || undefined)}</span>
        {' · '}<span>reached {f.reached}</span>
        {' · '}<span>interested {f.interested}</span>
        {' · '}<span style={{ color: row.overdue ? t.warn : undefined }}>
          call-backs {row.owed}{row.overdue ? ` (${row.overdue} overdue)` : ''}
        </span>
        {' · '}<span>ordered {against(f.ordered, target?.orders || undefined)}</span>
        {rate !== null ? ` · ${rate}% hit rate` : ''}
      </div>
      {target && (target.calls > 0 || target.orders > 0) && (
        <div style={{ fontSize: 12, color: t.text3, marginTop: 2 }}>
          Target set by {target.setByName}
        </div>
      )}

      {open && (
        <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 18 }}>
          {/* Remounted when the stored target changes, so it never edits a stale copy. */}
          {canSet && <TargetForm key={`${month}_${target?.updatedAt ?? 'none'}`} person={u} viewer={viewer!} month={month} target={target} />}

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

function TargetForm({ person, viewer, month, target }: {
  person: AppUser; viewer: AppUser; month: string; target?: CallTarget
}) {
  const { t } = useTheme()
  const [calls, setCalls] = useState(target?.calls ? String(target.calls) : '')
  const [orders, setOrders] = useState(target?.orders ? String(target.orders) : '')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  const num = (s: string) => (s.trim() === '' ? 0 : Number(s))
  const valid = [calls, orders].every(s => s.trim() === '' || /^\d{1,5}$/.test(s.trim()))
  const nothing = num(calls) === 0 && num(orders) === 0

  async function save() {
    setBusy(true); setMsg(null)
    try {
      const id = callTargetId(person.uid, month)
      if (nothing) {
        if (target) await deleteDoc(doc(db, 'call_targets', id))
      } else {
        const data: Omit<CallTarget, 'id'> = {
          uid: person.uid, name: person.name, month,
          calls: num(calls), orders: num(orders),
          setByUid: viewer.uid, setByName: viewer.name, updatedAt: Date.now(),
        }
        await setDoc(doc(db, 'call_targets', id), data)
      }
      setMsg('Saved.')
    } catch (e: any) {
      console.error('[CallsReport] could not save the target', e)
      setMsg(e?.message || 'Could not save the target.')
    } finally { setBusy(false) }
  }

  return (
    <div data-testid="call-target-form">
      <div style={{ marginBottom: 8 }}><Eyebrow>{`Target for ${new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long' })}`}</Eyebrow></div>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div style={{ width: 150 }}>
          <Field label="Calls to make">
            <input inputMode="numeric" aria-label="Calls to make" value={calls}
              onChange={e => setCalls(e.target.value.replace(/\D/g, '').slice(0, 5))}
              placeholder="0" style={inputStyle(t)} />
          </Field>
        </div>
        <div style={{ width: 150 }}>
          <Field label="Orders from calls">
            <input inputMode="numeric" aria-label="Orders from calls" value={orders}
              onChange={e => setOrders(e.target.value.replace(/\D/g, '').slice(0, 5))}
              placeholder="0" style={inputStyle(t)} />
          </Field>
        </div>
        <PrimaryButton onClick={save} disabled={busy || !valid || (nothing && !target)}>
          {busy ? 'Saving…' : target ? 'Update target' : 'Set target'}
        </PrimaryButton>
        {target && (
          <GhostButton onClick={() => { setCalls(''); setOrders('') }} disabled={busy}>Clear</GhostButton>
        )}
      </div>
      <div style={{ fontSize: 12, color: msg && msg !== 'Saved.' ? t.warn : t.text3, marginTop: 8, lineHeight: 1.6 }}>
        {msg ?? 'Calls counts every call and message, answered or not. Leave both empty, or clear them and save, to remove the target.'}
      </div>
    </div>
  )
}
