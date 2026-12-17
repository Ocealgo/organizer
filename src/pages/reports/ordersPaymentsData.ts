import type {
  UnifiedAllocation, PaymentTransaction, StockLedgerEntry, Party,
} from '../../types'
import { localDateStr } from '../../utils/date'

/**
 * Orders & payments, worked out.
 *
 * One month at a time: who ordered, who supplied them, who booked it, what was
 * billed and paid, who did not come back, and what stock is sitting where.
 * Kept apart from the screen so every figure can be read and tested on its own.
 *
 * Things the data cannot say, and how they are handled here rather than hidden:
 *   · An order supplied by a distributor is stored at ₹0 and its shop pays the
 *     distributor, not Ocealgo. Its money reads "No price" / "not recorded",
 *     never ₹0.
 *   · "Paid" on this month's orders is what has been applied to them
 *     (paidAmount), whenever it was paid. "Paid this month" is payments dated
 *     in the month, whatever they settled. They are different numbers.
 *   · Sold is only known where a rep counted stock. A shop nobody counted
 *     reads "Not known", never 0.
 *   · A party has no owner. "The rep who looks after it" is the rep on its
 *     last order.
 */

export type Supplier = 'all' | 'direct' | 'distributor'

export interface Filters {
  /** First and last day of the month, YYYY-MM-DD. */
  from: string
  to: string
  today: string
  /** A rep's uid, or '' for everybody the viewer may see. */
  rep: string
  /** A product id, or '' for all. */
  product: string
  supplier: Supplier
  /** Whether the viewer may see a person's records (a manager sees their team). */
  sees: (uid?: string | null) => boolean
}

/** A correction this size or bigger is flagged. A placeholder until somebody names a size. */
export const LARGE_CORRECTION = 20
/** Days with no stock movement before a party is flagged. */
export const STILL_DAYS = 30
/** How far back "didn't reorder" looks, in months before the one on screen. */
export const REORDER_MONTHS = 3

export const isDirect = (a: Pick<UnifiedAllocation, 'fromType'>) => (a.fromType ?? 'company') === 'company'
export const bookedOn = (a: Pick<UnifiedAllocation, 'createdAt'>) => localDateStr(new Date(a.createdAt))
const live = (a: UnifiedAllocation) => a.status !== 'cancelled'

export const dayDiff = (a: string, b: string) =>
  Math.round((new Date(b + 'T00:00:00').getTime() - new Date(a + 'T00:00:00').getTime()) / 86400000)

const addDays = (d: string, n: number) => {
  const x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return localDateStr(x)
}

/** Money still owed on one order. Nothing for a distributor-supplied one: Ocealgo is not owed it. */
export function owedOn(a: UnifiedAllocation): number {
  if (!live(a) || !isDirect(a) || a.status === 'paid') return 0
  return Math.max(0, (a.totalAmount || 0) - (a.paidAmount || 0))
}

/**
 * Overdue is read from the due date against today, not from `status`: a
 * status of "overdue" has to be written by something, and may not have been.
 */
export function isOverdue(a: UnifiedAllocation, today: string): boolean {
  if (owedOn(a) <= 0) return false
  return a.status === 'overdue' || (!!a.creditDueDate && a.creditDueDate < today)
}

// ── Orders ───────────────────────────────────────────────────────────────────

export interface OrderLine {
  id: string
  date: string
  productName: string
  packets: number
  amount: number
  direct: boolean
  paymentType: string
  status: { tone: 'good' | 'warn' | 'danger' | 'accent' | 'neutral'; text: string }
}

export interface PaymentLine {
  id: string
  date: string
  amount: number
  method: string
  status: { tone: 'good' | 'warn' | 'danger'; text: string }
  note: string
}

export interface ShopRow {
  partyId: string
  name: string
  place: string
  kind: 'Distributor' | 'Retailer'
  /** Who supplied the month's orders: "Ocealgo", or a distributor's name. */
  supplier: string
  /** The distributor a shop pays, when none of its month's orders were direct. */
  paysDistributor?: string
  isNew: boolean
  firstDate?: string
  prevDate?: string
  gapDays?: number
  orders: number
  packets: number
  /** Direct orders only; undefined when the shop had none (no price). */
  value?: number
  bookedBy: string
  billed?: number
  paid?: number
  due?: number
  pending: number
  /** Over every month; undefined when the shop has never ordered direct. */
  outstanding?: number
  overdue: number
  orderLines: OrderLine[]
  paymentLines: PaymentLine[]
  /** Owed on orders from before this month, and whether any of it is overdue. */
  earlierOwed: number
  earlierOverdue: boolean
}

