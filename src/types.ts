export type UserRole =
  | 'super_admin' | 'admin' | 'sales_manager'
  | 'offline_sales' | 'online_sales'
  | 'offline_marketing' | 'online_marketing'
  /** In-house worker (designer, accountant, digital marketing executive…). What they do is their `designation`. */
  | 'staff'

export type AccountStatus = 'pending' | 'approved' | 'rejected' | 'deactivated'

// ── PERMISSIONS ───────────────────────────────────────────────────────────────
// admin / super_admin implicitly hold every permission. sales_manager holds only
// what is explicitly set to true on their user document. Everyone else holds none.
// Enforced in firestore.rules as well as the UI — see can() in src/auth/permissions.ts
export type Permission =
  // screens
  | 'view_stock' | 'view_parties' | 'view_allocations' | 'view_products'
  | 'view_credit' | 'view_expenses' | 'view_leave' | 'view_reports'
  | 'view_workspace' | 'view_users'
  // actions
  | 'edit_parties' | 'delete_parties'
  | 'manage_products' | 'edit_stock'
  | 'dispatch_allocations' | 'mark_paid' | 'approve_payments'
  | 'approve_leave' | 'clear_expenses'
  | 'approve_sales_users'
  | 'assign_work'
  // Not a manager's switch: held only by an office Staff account (the accountant).
  | 'view_pay'

export type PermissionMap = Partial<Record<Permission, boolean>>

export interface AppUser {
  uid: string; email: string; name: string
  /** E.164, e.g. `+919876543210`. Absent on accounts created before signup asked. */
  phone?: string
  role: UserRole; status: AccountStatus
  /** Set when someone else reset this password. Cleared once the owner picks their own. */
  mustChangePassword?: boolean
  passwordResetBy?: string; passwordResetByName?: string; passwordResetAt?: unknown
  createdAt: number; approvedAt?: number; approvedBy?: string
  permissions?: PermissionMap   // a sales manager's switches; on office staff only view_leave counts (the register)
  /**
   * Who this person reports to: a sales manager, admin or super admin.
   * Admins and super admins have none. A sales manager reports to an admin.
   * Absent means "not assigned yet", which keeps today's behaviour: any manager
   * holding the permission may sign off for them.
   */
  managerId?: string; managerName?: string
  /** Job title from the admin-managed `designations` list, name copied on. */
  designationId?: string; designation?: string
  /** The day they joined, YYYY-MM-DD, set by an admin. Leave is credited from that month. */
  joinedOn?: string
}

/** A job title an admin defines, e.g. "Digital Marketing Executive". */
export interface Designation {
  id?: string
  name: string
  active: boolean
  createdAt: number; createdBy: string
  updatedAt?: number
}

export interface CheckIn {
  id?: string; name: string; role: 'sales'
  shops: number; orders: number
  did: string; doing: string; blocker: string
  date: string; createdAt: number
}

export interface PostStatus {
  postId: number; status: 'pending' | 'in-progress' | 'posted' | 'missed'
  updatedAt: number; updatedBy: string; month: string
}

export interface ContentPost {
  id: number; date: string; day: string; pillar: string
  format: 'Static Post' | 'Carousel' | 'Reel'; topic: string; week: number
}

// ── PARTY ─────────────────────────────────────────────────────────────────────
export type PartyType = 'distributor' | 'retailer'
export type PartyCategory = 'FMCG' | 'Pharma' | 'General Store' | 'Supermarket' | 'Online' | 'Other'

/**
 * Outlet channel, per the Sales Officer spec §3.2. Distinct from PartyCategory,
 * which is the older commercial grouping — this one drives which fields the
 * visit form makes mandatory.
 */
export type OutletType =
  | 'grocery'      // Groceries / Supermarkets
  | 'distributor'  // Distributors / Stockists
  | 'pharmacy'     // Medical shops / Pharmacies
  | 'cosmetics'    // Cosmetics shops
  | 'hospital'     // Hospitals / Clinics
  | 'general'      // General retail

export const OUTLET_TYPE_LABEL: Record<OutletType, string> = {
  grocery: 'Grocery / Supermarket',
  distributor: 'Distributor / Stockist',
  pharmacy: 'Medical shop / Pharmacy',
  cosmetics: 'Cosmetics shop',
  hospital: 'Hospital / Clinic',
  general: 'General retail',
}

/**
 * What counting their stock means, in the words of the place you are standing.
 *
 * A distributor has a godown, not a shelf, and asking a stockist what is "on
 * their shelf" gets you the two packets by the door rather than the eight
 * hundred out the back. Same field, same number, question the rep can answer.
 */
export const OUTLET_STOCK_LABEL: Record<OutletType, string> = {
  grocery: 'What is on their shelf',
  distributor: 'What they hold in the godown',
  pharmacy: 'What is on the counter',
  cosmetics: 'What is on the display',
  hospital: 'What they have in store',
  general: 'What is on their shelf',
}

/** A single position fix. `isMock` comes from Android's mock-provider flag. */
export interface GeoPoint {
  lat: number
  lng: number
  accuracy: number          // metres — reject or flag anything over ~100
  capturedAt: number
  capturedBy?: string
  isMock?: boolean
}

/**
 * Why a position was not recorded.
 *
 * A missing location is not one fact, it is five, and they ask for different
 * responses. `denied` (the app's permission) and `gps_off` (the phone's own
 * location switch) are settings a person can change. The other three are the
 * world being unhelpful — a basement, a dead chip, a market with no sky. Stored
 * apart because otherwise every one of them arrives at a report as the same
 * blank, and a rep who switched location off looks exactly like a rep who
 * spent the day indoors.
 *
 * Recorded, never enforced. Nothing in the app refuses to work over any of
 * these; they only make the gap legible.
 */
export type LocationIssue = 'denied' | 'gps_off' | 'unavailable' | 'timeout' | 'inaccurate'

/** Short enough to sit at the end of a line in a report. */
export const LOCATION_ISSUE_LABEL: Record<LocationIssue, string> = {
  denied: 'permission off',
  gps_off: 'GPS off',
  unavailable: 'no position',
  timeout: 'timed out',
  inaccurate: 'too vague',
}

export interface Party {
  id?: string; name: string; type: PartyType; category: PartyCategory
  phone: string; address: string; place: string
  pricePerPacket: number; packetsAllocated: number; cartonsAllocated: number
  lowStockThreshold: number
  underDistributorId?: string; underDistributorName?: string
  district?: string
  state?: string
  pincode?: string
  email?: string
  /**
   * The code this outlet carries on the beat sheet the office circulates —
   * `CFM004` and the like.
   *
   * It exists so a re-import is boring. Matching on the name works once and
   * then rots: a shop typed `AJU MEDICALS` this month and `Aju Medicals` next
   * either creates a duplicate or, worse, merges with a different shop whose
   * name happens to be close. A code assigned by whoever keeps the sheet is
   * stable in a way a hand-typed name never is, so the first import matches on
   * the name under review and stamps this, and every import after it is exact.
   *
   * Absent on anything added in the field, which has no sheet behind it.
   */
  outletCode?: string
  addedBy: string; addedByName: string; createdAt: number
 stock?: Record<string, number>   // productId → packets currently held

  // ── Sales Officer spec additions ──
  outletType?: OutletType
  /**
   * Registered shop position — and therefore its geofence, which is what
   * `distanceFromOutletM` on every visit is measured against.
   *
   * Anyone standing at the shop may correct it, because they are the best
   * source of truth about where it is and an office cannot be. Nothing is
   * blocked; everything is written down. See `coordinatesHistory`.
   */
  coordinates?: GeoPoint
  /** Who put the current pin where it is, so it is never anonymous. */
  coordinatesSetBy?: string
  coordinatesSetByName?: string
  coordinatesSetAt?: number
  /**
   * Every position this shop has ever had, newest last.
   *
   * A movable pin is a movable geofence: somebody who can drag it can quietly
   * relocate a shop to the spot they habitually punch in from, and every visit
   * after that reads as bang on the doorstep. Making the move visible is what
   * keeps it honest — the same trade the app makes everywhere else with
   * location. Capped at MAX_PIN_HISTORY so one shop cannot grow without bound.
   */
  coordinatesHistory?: PinChange[]
  contactPersonName?: string       // hospitals / institutional
  contactPersonRole?: string
}

/** How a shop's position came to be where it is. */
export type PinSource =
  | 'created'        // stamped when the outlet was added in the field
  | 'first_visit'    // registered by the first punch-in at a shop with no pin
  | 'standing_here'  // somebody at the shop said "it is here, not there"
  | 'map'            // placed or moved on a map, by someone who may be elsewhere

export const PIN_SOURCE_LABEL: Record<PinSource, string> = {
  created: 'registered when the outlet was added',
  first_visit: 'registered on the first visit',
  standing_here: 'set from where the person was standing',
  map: 'placed on the map',
}

/** One move of a shop's pin. */
export interface PinChange {
  at: number
  by: string
  byName: string
  /** Where it was. Absent for the first position a shop ever had. */
  from?: GeoPoint
  to: GeoPoint
  /** How far it moved, in metres. Absent for a first registration. */
  movedM?: number
  how: PinSource
}

/**
 * A move further than this raises an alert to the admin group.
 *
 * Set above the geofence radius on purpose. Nudging a pin across the road is
 * ordinary correction and should not cry wolf; moving a shop further than a
 * visit could ever have been judged against is a different act, and somebody
 * should see it happen rather than find it later.
 */
export const PIN_MOVE_ALERT_M = 150

/** Keeps one much-corrected shop from growing a document without end. */
export const MAX_PIN_HISTORY = 20

/**
 * A fix vaguer than this may be recorded as evidence of a visit, but must not
 * be allowed to *define* where a shop is.
 *
 * These are different jobs. "The rep was somewhere in this 800 m circle" is
 * still worth keeping about a visit. Writing the centre of that circle down as
 * the shop's position is a guess that every later visit is then measured
 * against — and until now nothing checked, so a single bad fix could brand
 * honest visits as out-of-geofence forever.
 */
export const MAX_PIN_ACCURACY_M = 100

// ── STOCK CONFIG ──────────────────────────────────────────────────────────────
export interface ProductStock {
  total: number    // packets company currently holds
  locked: number   // reserved for pending allocations
}

export interface StockConfig {
  packetsPerCarton: number
  updatedAt: number
 productStock?: Record<string, ProductStock>  // productId → stock
  // Legacy single-pool fields (kept for backward compat)
  total: number
  locked: number
}

// ── MONTHLY STOCK REQUEST ─────────────────────────────────────────────────────
export type RequestStatus = 'pending' | 'partial' | 'fulfilled'

export interface MonthlyRequest {
  id?: string
  partyId: string
  partyName: string
  partyType: PartyType
  month: string                  // YYYY-MM
  requestedPackets: number
  fulfilledPackets: number       // running total of dispatched
  status: RequestStatus
  notes: string
  requestedBy: string
  requestedByName: string
  createdAt: number
  updatedAt: number
}

// ── DISPATCH (Admin → Distributor/Retailer) ───────────────────────────────────
export type PaymentType = 'cash' | 'credit'
export type QuantityUnit = 'packets' | 'cartons'

