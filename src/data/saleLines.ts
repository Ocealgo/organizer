import type { UnifiedAllocation } from '../types'
import { localDateStr } from '../utils/date'

/**
 * One sold line, whichever channel it came through.
 *
 * Sales are recorded in different places — field orders in `allocations_v2`,
 * and (once the online branch lands) marketplace and website orders in
 * `online_orders`. Reports read sales through this one shape, so a channel is
 * a value in a column, not a second sales screen, a second product list or a
 * second target. Each source gets an adapter here (`fromAllocations` today,
 * `fromOnlineOrders` when online orders are connected) and nothing else
 * changes.
 *
 * Worked out when read, never stored: a correction to the source (a
 * cancellation, a SKU mapped to a product later) shows up everywhere at once.
 *
 * Note the two meanings of "channel": `UnifiedAllocation.channel` is how a
 * field order was TAKEN (field visit, phone, WhatsApp…). `SaleLine.channel`
 * is where the sale was MADE. Every allocation is a `field` sale here,
 * however it was taken.
 */
export type SaleChannel = 'field' | 'amazon' | 'flipkart' | 'website'

export const SALE_CHANNEL_LABEL: Record<SaleChannel, string> = {
  field: 'Field',
  amazon: 'Amazon',
  flipkart: 'Flipkart',
  website: 'Website',
}

export interface SaleLine {
  channel: SaleChannel
  /** Our product. A line whose product is not known yet (an unmapped SKU) is left out by its adapter. */
  productId: string
  packets: number
  /** Rupees. */
  amount: number
  /** When the order was placed, local YYYY-MM-DD. */
  date: string
  /** YYYY-MM of `date`. */
  month: string
  /** Who sold it — field sales only; an online order has no rep. */
  personId?: string
  /** The account it was sold to — field sales only. */
  partyId?: string
}

/**
 * Field orders as sale lines.
 *
 * Bucketed by when the order was placed, not by `month` (the planned send
 * date), and cancellations left out — the same rules the target and the
 * monthly totals have always used.
 */
export function fromAllocations(allocations: UnifiedAllocation[]): SaleLine[] {
  const out: SaleLine[] = []
  for (const a of allocations) {
    if (a.status === 'cancelled' || !a.createdAt) continue
    const date = localDateStr(new Date(a.createdAt))
    out.push({
      channel: 'field',
      productId: a.productId,
      packets: a.packets || 0,
      amount: a.totalAmount || 0,
      date,
      month: date.slice(0, 7),
      personId: a.createdBy,
      partyId: a.partyId,
    })
  }
  return out
}