export interface RepRow {
  uid: string
  name: string
  directOrders: number
  distOrders: number
  packets: number
  value: number
  newShops: number
  restocked: number
  collected: number
  collectedPending: number
}

export interface LapsedRow {
  partyId: string
  name: string
  place: string
  lastDate: string
  gapDays: number
  supplier: string
  bookedBy: string
  /** undefined: not tracked (supplied by a distributor, never direct). */
  owes?: number
  overdue: boolean
}

export interface Tiles {
  directValue: number
  directOrders: number
  directPackets: number
  distPackets: number
  distOrders: number
  shops: number
  newShops: number
  restocked: number
  paidThisMonth: number
  pendingThisMonth: number
  outstanding: number
  overdue: number
  billed: number
  paidOnMonth: number
  /** Outstanding owed by direct customers who did not order this month. */
  outstandingElsewhere: number
}

export interface OrdersReport {
  tiles: Tiles
  shops: ShopRow[]
  reps: RepRow[]
  lapsed: LapsedRow[]
  /** Whether anything was ordered in the month, under the filters. */
  any: boolean
}

const methodLabel: Record<string, string> = {
  cash: 'Cash', cheque: 'Cheque', bank_transfer: 'Bank transfer', upi: 'UPI',
}

export const shortDate = (d: string) =>
  new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