// ── PAYMENT TRANSACTIONS ──────────────────────────────────────────────────────
// Applies only to direct customers: distributors + independent retailers
export type PaymentMethod = 'cash' | 'cheque' | 'bank_transfer' | 'upi'
export type CollectionType = 'direct_to_company' | 'collected_by_salesperson'
export type PaymentTxnStatus = 'pending_approval' | 'approved' | 'rejected'

export interface PaymentTransaction {
  id?: string
  partyId: string
  partyName: string
  partyType: PartyType
  amount: number
  paymentMethod: PaymentMethod
  collectionType: CollectionType
  collectedBy?: string
  collectedByName?: string
  notes?: string
  status: PaymentTxnStatus
  approvedBy?: string
  approvedByName?: string
  approvedAt?: number
  date: string
  createdAt: number
  appliedTo?: { allocId: string; amount: number }[]  // which allocs this payment was applied to (for reversal on cancel)
  confirmedAt?: number       // admin confirmation that cash reached company
  confirmedBy?: string
  confirmedByName?: string
  /**
   * Whoever collected it asking for a change, or for it to be removed. They
   * cannot make it themselves: someone who signs off for them (a rep's manager
   * or an admin, a manager's an admin) approves it, and the app makes it.
   */
  changeRequest?: {
    kind: 'edit' | 'remove'
    amount?: number
    paymentMethod?: PaymentMethod
    date?: string
    notes?: string
    reason: string
    at: number
    byName: string
  }
}

/**
 * The part of a receipt that never landed on a bill.
 *
 * Settlement fills the oldest bills in turn and stops when they run out; the
 * receipt keeps the full amount while `appliedTo` keeps only the part that
 * found a home. The difference is an advance, and until somebody puts it
 * against a bill by hand it is recorded in no balance anywhere.
 *
 * Receipts written before `appliedTo` existed are skipped rather than counted.
 * Without a record of what a payment settled, its unapplied share is not
 * knowable — and treating "no record" as "applied to nothing" would report
 * every old receipt in the book as an advance.
 *
 * A rejected receipt holds nothing: its application was already unwound.
 */
export function unappliedAmount(p: PaymentTransaction): number {
  if (p.status === 'rejected' || !Array.isArray(p.appliedTo)) return 0
  const applied = p.appliedTo.reduce((s, a) => s + (a.amount || 0), 0)
  return Math.max(0, (p.amount || 0) - applied)
}

/** Money this party has handed over that is sitting against no bill. */
export function advanceHeld(payments: PaymentTransaction[]): number {
  return payments.reduce((s, p) => s + unappliedAmount(p), 0)
}

export interface Dispatch {
  id?: string
  partyId: string
  partyName: string
  partyType: PartyType
  requestId?: string             // linked monthly request
  packets: number
  cartons: number
  pricePerPacket: number
  totalAmount: number
  paymentType: PaymentType
  notes: string
  month: string
  fromType?: 'company' | 'distributor'
  fromId?: string
  fromName?: string
  dispatchedBy: string
  dispatchedByName: string
  dispatchedAt: number           // exact timestamp
  date: string
  createdAt: number
}

// ── STOCK MOVEMENT (Distributor → Retailer) ───────────────────────────────────
export interface StockMovement {
  id?: string
  fromId: string                 // 'us' | partyId
  fromName: string               // 'Ocealgo' | party name
  toPartyId: string
  toPartyName: string
  productId?: string
  productName?: string
  packets: number; cartons: number
  pricePerPacket: number; totalAmount: number
  paymentType: PaymentType; notes: string
  month: string; loggedBy: string; loggedByName: string
  date: string; createdAt: number
}

// ── CREDIT ────────────────────────────────────────────────────────────────────

// CreditEntry is legacy (pre-payment-transaction system). Kept for backward compat.
// New credit tracking uses PaymentTransaction + UnifiedAllocation.creditDueDate.
export interface CreditEntry {
  id?: string; partyId: string; partyName: string; partyType: PartyType
  deliveryId: string; packets: number; amount: number
  status: 'outstanding' | 'settled' | 'pending_approval'
  settledBy?: string; settledByName?: string; settledAt?: number; createdAt: number
}

// ── HOLIDAY ───────────────────────────────────────────────────────────────────
export interface Holiday {
  id?: string
  name: string
  date: string        // YYYY-MM-DD
  createdBy: string
  createdByName: string
  createdAt: number
}

// ── EXPENSE ───────────────────────────────────────────────────────────────────
export type AllowanceType = 'HQ' | 'EX' | 'OS'
export type ExpenseCategory =
  | 'bus_fare' | 'fuel' | 'food' | 'lodging' | 'printing' | 'other'
  // ── Sales Officer spec §4.1 ──
  | 'taxi' | 'toll' | 'parking'

/** Categories where the spec makes a bill photo compulsory. */
export const PROOF_REQUIRED_CATEGORIES: ExpenseCategory[] = [
  'taxi', 'bus_fare', 'lodging', 'toll', 'parking',
]

export interface ExpenseConfig {
  hq: number
  ex: number
  os: number
  /** ₹ per km, used to auto-calculate the fuel claim from the day's odometer. */
  ratePerKm?: number
  /** A food bill is required above this amount. */
  foodBillThreshold?: number
  updatedAt?: number
  updatedBy?: string
}

export interface ExpenseReport {
  id?: string
  userId: string
  userName: string
  /**
   * What the filer was when they filed. Decides who may sign the week off —
   * a manager's claim goes to an admin, not to another manager. Absent on
   * reports filed before managers could work in the field, and every one of
   * those belongs to an officer.
   */
  userRole?: UserRole
  weekStart: string
  weekEnd: string
  status: 'draft' | 'submitted' | 'cleared' | 'rejected'
  totalAmount: number
  /**
   * Declared as having nothing to claim, rather than simply never filed.
   * Without this a quiet week and a forgotten week are the same absence, and
   * a reviewer cannot tell them apart. Only meaningful while the total is
   * still zero — adding an entry later makes the declaration obsolete rather
   * than wrong, so nothing has to go back and unset it.
   */
  nilReturn?: boolean
  submittedAt?: number
  clearedAt?: number
  clearedBy?: string
  clearedByName?: string
  clearNote?: string
  /**
   * The filer asking for a submitted week back. A submitted week is frozen;
   * whoever signs off for them (a rep's manager or an admin, a manager's an
   * admin) reopens it — by sending it back — or refuses.
   */
  reopenRequest?: { reason: string; at: number; byName: string }
  /**
   * A manager has checked the week and passed it on. Verifying is not paying:
   * the status stays `submitted` until an admin clears it, and only an admin
   * may clear a week with money in it. Removed again if the week is sent back,
   * because what was verified is no longer what will be resubmitted.
   */
  verifiedAt?: number
  verifiedBy?: string
  verifiedByName?: string
  verifyNote?: string
  /** The admin the verifier asked to clear it. */
  clearRequest?: { toUid: string; toName: string; byUid: string; byName: string; at: number }
  createdAt: number
}

export interface ExpenseEntry {
  id?: string
  reportId: string
  userId: string
  date: string
  type: 'allowance' | 'variable'
  allowanceType?: AllowanceType
  category?: ExpenseCategory
  customLabel?: string
  amount: number
  notes?: string
  createdAt: number

  // ── Sales Officer spec §4.1 ──
  /** Storage path of the bill or receipt. Compulsory for PROOF_REQUIRED_CATEGORIES. */
  billPhotoPath?: string
  /** True when the amount came from distance × rate rather than being typed. */
  autoCalculated?: boolean
  distanceKm?: number

  /**
   * On an allowance: the day's metered distance, and what it pointed at.
   *
   * Written when the type was picked out from the duty session rather than
   * chosen cold — kept even when the rep overrode the suggestion, because
   * "the meter said 12 km and they claimed OS" is the interesting case and it
   * cannot be reconstructed later. The same reason the fuel rate is copied
   * onto its entry: a week cleared in March has to explain itself in
   * September, when the session may be archived and the rule may have moved.
   */
  allowanceFromKm?: number
  allowanceSuggested?: AllowanceType

  /**
   * Why money was spent on a day with no duty session at all.
   *
   * Reimbursements are not refused on a day nobody worked, because the days
   * that go wrong are exactly the expensive ones — a rep travelling the
   * evening before an outstation market, or one who broke down on the way and
   * never reached their territory to punch in. Refusing those would not stop
   * the spending, it would only move the argument to WhatsApp.
   *
   * So it is told, recorded and flagged rather than prevented, the same trade
   * an over-limit order gets. Present here means an admin should read the line
   * before clearing it.
   */
  noDutyReason?: string
  /**
   * The ₹/km in force when this was claimed, copied onto the entry rather than
   * looked up later. A manager changing the rate must not restate what has
   * already been claimed, and a cleared week has to still explain its own
   * arithmetic months afterwards.
   */
  ratePerKm?: number
  dutySessionId?: string
  /**
   * What the odometer said that day, recorded on a fuel claim.
   *
   * Beside `distanceKm` rather than instead of it, because the two are allowed
   * to differ: a rep may claim less than they drove, or more with a reason.
   * Keeping both is what lets a reviewer see a departure rather than infer one.
   */
  meterKm?: number
  /** Why the claim is above the meter. Required whenever it is. */
  aboveMeterReason?: string
}

// ── ALERT ─────────────────────────────────────────────────────────────────────
export interface Alert {
  id?: string
  type:
    | 'new_party' | 'credit_settlement' | 'low_stock' | 'stock_dispatched'
    | 'new_allocation' | 'visit_log_submitted' | 'leave_requested'
    | 'leave_approved' | 'visit_share_requested' | 'expense_submitted'
    | 'duty_auto_closed' | 'party_pin_moved' | 'duty_not_started'
    | 'expense_unfiled' | 'expense_verified'
    | 'team_changed'
    | 'task_assigned' | 'task_status' | 'task_comment' | 'task_mention' | 'task_due' | 'task_deleted' | 'task_unblocked'
    | 'task_request' | 'task_request_reply'
    | 'plan_submitted' | 'plan_returned' | 'plan_approved' | 'month_submitted' | 'month_closed'
  message: string; relatedId: string; read: boolean; createdAt: number
  /** Where tapping it lands, e.g. `/?go=expenses`. Relative paths only. */
  url?: string

  /**
   * Who this is for.
   *
   * `toUid` is one person and is how anything about *your* record reaches you
   * — your leave approved, your week cleared, a partner asking to share a
   * visit. Everything else is company business and goes to management.
   *
   * An alert carrying neither is not a broadcast. The bell used to treat it as
   * one, so every rep saw every party anybody added, every allocation raised
   * anywhere, and every visit log submitted by anyone. Untagged now means
   * management only — a forgotten tag hides something from people rather than
   * showing it to everyone, which is the direction a mistake should fail in.
   * `everyone` exists for the day something genuinely is for all hands.
   */
  toUid?: string
  /**
   * `admins` = admins and super admins only, no sales managers. Used beside a
   * `toUid` alert to the person's own manager, so a reportee's request reaches
   * their manager and the admins, not every manager in the company.
   */
  toRole?: 'admin_group' | 'everyone' | 'admins'
  /**
   * Whom a management alert is about (the rep who collected, closed a day,
   * added a shop). A sales manager is shown it only if that person is on
   * their team; see canSee in data/team.ts and recipientsFor in push.js.
   */
  aboutUid?: string
  /**
   * Somebody this alert skips although its address covers them: the manager,
   * on the admins' copy of a request already sent to them by `toUid`. Without
   * it a manager who is also an admin got every request of theirs twice.
   */
  exceptUid?: string
}

