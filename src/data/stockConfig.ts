import { collection, doc, getDocs, query, updateDoc, where } from 'firebase/firestore'
import { db } from '../firebase'
import type { ProductStock, StockConfig } from '../types'

/**
 * Company stock, read safely.
 *
 * config/stock keeps, per product, what the company holds (`total`) and what
 * pending company orders have reserved (`locked`). Every screen adds and
 * subtracts these. One figure that is not a number — written as NaN by an old
 * subtraction against a missing field, or typed into the console as text —
 * turned the whole Stock screen into "NaN cartons", and worse, made every
 * stock check pass: `packets > NaN` is false, so an order of any size looked
 * like it fitted.
 *
 * So the document is cleaned once, where it is read: a missing figure is 0
 * (an entry made by booking before stock was ever set has no total, and that
 * total really is 0), and a figure that is there but is not a number is 0 too
 * — and named in `broken`, so the Stock screen can say so and offer a recount
 * instead of quietly showing a wrong 0.
 */

export const stockNum = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : 0

const isBad = (v: unknown) => v !== undefined && !(typeof v === 'number' && Number.isFinite(v))

export function cleanProductStock(raw: unknown): ProductStock {
  const p = (raw ?? {}) as Partial<Record<keyof ProductStock, unknown>>
  return { total: stockNum(p.total), locked: stockNum(p.locked) }
}

export interface BrokenStock { productId: string; field: 'total' | 'locked' }

export function cleanStockConfig(raw: Record<string, unknown>): { config: StockConfig; broken: BrokenStock[] } {
  const broken: BrokenStock[] = []
  const productStock: Record<string, ProductStock> = {}
  const rawStock = (raw.productStock ?? {}) as Record<string, Record<string, unknown>>
  for (const [id, p] of Object.entries(rawStock)) {
    if (isBad(p?.total)) broken.push({ productId: id, field: 'total' })
    if (isBad(p?.locked)) broken.push({ productId: id, field: 'locked' })
    productStock[id] = cleanProductStock(p)
  }
  return {
    config: {
      ...(raw as unknown as StockConfig),
      total: stockNum(raw.total),
      locked: stockNum(raw.locked),
      packetsPerCarton: stockNum(raw.packetsPerCarton) || 12,
      productStock,
    },
    broken,
  }
}

/**
 * Puts each product's locked figure back to what it should be: the packets of
 * company orders still pending that reserved stock when they were booked
 * (`lockedAtCreation`). That is the only thing that adds to locked, and sending
 * or cancelling such an order is the only thing that takes away from it, so the
 * pending ones are the whole of it.
 *
 * Returns the figures written, by product.
 */
export async function recountLocked(productIds: string[]): Promise<Record<string, number>> {
  const snap = await getDocs(query(collection(db, 'allocations_v2'), where('status', '==', 'pending')))
  const locked: Record<string, number> = Object.fromEntries(productIds.map(id => [id, 0]))
  for (const d of snap.docs) {
    const a = d.data()
    const company = !a.fromType || a.fromType === 'company'
    if (company && a.lockedAtCreation && a.productId in locked) locked[a.productId] += stockNum(a.packets)
  }
  const update: Record<string, unknown> = { updatedAt: Date.now() }
  for (const [id, n] of Object.entries(locked)) update[`productStock.${id}.locked`] = n
  await updateDoc(doc(db, 'config', 'stock'), update)
  return locked
}
