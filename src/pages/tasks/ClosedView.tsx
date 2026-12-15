import { useMemo, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useClosedTasks, useTasksWithStatus, sourceOf, SOURCE_LABEL, type TaskSource } from '../../data/tasks'
import { EmptyState, GhostButton, StatGrid, StatCard, Note } from '../../components/ui'
import CustomSelect from '../../components/CustomSelect'
import { closedRows, closedTotals, downloadClosedPdf, downloadClosedXlsx } from './closedReport'

/**
 * Closed work, by the day it was closed rather than the day it was planned:
 * who did it, when it was planned and done, on time or late, who closed it,
 * where it came from, and how often it was sent back. Exports to Excel and PDF.
 *
 * "Waiting to close" is Done work in the same scope and filters, waiting now.
 */
export default function ClosedView({ range, periodLabel, inScope, onOpen, approvedWords }: {
  range: { from: string; to: string }
  periodLabel: string
  /** The scope picked on the screen around it (Mine, My team, Everyone). */
  inScope: (uid: string) => boolean
  onOpen: (id: string) => void
  /** Office staff's own Overview: the same words, with the empty state about their own work. */
  approvedWords?: boolean
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const { tasks: closed, loaded } = useClosedTasks(appUser, range.from, range.to)
  const { tasks: done } = useTasksWithStatus(appUser, 'done')
  const [person, setPerson] = useState('')
  const [source, setSource] = useState<TaskSource | ''>('')
  const [busy, setBusy] = useState<'' | 'xlsx' | 'pdf'>('')
  const [error, setError] = useState('')

  const scoped = useMemo(() => closed.filter(x => inScope(x.assigneeUid)), [closed, inScope])
  const waitingScoped = useMemo(() => done.filter(x => inScope(x.assigneeUid)), [done, inScope])
  const people = useMemo(() => {
    const m = new Map<string, string>()
    ;[...scoped, ...waitingScoped].forEach(x => m.set(x.assigneeUid, x.assigneeName))
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [scoped, waitingScoped])
  const pass = (x: { assigneeUid: string } & Parameters<typeof sourceOf>[0]) =>
    (!person || x.assigneeUid === person) && (!source || sourceOf(x) === source)
  const shown = scoped.filter(pass)
  const waiting = waitingScoped.filter(pass)
  const rows = closedRows(shown)
  const totals = closedTotals(shown, waiting)
  const file = `closed-work-${range.from}${range.to !== range.from ? `-to-${range.to}` : ''}`
  const label = [periodLabel,
    person ? people.find(p => p[0] === person)?.[1] : '',
    source ? SOURCE_LABEL[source] : ''].filter(Boolean).join(' · ')

  const download = async (kind: 'xlsx' | 'pdf') => {
    setBusy(kind); setError('')
    try {
      if (kind === 'xlsx') await downloadClosedXlsx(rows, totals, label, file)
      else await downloadClosedPdf(rows, totals, label, file)
    } catch (e: any) {
      setError(e?.message || 'Could not make the file.')
    } finally { setBusy('') }
  }

  const W = approvedWords
    ? { closed: 'Closed', by: 'Closed by', when: 'closed', waiting: 'Waiting to close', waitingCtx: 'Done, not closed yet',
        none: 'Nothing closed in this period', noneBody: 'Your work shows here once your manager closes it.' }
    : { closed: 'Closed', by: 'Closed by', when: 'closed', waiting: 'Waiting to close', waitingCtx: 'Done, not closed yet',
        none: 'Nothing closed in this period', noneBody: 'Closed work shows here by the day it was closed.' }
  const cell = { padding: '9px 10px 9px 0', borderBottom: `0.5px solid ${t.border}`, verticalAlign: 'top' as const }

  return (
    <div data-testid="closed-view" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ fontSize: 12, color: t.text3 }}>By the day it was {W.when} · {periodLabel}</div>
      <StatGrid>
        <StatCard value={totals.closed} label={W.closed} context={periodLabel} />
        <StatCard value={totals.onTime} label="On time" context="Done by its target date, or its day" />
        <StatCard value={totals.late} label="Late" context="Done after it" />
        <StatCard value={totals.waiting} label={W.waiting} context={W.waitingCtx} />
        <StatCard value={totals.reopened} label="Reopened" context="Sent back at least once" />
      </StatGrid>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        {people.length > 1 && (
          <div data-testid="closed-person" style={{ flex: '1 1 200px', maxWidth: 280 }}>
            <CustomSelect value={person} onChange={setPerson} placeholder="Everyone"
              options={[{ value: '', label: 'Everyone' }, ...people.map(([uid, name]) => ({ value: uid, label: name }))]} />
          </div>
        )}
        <div data-testid="closed-source" style={{ flex: '1 1 200px', maxWidth: 240 }}>
          <CustomSelect value={source} onChange={v => setSource(v as TaskSource | '')} placeholder="Any source" searchable={false}
            options={[{ value: '', label: 'Any source' },
              ...(Object.keys(SOURCE_LABEL) as TaskSource[]).map(s => ({ value: s, label: SOURCE_LABEL[s] }))]} />
        </div>
        <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
          <GhostButton disabled={!!busy} onClick={() => download('xlsx')}>{busy === 'xlsx' ? 'Making…' : 'Excel'}</GhostButton>
          <GhostButton disabled={!!busy} onClick={() => download('pdf')}>{busy === 'pdf' ? 'Making…' : 'PDF'}</GhostButton>
        </div>
      </div>
      {error && <Note tone="warn">{error}</Note>}

      {!loaded ? null : rows.length === 0 ? (
        <EmptyState title={W.none}
          body={totals.waiting ? `${totals.waiting} done and waiting to be closed.` : W.noneBody} />
      ) : (
        // A fixed height, the same as the board's, so a long month scrolls inside
        // the box rather than pushing the page; the headings stay pinned on top.
        <div data-testid="closed-scroll" style={{
          height: 'clamp(360px, calc(var(--oc-screen, 100vh) - 260px), 760px)',
          overflow: 'auto', WebkitOverflowScrolling: 'touch',
          background: t.card, borderRadius: 18, boxShadow: t.shadow,
          border: `1px solid ${t.cardBorder}`, padding: '0 16px',
        }}>
          <table data-testid="closed-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14, minWidth: 820 }}>
            <thead>
              <tr style={{ color: t.text3, fontSize: 12, textAlign: 'left' }}>
                {['Person', 'Task', 'Planned', 'Done', '', W.by, 'Source', 'Reopened'].map((h, i) => (
                  <th key={i} style={{ fontWeight: 400, padding: '12px 10px 8px 0', borderBottom: `0.5px solid ${t.border}`,
                                       position: 'sticky', top: 0, background: t.card, zIndex: 1 }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id} data-testid={`closed-row-${r.id}`} className="oc-row" style={{ cursor: 'pointer' }} onClick={() => onOpen(r.id)}>
                  <td style={{ ...cell, color: t.text, whiteSpace: 'nowrap' }}>{r.person}</td>
                  <td style={{ ...cell, color: t.text }}>
                    {r.title}
                    <div style={{ fontSize: 12, color: t.text3 }}>{W.when} {r.closed}</div>
                  </td>
                  <td style={{ ...cell, color: t.text2, whiteSpace: 'nowrap' }}>{r.planned}</td>
                  <td style={{ ...cell, color: t.text2, whiteSpace: 'nowrap' }}>{r.done}</td>
                  <td style={{ ...cell, color: r.onTime ? t.text2 : t.warn, whiteSpace: 'nowrap' }}>{r.onTime ? 'On time' : 'Late'}</td>
                  <td style={{ ...cell, color: t.text2, whiteSpace: 'nowrap' }}>{r.closedBy}</td>
                  <td style={{ ...cell, color: t.text2, whiteSpace: 'nowrap' }}>{r.source}</td>
                  <td style={{ ...cell, color: r.reopens ? t.warn : t.text3 }}>{r.reopens || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