// ── ALLOCATION ────────────────────────────────────────────────────────────────
export interface Allocation {
  id?: string
  partyId: string
  partyName: string
  partyType: PartyType
  packets: number
  cartons: number
  pricePerPacket: number
  month: string              // YYYY-MM
  notes: string
  status: 'active' | 'completed'
  createdBy: string
  createdByName: string
  createdAt: number
}

// ── WORKSPACE ─────────────────────────────────────────────────────────────────
export type ReminderType = 'manual' | 'low_stock' | 'dispatch' | 'credit_due' | 'allocation'
export type WorkspaceCategory = 'Finance' | 'Operations' | 'Sales' | 'Marketing' | 'General'

export interface Reminder {
  id?: string
  title: string
  date: string              // YYYY-MM-DD
  category: WorkspaceCategory
  type: ReminderType
  linkedId?: string
  linkedType?: string
  createdBy: string
  createdByName: string
  done: boolean
  createdAt: number
}

export interface ChecklistItem {
  id?: string
  title: string
  category: WorkspaceCategory
  completed: boolean
  completedAt?: number
  ownerId: string
  ownerName: string
  createdAt: number
}

export interface PinnedNote {
  id?: string
  content: string
  createdBy: string
  createdByName: string
  createdAt: number
  archived: boolean
}

// ── UNIFIED ALLOCATION ────────────────────────────────────────────────────────
export type AllocationStatus = 'pending' | 'sent' | 'paid' | 'overdue' | 'cancelled'

export interface UnifiedAllocation {
  id?: string
  fromType: 'company' | 'distributor'  // who is sending stock
  fromId: string                        // 'company' or distributor partyId
  fromName: string                      // 'Ocealgo' or distributor name
  partyId: string
  partyName: string
  partyType: PartyType
  productId: string
  productName: string
  packets: number
  cartons: number
  pricePerPacket: number
  totalAmount: number
  paymentType: PaymentType
  plannedDate: string          // date admin plans to send
  sentAt?: number              // timestamp when actually dispatched
  sentBy?: string
  sentByName?: string
  paidAt?: number              // timestamp when payment received
  status: AllocationStatus
  notes: string
  createdBy: string
  createdByName: string
  createdAt: number
  month: string                // YYYY-MM for grouping
  lockedAtCreation?: boolean   // true if company stock was locked at creation
  creditDueDate?: string       // YYYY-MM-DD — for credit allocs; auto-escalates to overdue when passed
  paidAmount?: number          // running total of payments applied to this alloc

  /**
   * Raised knowing it put the party past their credit limit.
   *
   * Recorded, not prevented. A distributor carrying a balance still trades,
   * and a rep standing in front of one cannot wait on the office to raise a
   * number — refusing the order would cost the sale rather than collect the
   * debt. So it goes through, the rep is told what they are doing before they
   * do it, an admin is told after, and the allocation carries the fact.
   */

  /**
   * How this order came about.
   *
   * An order taken standing in a shop and one taken over the phone from a desk
   * are the same document and were, until this, indistinguishable — so a rep
   * who never left home read identically in the order numbers to one who
   * walked thirty shops, while the visit numbers said the opposite and nothing
   * reconciled the two.
   *
   * Absent on orders raised before this existed. Do not read absence as
   * `field_visit`; it means nobody was asked.
   */
  channel?: OrderChannel
  /** The conversation this order came out of, when it was not a visit. */
  remoteContactId?: string
}

/** Where an order was taken. */
export type OrderChannel = 'field_visit' | 'phone' | 'whatsapp' | 'email' | 'office'

export const ORDER_CHANNEL_LABEL: Record<OrderChannel, string> = {
  field_visit: 'In the shop',
  phone: 'Over the phone',
  whatsapp: 'On WhatsApp',
  email: 'By email',
  office: 'At the office',
}

// ── PRODUCTS ──────────────────────────────────────────────────────────────────
export interface Product {
  id?: string
  name: string
  unitLabel: string             // e.g. "packets", "bottles", "units"
  defaultPricePerUnit: number
  unitsPerCarton: number
  active: boolean
  createdBy: string
  createdAt: number
}

// ── PARTY STATUS ──────────────────────────────────────────────────────────────
export type PartyStatus = 'prospect' | 'active' | 'inactive'

// ── VISIT LOG ─────────────────────────────────────────────────────────────────
export type VisitOutcome = 'interested' | 'not_interested' | 'follow_up'

export const NOT_INTERESTED_REASONS = [
  'Price too high',
  'Margin not enough',
  'Already has similar product',
  'Loyal to competitor',
  'Need more time',
  'Come back next month',
  'Shop too small',
  'Low footfall',
  'Product not relevant',
  'Other',
] as const

export type NotInterestedReason = typeof NOT_INTERESTED_REASONS[number]

export interface VisitEntry {
  partyId: string
  partyName: string
  isNew: boolean
  outcome?: VisitOutcome
  isRevisit?: boolean
  revisitLogId?: string          // points to revisit_logs doc — set on save
  notInterestedReason?: NotInterestedReason
  otherReason?: string
  productId?: string
  productName?: string
  allocationId?: string
  indentId?: string
  notes?: string
  sharedWith?: string[]
  loggedAt?: number              // unique per entry — prevents arrayUnion dedup
}

// ── RETAILER INDENT (Retailer → Distributor stock requisition) ────────────────
export type IndentStatus = 'requested' | 'fulfilled' | 'partial' | 'cancelled'

export interface RetailerIndent {
  id?: string
  distributorId: string
  distributorName: string
  retailerId: string
  retailerName: string
  productId: string
  productName: string
  requestedPackets: number
  fulfilledPackets: number
  status: IndentStatus
  requestedBy: string
  requestedByName: string
  requestedAt: number
  fulfilledAt?: number
  notes?: string
}

export interface DailyVisitLog {
  id?: string
  salesPersonId: string
  salesPersonName: string
  sharedWith?: string[]
  // uid → { parties: { partyId → acceptedAt timestamp } }
  // used to scope revisit log visibility to only parties shared before/at accept time
  sharedPartnerMeta?: Record<string, { parties: Record<string, number> }>
  date: string
  visits: VisitEntry[]
  endOfDayNote: string
  totalVisited: number
  totalInterested?: number
  totalNotInterested?: number
  createdAt: number
  updatedAt: number
  isNoEntry?: boolean
  auditLog?: VisitLogAuditEntry[]
}

export interface VisitShareRequest {
  id?: string
  fromUid: string
  fromName: string
  toUid: string
  toName: string
  date: string
  partyId: string
  partyName: string
  entries: VisitEntry[]
  originalLogId: string
  status: 'pending' | 'accepted' | 'rejected'
  createdAt: number
  acceptedAt?: number
  rejectedAt?: number
}

// ── LEAVE RECORD ─────────────────────────────────────────────────────────────
export type LeaveType = 'full_day' | 'half_day'
export type LeaveStatus = 'pending_approval' | 'active' | 'unmark_requested' | 'removed' | 'rejected'

export const LEAVE_REASONS = ['Sick', 'Personal', 'Family', 'Other'] as const
export type LeaveReason = typeof LEAVE_REASONS[number]

/** The two leave balances. Earned leave also covers casual leave. */
export type LeaveCategory = 'EL' | 'SL'

export interface LeaveAuditEntry {
  action: 'leave_cancelled' | 'type_changed' | 'counted_as_leave' | 'leave_requested' | 'leave_approved' | 'leave_rejected' | 'admin_marked' | 'marked' | 'unmark_requested' | 'unmark_approved' | 'unmark_rejected' | 'holiday_declared'
  by: string
  byName: string
  at: number
}

export type LeaveHalf = 'morning' | 'afternoon'
export type LeavePart = 'whole' | LeaveHalf

/** The hours somebody says they worked on a day the app marked them absent. */
export interface LeaveClaim {
  part: LeavePart
  startAt: number
  /** Absent: still working when they sent it. */
  endAt?: number
}

/** A manager's answer to that: the part of the day approved, `none` when it was rejected. */
export interface LeaveDecision {
  part: LeavePart | 'none'
  by: string
  byName: string
  at: number
  /** The hours approved, from the claim. Absent on a rejection. */
  startAt?: number
  endAt?: number
}

export interface LeaveRecord {
  id?: string
  uid: string
  name: string
  role: UserRole
  date: string
  leaveType: LeaveType
  /** Before leave had types (Dec 2026). Read through categoryOf / leaveLabel. */
  reason?: LeaveReason
  /** Which balance it comes from. Absent on automatic absences and older leave. */
  category?: LeaveCategory
  /** Shared by the days of one request: each day is a record of its own. */
  requestId?: string
  /**
   * How much of this day is Loss of Pay: 0, 0.5 or 1. Fixed at approval, so
   * leave approved later never changes what an earlier day costs.
   */
  lopDays?: number
  rejectReason?: string
  note?: string
  markedAt: number
  markedBy: string
  markedByName: string
  status: LeaveStatus
  unmarkRequestedAt?: number
  /**
   * Why the officer says this leave should not stand.
   *
   * Mandatory when the leave was marked automatically, because that record is
   * the app's guess and the officer is the only one who knows what actually
   * happened — a flat battery, no signal in a godown, a meeting the manager
   * arranged by phone. Kept apart from `note`, which belongs to whoever marked
   * the leave in the first place.
   */
  unmarkReason?: string
  /**
   * Marked by the missed-punch-in sweep rather than by a person.
   *
   * Worth its own field rather than inferring it from `markedBy`. A manager
   * looking at a day off should be able to tell "somebody decided this" from
   * "nobody started their day and the app drew a conclusion", because only one
   * of those is evidence.
   */
  autoMarked?: boolean
  /** The app marked it, and a manager has since counted it as earned or sick leave. */
  wasAuto?: boolean
  /** On an appeal against an automatic absence. Appeals before Dec 2026 have none. */
  claim?: LeaveClaim
  decision?: LeaveDecision
  /**
   * Which half is leave. On an automatic absence: the half left after an
   * appeal was approved for the other one. On leave somebody asked for: the
   * half they chose. Absent on every other half day, where it is the morning.
   */
  leaveHalf?: LeaveHalf
  auditLog?: LeaveAuditEntry[]
}

// ── PAY ──────────────────────────────────────────────────────────────────────
/** A monthly salary, from the 1st of a month until the next step. */
export interface SalaryStep {
  /** YYYY-MM */
  from: string
  monthly: number
  by: string; byName: string; at: number
}

/**
 * Somebody's salary, at salaries/{uid}. Kept apart from `users`, which every
 * approved user can read: only the person, the admins and the super admin see it.
 */
export interface Salary {
  uid: string
  /** The person is an admin, so other admins do not see it. Kept in step with their role. */
  adminOnly: boolean
  steps: SalaryStep[]
}

/** What a month comes to after Loss of Pay. */
export interface PayFigures {
  monthly: number
  daysInMonth: number
  /** Fewer than daysInMonth in the month they joined. */
  employedDays: number
  /** The salary for the days employed. */
  base: number
  lop: number
  deduction: number
  net: number
  /** No work and no paid leave all month, so no salary for it. */
  nothing: boolean
}

export interface LopLine {
  date: string
  /** 0.5 or 1. */
  days: number
  why: string
  leaveId?: string
}

