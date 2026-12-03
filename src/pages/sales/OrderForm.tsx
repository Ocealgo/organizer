import { useState } from 'react'
import { Party, PaymentType, Product } from '../../types'
import { useTheme } from '../../context/ThemeContext'
import CustomSelect, { SelectOption } from '../../components/CustomSelect'
import DateInput from '../../components/DateInput'
import { ChipGroup, PrimaryButton, inputStyle } from '../../components/ui'
import { localDateStr } from '../../utils/date'

export const CREDIT_DAYS = 30

/**
 * When payment falls due on a credit order.
 *
 * Not the same date as the delivery, which is what this was once wrongly set
 * to: every credit order booked in the field was due the moment it existed and
 * read as overdue before anything had even shipped. Thirty days from the
 * planned dispatch, which is the default the Allocations screen has always used.
 */
export function creditDueFrom(plannedDate: string): string {
  const d = new Date(plannedDate + 'T00:00:00')
  d.setDate(d.getDate() + CREDIT_DAYS)
  return localDateStr(d)
}

/** One product of an order, ready to book. */
export interface OrderLine {
  product: Product
  /** Already converted from cartons. */
  packets: number
  pricePerPacket: number
}

/** What every line of one order shares. */
export interface OrderTerms {
  paymentType: PaymentType
  plannedDate: string
  creditDueDate: string
}

interface LineDraft { qty: string; unit: 'packets' | 'cartons'; price: string }
const BLANK: LineDraft = { qty: '', unit: 'packets', price: '' }

interface Props {
  products: Product[]
  supplyChoices: SelectOption[]
  supplierId: string
  onSupplierChange: (id: string) => void
  /** The party picked in `supplierId`, or null for Ocealgo itself. */
  supplier: Party | null
  /** Books one product's line and returns the new allocation's id. */
  book: (line: OrderLine, terms: OrderTerms) => Promise<string>
  /**
   * Called once per tap with every id booked by it — including when a later
   * line failed, so what did get booked is never lost from the visit.
   */
  onBooked: (ids: string[]) => Promise<void> | void
  onError: (message: string | null) => void
}

/**
 * The order a shop gives, in as many products as it wants.
 *
 * A shopkeeper says "two cartons of the 72s and a carton of hand and facial"
 * in one breath, so it is entered in one go: tick every product, a quantity
 * (and price) for each, one supplier, one payment, one date, one tap.
 *
 * Stored as before — one allocation per product. Stock is locked per product,
 * dispatch and credit are per allocation and every report filters a product
 * by its allocations, so a multi-product document would have meant changing
 * all of them for no gain. The visit links every allocation it raised.
 *
 * Booked line by line. If one fails, the lines already booked stay booked and
 * are handed to `onBooked`; the failed and unbooked lines stay in the form so
 * a retry does not book anything twice.
 */
