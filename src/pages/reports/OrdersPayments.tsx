import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { collection, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import type {
  UnifiedAllocation, PaymentTransaction, StockLedgerEntry, Party, Product,
} from '../../types'
import { useTheme } from '../../context/ThemeContext'
import { useAuth } from '../../context/AuthContext'
import { useCanSee, useTeam } from '../../data/team'
import { PageHeader, Eyebrow, StatusDot, StatCard, Section, Segmented, Note, ShowHide, ChipGroup, inputStyle } from '../../components/ui'
import { usePaged } from '../../components/Pager'
import CustomSelect from '../../components/CustomSelect'
import ActionMenu from '../../components/ActionMenu'
import { Icon } from '../../components/icons'
import { localDateStr } from '../../utils/date'
import {
  ordersReport, stockReport, rupees, shortDate,
  LARGE_CORRECTION, STILL_DAYS, REORDER_MONTHS,
  type Supplier, type Filters, type StockRow, type Count,
} from './ordersPaymentsData'

interface Props { onBack: () => void }

const n = (x: number) => x.toLocaleString('en-IN')
const monthLabel = (m: string) =>
  new Date(m + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
const shiftMonth = (m: string, by: number) => {
  const d = new Date(m + '-01T00:00:00'); d.setMonth(d.getMonth() + by)
  return localDateStr(d).slice(0, 7)
}
const lastDayOf = (m: string) => {
  const d = new Date(m + '-01T00:00:00'); return localDateStr(new Date(d.getFullYear(), d.getMonth() + 1, 0))
}

const SUPPLIERS: { id: Supplier; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'direct', label: 'Direct from Ocealgo' },
  { id: 'distributor', label: 'Through distributors' },
]

/**
 * Orders & payments: one month at a time, who ordered, who supplied them, who
 * booked it, who has paid, who did not come back, and where the stock sits.
 *
 * For admins, accounts and managers. A manager sees their own team only, the
 * same way every other report does (see canSee in data/team.ts). The figures
 * are worked out in ordersPaymentsData.ts.
 */
export default function OrdersPayments({ onBack }: Props) {
  const { t } = useTheme()
  const viewer = useAuth().appUser
  const team = useTeam()
  const sees = useCanSee(viewer, team)
  const manager = viewer?.role === 'sales_manager'

  const thisMonth = localDateStr().slice(0, 7)
  const [month, setMonth] = useState(thisMonth)
  const [rep, setRep] = useState('')
  const [product, setProduct] = useState('')
  const [supplier, setSupplier] = useState<Supplier>('all')
  const from = month + '-01'
  const to = lastDayOf(month)
  const today = localDateStr()

  const [allocations, setAllocations] = useState<UnifiedAllocation[]>([])
  const [payments, setPayments] = useState<PaymentTransaction[]>([])
  const [ledger, setLedger] = useState<StockLedgerEntry[]>([])
  const [parties, setParties] = useState<Party[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [loaded, setLoaded] = useState({ allocs: false, pays: false, ledger: false })
  const [readError, setReadError] = useState<string | null>(null)

  const failed = (what: string) => (err: any) => {
    console.error(`[OrdersPayments] ${what} listener failed`, err)
    setReadError(err?.code === 'permission-denied'
      ? 'Firestore turned down the read. The deployed rules may be older than this build.'
      : 'Could not load the figures.')
  }

  // Every order: new-or-restock, who did not come back and what is still owed
  // all need the history, not just the month.
  useEffect(() => {
    const u = [
      onSnapshot(collection(db, 'allocations_v2'), s => {
        setAllocations(s.docs.map(d => ({ id: d.id, ...d.data() } as UnifiedAllocation)))
        setLoaded(l => ({ ...l, allocs: true }))
      }, failed('orders')),
      onSnapshot(collection(db, 'parties'),
        s => setParties(s.docs.map(d => ({ id: d.id, ...d.data() } as Party))), failed('parties')),
      onSnapshot(collection(db, 'products'),
        s => setProducts(s.docs.map(d => ({ id: d.id, ...d.data() } as Product))
          .filter(p => p.active).sort((a, b) => a.name.localeCompare(b.name))), failed('products')),
    ]
    return () => u.forEach(x => x())
  }, [])

  useEffect(() => {
    setLoaded(l => ({ ...l, pays: false, ledger: false }))
    const u = [
      onSnapshot(query(collection(db, 'payment_transactions'), where('date', '>=', from), where('date', '<=', to)),
        s => { setPayments(s.docs.map(d => ({ id: d.id, ...d.data() } as PaymentTransaction))); setLoaded(l => ({ ...l, pays: true })) },
        failed('payments')),
      // Everything up to the month's end: stock at its start is the sum of every line before it.
      onSnapshot(query(collection(db, 'stock_ledger'), where('date', '<=', to)),
        s => { setLedger(s.docs.map(d => ({ id: d.id, ...d.data() } as StockLedgerEntry))); setLoaded(l => ({ ...l, ledger: true })) },
        failed('stock')),
    ]
    return () => u.forEach(x => x())
  }, [from, to])

  const filters: Filters = { from, to, today, rep, product, supplier, sees }
  const report = useMemo(() => ordersReport(allocations, payments, parties, filters),
    [allocations, payments, parties, from, to, today, rep, product, supplier, sees])
  const stock = useMemo(() => stockReport(ledger, parties, allocations, filters),
    [ledger, parties, allocations, from, to, today, rep, product, supplier, sees])

  // ── search, filter and pages, per table ──
  const [openShop, setOpenShop] = useState<Set<string>>(new Set())
  const [openStock, setOpenStock] = useState<Set<string>>(new Set())
  const [shopQ, setShopQ] = useState('')
  const [shopKind, setShopKind] = useState<'all' | 'new' | 'restock'>('all')
  const shopRows = useMemo(() => report.shops.filter(s =>
    (shopKind === 'all' || (shopKind === 'new') === s.isNew) && matches(shopQ, [s.name, s.place, s.supplier, s.bookedBy])),
    [report.shops, shopQ, shopKind])
  const shopPage = usePaged(shopRows, PAGE)
  const [lapsedQ, setLapsedQ] = useState('')
  const lapsedRows = useMemo(() => report.lapsed.filter(r => matches(lapsedQ, [r.name, r.place, r.supplier, r.bookedBy])),
    [report.lapsed, lapsedQ])
  const lapsedPage = usePaged(lapsedRows, PAGE)
  const [stockQ, setStockQ] = useState('')
  const [stockKind, setStockKind] = useState<'all' | 'counted' | 'not' | 'flagged'>('all')
  const stockFits = (r: StockRow) =>
    (stockKind === 'all' || (stockKind === 'counted' && r.countedNow) || (stockKind === 'not' && !r.countedNow)
      || (stockKind === 'flagged' && (r.still || r.largeCorrection)))
    && matches(stockQ, [r.name, r.place, r.sub, r.lookAfter?.name ?? ''])
  const distRows = useMemo(() => stock.distributors.filter(stockFits), [stock, stockQ, stockKind])
  const stockShopRows = useMemo(() => stock.shops.filter(stockFits), [stock, stockQ, stockKind])
  const distPage = usePaged(distRows, PAGE)
  const stockShopPage = usePaged(stockShopRows, PAGE)
  // Each paged table's box, so turning a page can bring its first row into view.
  const shopBox = useRef<HTMLDivElement>(null)
  const lapsedBox = useRef<HTMLDivElement>(null)
  const distBox = useRef<HTMLDivElement>(null)
  const stockShopBox = useRef<HTMLDivElement>(null)
  // Turning a page brings the table's first row back into view.
  useTopOnPage(shopPage.offset, shopBox)
  useTopOnPage(lapsedPage.offset, lapsedBox)
  useTopOnPage(distPage.offset, distBox)
  useTopOnPage(stockShopPage.offset, stockShopBox)

  // Sections the viewer has hidden, kept between visits.
  const [hidden, setHidden] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]')) } catch { return new Set() }
  })
  const toggleHidden = (id: string) => setHidden(h => {
    const x = new Set(h); x.has(id) ? x.delete(id) : x.add(id)
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...x])) } catch { /* private mode */ }
    return x
  })
  const mod = (id: string) => ({ id, hidden: hidden.has(id), onToggle: () => toggleHidden(id) })

  // Reps who have booked anything the viewer may see.
  const repOptions = useMemo(() => {
    const m = new Map<string, string>()
    allocations.forEach(a => { if (a.createdBy && sees(a.createdBy)) m.set(a.createdBy, a.createdByName || 'Someone') })
    return [{ value: '', label: manager ? 'Your team' : 'Everybody' },
            ...[...m.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label))]
  }, [allocations, sees, manager])
  const productOptions = [{ value: '', label: 'All products' },
    ...products.map(p => ({ value: p.id!, label: p.name }))]

  const teamNames = useMemo(() => manager
    ? team.approved.filter(u => u.uid !== viewer?.uid && sees(u.uid) && u.managerId === viewer?.uid).map(u => u.name)
    : [], [manager, team, sees, viewer])

  const flip = (set: (f: (s: Set<string>) => Set<string>) => void, id: string) =>
    set(s => { const x = new Set(s); x.has(id) ? x.delete(id) : x.add(id); return x })

  const ready = loaded.allocs && loaded.pays
  const distOnly = supplier === 'distributor'
  const tl = report.tiles
  const repName = repOptions.find(o => o.value === rep)?.label
  const prodName = productOptions.find(o => o.value === product)?.label ?? 'All products'
  const monthEnd = to < today ? `Month end is ${shortDate(to)}` : 'Month so far'

  // ── download ──
  const sections = () => exportSections(report, stock, distOnly)
  const meta = `${monthLabel(month)} · ${repName ?? 'Everybody'} · ${prodName} · ${SUPPLIERS.find(s => s.id === supplier)!.label}`
  const downloadExcel = async () => {
    const XLSX = await import('xlsx')
    const wb = XLSX.utils.book_new()
    sections().forEach(s => {
      const ws = XLSX.utils.aoa_to_sheet([[s.title], [meta], [], s.head, ...s.rows])
      XLSX.utils.book_append_sheet(wb, ws, s.title.slice(0, 31))
    })
    XLSX.writeFile(wb, `ocealgo-orders-payments-${month}.xlsx`)
  }
  const downloadPdf = async () => {
    const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })
    const rs = (v: string | number) => String(v).replace(/₹/g, 'Rs ')
    doc.setFontSize(16); doc.text('Orders & payments', 40, 44)
    doc.setFontSize(10); doc.text(meta, 40, 62)
    let y = 84
    sections().forEach(s => {
      if (y > 480) { doc.addPage(); y = 44 }
      doc.setFontSize(12); doc.text(s.title, 40, y)
      autoTable(doc, {
        startY: y + 8, head: [s.head], body: s.rows.map(r => r.map(rs)),
        styles: { fontSize: 8, cellPadding: 4 }, headStyles: { fillColor: [75, 62, 203] },
        margin: { left: 40, right: 40 },
      })
      y = (doc as any).lastAutoTable.finalY + 28
    })
    doc.save(`ocealgo-orders-payments-${month}.pdf`)
  }

  // ── styles ──
  const th = (align: 'left' | 'right' | 'center' = 'right', on = false): CSSProperties => ({
    textAlign: align, padding: '10px 9px', fontSize: 11, fontWeight: on ? 600 : 400,
    letterSpacing: '0.06em', textTransform: 'uppercase', color: on ? t.text : t.text3,
    whiteSpace: 'nowrap', verticalAlign: 'bottom',
  })
  const td = (align: 'left' | 'right' = 'right', extra?: CSSProperties): CSSProperties => ({
    textAlign: align, padding: '10px 9px', color: t.text, fontVariantNumeric: 'tabular-nums',
    verticalAlign: 'top', ...extra,
  })
  const quiet: CSSProperties = { fontSize: 12, color: t.text3, lineHeight: 1.45 }
  const rowLine = `0.5px solid ${t.border}`
  const tableBox: CSSProperties = { overflowX: 'auto', scrollMarginTop: 80 }

  const Sub = ({ children, style }: { children: ReactNode; style?: CSSProperties }) =>
    <div style={{ ...quiet, ...style }}>{children}</div>
  const Pill = ({ fresh }: { fresh: boolean }) => (
    <span style={{ display: 'inline-block', padding: '2px 9px', borderRadius: 99, fontSize: 12, fontWeight: 600,
                   whiteSpace: 'nowrap', background: fresh ? t.goodSoft : t.tint, color: fresh ? t.good : t.text2 }}>
      {fresh ? 'New' : 'Restock'}
    </span>
  )
  const Dot = ({ tone, children }: { tone: 'good' | 'warn' | 'danger' | 'accent' | 'neutral'; children: ReactNode }) => (
    <span style={{ fontSize: 13 }}><StatusDot tone={tone}>{children}</StatusDot></span>
  )
  const Chevron = ({ open, label, onClick, testId }: { open: boolean; label: string; onClick: () => void; testId?: string }) => (
    <button className="oc-action" aria-expanded={open} aria-label={label} onClick={onClick} data-testid={testId}
      style={{ background: 'none', border: 'none', padding: 0, marginRight: 6, color: t.text3, cursor: 'pointer',
               display: 'inline-flex', verticalAlign: -3, flexShrink: 0 }}>
      <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} stroke={2} />
    </button>
  )
  const CountCell = ({ r }: { r: StockRow }) => {
    const all = r.countedProducts === r.products.length
    return (
      <>
        {r.countedNow
          ? <Dot tone={all ? 'good' : 'neutral'}>Stock checked {shortDate(r.lastCount!.date)}</Dot>
          : <Dot tone="warn">Not checked this month</Dot>}
        <Sub style={{ marginLeft: 16 }}>
          {r.countedNow ? `by ${r.lastCount!.by}`
            : r.lastCount ? `last ${shortDate(r.lastCount.date)} by ${r.lastCount.by}` : 'never checked'}
        </Sub>
        {r.countedNow && !all && (
          <Sub style={{ marginLeft: 16 }}>{r.countedProducts} of {r.products.length} products checked</Sub>
        )}
        {r.still && (
          <div style={{ marginTop: 6 }}>
            <Dot tone="warn">No movement {STILL_DAYS}+ days</Dot>
            {r.lastMove && <Sub style={{ marginLeft: 16 }}>last movement {shortDate(r.lastMove)}</Sub>}
          </div>
        )}
        {r.largeCorrection && <div style={{ marginTop: 6 }}><Dot tone="danger">Large correction</Dot></div>}
      </>
    )
  }
  const notKnown = <span style={quiet}>Not known</span>
  const coverText = (c: number | null) => c === null ? notKnown : `${c.toFixed(1)} weeks`
  const startNote = (c?: Count) => c ? `checked ${shortDate(c.date)}` : 'not checked yet'
  const endNote = (r: StockRow) => !r.countedNow ? 'on record, not checked'
    : r.endUncounted > 0 ? `${n(r.endUncounted)} of it not checked`
    : r.receivedSinceCount > 0 ? `${n(r.receivedSinceCount)} received since the check` : ''
  const notSentNote = (k: number) => k > 0
    ? `${n(k)} booked, not sent ${to < today ? `by ${shortDate(to)}` : 'yet'}` : ''

  const stockTable = (rows: StockRow[], shown: StockRow[], distributors: boolean, pager: ReactNode, box: RefObject<HTMLDivElement>) => (<>
    <div ref={box} className="oc-cardbox oc-stack-wrap" style={tableBox}>
      <table className="oc-stack" data-testid={distributors ? 'op-stock-distributors' : 'op-stock-shops'}
        style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 980 }}>
        <thead>
          <tr style={{ borderBottom: rowLine }}>
            <th style={th('left')}>{distributors ? 'Distributor' : 'Shop'}</th>
            <th style={th()}>Stock at<br />month start</th>
            <th style={th()}>{distributors ? <>Received from<br />Ocealgo</> : 'Received'}</th>
            <th style={th()}>{distributors ? 'Sent on' : 'Sold'}</th>
            <th style={th()}>Corrections</th>
            <th style={th()}>Stock at<br />month end</th>
            <th style={th('left')}>Stock checked</th>
            <th style={th('right', true)} aria-sort="ascending">Weeks of<br />cover ↑</th>
          </tr>
        </thead>
        <tbody>
          {shown.length === 0 && (
            <tr><td colSpan={8} className="oc-detail" style={{ ...td('left'), color: t.text2 }}>Nothing matches.</td></tr>
          )}
          {shown.map(r => {
            const open = openStock.has(r.partyId)
            const sentTotal = r.sentApp + (r.sold ?? 0)
            return (
              <Fragment key={r.partyId}>
                <tr data-testid={`op-stock-${r.partyId}`}
                  style={{ borderBottom: open ? 'none' : rowLine, background: open ? t.hover : undefined }}>
                  <td style={td('left')}>
                    <div style={{ display: 'flex', alignItems: 'flex-start' }}>
                      <Chevron open={open} onClick={() => flip(setOpenStock, r.partyId)}
                        label={`${open ? 'Hide' : 'Show'} products and movements for ${r.name}`} />
                      <div style={{ minWidth: 0 }}>
                        <span style={{ fontWeight: 500 }}>{r.name}</span>
                        <Sub>{[r.place, r.sub].filter(Boolean).join(' · ')}</Sub>
                      </div>
                    </div>
                  </td>
                  <td data-label="Stock at month start" style={td()}>{n(r.start)}{r.start !== 0 || r.countBefore ? <Sub>{startNote(r.countBefore)}</Sub> : null}</td>
                  <td data-label={distributors ? 'Received from Ocealgo' : 'Received'} style={td()}>
                    {r.received ? n(r.received) : '—'}{notSentNote(r.bookedNotSent) && <Sub>{notSentNote(r.bookedNotSent)}</Sub>}
                  </td>
                  <td data-label={distributors ? 'Sent on' : 'Sold'} style={td()}>
                    {distributors ? (
                      <>{sentTotal ? n(sentTotal) : '—'}
                        {r.sentApp > 0 && <Sub>{n(r.sentApp)} to shops in the app{r.countedNow ? '' : ' only'}</Sub>}
                        {(r.sold ?? 0) > 0 && <Sub>{n(r.sold!)} seen on a stock check</Sub>}</>
                    ) : r.sold === null
                      ? <>{notKnown}{r.setBalance && <Sub>the check set the balance</Sub>}</>
                      : n(r.sold)}
                  </td>
                  <td data-label="Corrections" style={td()}>{r.corrections ? (r.corrections > 0 ? '+' : '−') + n(Math.abs(r.corrections)) : '—'}</td>
                  <td data-label="Stock at month end" style={td()}>
                    <span style={{ fontWeight: 600 }}>{n(r.end)}</span>{endNote(r) && <Sub>{endNote(r)}</Sub>}
                  </td>
                  <td data-label="Stock checked" style={td('left')}><CountCell r={r} /></td>
                  <td data-label="Weeks of cover" style={td('right', { whiteSpace: 'nowrap' })}>{coverText(r.cover)}</td>
                </tr>
                {open && r.products.map(l => (
                  <tr key={l.productId} style={{ background: t.tint }}>
                    <td style={td('left', { paddingLeft: 31, color: t.text2 })}>{l.productName}</td>
                    <td data-label="Stock at month start" style={td()}>{n(l.start)}</td>
                    <td data-label="Received" style={td()}>{l.received ? n(l.received) : '—'}</td>
                    <td data-label={distributors ? 'Sent on' : 'Sold'} style={td()}>
                      {distributors ? (l.sentApp + l.sold ? n(l.sentApp + l.sold) : '—')
                        : l.countedNow && !l.setBalance ? n(l.sold) : notKnown}
                    </td>
                    <td data-label="Corrections" style={td()}>{l.corrections ? (l.corrections > 0 ? '+' : '−') + n(Math.abs(l.corrections)) : '—'}</td>
                    <td data-label="Stock at month end" style={td()}><span style={{ fontWeight: 600 }}>{n(l.end)}</span></td>
                    <td data-label="Stock checked" style={td('left')}>
                      {l.countedNow ? <><Dot tone="good">Stock checked {shortDate(l.lastCount!.date)}</Dot><Sub style={{ marginLeft: 16 }}>by {l.lastCount!.by}</Sub></>
                        : <Dot tone="warn">Not checked this month</Dot>}
                    </td>
                    <td data-label="Weeks of cover" style={td()}>
                      {(() => {
                        const gone = distributors ? l.sentApp + l.sold : l.sold
                        if (!l.countedNow || l.setBalance || gone <= 0) return notKnown
                        return coverText(l.end / (gone / weeksIn(from, to, today)))
                      })()}
                    </td>
                  </tr>
                ))}
                {open && (
                  <tr style={{ borderBottom: rowLine }}>
                    <td colSpan={8} className="oc-detail" style={{ padding: '2px 16px 16px 37px', background: t.tint }}>
                      <div style={{ margin: '10px 0 6px' }}><Eyebrow>Movements in {monthLabel(month).split(' ')[0]}</Eyebrow></div>
                      {r.moves.length === 0 && <Sub>Nothing moved this month.</Sub>}
                      {r.moves.map((m, i) => (
                        <div key={i} style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', alignItems: 'baseline',
                                              padding: '8px 0', borderTop: rowLine, fontSize: 13, color: t.text }}>
                          <span style={{ width: 52, color: t.text3 }}>{shortDate(m.date)}</span>
                          <span style={{ flex: '1 1 220px' }}>{m.text}</span>
                          <span style={{ color: t.text2 }}>{m.productName}</span>
                          <span style={{ width: 56, textAlign: 'right', fontWeight: 600 }}>{m.delta > 0 ? '+' : '−'}{n(Math.abs(m.delta))}</span>
                        </div>
                      ))}
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
        <tfoot>
          <tr style={{ borderTop: rowLine }}>
            <td style={td('left', { fontWeight: 600 })}>{rows.length} {distributors ? (rows.length === 1 ? 'distributor' : 'distributors') : (rows.length === 1 ? 'shop' : 'shops')}</td>
            <td data-label="Stock at month start" style={td('right', { fontWeight: 600 })}>{n(sumBy(rows, r => r.start))}</td>
            <td data-label="Received" style={td('right', { fontWeight: 600 })}>{n(sumBy(rows, r => r.received))}</td>
            <td data-label={distributors ? 'Sent on' : 'Sold'} style={td('right', { fontWeight: 600 })}>
              {distributors ? n(sumBy(rows, r => r.sentApp + (r.sold ?? 0)))
                : <>{n(sumBy(rows, r => r.sold ?? 0))}<Sub>checked shops only</Sub></>}
            </td>
            <td data-label="Corrections" style={td('right', { fontWeight: 600 })}>{(() => { const c = sumBy(rows, r => r.corrections); return c ? (c > 0 ? '+' : '−') + n(Math.abs(c)) : '—' })()}</td>
            <td data-label="Stock at month end" style={td('right', { fontWeight: 600 })}>{n(sumBy(rows, r => r.end))}</td>
            <td data-label="Stock checked" style={td('left', { fontWeight: 600 })}>{rows.filter(r => r.countedNow).length} of {rows.length} checked</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
    {pager}
  </>)

  return (
    <div className="oc-page" data-testid="orders-payments">
      <PageHeader eyebrow="Reports" title="Orders & payments" onBack={onBack}
        subtitle={manager
          ? `Your team only${teamNames.length ? `: ${teamNames.join(', ')}` : ''}. Who ordered, who supplied them and who has paid, one month at a time.`
          : 'Who ordered, who supplied them and who has paid, one month at a time.'}
        right={
          <ActionMenu label="Download" testId="op-download"
            trigger={
              <span style={{ height: 40, boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', gap: 8,
                             padding: '0 12px', border: `1px solid ${t.border2}`, borderRadius: 12, background: t.card,
                             color: t.text, fontSize: 14, fontWeight: 500, whiteSpace: 'nowrap' }}>
                Download <Icon name="chevronDown" size={16} stroke={2} />
              </span>}
            items={[{ label: 'Excel (.xlsx)', go: downloadExcel }, { label: 'PDF', go: downloadPdf }]} />
        } />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 26, padding: '12px 20px 30px' }}>
        {/* ── filters ── */}
        <section aria-label="Filters" data-testid="op-filters" style={{
          background: t.card, border: `1px solid ${t.cardBorder}`, borderRadius: 18, boxShadow: t.shadow,
          padding: '16px 16px 18px', display: 'flex', flexWrap: 'wrap', gap: '14px 18px', alignItems: 'flex-end',
        }}>
          <Labelled label="Month">
            <span style={{ height: 40, boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center',
                           border: `1px solid ${t.border2}`, borderRadius: 12, background: t.card, padding: '0 4px' }}>
              <button className="oc-action" aria-label="Previous month" onClick={() => setMonth(m => shiftMonth(m, -1))}
                style={{ background: 'none', border: 'none', padding: 6, color: t.text, cursor: 'pointer', display: 'inline-flex' }}>
                <Icon name="chevronLeft" size={16} stroke={2} />
              </button>
              <span data-testid="op-month" style={{ padding: '0 6px', fontWeight: 500, fontSize: 14, color: t.text, minWidth: 128, textAlign: 'center' }}>
                {monthLabel(month)}
              </span>
              <button className="oc-action" aria-label="Next month" disabled={month >= thisMonth}
                onClick={() => setMonth(m => shiftMonth(m, 1))}
                style={{ background: 'none', border: 'none', padding: 6, color: t.text, cursor: month >= thisMonth ? 'default' : 'pointer',
                         display: 'inline-flex', opacity: month >= thisMonth ? 0.35 : 1 }}>
                <Icon name="chevronRight" size={16} stroke={2} />
              </button>
            </span>
          </Labelled>
          <Labelled label="Rep" width={200}>
            <CustomSelect value={rep} onChange={setRep} options={repOptions} searchable={repOptions.length > 8} />
          </Labelled>
          <Labelled label="Product" width={200}>
            <CustomSelect value={product} onChange={setProduct} options={productOptions} searchable={false} />
          </Labelled>
          <Labelled label="Supplied by">
            <Segmented options={SUPPLIERS} value={supplier} onChange={setSupplier} testId="op-supplier" />
          </Labelled>
        </section>

        {readError && <Note tone="warn">{readError}</Note>}
        {!ready && !readError && <div style={{ fontSize: 14, color: t.text2 }}>Loading…</div>}

        {ready && !report.any && (
          <div className="oc-cardbox" data-testid="op-empty" style={{ padding: '44px 24px', textAlign: 'center' }}>
            <div style={{ fontSize: 17, fontWeight: 600, color: t.text }}>No orders in this month</div>
            <div style={{ fontSize: 14, color: t.text2, marginTop: 6, lineHeight: 1.5 }}>
              Nothing was booked in {monthLabel(month)}{rep || product || supplier !== 'all' ? ' under these filters' : ''}.
              Pick another month, or clear the filters.
            </div>
          </div>
        )}

        {ready && report.any && (<>
          {/* ── 1. the month in numbers ── */}
          <Module label="The month in numbers" {...mod('numbers')}>
            <div data-testid="op-tiles" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
              {distOnly ? (<>
                <StatCard value={n(tl.distPackets)} label="Packets through distributors"
                  context={`${tl.distOrders} order${tl.distOrders === 1 ? '' : 's'}`} />
                <StatCard value={n(tl.shops)} label="Shops ordered" context={`${tl.newShops} new · ${tl.restocked} restocked`} />
                <StatCard value="No price" label="Value" context="Through distributor: stored without a price" />
                <StatCard value="Not recorded" label="Paid and outstanding" context="Shops pay their distributor, not Ocealgo" />
              </>) : (<>
                <StatCard value={rupees(tl.directValue)} label="Direct from Ocealgo"
                  context={`${tl.directOrders} order${tl.directOrders === 1 ? '' : 's'} · ${n(tl.directPackets)} packets`}
                  explain="Orders booked this month that Ocealgo supplies, at the price on each order." />
                {supplier === 'all' && (
                  <StatCard value={n(tl.distPackets)} label="Packets through distributors"
                    context={`${tl.distOrders} order${tl.distOrders === 1 ? '' : 's'} · no price`}
                    explain="Orders a distributor supplies are stored without a price; the shop pays the distributor." />
                )}
                <StatCard value={n(tl.shops)} label="Shops ordered" context={`${tl.newShops} new · ${tl.restocked} restocked`}
                  explain="New: the shop's first order ever falls in this month. Restocked: it had ordered before." />
                <Tile value={rupees(tl.paidThisMonth)} label="Paid this month"
                  context={tl.pendingThisMonth ? `+ ${rupees(tl.pendingThisMonth)} pending approval` : 'nothing pending approval'}
                  tone={tl.pendingThisMonth ? 'warn' : undefined}
                  explain={`Approved payments dated in ${monthLabel(month)}, whatever they settled.${product ? ' Payments are not split by product: this covers all products.' : ''}`} />
                <Tile value={rupees(tl.outstanding)} label="Outstanding, all months"
                  context={tl.overdue ? `${rupees(tl.overdue)} overdue` : 'none overdue'}
                  tone={tl.overdue ? 'danger' : undefined}
                  explain="Still owed on every direct order, any month, as of today. Overdue: past its credit due date." />
              </>)}
            </div>
            {!distOnly && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
                <div className="oc-cardbox" style={{ padding: '16px 18px', flex: '1 1 380px', minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 500, color: t.text2, marginBottom: 10 }}>This month’s direct orders</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
                    {[[tl.billed, 'Billed'], [tl.paidOnMonth, 'Paid'], [Math.max(0, tl.billed - tl.paidOnMonth), 'Still due']].map(([v, l]) => (
                      <div key={l as string}>
                        <div className="oc-num" style={{ fontSize: 19, fontWeight: 600, color: t.text }}>{rupees(v as number)}</div>
                        <div style={quiet}>{l}</div>
                      </div>
                    ))}
                  </div>
                </div>
                {supplier === 'all' && (() => {
                  const all = tl.directPackets + tl.distPackets
                  const dp = all ? Math.round(tl.directPackets / all * 100) : 0
                  return (
                    <div className="oc-cardbox" style={{ padding: '16px 18px', flex: '1 1 380px', minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 500, color: t.text2, marginBottom: 12 }}>Packets by supplier</div>
                      <div role="img" aria-label={`Direct ${dp} percent, through distributors ${100 - dp} percent`}
                        style={{ display: 'flex', gap: 2, height: 10, borderRadius: 5, overflow: 'hidden', background: t.tint }}>
                        {tl.directPackets > 0 && <div style={{ flex: `${tl.directPackets} 0 0`, background: t.mark }} />}
                        {tl.distPackets > 0 && <div style={{ flex: `${tl.distPackets} 0 0`, background: t.markSoft }} />}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12, marginTop: 8, fontSize: 12.5, color: t.text }}>
                        <span><Swatch c={t.mark} />Direct {n(tl.directPackets)} · {dp}%</span>
                        <span><Swatch c={t.markSoft} />Through distributors {n(tl.distPackets)} · {100 - dp}%</span>
                      </div>
                    </div>
                  )
                })()}
              </div>
            )}
          </Module>

          {/* ── 2. by shop ── */}
          <Module label="By shop" {...mod('shops')}
            info={<span style={quiet}>{shopRows.length === report.shops.length ? '' : `${shopRows.length} of `}{report.shops.length} shop{report.shops.length === 1 ? '' : 's'} · sorted by packets</span>}>
            <Toolbar q={shopQ} setQ={setShopQ} placeholder="Search by shop, place, supplier or rep" testId="op-shop-search">
              <ChipGroup value={shopKind} onChange={setShopKind}
                options={[{ id: 'all', label: 'All' }, { id: 'new', label: `New · ${tl.newShops}` }, { id: 'restock', label: `Restock · ${tl.restocked}` }]} />
            </Toolbar>
            <div ref={shopBox} className="oc-cardbox oc-stack-wrap" style={tableBox}>
              <table className="oc-stack" data-testid="op-shops" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 1080 }}>
                <thead>
                  <tr>
                    <th rowSpan={2} style={th('left')}>Shop</th>
                    <th rowSpan={2} style={th('left')}>Supplied by</th>
                    <th rowSpan={2} style={th('left')}>New or restock</th>
                    <th rowSpan={2} style={th()}>Orders</th>
                    <th rowSpan={2} style={th('right', true)} aria-sort="descending">Packets ↓</th>
                    <th rowSpan={2} style={th()}>Value</th>
                    <th rowSpan={2} style={th('left')}>Booked by</th>
                    <th colSpan={3} style={{ ...th('center'), paddingBottom: 2 }}>This month’s orders</th>
                    <th rowSpan={2} style={th()}>Outstanding,<br />all months</th>
                  </tr>
                  <tr style={{ borderBottom: rowLine }}>
                    <th style={th()}>Billed</th><th style={th()}>Paid</th><th style={th()}>Due</th>
                  </tr>
                </thead>
                <tbody>
                  {shopRows.length === 0 && (
                    <tr><td colSpan={11} className="oc-detail" style={{ ...td('left'), color: t.text2 }}>No shop matches.</td></tr>
                  )}
                  {shopPage.shown.map(s => {
                    const open = openShop.has(s.partyId)
                    return (
                      <Fragment key={s.partyId}>
                        <tr data-testid={`op-shop-${s.partyId}`} style={{ borderBottom: open ? 'none' : rowLine, background: open ? t.hover : undefined }}>
                          <td style={td('left', { minWidth: 210 })}>
                            <div style={{ display: 'flex', alignItems: 'flex-start' }}>
                              <Chevron open={open} onClick={() => flip(setOpenShop, s.partyId)}
                                label={`${open ? 'Hide' : 'Show'} orders and payments for ${s.name}`} testId={`op-shop-toggle-${s.partyId}`} />
                              <div style={{ minWidth: 0 }}>
                                <span style={{ fontWeight: 500 }}>{s.name}</span>
                                <Sub>{[s.place, s.kind].filter(Boolean).join(' · ')}</Sub>
                              </div>
                            </div>
                          </td>
                          <td data-label="Supplied by" style={td('left')}>{s.supplier}</td>
                          <td data-label="New or restock" style={td('left')}>
                            <Pill fresh={s.isNew} />
                            <Sub style={{ marginTop: 3, whiteSpace: 'nowrap' }}>
                              {s.isNew ? `first order ${shortDate(s.firstDate!)}`
                                : s.prevDate ? `previous ${shortDate(s.prevDate)} · ${s.gapDays} days` : ''}
                            </Sub>
                          </td>
                          <td data-label="Orders" style={td()}>{s.orders}</td>
                          <td data-label="Packets" style={td('right', { fontWeight: 600 })}>{n(s.packets)}</td>
                          <td data-label="Value" style={td('right', { whiteSpace: 'nowrap' })}>{s.value === undefined ? <span style={quiet}>No price</span> : rupees(s.value)}</td>
                          <td data-label="Booked by" style={td('left')}>{s.bookedBy}</td>
                          {s.billed === undefined ? (
                            <td colSpan={3} data-label="Payments" style={td('left', { textAlign: 'center' })}>
                              <span style={quiet}>Pays {s.paysDistributor} · not recorded</span>
                            </td>
                          ) : (<>
                            <td data-label="Billed" style={td('right', { whiteSpace: 'nowrap' })}>{rupees(s.billed)}</td>
                            <td data-label="Paid" style={td('right', { whiteSpace: 'nowrap' })}>
                              {rupees(s.paid!)}
                              {s.pending > 0 && <div style={{ fontSize: 12, fontWeight: 600, color: t.warn }}>+ {rupees(s.pending)} pending approval</div>}
                            </td>
                            <td data-label="Due" style={td('right', { whiteSpace: 'nowrap' })}>{s.due ? rupees(s.due) : '—'}</td>
                          </>)}
                          <td data-label="Outstanding, all months" style={td('right', { whiteSpace: 'nowrap' })}>
                            {s.outstanding === undefined ? <span style={quiet}>Not tracked</span>
                              : s.outstanding === 0 ? <span style={quiet}>Settled</span>
                              : <>{rupees(s.outstanding)}
                                  {s.overdue > 0
                                    ? <div style={{ fontSize: 12, fontWeight: 600, color: t.danger }}>{rupees(s.overdue)} overdue</div>
                                    : <Sub>not yet due</Sub>}</>}
                          </td>
                        </tr>
                        {open && (
                          <tr style={{ borderBottom: rowLine }}>
                            <td colSpan={11} className="oc-detail" style={{ padding: '6px 16px 18px 31px', background: t.tint }}>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '18px 32px' }}>
                                <div style={{ flex: '1 1 380px', minWidth: 0 }}>
                                  <div style={{ marginBottom: 6 }}><Eyebrow>Orders in {monthLabel(month).split(' ')[0]}</Eyebrow></div>
                                  {s.orderLines.map(o => (
                                    <div key={o.id} style={detailRow(t)}>
                                      <span style={{ width: 52, color: t.text3 }}>{shortDate(o.date)}</span>
                                      <span style={{ flex: '1 1 150px' }}>{o.productName} · {n(o.packets)} packets</span>
                                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{o.direct ? rupees(o.amount) : <span style={quiet}>No price</span>}</span>
                                      <span style={{ color: t.text2 }}>{o.paymentType}</span>
                                      <Dot tone={o.status.tone}>{o.status.text}</Dot>
                                    </div>
                                  ))}
                                </div>
                                <div style={{ flex: '1 1 380px', minWidth: 0 }}>
                                  <div style={{ marginBottom: 6 }}><Eyebrow>Payments in {monthLabel(month).split(' ')[0]}</Eyebrow></div>
                                  {s.billed === undefined && <Sub>Pays {s.paysDistributor}. Payments are not recorded.</Sub>}
                                  {s.billed !== undefined && s.paymentLines.length === 0 && <Sub>No payments this month.</Sub>}
                                  {s.paymentLines.map(p => (
                                    <div key={p.id} style={detailRow(t)}>
                                      <span style={{ width: 52, color: t.text3 }}>{shortDate(p.date)}</span>
                                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{rupees(p.amount)}</span>
                                      <span style={{ color: t.text2 }}>{p.method}</span>
                                      <Dot tone={p.status.tone}>{p.status.text}</Dot>
                                      <span style={{ flex: '1 1 170px', color: t.text2 }}>{p.note}</span>
                                    </div>
                                  ))}
                                  {s.earlierOwed > 0 && (
                                    <div style={{ fontSize: 13, marginTop: 10, fontWeight: 600, color: s.earlierOverdue ? t.danger : t.text2 }}>
                                      Earlier months: {rupees(s.earlierOwed)} still owed{s.earlierOverdue ? ', overdue' : ''}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr style={{ borderTop: rowLine }}>
                    <td colSpan={3} style={td('left', { fontWeight: 600 })}>{shopRows.length} shop{shopRows.length === 1 ? '' : 's'}{shopRows.length < report.shops.length ? ' shown' : ''}</td>
                    <td data-label="Orders" style={td('right', { fontWeight: 600 })}>{sumBy(shopRows, s => s.orders)}</td>
                    <td data-label="Packets" style={td('right', { fontWeight: 600 })}>{n(sumBy(shopRows, s => s.packets))}</td>
                    <td data-label="Value" style={td('right', { fontWeight: 600 })}>{distOnly ? '—' : rupees(sumBy(shopRows, s => s.billed ?? 0))}</td>
                    <td />
                    <td data-label="Billed" style={td('right', { fontWeight: 600 })}>{distOnly ? '—' : rupees(sumBy(shopRows, s => s.billed ?? 0))}</td>
                    <td data-label="Paid" style={td('right', { fontWeight: 600 })}>{distOnly ? '—' : rupees(sumBy(shopRows, s => s.paid ?? 0))}</td>
                    <td data-label="Due" style={td('right', { fontWeight: 600 })}>{distOnly ? '—' : rupees(sumBy(shopRows, s => s.due ?? 0))}</td>
                    <td data-label="Outstanding" style={td('right', { fontWeight: 600 })}>{distOnly ? '—' : rupees(sumBy(shopRows, s => s.outstanding ?? 0))}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {shopPage.pager}
            {!distOnly && tl.outstandingElsewhere > 0 && shopRows.length === report.shops.length && (
              <p style={{ ...quiet, margin: '8px 4px 0' }}>
                Outstanding in this table is {rupees(sumBy(report.shops, s => s.outstanding ?? 0))}. The tile above adds {rupees(tl.outstandingElsewhere)} owed
                by customers who did not order this month.
              </p>
            )}
          </Module>

          {/* ── 3. by rep ── */}
          <Module label="By rep" {...mod('reps')}>
            <div className="oc-cardbox oc-stack-wrap" style={tableBox}>
              <table className="oc-stack" data-testid="op-reps" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 760 }}>
                <thead>
                  <tr style={{ borderBottom: rowLine }}>
                    <th style={th('left')}>Rep</th><th style={th()}>Direct orders</th><th style={th()}>Through distributors</th>
                    <th style={th()}>Packets</th><th style={th()}>Value, direct</th><th style={th()}>New shops</th>
                    <th style={th()}>Restocked shops</th><th style={th()}>Payments collected</th>
                  </tr>
                </thead>
                <tbody>
                  {report.reps.map((r, i) => (
                    <tr key={r.uid} data-testid={`op-rep-${r.uid}`} style={{ borderBottom: i < report.reps.length - 1 ? rowLine : 'none' }}>
                      <td style={td('left', { fontWeight: 500 })}>{r.name}</td>
                      <td data-label="Direct orders" style={td()}>{r.directOrders}</td>
                      <td data-label="Through distributors" style={td()}>{r.distOrders}</td>
                      <td data-label="Packets" style={td()}>{n(r.packets)}</td>
                      <td data-label="Value, direct" style={td()}>{rupees(r.value)}</td>
                      <td data-label="New shops" style={td()}>{r.newShops}</td>
                      <td data-label="Restocked shops" style={td()}>{r.restocked}</td>
                      <td data-label="Payments collected" style={td('right', { whiteSpace: 'nowrap' })}>
                        {r.collected || r.collectedPending ? rupees(r.collected) : '—'}
                        {r.collectedPending > 0 && <div style={{ fontSize: 12, fontWeight: 600, color: t.warn }}>+ {rupees(r.collectedPending)} pending approval</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Module>

          {/* ── 4. didn't reorder ── */}
          <Module label="Didn’t reorder" {...mod('lapsed')}
            info={<span style={quiet}>{report.lapsed.length} · ordered in the last {REORDER_MONTHS} months, not this month · longest gap first</span>}>
            {report.lapsed.length > 0 && (
              <Toolbar q={lapsedQ} setQ={setLapsedQ} placeholder="Search by shop, place, supplier or rep" testId="op-lapsed-search" />
            )}
            {report.lapsed.length === 0 ? (
              <div className="oc-cardbox" style={{ padding: '16px 18px', fontSize: 14, color: t.text2 }}>
                Every shop that ordered in the last {REORDER_MONTHS} months ordered again this month.
              </div>
            ) : (
              <div ref={lapsedBox} className="oc-cardbox oc-stack-wrap" style={tableBox}>
                <table className="oc-stack" data-testid="op-lapsed" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 640 }}>
                  <thead>
                    <tr style={{ borderBottom: rowLine }}>
                      <th style={th('left')}>Shop</th><th style={th('left')}>Last order</th><th style={th()}>Gap</th>
                      <th style={th('left')}>Usual supplier</th><th style={th('left')}>Last booked by</th><th style={th()}>Owes Ocealgo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lapsedRows.length === 0 && (
                      <tr><td colSpan={6} className="oc-detail" style={{ ...td('left'), color: t.text2 }}>No shop matches.</td></tr>
                    )}
                    {lapsedPage.shown.map((r, i) => (
                      <tr key={r.partyId} data-testid={`op-lapsed-${r.partyId}`} style={{ borderBottom: i < lapsedPage.shown.length - 1 ? rowLine : 'none' }}>
                        <td style={td('left', { minWidth: 180 })}><span style={{ fontWeight: 500 }}>{r.name}</span>{r.place && <Sub>{r.place}</Sub>}</td>
                        <td data-label="Last order" style={td('left')}>{shortDate(r.lastDate)}</td>
                        <td data-label="Gap" style={td('right', { whiteSpace: 'nowrap' })}>{r.gapDays} days</td>
                        <td data-label="Usual supplier" style={td('left')}>{r.supplier}</td>
                        <td data-label="Last booked by" style={td('left')}>{r.bookedBy}</td>
                        <td data-label="Owes Ocealgo" style={td('right', { whiteSpace: 'nowrap' })}>
                          {r.owes === undefined ? <span style={quiet}>Not tracked</span>
                            : r.owes === 0 ? <span style={quiet}>Settled</span>
                            : <>{rupees(r.owes)}{r.overdue && <div style={{ fontSize: 12, fontWeight: 600, color: t.danger }}>overdue</div>}</>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {lapsedPage.pager}
          </Module>
        </>)}

        {/* ── 5. stock & sell-through ── shown even in a month with no orders: stock can exist without them. */}
        {loaded.ledger && (stock.distributors.length > 0 || stock.shops.length > 0) && (
          <Module label="Stock & sell-through" {...mod('stock')}
            info={<span style={quiet}>{monthEnd} · sorted by weeks of cover, lowest first</span>}>
            <div className="oc-cardbox" data-testid="op-stock-summary" style={{ padding: '12px 16px', display: 'flex', flexWrap: 'wrap', gap: '8px 24px' }}>
              <Dot tone={stock.shopsCounted === stock.shops.length ? 'good' : 'accent'}>{stock.shopsCounted} of {stock.shops.length} shops' stock checked this month</Dot>
              {stock.distributors.length > 0 && (
                <Dot tone={stock.distCounted === stock.distributors.length ? 'good' : 'accent'}>{stock.distCounted} of {stock.distributors.length} distributors checked</Dot>
              )}
              {stock.still > 0 && <Dot tone="warn">{stock.still} with no movement for {STILL_DAYS}+ days</Dot>}
              {stock.large > 0 && <Dot tone="danger">{stock.large} large correction{stock.large === 1 ? '' : 's'}</Dot>}
            </div>
            <p style={{ ...quiet, margin: '8px 4px 0' }}>
              Stock figures are what the stock ledger adds up to. Sold is only known where a rep did a stock check, so a shop
              that was not checked reads “Not known”, never 0. Weeks of cover is stock at month end against this
              month’s rate, for checked products only. A correction of {LARGE_CORRECTION} packets or more is flagged.
            </p>

            <div style={{ marginTop: 14 }}>
              <Toolbar q={stockQ} setQ={setStockQ} placeholder="Search by name, place, supplier or rep" testId="op-stock-search">
                <ChipGroup value={stockKind} onChange={setStockKind}
                  options={[{ id: 'all', label: 'All' }, { id: 'counted', label: 'Stock checked' },
                            { id: 'not', label: 'Not checked' }, { id: 'flagged', label: 'Flagged' }]} />
              </Toolbar>
            </div>
            {distRows.length > 0 && (<>
              <div style={subHead(t)}>Distributors</div>
              {stockTable(distRows, distPage.shown, true, distPage.pager, distBox)}
            </>)}
            {distRows.length === 0 && stockShopRows.length === 0 && (
              <div className="oc-cardbox" style={{ padding: '16px 18px', fontSize: 14, color: t.text2, marginTop: 10 }}>Nothing matches.</div>
            )}
            {stockShopRows.length > 0 && (<>
              <div style={subHead(t)}>Shops</div>
              {stockTable(stockShopRows, stockShopPage.shown, false, stockShopPage.pager, stockShopBox)}
            </>)}

            {stock.reps.length > 0 && (<>
              <div style={subHead(t)}>By rep: stock checks</div>
              <div className="oc-cardbox oc-stack-wrap" style={tableBox}>
                <table className="oc-stack" data-testid="op-stock-reps" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 640 }}>
                  <thead>
                    <tr style={{ borderBottom: rowLine }}>
                      <th style={th('left')}>Rep</th><th style={th()}>Shops checked this month</th>
                      <th style={th('left')}>Still to check</th><th style={th()}>Packets sold across checked shops</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stock.reps.map((r, i) => (
                      <tr key={r.uid} style={{ borderBottom: i < stock.reps.length - 1 ? rowLine : 'none' }}>
                        <td style={td('left', { fontWeight: 500 })}>{r.name}</td>
                        <td data-label="Shops checked" style={td('right', { whiteSpace: 'nowrap' })}>{r.counted} of {r.shops}</td>
                        <td data-label="Still to check" style={td('left')}>
                          {r.notCounted.length === 0 ? <Dot tone="good">All checked</Dot>
                            : <><Dot tone="warn">{r.notCounted.length} not checked</Dot><Sub style={{ marginLeft: 16 }}>{r.notCounted.join(', ')}</Sub></>}
                        </td>
                        <td data-label="Packets sold" style={td()}>
                          {n(r.sold)}
                          {r.setBalance > 0 && <Sub>{r.setBalance} check{r.setBalance === 1 ? '' : 's'} set the balance: sold not known</Sub>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>)}
          </Module>
        )}
      </div>
    </div>
  )
}

// ── small parts ──────────────────────────────────────────────────────────────

/**
 * When the page of a table changes, scroll so its first row is in view. Not on
 * first load, and not when the table is already on screen from its top.
 */
function useTopOnPage(offset: number, ref: RefObject<HTMLDivElement>) {
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    const box = ref.current
    if (!box) return
    const top = box.getBoundingClientRect().top
    // Clear of the app's top bar on a phone.
    if (top < 80 || top > window.innerHeight) box.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [offset])
}

/** Rows a table shows per page. */
const PAGE = 15
const HIDDEN_KEY = 'ocealgo_orders_payments_hidden'

/** Every word typed appears somewhere in the fields, case ignored. */
function matches(q: string, fields: string[]) {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = fields.join(' ').toLowerCase()
  return words.every(w => hay.includes(w))
}

/** A section with a Show / Hide button; hidden, only its heading stays. */
function Module({ label, info, hidden, onToggle, id, children }: {
  label: string; info?: ReactNode; hidden: boolean; onToggle: () => void; id: string; children: ReactNode
}) {
  return (
    <div data-testid={`op-module-${id}`}>
      <Section label={label} right={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {!hidden && info}
          <ShowHide open={!hidden} onToggle={onToggle} testId={`op-toggle-${id}`} />
        </span>
      }>
        {!hidden && children}
      </Section>
    </div>
  )
}

/** A search box, and any filter chips, above a table. */
function Toolbar({ q, setQ, placeholder, testId, children }: {
  q: string; setQ: (v: string) => void; placeholder: string; testId?: string; children?: ReactNode
}) {
  const { t } = useTheme()
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 10 }}>
      <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={placeholder}
        aria-label={placeholder} data-testid={testId}
        style={{ ...inputStyle(t), flex: '1 1 260px', maxWidth: 380 }} />
      {children}
    </div>
  )
}

function Labelled({ label, children, width }: { label: string; children: ReactNode; width?: number }) {
  const { t } = useTheme()
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, width }}>
      <span style={{ fontSize: 12, color: t.text2 }}>{label}</span>
      {children}
    </div>
  )
}

/** A stat card whose second line carries a meaning colour (pending, overdue). */
function Tile({ value, label, context, tone, explain }: {
  value: string; label: string; context: string; tone?: 'warn' | 'danger'; explain?: string
}) {
  const { t } = useTheme()
  const [open, setOpen] = useState(false)
  return (
    <div className="oc-cardbox" style={{ padding: '16px 18px 15px' }}>
      <span className="oc-num" style={{ fontSize: 27, fontWeight: 600, lineHeight: 1.1, color: t.text }}>{value}</span>
      <div style={{ fontSize: 13.5, fontWeight: 500, color: t.text2, marginTop: 6 }}>
        {label}
        {explain && (
          <span role="button" aria-label={`What ${label} means`} title={explain} onClick={() => setOpen(v => !v)}
            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16,
                     marginLeft: 6, borderRadius: '50%', border: `1px solid ${open ? t.text3 : t.border2}`,
                     color: t.text3, fontSize: 10, verticalAlign: 'middle', cursor: 'help' }}>?</span>
        )}
      </div>
      <div style={{ fontSize: 12.5, marginTop: 2, color: tone ? t[tone] : t.text3, fontWeight: tone ? 600 : 400 }}>{context}</div>
      {explain && open && (
        <div style={{ fontSize: 12.5, color: t.text2, marginTop: 10, lineHeight: 1.55, borderTop: `0.5px solid ${t.border}`, paddingTop: 10 }}>
          {explain}
        </div>
      )}
    </div>
  )
}