/** A month checked and fixed, at pay_months/{month}_{uid}. Never edited: unlocked and locked again. */
export interface PayMonth extends PayFigures {
  uid: string; name: string
  /** YYYY-MM */
  month: string
  adminOnly: boolean
  lines: LopLine[]
  lockedAt: number; lockedBy: string; lockedByName: string
}

// ── THEME ─────────────────────────────────────────────────────────────────────
export type AppTheme = 'dark' | 'light'
/** The colour half of a theme; the mode is AppTheme. */
export type AppAccent = 'indigo' | 'green' | 'teal' | 'blue'

// ── REVISIT ACTIONS ───────────────────────────────────────────────────────────
export type RevisitActionType = 'stock_update' | 'new_order' | 'payment_collection' | 'relationship_visit' | 'no_longer_active'

export interface StockUpdateAction {
  type: 'stock_update'
  productId?: string
  productName?: string
  openingQty: number
  purchasedQty: number
  soldQty: number
  balanceQty: number
  balanceValue: number
  photoUrl?: string
  aiRead: boolean
  editedAt?: number
  editedBy?: string
  editedByName?: string
  correctionNote?: string
  originalValues?: { openingQty: number; purchasedQty: number; soldQty: number; balanceQty: number; balanceValue: number }
  removed?: boolean
  removedAt?: number
  removedBy?: string
  removedByName?: string
}

export interface NewOrderAction {
  type: 'new_order'
  productId: string
  productName: string
  quantity: number
  pricePerUnit: number
  totalAmount: number
  paymentType: 'cash' | 'credit'
  plannedDate: string
  allocationId?: string
}

export interface PaymentCollectionAction {
  type: 'payment_collection'
  amount: number
  notes: string
  status: 'pending_approval' | 'approved'
  approvedBy?: string
  approvedAt?: number
  transactionId?: string
}

export interface RelationshipVisitAction {
  type: 'relationship_visit'
  notes: string
}

export interface NoLongerActiveAction {
  type: 'no_longer_active'
  reason: string
}

export type RevisitAction =
  | StockUpdateAction
  | NewOrderAction
  | PaymentCollectionAction
  | RelationshipVisitAction
  | NoLongerActiveAction

export interface RevisitLog {
  id?: string
  partyId: string
  partyName: string
  partyType: PartyType
  salesPersonId: string
  salesPersonName: string
  date: string
  actions: RevisitAction[]
  notes: string
  createdAt: number
}

// ── VISIT LOG AUDIT ───────────────────────────────────────────────────────────
export type VisitLogAuditAction =
  | 'entry_added' | 'entry_edited' | 'entry_deleted'
  | 'stock_updated' | 'order_placed' | 'order_edited' | 'order_cancelled'
  | 'payment_collected' | 'payment_edited' | 'payment_deleted'
  | 'log_submitted' | 'log_edited_after_submit'

export interface VisitLogAuditEntry {
  action: VisitLogAuditAction
  by: string
  byName: string
  at: number
  partyId?: string
  partyName?: string
  detail?: string
}

// ═══════════════════════════════════════════════════════════════════════════
// SALES OFFICER FIELD APP
// Implements the Sales Officer Mobile App functional specification.
// ═══════════════════════════════════════════════════════════════════════════

// ── DUTY SESSION (spec §2) ───────────────────────────────────────────────────
export type DutyStatus = 'active' | 'closed'

/**
 * Not every officer has a working odometer, and some have no vehicle at all.
 * The reading is recorded when it can be; otherwise the reason is, so the
 * absence is explained rather than looking like a skipped step.
 */
export type OdometerStatus = 'recorded' | 'not_working' | 'no_vehicle'

export const ODOMETER_STATUS_LABEL: Record<OdometerStatus, string> = {
  recorded: 'I can read my meter',
  not_working: 'My meter is not working',
  no_vehicle: 'I am not using a vehicle',
}

/**
 * One working day for one Sales Officer. Opened by the day punch-in and closed
 * by the punch-out. Everything else in the field app hangs off this.
 *
 * There is deliberately no "kind of day" recorded here. One was tried and it
 * was the wrong shape: asking at punch-in makes a rep forecast their day at
 * nine in the morning, and needs a second flow for when the forecast turns out
 * wrong. What a day was is legible afterwards from what is on it — visits,
 * contacts, distance — and is better derived at read time, which stays true
 * when a visit turns up late. A stored label would quietly contradict itself.
 *
 * A day worked from a desk is a punch-in with no vehicle, no visits and some
 * contacts. Every part of that is already recorded.
 */
export interface DutySession {
  id?: string
  uid: string
  name: string
  date: string                    // YYYY-MM-DD, local
  /**
   * 'office' for an Office worker's start/end of day (no vehicle, no visits).
   * Absent on every field day, past and present, so absent means field.
   */
  kind?: 'field' | 'office'

  /**
   * Office days only: what they got done besides their tasks, written when
   * they end the day (required then). Absent on a day the system closed.
   */
  endNote?: string
  /** Office days only: anything in their way. Their manager is told. */
  blockers?: string
  /** When the note was last changed after the day ended. */
  noteEditedAt?: number

  routeId?: string
  routeName?: string

  // Punch-in. Location is recorded when the device can supply it and simply
  // omitted when it cannot — it is evidence, never a gate.
  startAt: number
  startLocation?: GeoPoint
  /** Why there is no `startLocation`. Only ever set when there is none. */
  startLocationIssue?: LocationIssue
  startOdometerKm?: number
  startOdometerPhoto?: string     // Storage path
  /**
   * Whether that photo came from a camera the app controlled.
   *
   * False on the web app, which can only attach a file — there is no iOS
   * build, so reps on iPhone are always in that case, and a gallery picture of
   * yesterday's meter is indistinguishable from today's unless this says so.
   *
   * It is on the session as well as in the photo's Storage metadata because
   * the report reads sessions and should not have to fetch a file to find out
   * whether it can believe one. Same reason the fuel rate is copied onto its
   * expense entry.
   */
  startOdometerPhotoVerified?: boolean
  /**
   * The photo was taken but never reached Storage — the error code, e.g.
   * `storage/quota-exceeded`. Set instead of `startOdometerPhoto`, so a full
   * bucket or a dead connection costs the evidence, not the rep's whole day.
   */
  startOdometerPhotoFailed?: string
  startBatteryPct?: number

  /** Whether a meter reading was possible at all. Defaults to 'recorded'. */
  odometerStatus?: OdometerStatus
  /** Why there is no reading. Required when odometerStatus is not 'recorded'. */
  odometerIssueNote?: string

  // Punch-out
  endAt?: number
  endLocation?: GeoPoint
  /** Why there is no `endLocation`. Only ever set when there is none. */
  endLocationIssue?: LocationIssue
  endOdometerKm?: number
  endOdometerPhoto?: string
  endOdometerPhotoVerified?: boolean
  /** As `startOdometerPhotoFailed`, for the closing photo. */
  endOdometerPhotoFailed?: string
  endBatteryPct?: number
  /** Set when the meter could be read in the morning but not at close of day. */
  endOdometerIssueNote?: string

  /** endOdometerKm − startOdometerKm. What the officer claims. */
  claimedDistanceKm?: number
  /** Distance derived from the location trace. What actually happened. */
  trackedDistanceKm?: number
  /** Positive means the claim exceeds the trace. Flagged above 15% per spec §4.1. */
  distanceDeviationPct?: number

  outletsPlanned?: number
  outletsVisited?: number

  /**
   * Closed by the app rather than by the officer, because the day was left
   * open. There is no closing reading and no distance is claimed — the day is
   * tidied up, not completed. Kept as a distinct flag so a forgotten day never
   * reads in a report as a real day that happened to cover no ground.
   */
  autoClosed?: boolean
  autoClosedAt?: number

  /**
   * The leave record whose approved appeal wrote this day. The start (and the
   * finish, if it has one from the start) is what the person claimed, not a
   * time the app recorded, and every screen says so.
   */
  fromAppeal?: string

  status: DutyStatus
  createdAt: number
}

// ── LOCATION TRACE ───────────────────────────────────────────────────────────
/**
 * One position sample during a duty session. Written in batches from the device
 * buffer, not one document per fix. Subject to a retention policy — these are
 * the highest-volume documents in the system by an order of magnitude.
 */
export interface LocationPing {
  id?: string
  uid: string
  sessionId: string
  date: string
  lat: number
  lng: number
  accuracy: number
  at: number
  isMock?: boolean
}

// ── ROUTE / BEAT (spec §2.3) ─────────────────────────────────────────────────
export interface SalesRoute {
  id?: string
  name: string
  description?: string
  /**
   * The areas this beat covers, matching `Party.place`.
   *
   * A beat is areas before it is a list. Shops are seeded from the places and
   * then trimmed, which keeps the list explicit — nothing changes under the
   * manager's feet — while giving the screen a way to notice that a shop was
   * added in one of those areas later and offer it. A frozen list of ids
   * assumes the world is already in the database, and reps add shops all week.
   *
   * Plural because a real beat crosses boundaries: a rep working the north of
   * town covers three named places on a Tuesday, and nobody calls that three
   * beats.
   */
  places: string[]
  /**
   * Superseded by `places`. Beats written during the first day of this feature
   * have it; read as a single-entry list wherever it is all there is.
   */
  place?: string
  outletIds: string[]
  /**
   * Copied onto each day when the beat is assigned, never read from here
   * afterwards. See WorkPlan.targets for why.
   */
  defaultTargets?: PlanTargets
  /**
   * Left from the original spec: "uids of officers who may select this beat".
   * Superseded by WorkPlan, which says who is doing it and on which day.
   * Nothing reads it; kept so existing documents stay valid.
   */
  assignedTo: string[]
  active: boolean
  createdBy: string
  createdByName: string
  createdAt: number
}

/** A beat's areas, however old the document is. */
export function routePlaces(r: SalesRoute): string[] {
  if (r.places?.length) return r.places
  return r.place ? [r.place] : []
}

// ── VISIT OUTCOME TAXONOMY (spec §5.1) ───────────────────────────────────────
export type VisitOutcomeCategory =
  | 'order_booked'
  | 'no_order_stock_available'
  | 'no_order_commercial'
  | 'no_order_competitor'
  | 'no_order_operational'
  | 'institutional'

export const VISIT_OUTCOME_LABEL: Record<VisitOutcomeCategory, string> = {
  order_booked: 'Order booked',
  no_order_stock_available: 'No order — stock available',
  no_order_commercial: 'No order — commercial reason',
  no_order_competitor: 'No order — competitor action',
  no_order_operational: 'No order — operational',
  institutional: 'Institutional / hospital',
}

/** Second-level reason. Mandatory for every no-order outcome. */
export const VISIT_OUTCOME_REASONS: Record<VisitOutcomeCategory, readonly string[]> = {
  order_booked: [
    'Standard restock',
    'New product introduction',
    'Promotional scheme accepted',
  ],
  no_order_stock_available: [
    'Adequate inventory on hand',
    'Next order expected in the following cycle',
  ],
  no_order_commercial: [
    'Payment dispute',
    'Overdue credit balance',
    'Scheme margin dissatisfaction',
  ],
  no_order_competitor: [
    'Heavy competitor discounting',
    'Competitor gifting or scheme active',
    'Stocked with an alternative brand',
  ],
  no_order_operational: [
    'Key decision maker unavailable',
    'Shop closed during visit',
    'Stock delivery delayed',
    // A collection round is not a failed sales call. Without this a rep who
    // walked in purely to pick up money had to file the visit under a reason
    // that was not true, and every one of those visits read as a shop that
    // would not order.
    //
    // It says "came to collect" rather than "collected" on purpose: whether
    // any money actually arrived is recorded in the visit's money section,
    // truthfully and to the rupee. This field is the reason there was no
    // order, and that reason holds either way.
    'Came to collect payment',
  ],
  institutional: [
    'Product trial requested',
    'Procurement committee review',
    'Tender submitted',
  ],
} as const