export default function OrderForm({
  products, supplyChoices, supplierId, onSupplierChange, supplier, book, onBooked, onError,
}: Props) {
  const { t } = useTheme()
  const [picked, setPicked] = useState<string[]>([])
  const [lines, setLines] = useState<Record<string, LineDraft>>({})
  const [payment, setPayment] = useState<PaymentType>('credit')
  const [date, setDate] = useState(localDateStr())
  const [placing, setPlacing] = useState(false)

  const fromCompany = !supplier
  const draftOf = (id: string) => lines[id] ?? BLANK
  const setDraft = (id: string, patch: Partial<LineDraft>) =>
    setLines(l => ({ ...l, [id]: { ...(l[id] ?? BLANK), ...patch } }))

  function toggle(id: string) {
    setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])
  }

  /** Each picked product, worked out. NaN packets means not typed yet. */
  const rows = picked
    .map(id => products.find(p => p.id === id))
    .filter((p): p is Product => !!p)
    .map(product => {
      const d = draftOf(product.id!)
      const raw = parseInt(d.qty)
      const packets = isNaN(raw) ? NaN
        : d.unit === 'cartons' ? raw * (product.unitsPerCarton || 1) : raw
      const price = parseFloat(d.price) || product.defaultPricePerUnit
      return { product, draft: d, packets, price, ok: !isNaN(packets) && packets > 0 }
    })

  const problem = rows.length === 0 ? null
    : rows.find(r => !r.ok)
      ? `Enter how much ${rows.find(r => !r.ok)!.product.name} they ordered.`
      : null
  const total = rows.reduce((n, r) => n + (r.ok ? r.packets * r.price : 0), 0)

  async function place() {
    if (rows.length === 0 || problem) return
    setPlacing(true); onError(null)
    const terms: OrderTerms = { paymentType: payment, plannedDate: date, creditDueDate: creditDueFrom(date) }
    const booked: string[] = []
    const done: string[] = []
    try {
      for (const r of rows) {
        booked.push(await book({ product: r.product, packets: r.packets, pricePerPacket: r.price }, terms))
        done.push(r.product.id!)
      }
    } catch (e: any) {
      console.error('[OrderForm] could not place the order', e)
      onError((booked.length
        ? `Booked ${booked.length} of ${rows.length}. `
        : '') + (e?.message || 'Could not place the order.'))
    } finally {
      // Ready for the next one; whatever did not go through stays to retry.
      setPicked(p => p.filter(id => !done.includes(id)))
      setLines(l => Object.fromEntries(Object.entries(l).filter(([id]) => !done.includes(id))))
      try {
        if (booked.length) await onBooked(booked)
      } finally { setPlacing(false) }
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }} data-testid="order-form">
      {/* Who is supplying it. */}
      <CustomSelect value={supplierId} onChange={onSupplierChange} placeholder="Supplied by"
        options={supplyChoices} />

      {/* Every product in the order, ticked together. */}
      <CustomSelect value="" onChange={() => {}} values={picked} onToggle={toggle}
        placeholder="Which products — pick one or more"
        options={products.map(p => ({ value: p.id!, label: p.name }))} />

      {rows.map(({ product, draft, packets, ok }) => (
        <div key={product.id} data-testid={`order-line-${product.id}`}
          style={{ display: 'flex', flexDirection: 'column', gap: 8,
                   borderTop: `0.5px solid ${t.border}`, paddingTop: 10 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
            <span style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 500, color: t.text }}>{product.name}</span>
            <button className="oc-action" onClick={() => toggle(product.id!)} disabled={placing}
              style={{ background: 'none', border: 'none', padding: 0, fontSize: 13,
                       color: t.text2, cursor: 'pointer', flexShrink: 0 }}>
              Remove
            </button>
          </div>
          <div className="oc-wrap" style={{ gap: 10 }}>
            <input type="number" inputMode="numeric" value={draft.qty} placeholder="Quantity"
              aria-label={`Quantity of ${product.name}`}
              onChange={e => setDraft(product.id!, { qty: e.target.value })}
              style={{ ...inputStyle(t, { missing: draft.qty.trim() === '' }), flex: '1 1 120px', width: 'auto' }} />
            <ChipGroup value={draft.unit} onChange={u => setDraft(product.id!, { unit: u })}
              options={[
                { id: 'packets' as const, label: product.unitLabel ?? 'Packets' },
                { id: 'cartons' as const, label: 'Cartons' },
              ]} />
          </div>
          {draft.unit === 'cartons' && ok && (
            <div style={{ fontSize: 12, color: t.text3 }}>That is {packets} {product.unitLabel}.</div>
          )}
          {fromCompany && (
            <input type="number" inputMode="decimal" value={draft.price}
              aria-label={`Price of ${product.name}`}
              onChange={e => setDraft(product.id!, { price: e.target.value })}
              placeholder={`Price per ${(product.unitLabel ?? 'packet').replace(/s$/, '')} — ₹${product.defaultPricePerUnit} if left blank`}
              style={inputStyle(t)} />
          )}
        </div>
      ))}

      {/* Price, payment and date are the company's terms. A movement from a
          distributor to their own retailer is not the company's sale, so none
          of the three is asked. */}
      {rows.length > 0 && (supplier ? (
        <div style={{ fontSize: 12, color: t.text3, lineHeight: 1.6 }}>
          {supplier.name} supplies {rows.length > 1 ? 'these' : 'this one'}, so Ocealgo does not price
          {rows.length > 1 ? ' them' : ' it'} or put {rows.length > 1 ? 'them' : 'it'} on anyone’s credit.
          {rows.length > 1 ? ' They are' : ' It is'} raised against them to fulfil.
        </div>
      ) : (
        <>
          <ChipGroup value={payment} onChange={setPayment}
            options={[
              { id: 'cash' as const, label: 'Cash' },
              { id: 'credit' as const, label: 'Credit' },
            ]} />
          <DateInput type="date" value={date} onChange={setDate} min={localDateStr()} />
          {rows.some(r => r.ok) && (
            <div style={{ fontSize: 12, color: t.text3, lineHeight: 1.6 }} data-testid="order-total">
              {rows.filter(r => r.ok).map(r => (
                <div key={r.product.id}>
                  {r.product.name}: {r.packets} × ₹{r.price} = ₹{(r.packets * r.price).toLocaleString('en-IN')}
                </div>
              ))}
              <div style={{ marginTop: 3, color: t.text2 }}>
                Total ₹{total.toLocaleString('en-IN')} on {payment}.
              </div>
              {payment === 'credit' && (
                <div style={{ marginTop: 3 }}>
                  Payment due by {creditDueFrom(date)} — {CREDIT_DAYS} days after
                  dispatch. After that it counts as overdue.
                </div>
              )}
            </div>
          )}
        </>
      ))}

      <div>
        <PrimaryButton onClick={place}
          disabled={rows.length === 0 || !!problem || placing}
          style={{ width: '100%' }}>
          {placing ? 'Placing…'
            : rows.length > 1 ? `Place this order — ${rows.length} products`
            : 'Place this order'}
        </PrimaryButton>
        {problem && !placing && (
          <div style={{ fontSize: 13, color: t.warn, marginTop: 8 }}>{problem}</div>
        )}
      </div>
    </div>
  )
}