function Swatch({ c }: { c: string }) {
  return <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: c, marginRight: 6 }} />
}

const detailRow = (t: { border: string; text: string }): CSSProperties => ({
  display: 'flex', flexWrap: 'wrap', gap: '4px 14px', alignItems: 'baseline', padding: '8px 0',
  borderTop: `0.5px solid ${t.border}`, fontSize: 13, color: t.text,
})
const subHead = (t: { text2: string }): CSSProperties => ({
  fontSize: 13.5, fontWeight: 500, color: t.text2, margin: '18px 2px 8px',
})

function sumBy<T>(xs: T[], f: (x: T) => number) { return xs.reduce((n, x) => n + f(x), 0) }

function weeksIn(from: string, to: string, today: string) {
  const end = to < today ? to : today
  const days = Math.round((new Date(end + 'T00:00:00').getTime() - new Date(from + 'T00:00:00').getTime()) / 86400000) + 1
  return Math.max(1, days) / 7
}

// ── download ─────────────────────────────────────────────────────────────────

interface ExportSection { title: string; head: string[]; rows: (string | number)[][] }

/** The same tables as the screen, flattened to text, for Excel and the PDF. */
function exportSections(
  r: ReturnType<typeof ordersReport>, s: ReturnType<typeof stockReport>, distOnly: boolean,
): ExportSection[] {
  const out: ExportSection[] = []
  const money = (v: number | undefined, none: string) => v === undefined ? none : rupees(v)
  if (r.any) {
    out.push({
      title: 'By shop',
      head: ['Shop', 'Place', 'Type', 'Supplied by', 'New or restock', 'Orders', 'Packets', 'Value', 'Booked by',
             'Billed', 'Paid', 'Due', 'Pending approval', 'Outstanding, all months', 'Overdue'],
      rows: r.shops.map(x => [
        x.name, x.place, x.kind, x.supplier,
        x.isNew ? `New, first order ${shortDate(x.firstDate!)}` : x.prevDate ? `Restock, previous ${shortDate(x.prevDate)} (${x.gapDays} days)` : 'Restock',
        x.orders, x.packets, money(x.value, 'No price'), x.bookedBy,
        money(x.billed, 'Not recorded'), money(x.paid, 'Not recorded'), money(x.due, 'Not recorded'),
        x.pending ? rupees(x.pending) : '',
        money(x.outstanding, 'Not tracked'), x.overdue ? rupees(x.overdue) : '',
      ]),
    })
    out.push({
      title: 'Orders',
      head: ['Date', 'Shop', 'Product', 'Packets', 'Value', 'Payment', 'Status'],
      rows: r.shops.flatMap(x => x.orderLines.map(o => [
        shortDate(o.date), x.name, o.productName, o.packets, o.direct ? rupees(o.amount) : 'No price', o.paymentType, o.status.text,
      ])),
    })
    if (!distOnly) out.push({
      title: 'Payments',
      head: ['Date', 'Shop', 'Amount', 'Method', 'Status', 'Note'],
      rows: r.shops.flatMap(x => x.paymentLines.map(p => [shortDate(p.date), x.name, rupees(p.amount), p.method, p.status.text, p.note])),
    })
    out.push({
      title: 'By rep',
      head: ['Rep', 'Direct orders', 'Through distributors', 'Packets', 'Value, direct', 'New shops', 'Restocked shops', 'Payments collected', 'Pending approval'],
      rows: r.reps.map(x => [x.name, x.directOrders, x.distOrders, x.packets, rupees(x.value), x.newShops, x.restocked,
                             rupees(x.collected), x.collectedPending ? rupees(x.collectedPending) : '']),
    })
    out.push({
      title: 'Didnt reorder',
      head: ['Shop', 'Place', 'Last order', 'Gap (days)', 'Usual supplier', 'Last booked by', 'Owes Ocealgo'],
      rows: r.lapsed.map(x => [x.name, x.place, shortDate(x.lastDate), x.gapDays, x.supplier, x.bookedBy,
                               x.owes === undefined ? 'Not tracked' : x.owes === 0 ? 'Settled' : `${rupees(x.owes)}${x.overdue ? ' overdue' : ''}`]),
    })
  }
  const stockRows = (rows: StockRow[], dist: boolean) => rows.map(x => [
    x.name, x.place, x.sub, x.start, x.received, dist ? x.sentApp + (x.sold ?? 0) : x.sold === null ? 'Not known' : x.sold,
    x.corrections, x.end,
    x.countedNow ? `Stock checked ${shortDate(x.lastCount!.date)} by ${x.lastCount!.by}` : 'Not checked this month',
    x.cover === null ? 'Not known' : `${x.cover.toFixed(1)} weeks`,
    [x.still && `No movement ${STILL_DAYS}+ days`, x.largeCorrection && 'Large correction'].filter(Boolean).join(', '),
  ])
  const stockHead = (dist: boolean) => [dist ? 'Distributor' : 'Shop', 'Place', 'Supplied', 'Stock at month start',
    dist ? 'Received from Ocealgo' : 'Received', dist ? 'Sent on' : 'Sold', 'Corrections', 'Stock at month end',
    'Stock checked', 'Weeks of cover', 'Flags']
  if (s.distributors.length) out.push({ title: 'Stock, distributors', head: stockHead(true), rows: stockRows(s.distributors, true) })
  if (s.shops.length) out.push({ title: 'Stock, shops', head: stockHead(false), rows: stockRows(s.shops, false) })
  if (s.reps.length) out.push({
    title: 'Stock, by rep',
    head: ['Rep', 'Shops checked', 'Shops', 'Not checked', 'Packets sold across checked shops'],
    rows: s.reps.map(x => [x.name, x.counted, x.shops, x.notCounted.join(', '), x.sold]),
  })
  return out
}