/** Categories that count as a no-order visit. */
export const NO_ORDER_CATEGORIES: VisitOutcomeCategory[] = [
  'no_order_stock_available',
  'no_order_commercial',
  'no_order_competitor',
  'no_order_operational',
]

/**
 * How long a remark should be to be worth reading. A hint, not a gate.
 *
 * It used to be a gate: no punch-out until fifteen characters had been typed,
 * at every shop, twenty-odd times a day. A required free-text box asked that
 * often fills with "ok ok ok ok ok" — and a report full of those is worse than
 * one with gaps in it, because a gap is honest about being a gap. The outcome
 * dropdown is still required; it is one tap, and it is the structured field
 * every report actually counts.
 */
export const SUGGESTED_REMARKS_LENGTH = 15

// ── OUTLET VISIT (spec §3) ───────────────────────────────────────────────────
export type OutletPhotoKind =
  | 'shelf'          // groceries
  | 'display_strip'  // cosmetics
  | 'counter'        // pharmacies
  | 'godown'         // distributors
  | 'other'

export interface OutletPhoto {
  kind: OutletPhotoKind
  path: string                    // Storage path
  at: number
  location?: GeoPoint
}

export interface OutletStockLine {
  productId: string
  productName: string
  qtyOnShelf: number
}

export interface CompetitorObservation {
  brand: string
  present: boolean
  pricePerPack?: number
  schemeNote?: string
}

/**
 * `abandoned` is a visit that was punched into and never punched out of, swept
 * up when its duty session was. It is deliberately not `closed`: a closed visit
 * carries the compulsory outcome and remarks, and an abandoned one never
 * collected them, so counting the two together would overstate the day.
 */
export type VisitSessionStatus = 'open' | 'closed' | 'abandoned'

/**
 * One outlet visit inside a duty session. Opened by the outlet punch-in and
 * closed by the punch-out, which the app blocks until the mandatory remarks in
 * spec §5.2 are satisfied.
 */
export interface OutletVisit {
  id?: string
  sessionId: string               // parent DutySession
  uid: string
  name: string
  /**
   * What the visitor was at the time. Managers work outlets as well as
   * supervising them, so coverage counts every visit while per-person numbers
   * stay separable. Absent on visits logged before managers had a field mode.
   */
  role?: UserRole
  date: string

  partyId: string
  partyName: string
  outletType: OutletType

  // Punch-in. Location is captured for the record; it never blocks a visit.
  punchInAt: number
  punchInLocation?: GeoPoint
  /** Why there is no `punchInLocation`. Only ever set when there is none. */
  punchInLocationIssue?: LocationIssue
  /** Metres from the outlet's registered coordinates, when both are known. */
  distanceFromOutletM?: number
  /** Informational only — reported, not enforced. */
  withinGeofence?: boolean

  // Execution
  stock: OutletStockLine[]
  competitors: CompetitorObservation[]
  photos: OutletPhoto[]

  orderPlaced: boolean
  /** The first order placed here. Kept for readers written before there could be more than one. */
  allocationId?: string
  /** Every order placed during this visit — a shop orders more than one thing. */
  allocationIds?: string[]
  indentId?: string

  /**
   * Money taken off the counter during this visit.
   *
   * `paymentTransactionId` points at a `payment_transactions` document still
   * waiting on an admin's confirmation that the cash reached the company. The
   * amount and method are copied here too, so a day's collections can be read
   * off the field report without joining anything — and so the visit's own
   * account of what happened survives the transaction being rejected.
   */
  paymentTransactionId?: string
  paymentCollected?: number
  paymentMethod?: PaymentMethod

  // Category-specific mandatory fields (spec §3.2)
  contactPersonName?: string      // hospital
  sampleLogNote?: string          // hospital
  counterPresence?: boolean       // pharmacy
  customerFeedback?: string       // cosmetics

  /**
   * @deprecated A rep ticking "I checked their credit limit".
   *
   * Nothing ever read it. It was a proxy for "the rep should know the credit
   * position", written when the app could not show them one — so it recorded
   * that somebody said they looked, and never what they saw. The visit now
   * shows the real figures and captures them below, which is the thing the
   * tick was standing in for. Kept only so old visits still parse.
   */

  /**
   * The credit position as it actually stood when this visit closed.
   *
   * Numbers, not an assertion, and taken with no taps at all. They survive the
   * limit being changed afterwards, which is exactly when somebody wants to
   * know what it was on the day.
   */
  creditOutstandingAtVisit?: number

  // Visit outcome (spec §5). The category is required at punch-out; the
  // free text is not — see SUGGESTED_REMARKS_LENGTH for why it stopped being.
  remarksCategory?: VisitOutcomeCategory
  remarksReason?: string
  remarksText?: string

  // Punch-out
  punchOutAt?: number
  punchOutLocation?: GeoPoint
  /** Why there is no `punchOutLocation`. Only ever set when there is none. */
  punchOutLocationIssue?: LocationIssue
  durationMinutes?: number

  /** Set when the visit was swept up with an abandoned duty session. */
  abandonedAt?: number

  status: VisitSessionStatus
  createdAt: number
}

// ── REMOTE CONTACT ───────────────────────────────────────────────────────────
/**
 * A shop reached without going to it.
 *
 * Deliberately not an OutletVisit. A visit is a place you stood, evidenced by
 * a position, a geofence distance and a punch in and out; a contact is a
 * conversation, evidenced by nothing but the rep's word. Merging them would
 * destroy the one number that says whether anybody is actually going to shops,
 * because the cheap thing to fake would be counted alongside the expensive
 * thing that cannot be.
 *
 * So they are counted apart, always, and a contact is never coverage. What it
 * is good for is the half of the work that vanished entirely before: "called,
 * they will reorder after Onam" is real pipeline, and it was being lost.
 *
 * `contactPerson` is the closest thing to evidence this record can carry, and
 * the thing that settles an argument later — somebody at the shop is named as
 * having said it.
 */
export interface RemoteContact {
  id?: string
  uid: string
  name: string
  role: UserRole
  /** The duty session it belongs to, so a day's work reads as one thing. */
  sessionId: string
  date: string                    // YYYY-MM-DD, local

  /**
   * The shop, when it is one in Network. Absent on a call to a lead: a number
   * that is not a shop yet. Exactly one of partyId and leadId is set.
   */
  partyId?: string
  /** A lead is a number not in Network yet (leads/{leadId}). */
  leadId?: string
  /** Who was called: the shop's name, or the lead's. Kept here for every list that shows it. */
  partyName: string
  channel: Exclude<OrderChannel, 'field_visit'>
  /** Who at the shop was actually spoken to. */
  contactPerson?: string

  /**
   * What happened on the call: whether they were reached, and if so, what
   * came of it. Absent only on calls logged before it existed; read it
   * through callResultOf, which works those out from outcomeCategory.
   */
  result?: CallResult
  /** The day to call back on. Set exactly when result is 'interested'. */
  followUpDate?: string
  /**
   * The visit vocabulary, kept for a shop that was reached and ordered or
   * gave a no-order reason, so reports that read visits and calls together
   * keep working. Absent on a lead's call, an unanswered call and a follow-up.
   */
  outcomeCategory?: VisitOutcomeCategory
  /** The no-order reason on a shop, or why a lead is not interested. */
  outcomeReason?: string
  remarks?: string

  /** Any orders raised out of this conversation. */
  allocationIds?: string[]

  at: number
  createdAt: number
}

// ── CALL RESULTS AND LEADS ───────────────────────────────────────────────────
/**
 * What a call came to, in two steps: were they reached, and if so, what then.
 *
 * Most calls to a new number go nowhere, and before this they could not be
 * written down at all: the log only took shops already in Network, and only
 * the outcomes a visit has. Counting the ones that went nowhere is what lets
 * calls made, follow-ups owed and orders be read as one funnel.
 */
export type CallResult =
  | 'no_answer' | 'busy' | 'wrong_number'                         // not reached
  | 'ordered' | 'interested' | 'not_interested' | 'not_a_fit'     // reached

export const NOT_REACHED_RESULTS: CallResult[] = ['no_answer', 'busy', 'wrong_number']

export const isReached = (r: CallResult) => !NOT_REACHED_RESULTS.includes(r)

export const NOT_REACHED_LABEL: Record<'no_answer' | 'busy' | 'wrong_number', string> = {
  no_answer: 'No answer',
  busy: 'Busy, call back',
  wrong_number: 'Wrong number',
}

/**
 * Labels differ for a shop and a lead. A shop that does not order today is
 * not "not interested", it is a shop with stock on the shelf; and "not a fit"
 * only means something for a number nobody has sold to yet.
 */
export function callResultLabel(r: CallResult, lead: boolean): string {
  switch (r) {
    case 'no_answer': case 'busy': case 'wrong_number': return NOT_REACHED_LABEL[r]
    case 'ordered': return 'Ordered'
    case 'interested': return lead ? 'Interested, follow up' : 'Will order later, follow up'
    case 'not_interested': return lead ? 'Not interested' : 'No order'
    case 'not_a_fit': return 'Not a fit'
  }
}

/** Why a lead said no. Required with that result. */
export const LEAD_NOT_INTERESTED_REASONS: readonly string[] = [
  'Price too high',
  'Happy with another brand',
  'No demand from their customers',
  'Buys from a distributor already',
  'Did not want to talk',
  'Other',
]

/** The result of any call, including those logged before results existed. */
export function callResultOf(c: Pick<RemoteContact, 'result' | 'outcomeCategory'>): CallResult {
  if (c.result) return c.result
  return c.outcomeCategory === 'order_booked' ? 'ordered' : 'not_interested'
}

/** One line for a call wherever it is listed: the result, its reason or date. */
export function callOutcomeText(c: RemoteContact): string {
  const r = callResultOf(c)
  // A call from before results, with a visit outcome that is not an order or
  // a no-order (institutional): its own label says more than "No order".
  if (!c.result && c.outcomeCategory && c.outcomeCategory !== 'order_booked'
      && !NO_ORDER_CATEGORIES.includes(c.outcomeCategory)) {
    return VISIT_OUTCOME_LABEL[c.outcomeCategory] + (c.outcomeReason ? ` — ${c.outcomeReason}` : '')
  }
  let text = callResultLabel(r, !!c.leadId)
  if (r === 'not_interested' && c.outcomeCategory && !c.leadId)
    text = VISIT_OUTCOME_LABEL[c.outcomeCategory]
  if (c.outcomeReason) text += ` — ${c.outcomeReason}`
  if (r === 'interested' && c.followUpDate) text += ` — on ${c.followUpDate}`
  return text
}

/**
 * open: still being worked. closed: said no, not a fit, or a wrong number;
 * calling again opens it again. converted: became a shop in Network.
 */