export const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`

function orderStatus(a: UnifiedAllocation, today: string): OrderLine['status'] {
  const left = owedOn(a)
  const due = a.creditDueDate ? ` · due ${shortDate(a.creditDueDate)}` : ''
  if (!isDirect(a)) {
    return a.status === 'pending' ? { tone: 'neutral', text: 'Booked · not sent' } : { tone: 'accent', text: 'Sent' }
  }
  if (a.status === 'paid' || left === 0) return { tone: 'good', text: 'Paid' }
  if (isOverdue(a, today)) {
    return { tone: 'danger', text: `Overdue${due} · ${rupees(left)} left` }
  }
  const part = (a.paidAmount || 0) > 0 ? ` · ${rupees(left)} left` : ''
  if (a.status === 'pending') return { tone: 'neutral', text: `Booked · not sent${part}` }
  return { tone: 'accent', text: `Sent${due}${part}` }
}

/**
 * Everything but the stock section.
 *
 * `allocations` is every order on record: the history is needed to tell a new
 * shop from a restock, to find who did not come back, and to add up what is
 * still owed from earlier months.
 */
export function ordersReport(
  allocations: UnifiedAllocation[],
  payments: PaymentTransaction[],
  parties: Party[],
  f: Filters,
): OrdersReport {
  const partyById = new Map(parties.map(p => [p.id!, p]))
  const inMonth = (d: string) => d >= f.from && d <= f.to

  // Every live order a viewer may see, for history and "new or restock".
  const seen = allocations.filter(a => live(a) && f.sees(a.createdBy))
  const firstOrder = new Map<string, string>()
  seen.forEach(a => {
    const d = bookedOn(a)
    const was = firstOrder.get(a.partyId)
    if (!was || d < was) firstOrder.set(a.partyId, d)
  })

  // The filters, all but the month.
  const fits = (a: UnifiedAllocation) =>
    (!f.rep || a.createdBy === f.rep)
    && (!f.product || a.productId === f.product)
    && (f.supplier === 'all' || (f.supplier === 'direct') === isDirect(a))
  const scoped = seen.filter(fits)
  const month = scoped.filter(a => inMonth(bookedOn(a)))
  const allocById = new Map(allocations.map(a => [a.id!, a]))

  // Payments: dated in the month, of people the viewer may see. With a rep
  // picked, the ones they collected or that settled an order they booked.
  const payFits = (p: PaymentTransaction) => {
    if (!inMonth(p.date) || p.status === 'rejected') return false
    // Paid straight to the company, it belongs to nobody: a manager sees it
    // when it settled an order their team booked.
    const visible = p.collectedBy
      ? f.sees(p.collectedBy)
      : f.sees(undefined) || (p.appliedTo ?? []).some(x => f.sees(allocById.get(x.allocId)?.createdBy))
    if (!visible) return false
    if (!f.rep) return true
    return p.collectedBy === f.rep
      || (p.appliedTo ?? []).some(x => allocById.get(x.allocId)?.createdBy === f.rep)
  }
  const monthPays = f.supplier === 'distributor' ? [] : payments.filter(payFits)

  // ── by shop ──
  const byParty = new Map<string, UnifiedAllocation[]>()
  month.forEach(a => { (byParty.get(a.partyId) ?? byParty.set(a.partyId, []).get(a.partyId)!).push(a) })

  const owedBy = new Map<string, { all: number; overdue: number; earlier: number; earlierOverdue: boolean }>()
  scoped.forEach(a => {
    const o = owedOn(a)
    if (!o) return
    const row = owedBy.get(a.partyId) ?? { all: 0, overdue: 0, earlier: 0, earlierOverdue: false }
    row.all += o
    const late = isOverdue(a, f.today)
    if (late) row.overdue += o
    if (bookedOn(a) < f.from) { row.earlier += o; if (late) row.earlierOverdue = true }
    owedBy.set(a.partyId, row)
  })
  const everDirect = new Set(scoped.filter(isDirect).map(a => a.partyId))

  const shops: ShopRow[] = [...byParty.entries()].map(([partyId, list]) => {
    list.sort((a, b) => a.createdAt - b.createdAt)
    const party = partyById.get(partyId)
    const direct = list.filter(isDirect)
    const first = bookedOn(list[0])
    const firstEver = firstOrder.get(partyId) ?? first
    const isNew = firstEver >= f.from
    // The order before this month's first, for the gap.
    const before = seen.filter(a => a.partyId === partyId && bookedOn(a) < f.from)
      .sort((a, b) => b.createdAt - a.createdAt)[0]
    const prevDate = before ? bookedOn(before) : undefined
    const suppliers = [...new Set(list.map(a => isDirect(a) ? 'Ocealgo' : (a.fromName || 'A distributor')))]
    const owed = owedBy.get(partyId)
    const pays = monthPays.filter(p => p.partyId === partyId)
    const billed = direct.reduce((n, a) => n + (a.totalAmount || 0), 0)
    const paid = direct.reduce((n, a) => n + Math.min(a.totalAmount || 0, a.paidAmount || 0), 0)
    const monthIds = new Set(list.map(a => a.id))
    return {
      partyId,
      name: party?.name ?? list[0].partyName,
      place: party?.place ?? '',
      kind: ((party?.type ?? list[0].partyType) === 'distributor' ? 'Distributor' : 'Retailer') as ShopRow['kind'],
      supplier: suppliers.join(', '),
      paysDistributor: direct.length ? undefined : (list[0].fromName || 'their distributor'),
      isNew,
      firstDate: isNew ? first : undefined,
      prevDate,
      gapDays: prevDate ? dayDiff(prevDate, first) : undefined,
      orders: list.length,
      packets: list.reduce((n, a) => n + (a.packets || 0), 0),
      value: direct.length ? billed : undefined,
      bookedBy: [...new Set(list.map(a => a.createdByName).filter(Boolean))].join(', '),
      billed: direct.length ? billed : undefined,
      paid: direct.length ? paid : undefined,
      due: direct.length ? Math.max(0, billed - paid) : undefined,
      pending: pays.filter(p => p.status === 'pending_approval').reduce((n, p) => n + p.amount, 0),
      outstanding: everDirect.has(partyId) ? (owed?.all ?? 0) : undefined,
      overdue: owed?.overdue ?? 0,
      orderLines: list.map(a => ({
        id: a.id!, date: bookedOn(a), productName: a.productName, packets: a.packets,
        amount: a.totalAmount || 0, direct: isDirect(a),
        paymentType: !isDirect(a) ? `From ${a.fromName || 'a distributor'}` : a.paymentType === 'credit' ? 'Credit' : 'Cash',
        status: orderStatus(a, f.today),
      })),
      paymentLines: pays.sort((a, b) => a.date.localeCompare(b.date)).map(p => {
        const who = p.collectionType === 'direct_to_company' || !p.collectedByName
          ? 'Paid direct to Ocealgo' : `Collected by ${p.collectedByName}`
        const applied = (p.appliedTo ?? []).map(x => allocById.get(x.allocId)).filter(Boolean) as UnifiedAllocation[]
        const earlier = applied.some(a => !monthIds.has(a.id) && bookedOn(a) < f.from)
        const these = applied.filter(a => monthIds.has(a.id)).map(a => shortDate(bookedOn(a)))
        const against = earlier ? 'settled an order from an earlier month'
          : these.length ? `against the ${these.join(' and ')} order${these.length > 1 ? 's' : ''}`
          : 'not matched to an order'
        return {
          id: p.id!, date: p.date, amount: p.amount, method: methodLabel[p.paymentMethod] ?? p.paymentMethod,
          status: p.status === 'approved' ? { tone: 'good' as const, text: 'Approved' }
            : { tone: 'warn' as const, text: 'Pending approval' },
          note: `${who} · ${against}`,
        }
      }),
      earlierOwed: owed?.earlier ?? 0,
      earlierOverdue: owed?.earlierOverdue ?? false,
    }
  }).sort((a, b) => b.packets - a.packets || a.name.localeCompare(b.name))

  // ── tiles ──
  const direct = month.filter(isDirect)
  const dist = month.filter(a => !isDirect(a))
  const totalOwed = [...owedBy.values()].reduce((n, r) => n + r.all, 0)
  const shopOwed = shops.reduce((n, s) => n + (s.outstanding ?? 0), 0)
  const tiles: Tiles = {
    directValue: direct.reduce((n, a) => n + (a.totalAmount || 0), 0),
    directOrders: direct.length,
    directPackets: direct.reduce((n, a) => n + (a.packets || 0), 0),
    distPackets: dist.reduce((n, a) => n + (a.packets || 0), 0),
    distOrders: dist.length,
    shops: shops.length,
    newShops: shops.filter(s => s.isNew).length,
    restocked: shops.filter(s => !s.isNew).length,
    paidThisMonth: monthPays.filter(p => p.status === 'approved').reduce((n, p) => n + p.amount, 0),
    pendingThisMonth: monthPays.filter(p => p.status === 'pending_approval').reduce((n, p) => n + p.amount, 0),
    outstanding: totalOwed,
    overdue: [...owedBy.values()].reduce((n, r) => n + r.overdue, 0),
    billed: shops.reduce((n, s) => n + (s.billed ?? 0), 0),
    paidOnMonth: shops.reduce((n, s) => n + (s.paid ?? 0), 0),
    outstandingElsewhere: Math.max(0, totalOwed - shopOwed),
  }

  // ── by rep ──
  const reps = new Map<string, RepRow>()
  const rep = (uid: string, name: string) => reps.get(uid)
    ?? reps.set(uid, { uid, name, directOrders: 0, distOrders: 0, packets: 0, value: 0,
                       newShops: 0, restocked: 0, collected: 0, collectedPending: 0 }).get(uid)!
  const repShops = new Map<string, { new: Set<string>; old: Set<string> }>()
  month.forEach(a => {
    const r = rep(a.createdBy, a.createdByName || 'Someone')
    if (isDirect(a)) { r.directOrders++; r.value += a.totalAmount || 0 } else r.distOrders++
    r.packets += a.packets || 0
    const s = repShops.get(a.createdBy) ?? repShops.set(a.createdBy, { new: new Set(), old: new Set() }).get(a.createdBy)!
    const fresh = (firstOrder.get(a.partyId) ?? bookedOn(a)) >= f.from
    ;(fresh ? s.new : s.old).add(a.partyId)
  })
  repShops.forEach((s, uid) => { const r = reps.get(uid)!; r.newShops = s.new.size; r.restocked = s.old.size })
  monthPays.forEach(p => {
    if (!p.collectedBy || p.collectionType === 'direct_to_company') return
    if (f.rep && p.collectedBy !== f.rep) return
    const r = reps.get(p.collectedBy) ?? rep(p.collectedBy, p.collectedByName || 'Someone')
    if (p.status === 'approved') r.collected += p.amount
    else r.collectedPending += p.amount
  })

  // ── didn't reorder ──
  const lookFrom = (() => {
    const d = new Date(f.from + 'T00:00:00'); d.setMonth(d.getMonth() - REORDER_MONTHS); return localDateStr(d)
  })()
  const endOf = f.to < f.today ? f.to : f.today
  const orderedNow = new Set(month.map(a => a.partyId))
  const lastBefore = new Map<string, UnifiedAllocation>()
  scoped.forEach(a => {
    const d = bookedOn(a)
    if (d < lookFrom || d >= f.from || orderedNow.has(a.partyId)) return
    const was = lastBefore.get(a.partyId)
    if (!was || a.createdAt > was.createdAt) lastBefore.set(a.partyId, a)
  })
  const lapsed: LapsedRow[] = [...lastBefore.values()].map(a => {
    const party = partyById.get(a.partyId)
    const owed = owedBy.get(a.partyId)
    const lastDate = bookedOn(a)
    return {
      partyId: a.partyId,
      name: party?.name ?? a.partyName,
      place: party?.place ?? '',
      lastDate,
      gapDays: dayDiff(lastDate, endOf),
      supplier: isDirect(a) ? 'Ocealgo' : (a.fromName || 'A distributor'),
      bookedBy: a.createdByName || '',
      owes: everDirect.has(a.partyId) ? (owed?.all ?? 0) : undefined,
      overdue: (owed?.overdue ?? 0) > 0,
    }
  }).sort((a, b) => b.gapDays - a.gapDays || a.name.localeCompare(b.name))

  return {
    tiles,
    shops,
    reps: [...reps.values()].sort((a, b) => b.packets - a.packets || a.name.localeCompare(b.name)),
    lapsed,
    any: month.length > 0,
  }
}

// ── Stock & sell-through ─────────────────────────────────────────────────────

export interface Count { date: string; by: string }

export interface StockLine {
  productId: string
  productName: string
  start: number
  received: number
  /** Distributors: out to shops through the app. */
  sentApp: number
  /** Off the shelf, seen on a stock check. */
  sold: number
  corrections: number
  end: number
  countedNow: boolean
  /** A check this month that only set the balance, with no sold figure. */
  setBalance: boolean
  lastCount?: Count
  /** The last count before the month began. */
  countBefore?: Count
  receivedSinceCount: number
}

export interface StockMove { date: string; text: string; productName: string; delta: number }

export interface StockRow {
  partyId: string
  name: string
  place: string
  distributor: boolean
  /** "Distributor", "direct from Ocealgo", "via X". */
  sub: string
  lookAfter?: { uid: string; name: string }
  start: number
  received: number
  bookedNotSent: number
  /** Distributor: out to shops through the app. */
  sentApp: number
  /** Seen on a count. Shops: null when not known. */
  sold: number | null
  setBalance: boolean
  corrections: number
  end: number
  products: StockLine[]
  countedProducts: number
  countedNow: boolean
  lastCount?: Count
  countBefore?: Count
  /** End stock in products nobody counted this month. */
  endUncounted: number
  receivedSinceCount: number
  /** Weeks the counted stock lasts at this month's rate; null when not known. */
  cover: number | null
  still: boolean
  lastMove?: string
  largeCorrection: boolean
  moves: StockMove[]
}

export interface RepCount {
  uid: string
  name: string
  shops: number
  counted: number
  notCounted: string[]
  sold: number
  setBalance: number
}

export interface StockReport {
  distributors: StockRow[]
  shops: StockRow[]
  reps: RepCount[]
  shopsCounted: number
  distCounted: number
  still: number
  large: number
}

const MOVE_TEXT: Record<string, string> = {
  dispatch_in: 'Received',
  dispatch_out: 'Sent to a retailer',
  indent_in: 'Received against an indent',
  indent_out: 'Sent against an indent',
  sale: 'Sold, seen on a stock check',
  adjustment: 'Stock correction on a stock check',
}

export function stockReport(
  ledger: StockLedgerEntry[],
  parties: Party[],
  allocations: UnifiedAllocation[],
  f: Filters,
): StockReport {
  const partyById = new Map(parties.map(p => [p.id!, p]))
  const endOf = f.to < f.today ? f.to : f.today
  const weeks = Math.max(1, dayDiff(f.from, endOf) + 1) / 7
  const stillSince = addDays(f.to < f.today ? f.to : f.today, -STILL_DAYS)

  // Who looks after a party: the rep on its last order, up to month end.
  const lastOrder = new Map<string, UnifiedAllocation>()
  allocations.forEach(a => {
    if (!live(a) || bookedOn(a) > f.to) return
    const was = lastOrder.get(a.partyId)
    if (!was || a.createdAt > was.createdAt) lastOrder.set(a.partyId, a)
  })
  // Booked in the month, not sent by its end (or by today).
  const notSent = new Map<string, number>()
  allocations.forEach(a => {
    if (!live(a) || (f.product && a.productId !== f.product)) return
    const d = bookedOn(a)
    if (d < f.from || d > f.to) return
    const sentDay = a.sentAt ? localDateStr(new Date(a.sentAt)) : undefined
    if (sentDay && sentDay <= f.to) return
    notSent.set(a.partyId, (notSent.get(a.partyId) ?? 0) + (a.packets || 0))
  })

  const lines = ledger.filter(e => e.date <= f.to && (!f.product || e.productId === f.product))
  const byParty = new Map<string, StockLedgerEntry[]>()
  lines.forEach(e => { (byParty.get(e.partyId) ?? byParty.set(e.partyId, []).get(e.partyId)!).push(e) })

  const rows: StockRow[] = []
  byParty.forEach((list, partyId) => {
    const party = partyById.get(partyId)
    const distributor = party?.type === 'distributor'
    const last = lastOrder.get(partyId)
    const lookAfter = last ? { uid: last.createdBy, name: last.createdByName } : undefined
    // Scope: the viewer's people, the rep picked, the supplier picked.
    if (lookAfter ? !f.sees(lookAfter.uid) : !f.sees(undefined)) return
    if (f.rep && lookAfter?.uid !== f.rep) return
    const viaName = party?.underDistributorName
      || (last && !isDirect(last) ? last.fromName : undefined)
    const suppliedDirect = distributor || !viaName
    if (f.supplier === 'direct' && !suppliedDirect) return
    if (f.supplier === 'distributor' && suppliedDirect) return

    list.sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at)
    const byProduct = new Map<string, StockLedgerEntry[]>()
    list.forEach(e => { (byProduct.get(e.productId) ?? byProduct.set(e.productId, []).get(e.productId)!).push(e) })

    const products: StockLine[] = [...byProduct.entries()].map(([productId, es]) => {
      const l: StockLine = {
        productId, productName: es[es.length - 1].productName,
        start: 0, received: 0, sentApp: 0, sold: 0, corrections: 0, end: 0,
        countedNow: false, setBalance: false, receivedSinceCount: 0,
      }
      let soldLine = false
      es.forEach(e => {
        const counted = e.refType === 'revisit'
        if (counted) {
          const c = { date: e.date, by: e.byName }
          l.lastCount = c
          if (e.date < f.from) l.countBefore = c
        }
        if (e.date < f.from) { l.start += e.delta; return }
        if (counted) l.countedNow = true
        switch (e.reason) {
          case 'dispatch_in': case 'indent_in': l.received += e.delta; break
          case 'dispatch_out': case 'indent_out': l.sentApp += -e.delta; break
          case 'sale': l.sold += -e.delta; soldLine = true; break
          default: l.corrections += e.delta
        }
      })
      l.setBalance = l.countedNow && !soldLine
      l.end = l.start + l.received - l.sentApp - l.sold + l.corrections
      if (l.countedNow && l.lastCount) {
        l.receivedSinceCount = es.filter(e => e.date > l.lastCount!.date
          && (e.reason === 'dispatch_in' || e.reason === 'indent_in')).reduce((n, e) => n + e.delta, 0)
      }
      return l
    }).filter(l => l.end !== 0 || l.received || l.sentApp || l.sold || l.corrections)
      .sort((a, b) => a.productName.localeCompare(b.productName))
    if (!products.length) return

    const sum = (k: keyof StockLine) => products.reduce((n, l) => n + (l[k] as number), 0)
    const counted = products.filter(l => l.countedNow)
    const soldCounted = counted.filter(l => !l.setBalance)
    const latest = (cs: (Count | undefined)[]) =>
      cs.filter(Boolean).sort((a, b) => b!.date.localeCompare(a!.date))[0]
    const monthLines = list.filter(e => e.date >= f.from)
    const lastMove = list.length ? list[list.length - 1].date : undefined
    const end = sum('end')

    // The rate: what left a counted product this month, per week.
    const gone = distributor
      ? counted.reduce((n, l) => n + l.sentApp + l.sold, 0)
      : soldCounted.reduce((n, l) => n + l.sold, 0)
    const endCounted = (distributor ? counted : soldCounted).reduce((n, l) => n + l.end, 0)
    const cover = counted.length && gone > 0 ? endCounted / (gone / weeks) : null

    rows.push({
      partyId,
      name: party?.name ?? list[0].partyName,
      place: party?.place ?? '',
      distributor,
      sub: distributor ? 'Distributor' : viaName ? `via ${viaName}` : 'direct from Ocealgo',
      lookAfter,
      start: sum('start'),
      received: sum('received'),
      bookedNotSent: notSent.get(partyId) ?? 0,
      sentApp: sum('sentApp'),
      sold: distributor ? sum('sold') : soldCounted.length ? soldCounted.reduce((n, l) => n + l.sold, 0) : null,
      setBalance: counted.length > 0 && soldCounted.length === 0,
      corrections: sum('corrections'),
      end,
      products,
      countedProducts: counted.length,
      countedNow: counted.length > 0,
      lastCount: latest(products.map(l => l.lastCount)),
      countBefore: latest(products.map(l => l.countBefore)),
      endUncounted: products.filter(l => !l.countedNow).reduce((n, l) => n + l.end, 0),
      receivedSinceCount: counted.reduce((n, l) => n + l.receivedSinceCount, 0),
      cover,
      still: end > 0 && (!lastMove || lastMove < stillSince),
      lastMove,
      largeCorrection: monthLines.some(e => e.reason === 'adjustment' && Math.abs(e.delta) >= LARGE_CORRECTION),
      moves: monthLines.map(e => ({
        date: e.date,
        text: e.reason === 'dispatch_in'
          ? (distributor || !viaName ? 'Received from Ocealgo' : `Received from ${viaName}`)
          : e.reason === 'sale' || e.reason === 'adjustment' ? `${MOVE_TEXT[e.reason]} by ${e.byName}`
          : MOVE_TEXT[e.reason] ?? e.reason,
        productName: e.productName,
        delta: e.delta,
      })),
    })
  })

  const byCover = (a: StockRow, b: StockRow) =>
    (a.cover ?? Infinity) - (b.cover ?? Infinity) || a.name.localeCompare(b.name)
  const distributors = rows.filter(r => r.distributor).sort(byCover)
  const shops = rows.filter(r => !r.distributor).sort(byCover)

  const reps = new Map<string, RepCount>()
  rows.forEach(r => {
    if (!r.lookAfter) return
    const c = reps.get(r.lookAfter.uid) ?? reps.set(r.lookAfter.uid,
      { uid: r.lookAfter.uid, name: r.lookAfter.name, shops: 0, counted: 0, notCounted: [], sold: 0, setBalance: 0 })
      .get(r.lookAfter.uid)!
    c.shops++
    if (r.countedNow) {
      c.counted++
      c.sold += r.products.reduce((n, l) => n + (l.countedNow ? l.sold : 0), 0)
      if (r.setBalance) c.setBalance++
    } else c.notCounted.push(r.name)
  })

  return {
    distributors,
    shops,
    reps: [...reps.values()].sort((a, b) => a.name.localeCompare(b.name)),
    shopsCounted: shops.filter(r => r.countedNow).length,
    distCounted: distributors.filter(r => r.countedNow).length,
    still: rows.filter(r => r.still).length,
    large: rows.filter(r => r.largeCorrection).length,
  }
}