export type LeadStatus = 'open' | 'closed' | 'converted'

/**
 * A number called that is not a shop in Network yet.
 *
 * Kept apart from Network so a manager making forty calls a day does not
 * fill it with names that never order. On its first order it is added to
 * Network as a prospect, like any shop added in the field, and stays here
 * as converted with partyId pointing at it.
 *
 * The document id is the phone number, so one number is one lead whoever
 * calls it. It stays with whoever called it first; anyone else who calls it
 * adds their call to the same lead.
 */
export interface Lead {
  id?: string
  name: string
  /** Ten digits; also the document id. */
  phone: string
  area?: string
  ownerUid: string
  ownerName: string
  /** [owner, owner's manager]: who lists it. The rules check this on create. */
  viewerUids: string[]
  status: LeadStatus
  /** The call-back day the last "interested" call set. */
  followUpDate?: string
  lastResult?: CallResult
  lastContactAt?: number
  lastContactByName?: string
  /** Set when it became a shop. */
  partyId?: string
  partyName?: string
  createdAt: number
  updatedAt: number
}

/**
 * A phone number as ten digits, or null when it is not one. Drops spaces,
 * dashes, a leading +91 or 91, and a leading 0.
 */
export function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '')
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2)
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
  return /^\d{10}$/.test(d) ? d : null
}

/** How a lead stands after a call with this result. */
export function leadStatusAfter(r: CallResult, current: LeadStatus): LeadStatus {
  if (current === 'converted') return 'converted'
  if (r === 'not_interested' || r === 'not_a_fit' || r === 'wrong_number') return 'closed'
  return 'open'
}

/**
 * Spec §5.2, expressed once so the form, the punch-out button and any future
 * server-side check all agree. Returns null when the visit may be closed.
 */
export function validateVisitForPunchOut(v: Partial<OutletVisit>): string | null {
  if (!v.remarksCategory) return 'Select a visit outcome category.'
  if (NO_ORDER_CATEGORIES.includes(v.remarksCategory) && !v.remarksReason)
    return 'Select the specific no-order reason.'
  // Free-text remarks are not required. See SUGGESTED_REMARKS_LENGTH.
  return null
}

// ── STOCK LEDGER ─────────────────────────────────────────────────────────────
/**
 * Why a party's stock changed.
 *
 * `parties.stock` is a live counter with no memory, which makes "what did they
 * hold on the 1st" unanswerable. Every movement writes a line here instead, so
 * opening and closing balances for any period are read off the ledger rather
 * than inferred backwards from today — inference breaks the moment anyone
 * records a manual correction.
 */
export type StockMoveReason =
  |'dispatch_in'    // company → this party
  |'dispatch_out'   // this distributor → one of their retailers
  | 'indent_in'      // retailer received against an indent
  | 'indent_out'     // distributor sent against an indent
  | 'sale'           // sold off the shelf, seen on a revisit
  | 'adjustment'     // manual correction of the counted balance

export const STOCK_MOVE_LABEL: Record<StockMoveReason, string> = {
  dispatch_in: 'Received from Ocealgo',
  dispatch_out: 'Sent to a retailer',
  indent_in: 'Received against an indent',
  indent_out: 'Sent against an indent',
  sale: 'Sold',
  adjustment: 'Stock correction',
}

/** Movements that count as primary sales — company into the trade. */
export const PRIMARY_REASONS: StockMoveReason[] = ['dispatch_in']
/** Movements that count as secondary — out of a distributor, onward. */
export const SECONDARY_REASONS: StockMoveReason[] = ['dispatch_out', 'indent_out', 'sale']

export interface StockLedgerEntry {
  id?: string
  partyId: string
  partyName: string
  productId: string
  productName: string
  date: string            // YYYY-MM-DD, for period queries
  at: number
  /** Signed: positive into the party, negative out of it. The source of truth. */
  delta: number
  /** Best effort, written where the balance was already known. Audit aid only. */
  balanceAfter?: number
  reason: StockMoveReason
  refType?: 'allocation' | 'indent' | 'revisit'
  refId?: string
  byUid: string
  byName: string
  createdAt: number
}

// ── WORK PLANNING ─────────────────────────────────────────────────────────────

/**
 * What a day is aiming at.
 *
 * Deliberately two numbers. Every extra target is another thing a rep is
 * measured on and another column in a grid nobody then reads, and these are
 * the two the business actually steers by.
 *
 * A packet figure briefly lived here too, on the beat, and it was wrong: a rep
 * sent to a shop off their round still owes the day's packets, so a target
 * fixed to the beat is a target that stops applying the moment the day stops
 * going to plan. The day's packets live on the rep's month instead, in
 * `SalesTarget.days`, and need no beat to exist.
 */
export interface PlanTargets {
  /** Shops visited — all of them, beat or not. */
  visits?: number
  /** Rupee value of orders raised. Raised, not dispatched or paid. */
  orderValue?: number
}

/**
 * A day's assignment for one person.
 *
 * The document id is `${uid}_${date}`, which makes assigning idempotent and
 * makes two plans for the same rep-day structurally impossible rather than
 * merely unlikely.
 *
 * `targets` is copied from the beat when the day is assigned and then left
 * alone. If it were read from the beat at display time, editing a beat in
 * November would quietly rewrite what September was measured against — the
 * same reason a visit stores what the shop owed on the day rather than looking
 * it up later.
 */
export interface WorkPlan {
  id?: string
  uid: string
  /** Denormalised so the board can render without joining users. */
  name: string
  date: string                    // YYYY-MM-DD, local
  routeId?: string
  routeName?: string
  targets?: PlanTargets
  /** Anything the beat cannot say — "start at the far end", "chase Anand". */
  note?: string
  assignedBy: string
  assignedByName: string
  createdAt: number
  updatedAt?: number
}

/** Deterministic id: one plan per person per day, enforced by the key itself. */
export function workPlanId(uid: string, date: string): string {
  return `${uid}_${date}`
}

/**
 * How many packets a rep is expected to sell in a month.
 *
 * Its own collection rather than a third field on PlanTargets, and the reason
 * is the horizon. A day's plan is advisory and often absent — a rep works days
 * nobody assigned, and summing daily targets over a month would quietly
 * measure them against whatever happened to be filled in. A month is a figure
 * somebody decides once, and it is the horizon a packet number is actually set
 * on.
 *
 * Packets, not rupees. PlanTargets already carries `orderValue` for the money
 * question; this is the volume one, and the two answer differently when the
 * cheap line sells.
 *
 * WHAT COUNTS TOWARD IT
 * Packets on orders the rep placed, in the month they placed them. A
 * cancelled order counts for nothing.
 *
 * Measured on the order rather than on the payment because this is the rep's
 * number and placing the order is the part they control — whether it ships
 * depends on the warehouse and whether it is paid depends on the shop. It also
 * means the figure moves while they are standing in the shop, which is the
 * only point at which a target changes what somebody does.
 *
 * Derived from the orders every time, never accumulated into a stored total.
 * That is what makes a cancellation correct for free: the packets stop being
 * counted the moment the order is cancelled, with no running figure to adjust
 * and nothing to drift out of step. A stored counter would need every path
 * that cancels, edits or re-raises an order to remember to adjust it, and the
 * first one that forgot would be wrong quietly and for ever.
 */
export interface SalesTarget {
  id?: string
  uid: string
  /** Denormalised so a report can render without joining users. */
  name: string
  month: string                   // YYYY-MM
  /**
   * How many packets of each product. The figures a manager actually types.
   *
   * Per product because a target that is not is a target you cannot read a
   * product filter against: ask "who is shifting the 30s" and an all-product
   * figure is a number divided by an unrelated number.
   *
   * Optional, and that is what keeps every target set before this working.
   * A document without it behaves exactly as it did — `units` is the whole
   * answer and the product question simply has none.
   */
  byProduct?: Record<string, number>
  /**
   * Packets to sell across every product. Zero means no target this month.
   *
   * Derived from `byProduct` and written alongside it rather than typed, so
   * there is one place to set a target and nothing to disagree with. Stored
   * rather than computed at read time because every screen that does not care
   * about products reads only this, and a sum on every row is a sum nobody
   * asked for.
   */
  units: number
  /**
   * Each product's own day-by-day figures: product → date → packets.
   *
   * Per product rather than one split shared between them, because the two
   * products do not move together — a festival week is a wipes week, and
   * telling somebody their Tuesday is thirty-eight packets of something
   * unspecified is not a target they can act on.
   *
   * Driven entirely by the products collection, which is what makes a product
   * added next month work without anybody touching this: a new product has no
   * entry here, the planner draws it an empty column, and dividing fills it.
   * Nothing anywhere names a product.
   *
   * Sparse on purpose at both levels. A date absent for a product has no
   * target for that product rather than a target of zero, so a manager who
   * filled in three days has set three days and not silently excused the rest.
   */
  daysByProduct?: Record<string, Record<string, number>>
  /**
   * What the whole day is expected to contribute, keyed YYYY-MM-DD.
   *
   * Derived — the sum across products — and written beside them so every
   * screen that does not care which product reads one field. It was once the
   * figure a manager typed, which is why a document that predates
   * `daysByProduct` still has it and still works: this is the fallback when
   * there is no per-product breakdown to add up.
   */
  days?: Record<string, number>
  /** Anything the number cannot say — "Onam push", "covering Priya's beat". */
  note?: string
  setBy: string
  setByName: string
  setAt: number
  updatedAt?: number
}

// ── CALL TARGETS ─────────────────────────────────────────────────────────────
/**
 * How many calls a person is expected to make in a month, and how many of
 * them should end in an order.
 *
 * Two numbers on purpose: one for effort (every call counts, unanswered ones
 * included) and one for result. A manager sets them for their own reps, an
 * admin for managers (or anyone); nobody sets their own. Kept apart from the
 * packet target: a different thing measured, set by a different rule.
 *
 * Set in Planner → Targets, read in the Calls report and Monitor managers.
 * A rep's home does not show it.
 */
export interface CallTarget {
  id?: string
  uid: string
  name: string
  /** YYYY-MM: the month this target applies in. */
  month: string
  /**
   * What the two numbers are per: each working day, each week (Monday to
   * Sunday), or the whole month. Absent on targets set before periods
   * existed, which were all monthly; read it through callTargetPeriod.
   */
  period?: CallPeriod
  /** Calls and messages to make per period, answered or not. Zero means none set. */
  calls: number
  /** Calls per period that should end in an order. Zero means none set. */
  orders: number
  setByUid: string
  setByName: string
  updatedAt: number
}

export const callTargetId = (uid: string, month: string) => `${uid}_${month}`

export type CallPeriod = 'day' | 'week' | 'month'

export const CALL_PERIOD_LABEL: Record<CallPeriod, string> = { day: 'Daily', week: 'Weekly', month: 'Monthly' }

/** "a day", "a week", "a month": for "10 calls a day". */
export const CALL_PERIOD_PER: Record<CallPeriod, string> = { day: 'a day', week: 'a week', month: 'a month' }

export const callTargetPeriod = (t: Pick<CallTarget, 'period'>): CallPeriod => t.period ?? 'month'

/** One target per person per month, enforced by the key rather than by hope. */
export function salesTargetId(uid: string, month: string): string {
  return `${uid}_${month}`
}

/**
 * Products picked in a report filter: one id, several, or none for all of them.
 *
 * Filters became multi-select so "the baby wipes and the hand & facial" can be
 * read together. One id still works, so nothing that asks about a single
 * product had to change.
 */
export type ProductPick = string | readonly string[] | undefined

/** The ids picked, or null for every product. */
export function pickedProducts(pick: ProductPick): Set<string> | null {
  if (!pick) return null
  const ids = typeof pick === 'string' ? [pick] : pick
  return ids.length ? new Set(ids) : null
}

/**
 * The picked products' names for a sentence: "A", "A and B", "A, B and C".
 * `joiner` is "or" where any one of them is enough — "an order of A or B".
 */
export function prodsLabel(
  ids: readonly string[], products: { id?: string; name: string }[], joiner: 'and' | 'or' = 'and',
): string {
  const names = ids.map(id => products.find(p => p.id === id)?.name ?? 'one product')
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} ${joiner} ${names[names.length - 1]}`
}

/** Whether an order's product is among those picked. Nothing picked lets everything through. */
export function productMatcher(pick: ProductPick): (productId?: string) => boolean {
  const set = pickedProducts(pick)
  return set ? (id?: string) => !!id && set.has(id) : () => true
}

/**
 * Packets a rep has ordered in a month, by the definition the target uses.
 *
 * Here rather than in a screen because three of them ask — the planner where
 * the target is set, the report, and the rep's own home — and a target
 * measured one way in one place and another way in the next is worse than no
 * target.
 *
 * Bucketed by when the order was placed, not by `month`, which carries the
 * planned send date. An order taken on the thirtieth for dispatch on the
 * second belongs to the month the rep was in the shop; crediting it to the
 * next one would move their work into a month they had not started.
 */
export function packetsOrdered(
  allocations: {
    status: string; packets?: number; createdAt?: number
    createdBy?: string; productId?: string
  }[],
  uid: string,
  month: string,
  /** One product, several, or every product when absent. */
  productId?: ProductPick,
): number {
  const wanted = productMatcher(productId)
  return allocations.reduce((n, a) => {
    if (a.createdBy !== uid || a.status === 'cancelled' || !a.createdAt) return n
    if (!wanted(a.productId)) return n
    return monthOfMs(a.createdAt) === month ? n + (a.packets || 0) : n
  }, 0)
}

/**
 * What this day is expected to contribute, or null when nothing was set.
 *
 * Null rather than zero, because the two mean different things on screen: no
 * figure shows no line, and a figure of zero is somebody saying today does not
 * count.
 */
export function dailyTargetFor(
  target: {
    days?: Record<string, number>
    daysByProduct?: Record<string, Record<string, number>>
  } | null | undefined,
  date: string,
): number | null {
  // The per-product figures are what a manager sets, so they decide. `days` is
  // the stored sum and the answer for anything written before products had
  // their own splits.
  const byProd = target?.daysByProduct
  if (byProd) {
    let total = 0
    let found = false
    for (const perDay of Object.values(byProd)) {
      const v = perDay?.[date]
      if (typeof v === 'number') { total += v; found = true }
    }
    if (found) return total
  }
  const v = target?.days?.[date]
  return typeof v === 'number' ? v : null
}

/**
 * Spread a month's packets across the days that can be worked.
 *
 * Whole packets only, and the remainder goes to the earliest days rather than
 * being dropped — twenty-six days of 38 against a target of 1000 leaves 12
 * packets that have to live somewhere, and quietly losing them would make the
 * daily figures add up to less than the month they came from.
 *
 * Front-loaded rather than spread at random so the arithmetic is checkable by
 * looking: the first twelve days carry 39, the rest 38.
 */
export function divideAcrossDays(units: number, dates: string[]): Record<string, number> {
  const out: Record<string, number> = {}
  if (dates.length === 0 || units <= 0) return out
  const base = Math.floor(units / dates.length)
  let extra = units - base * dates.length
  for (const d of [...dates].sort()) {
    out[d] = base + (extra > 0 ? 1 : 0)
    if (extra > 0) extra--
  }
  return out
}

/**
 * What each product owes on one day.
 *
 * Derived, never stored. A manager sets a month per product and one day split
 * for the whole month; this is where the two meet. Storing it would mean a
 * product-by-day grid — two products over twenty-seven days is fifty-four
 * numbers per person — and every one of them another thing to keep in step
 * with the two it came from.
 *
 * The remainder is given to the largest fraction rather than dropped or spread
 * from the front. 600 and 400 of a 38-packet day come to 22.8 and 15.2; floor
 * them and the day is 37, which is a day that does not add up to itself on
 * screen. Largest-fraction-first is also the choice that puts the spare packet
 * where it was most nearly earned, which front-loading by product id would
 * not — products have no order, unlike days.
 *
 * Null when the day has no target or the month has no product breakdown.
 */
export function productDailyTargets(
  target: {
    units?: number
    byProduct?: Record<string, number>
    days?: Record<string, number>
    daysByProduct?: Record<string, Record<string, number>>
  } | null | undefined,
  date: string,
): Record<string, number> | null {
  // Set per product: that is the answer, and no arithmetic is needed.
  const byProd = target?.daysByProduct
  if (byProd) {
    const out: Record<string, number> = {}
    let found = false
    for (const [id, perDay] of Object.entries(byProd)) {
      const v = perDay?.[date]
      if (typeof v === 'number') { out[id] = v; found = true }
    }
    if (found) return out
  }

  // Otherwise a document from before products had their own splits: one day
  // figure, shared out by each product's share of the month.
  const dayTotal = dailyTargetFor(target, date)
  const by = target?.byProduct
  if (dayTotal === null || !by) return null
  const total = Object.values(by).reduce((n, v) => n + (v || 0), 0)
  if (total <= 0) return null

  const parts = Object.entries(by).map(([id, n]) => {
    const exact = ((n || 0) * dayTotal) / total
    const floor = Math.floor(exact)
    return { id, floor, frac: exact - floor }
  })
  let spare = dayTotal - parts.reduce((n, p) => n + p.floor, 0)
  parts.sort((a, b) => b.frac - a.frac)

  const out: Record<string, number> = {}
  for (const part of parts) {
    out[part.id] = part.floor + (spare > 0 ? 1 : 0)
    if (spare > 0) spare--
  }
  return out
}

/** A product's figure for the month, or null when none was set for it. */
export function productMonthTarget(
  target: { byProduct?: Record<string, number> } | null | undefined,
  productId: string,
): number | null {
  const v = target?.byProduct?.[productId]
  return typeof v === 'number' ? v : null
}

/**
 * Every product's month, divided across the days that can be worked.
 *
 * Each product independently, so each one's remainder lands inside its own
 * figures and every product still adds up to the month it came from. Dividing
 * the total once and sharing it out afterwards would push the rounding error
 * across products, where it is nobody's.
 *
 * Takes whatever products it is given, which is the whole point: a product
 * added next month arrives here as another key and needs no code to follow it.
 */
export function divideByProductAcrossDays(
  byProduct: Record<string, number>,
  dates: string[],
): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {}
  for (const [id, units] of Object.entries(byProduct)) {
    const split = divideAcrossDays(Number(units) || 0, dates)
    if (Object.keys(split).length) out[id] = split
  }
  return out
}

/** The day totals a per-product set of splits comes to, date by date. */
export function dayTotalsFromProducts(
  daysByProduct: Record<string, Record<string, number>>,
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const perDay of Object.values(daysByProduct)) {
    for (const [date, n] of Object.entries(perDay)) {
      out[date] = (out[date] ?? 0) + (Number(n) || 0)
    }
  }
  return out
}

/** The total a per-product breakdown comes to. The stored `units` mirrors this. */
export function sumByProduct(byProduct: Record<string, number>): number {
  return Object.values(byProduct).reduce((n, v) => n + (Number(v) || 0), 0)
}

/** The same count for one day, against a per-day target. */
export function packetsOrderedOn(
  allocations: {
    status: string; packets?: number; createdAt?: number
    createdBy?: string; productId?: string
  }[],
  uid: string,
  date: string,
  /** One product, several, or every product when absent. */
  productId?: ProductPick,
): number {
  const wanted = productMatcher(productId)
  return allocations.reduce((n, a) => {
    if (a.createdBy !== uid || a.status === 'cancelled' || !a.createdAt) return n
    if (!wanted(a.productId)) return n
    return dateOfMs(a.createdAt) === date ? n + (a.packets || 0) : n
  }, 0)
}

/** YYYY-MM-DD for a timestamp, in local time. */
export function dateOfMs(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** YYYY-MM for a timestamp, in local time — the same month a person would say. */
export function monthOfMs(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/**
 * How a planned day actually went.
 *
 * Derived at read time from the beat and the visits, never stored — so it
 * corrects itself when a visit is logged late or a beat is edited, and there
 * is no second copy to disagree with the first.
 *
 * `extra` is not a deviation and is never coloured as one. A rep who visited
 * three shops that were not on the list has done more work, not less, and if
 * some of them were new they were prospecting, which is the most valuable
 * thing they can do all day. Only `missed` is worth a manager's attention, and
 * even that is a question rather than a verdict.
 */
export interface PlanOutcome {
  plannedIds: string[]
  coveredIds: string[]
  missedIds: string[]
  extraIds: string[]
  /** How many of the extras were shops created that same day. */
  newShops: number
  visits: number
  orderValue: number
}

// ── WHAT A MANAGER DID ────────────────────────────────────────────────────────

/**
 * The parts of a manager's day the app cannot work out for itself.
 *
 * Most of it already knows: who assigned the week, who approved the leave, who
 * confirmed the money, who dispatched the stock — every one of those stamps the
 * person who did it. Asking a manager to type "I approved Ravi's leave" as well
 * is how a log becomes fiction, because people stop filling in what the app
 * plainly already has.
 *
 * These three it genuinely cannot see. A meeting leaves no trace anywhere. A
 * day out with a rep records the visits but not who was being coached. And a
 * day at the desk produces nothing at all — which is also why a manager working
 * the office all week gets marked absent every morning.
 */
export type ManagerActivityKind = 'meeting' | 'joint_field' | 'office'

export const MANAGER_ACTIVITY_LABEL: Record<ManagerActivityKind, string> = {
  meeting: 'Meeting',
  joint_field: 'Out with a rep',
  office: 'Office day',
}

export interface ManagerActivity {
  id?: string
  /** The manager. */
  uid: string
  name: string
  date: string                    // YYYY-MM-DD, local
  kind: ManagerActivityKind
  /** "Team review", "Out with Sanjay", "Depot — month end". */
  title: string
  /** Reps involved: everyone at the meeting, or the one being accompanied. */
  withUids?: string[]
  withNames?: string[]
  /** A distributor meeting has a party rather than a rep. */
  partyId?: string
  partyName?: string
  /** Optional — some things are worth timing and some are not. */
  minutes?: number
  notes?: string
  createdAt: number
  updatedAt?: number
}

/**
 * How far back a manager may log or correct their own day. A week covers the
 * day that got away and a Monday catching up on Saturday; anything older is
 * an admin's to put right.
 */
export const MANAGER_BACKDATE_DAYS = 7

/** The parts of an entry a reader would care to see change. */
export type ManagerActivitySnapshot =
  Pick<ManagerActivity, 'kind' | 'title' | 'withNames' | 'partyName' | 'minutes' | 'notes'>

/**
 * One change to a manager's log, kept apart from the entry so a delete still
 * leaves a line behind. Append-only: nobody can edit or remove one, and only an
 * admin reads them.
 *
 * `date` is the day the entry is about, so the admin's date window finds the
 * change alongside the entry; `at` is when it was actually made. The gap
 * between the two is what "logged late" means.
 */
export interface ManagerActivityAudit {
  id?: string
  activityId: string
  /** The manager whose log it is. */
  uid: string
  name: string
  date: string
  action: 'added' | 'edited' | 'deleted'
  by: string
  byName: string
  at: number
  before?: ManagerActivitySnapshot
  after?: ManagerActivitySnapshot
}

// ── TASKS ─────────────────────────────────────────────────────────────────────
/**
 * Office work, one task per day it is meant to be done on.
 *
 * Office staff, managers and admins have tasks; Field staff never do (the
 * field app already tracks their day), and the rules refuse one for them.
 * A task comes from a monthly plan (planId) or is added by hand.
 */
/**
 * `done` is the worker saying it is finished; `closed` is their manager (or an
 * admin) accepting it. Both count as finished everywhere (see isFinished), so
 * nothing waits on a manager being around to close.
 */
export type TaskStatus = 'todo' | 'in_progress' | 'in_review' | 'blocked' | 'done' | 'closed'
export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent'

/** Who to call back, and whose call it came from. */
export interface TaskCallBack {
  leadId?: string
  partyId?: string
  name: string
  phone?: string
  area?: string
  fromUid: string
  fromName: string
  /** The call that set it (remote_contacts), or the last one that moved it. */
  contactId: string
}

export interface Task {
  id?: string
  title: string
  notes?: string
  /** The day it shows up on, YYYY-MM-DD. */
  date: string
  /**
   * When it has to be finished by, YYYY-MM-DD, if whoever set it said so.
   * Optional; without it the day it shows up on is the deadline. Late and
   * overdue are judged against this (see dueOf).
   */
  targetDate?: string
  status: TaskStatus
  priority: TaskPriority
  assigneeUid: string; assigneeName: string
  reporterUid: string; reporterName: string
  /**
   * Who may read it: [assignee, reporter, assignee's manager if any]. Copied
   * onto the task so a list query can be proved by the rules, and so a
   * manager only ever sees their own team's work.
   */
  viewerUids: string[]
  /**
   * Work written down after it was done ("Log what I did"): created as done,
   * by and for the same person. Counted with the rest, but separable from
   * planned and assigned work.
   */
  logged?: boolean
  /** Time it took, in minutes. Only on logged work, and optional there. */
  minutes?: number
  /** Set when the task was created by approving a monthly plan. */
  planId?: string
  /** Which line of that plan it counts toward. */
  planLineKey?: string
  commentCount: number
  createdAt: number
  updatedAt?: number
  /** When it was last marked Done. Kept when it is closed. */
  completedAt?: number | null
  /**
   * The day it was really done, YYYY-MM-DD, when whoever marked it Done gave
   * an earlier day than the one they marked it on. Absent otherwise. Read
   * through doneDay (src/data/doneDate.ts), never on its own.
   */
  doneOn?: string
  /** Closing: when, and by whom (their manager, or an admin). */
  closedAt?: number | null
  closedByUid?: string | null
  closedByName?: string | null
  /** How many times a closer sent it back, and what they said last time. */
  reopenCount?: number
  lastReopenNote?: string
  /** Steps to tick off, in order. Up to 20. */
  checklist?: TaskCheckItem[]
  /** How long whoever set it expects it to take, in minutes. */
  estimateMins?: number
  /** Time the person it is for has put in so far, in minutes. */
  spentMins?: number
  /** Made by a repeating task (task_series/{seriesId}), one per day it repeats on. */
  seriesId?: string
  /**
   * A manager's meeting or day out with a rep, kept as a task so it can be
   * planned, prepared for and followed up. Absent on ordinary tasks. Always
   * the manager's own (assignee and reporter), and seen only by them and by
   * admins: viewerUids is just the manager.
   */
  kind?: TaskKind
  /**
   * A call-back, made by the server from a call that ended "interested"
   * (functions/callBacks.js). A rep's goes to their manager; anyone else's to
   * themselves. The next call to the same lead or shop moves or closes it.
   */
  callBack?: TaskCallBack
  /** `lead_<id>` or `party_<id>`: how the next call finds the open call-back. */
  callBackKey?: string
  /** Who was there, or the one rep being accompanied. Named, not shown it. */
  withUids?: string[]
  withNames?: string[]
  /** A meeting at a distributor or retailer. */
  partyId?: string
  partyName?: string
  /**
   * A follow-up made from a meeting: that meeting's task id. Only the id, so
   * whoever the follow-up is for learns nothing about the meeting; the
   * manager and admins, who can read it, see which one it was.
   */
  followUpOf?: string
  /** People brought in by a mention in a comment; also in viewerUids. Never on a meeting. */
  addedUids?: string[]
  /**
   * A manager asking an admin (or super admin) for something: a request, not
   * an order. Pending until that admin accepts it, when it becomes their task;
   * or they decline it (with a reason), or the manager withdraws it. Only an
   * accepted one shows on boards. Absent on every other task.
   */
  request?: TaskRequestState
  /** Why it was declined. */
  requestNote?: string
  /** When it was answered or withdrawn. */
  requestAt?: number
  /** The day the manager hopes for. A wish, not a deadline: never overdue. */
  neededBy?: string
  /** Up to three of the labels a super admin keeps (config/settings.taskLabels), by id. */
  labels?: string[]
  /** A sub-task: its parent's id. One level only (a sub-task has none of its own). */
  parentId?: string
  /** On a parent, kept by the server (functions/taskLinks.js): its sub-tasks, and how many are finished. */
  subTotal?: number
  subDone?: number
  /** Links to other tasks, by id. Both ends hold the link (the server writes the far one). */
  relations?: TaskRelation[]
  /** Kept by the server: how many unfinished tasks this one is blocked by. */
  openBlockers?: number
}

export type TaskRelationType = 'related' | 'blocked_by' | 'blocks'
export interface TaskRelation { id: string; type: TaskRelationType }

/** A label for telling tasks apart: kept by a super admin on Settings → Task labels. */
export interface TaskLabel {
  id: string
  name: string
  /** One of LABEL_COLORS' keys (data/taskLabels.ts). */
  color: string
}

export type TaskRequestState = 'pending' | 'accepted' | 'declined' | 'withdrawn'

export type TaskKind = 'meeting' | 'joint_field'

export const TASK_KIND_LABEL: Record<TaskKind, string> = {
  meeting: 'Meeting',
  joint_field: 'Out with a rep',
}

/** The most people one meeting can name. Mirrored in firestore.rules. */
export const MAX_MEETING_PEOPLE = 30

/** One line of a task's checklist. */
export interface TaskCheckItem {
  id: string
  text: string
  done: boolean
  /** Who ticked it and when, while it is ticked. */
  doneByName?: string
  doneAt?: number
}

/**
 * When a repeating task comes round: every working day (Monday to Saturday),
 * on chosen weekdays (0 = Sunday … 6 = Saturday), or on one date each month
 * (the month's last day when it is shorter).
 */
export type TaskRepeat =
  | { every: 'workday' }
  | { every: 'week'; weekdays: number[] }
  | { every: 'month'; monthDay: number }

/**
 * A repeating task: the pattern a task is made from on each day it comes
 * round. A scheduled function makes the day's task just after midnight; the
 * first one is made when the series is, if it falls on the start day.
 */
export interface TaskSeries {
  id?: string
  title: string
  /** The labels each task it makes carries. */
  labels?: string[]
  notes?: string
  priority: TaskPriority
  /** The checklist each task starts with: just the lines. */
  checklist?: string[]
  estimateMins?: number
  repeat: TaskRepeat
  startDate: string
  endDate?: string
  /** Days from the day a task comes round to its target date, if any. */
  targetOffset?: number
  assigneeUid: string; assigneeName: string
  reporterUid: string; reporterName: string
  viewerUids: string[]
  active: boolean
  createdAt: number
  updatedAt?: number
  stoppedByName?: string
}

/** A task saved to start new ones from. Only its owner sees it. */
export interface TaskTemplate {
  id?: string
  ownerUid: string
  name: string
  title: string
  notes?: string
  priority: TaskPriority
  checklist?: string[]
  estimateMins?: number
  createdAt: number
}

export interface TaskComment {
  id?: string
  text: string
  byUid: string; byName: string
  at: number
  editedAt?: number
  /** People named with @ in it, who were told. */
  mentions?: string[]
}

/** A link on a task: the work itself (a Drive folder, a design, the post). */
export interface TaskLink {
  id?: string
  url: string
  label?: string
  byUid: string; byName: string
  at: number
}

/**
 * A file on a task: a brief, a reference image, a sheet of figures. The bytes
 * are in Storage at `path` (tasks/{taskId}/{fileId}/{name}); this is the record
 * the task screen lists. Never edited, only removed and added again.
 */
export interface TaskFile {
  id?: string
  name: string
  /** Storage path. Store this, not a download URL: URLs carry tokens. */
  path: string
  size: number
  contentType: string
  byUid: string; byName: string
  at: number
}

/** Append-only: one line per change to a task. */
export interface TaskHistory {
  id?: string
  action: 'created' | 'status' | 'edited' | 'assigned' | 'commented' | 'comment_edited' | 'comment_deleted' | 'labels' | 'related' | 'unrelated' | 'linked' | 'unlinked' | 'attached' | 'detached' | 'closed' | 'reopened' | 'checklist' | 'time' | 'request' | 'shared' | 'done_date'
  from?: string
  to?: string
  /** Marked Done for an earlier day: that day. `at` stays when it was entered. */
  doneOn?: string
  by: string; byName: string
  at: number
}

// ── MONTHLY PLANS ─────────────────────────────────────────────────────────────
/**
 * An Office worker's month, made of the tasks they mean to do.
 *
 * One row is one task on one day. Rows sharing a `duty` make a plan line
 * ("Instagram post" × 20). The worker builds it (typed or uploaded from Excel)
 * and submits it; their manager or an admin approves it, which creates the
 * tasks. At month end the worker submits the month and it is closed, which
 * freezes how much was achieved.
 */
export type PlanStatus = 'draft' | 'submitted' | 'returned' | 'approved' | 'month_submitted' | 'closed'

export interface PlanRow {
  key: string
  date: string
  title: string
  duty?: string
  priority: TaskPriority
  notes?: string
}

export interface PlanLine {
  key: string
  title: string
  target: number
}

export interface MonthlyPlan {
  id?: string
  uid: string; name: string
  month: string
  /** Copied from the user at creation, so a manager's list query can be proved. */
  managerId: string | null
  status: PlanStatus
  rows: PlanRow[]
  lines: PlanLine[]
  createdAt: number; updatedAt?: number
  submittedAt?: number
  returnNote?: string; returnedAt?: number; returnedByName?: string
  approvedBy?: string; approvedByName?: string; approvedAt?: number
  monthSubmittedAt?: number
  closedBy?: string; closedByName?: string; closedAt?: number
  /** Done counts per line key, frozen when the month is closed. */
  achieved?: Record<string, number>
}

export const monthlyPlanId = (uid: string, month: string) => `${uid}_${month}`
