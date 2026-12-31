/**
 * A world you can click around in, that no real person is in.
 *
 * `npm run e2e` already builds a seeded emulator world, but it builds it inside
 * Playwright and tears it down again — there is no way to stand in it yourself
 * and use the app the way a rep does. This is that: the same seed, the same
 * accounts, left running on http://127.0.0.1:5174 for as long as you want it.
 *
 * Port 5174, not 5173, so it never fights `npm run dev` for the port — the
 * sandbox and a live-pointing dev server can sit side by side in two tabs.
 *
 * WHY IT CANNOT TOUCH LIVE DATA
 * `--mode test` loads `.env.test`, whose project id is `demo-ocealgo`. The
 * Firebase SDKs refuse to reach real infrastructure for a `demo-` project, so a
 * misconfigured run fails loudly rather than writing to somebody's live week.
 * There is no path from here to production short of editing that file.
 *
 * The seed itself is `tests/e2e/fixtures/seed.ts`, imported rather than copied.
 * A sandbox that drifts from what the specs assert is a sandbox that lies.
 *
 * NO DATA VIEWER HERE
 * firebase.json enables the Emulator UI, but `emulators:exec` is the CI entry
 * point and does not start it — it runs a command against the emulators and
 * leaves. `npm run emulators` is the one that opens the UI, and it takes no
 * command, so having both would mean two processes and two worlds to keep
 * straight. The app is the viewer: everything seeded here is reachable through
 * a screen, which is the point of a sandbox you click rather than query.
 */
import { getFirestore } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { getStorage } from 'firebase-admin/storage'
import {
  resetWorld, seedWorld, closeAdmin, USERS, PASSWORD, PROJECT_ID,
  companyStock, companyAllocation, assignedDay, todayLocal,
} from '../tests/e2e/fixtures/seed.ts'
import { divideByProductAcrossDays, dayTotalsFromProducts } from '../src/types.ts'
import { DEFAULT_SALES_MANAGER_PERMISSIONS } from '../src/auth/permissions.ts'
import { createRequire } from 'node:module'

/**
 * Two public holidays, one gone and one ahead, so the planner's calendar shows
 * both kinds of day off — Sundays and a holiday the admin declared — and the
 * week and month reports have a day nobody was expected to work.
 */
const HOLIDAYS = [
  { date: '2026-10-02', name: 'Gandhi Jayanti' },
  { date: '2026-10-20', name: 'Vijayadashami' },
]
const isDayOff = (date) =>
  new Date(date + 'T00:00:00').getDay() === 0 || HOLIDAYS.some(h => h.date === date)

/**
 * Things the specs deliberately leave unset, and a person poking at the app
 * deliberately wants set.
 *
 * Applied after seedWorld rather than inside it. `expenses.spec.ts` asserts
 * that fuel falls back to a typed amount when no rate is configured, so
 * seeding a rate into the shared world would break the test that proves the
 * fallback exists.
 */
async function sandboxExtras() {
  const db = getFirestore()

  // Makes fuel-by-distance live: the rep enters kilometres and the amount is
  // worked out from this. Without it the fuel field asks for rupees instead.
  await db.doc('expense_config/main').set(
    { hq: 200, ex: 300, os: 450, ratePerKm: 4.5 },
    { merge: true },
  )

  // The seed writes `stock_config/main`, which nothing reads — the app and the
  // rules both use `config/stock`. Written here so the sandbox has a carton
  // size and the Allocations screen is usable.
  await db.doc('config/stock').set({
    total: 0, locked: 0, packetsPerCarton: 24,
    defaultPricePerPacket: 60, updatedAt: Date.now(),
  })

  // Something to send. The specs start from zero on purpose — a world with
  // stock in it lets one of them move some by accident — but a sandbox that
  // cannot dispatch an order is a sandbox with half its screens dead.
  await companyStock('prod_wipes', 2000)
  await companyStock('prod_mini', 2000)

  // Hand & Facial Wipes: the product shops add on to a baby-wipes order. Its
  // orders in the last month are always taken in the same visit as a baby
  // wipes one, so the multi-product order form and the multi-product report
  // filter both have something to show — see recentMonth.
  await db.doc('products/prod_hand').set({
    name: PRODUCTS.prod_hand.name, active: true, unitLabel: 'packets',
    defaultPricePerUnit: PRODUCTS.prod_hand.price, unitsPerCarton: PRODUCTS.prod_hand.perCarton,
    createdBy: USERS.admin.uid, createdAt: Date.now(),
  })
  await companyStock('prod_hand', 1500)

  // Two products added later, with long names and nothing ordered yet — the
  // case the Targets screen has to lay out without falling out of line.
  for (const [id, name] of [['prod_aqua', 'Facial Wet Wipes - Aqua'], ['prod_reef', 'Facial Wet Wipes - Reef']]) {
    await db.doc(`products/${id}`).set({
      name, active: true, defaultPricePerUnit: 80, unitsPerCarton: 24, createdAt: Date.now(),
    })
  }

  for (const h of HOLIDAYS) {
    await db.doc(`holidays/${h.date}`).set({
      ...h, createdBy: USERS.admin.uid, createdByName: USERS.admin.name, createdAt: Date.now(),
    })
  }

  /**
   * A beat, a day assigned from it, and a month with its days divided.
   *
   * Without them the planner works and shows nothing, which looks exactly like
   * it being broken: the Assign tab opens on "no beats to assign yet", which
   * is a dead end rather than an explanation, and the Targets tab has no month
   * to divide.
   *
   * The beat carries visits and order value, which are a round's own business.
   * The packet figures are not — they are the rep's, on their month, because a
   * day spent off the round still owes its packets.
   */
  await db.doc('sales_routes/route_demo').set({
    name: 'Beach Road',
    description: 'A short round, for looking at.',
    places: ['Kochi'],
    outletIds: ['party_shop', 'party_pharmacy'],
    defaultTargets: { visits: 12, orderValue: 50000 },
    active: true,
    createdBy: USERS.manager.uid,
    createdByName: USERS.manager.name,
    createdAt: Date.now(),
  })

  // Today, carrying the beat's own numbers the way the planner copies them.
  // Nobody is planned, out or finished on a day off. On a Sunday or a holiday
  // today is left empty; the "Working day" switch reaches a worked day.
  const todayOff = isDayOff(todayLocal())
  if (!todayOff) await assignedDay('rep', todayLocal(), { visits: 12, orderValue: 50000 })

  /**
   * A month, divided across the days that can be worked.
   *
   * Divided here with the same function the planner's button uses, so the
   * sandbox opens on exactly what a manager would get by pressing it — rather
   * than on a hand-picked number that happens to look plausible.
   */
  const month = todayLocal().slice(0, 7)
  const [y, m] = month.split('-').map(Number)
  const lastDay = new Date(y, m, 0).getDate()
  const workable = []
  for (let d = 1; d <= lastDay; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`
    if (isDayOff(date)) continue
    workable.push(date)
  }

  const ravi = divideByProductAcrossDays({ prod_wipes: 600, prod_mini: 400 }, workable)
  // Today carries a figure whatever weekday it is, for the same reason today
  // is seeded as worked: the rep's card leads with today, and on a Sunday the
  // division leaves it empty, so there would be nothing to look at. 23 and 14
  // against the 24-packet order below puts one product over and one under —
  // both states on one screen.
  if (!todayOff) {
    ravi.prod_wipes = { ...(ravi.prod_wipes ?? {}), [todayLocal()]: 23 }
    ravi.prod_mini = { ...(ravi.prod_mini ?? {}), [todayLocal()]: 14 }
  }
  const priya = divideByProductAcrossDays({ prod_wipes: 250, prod_mini: 350 }, workable)

  await db.doc(`sales_targets/${USERS.rep.uid}_${month}`).set({
    uid: USERS.rep.uid,
    name: USERS.rep.name,
    month,
    units: 1000,
    // Split across the two products, which is what makes the product filter
    // answer anything. 600 and 400 rather than 500 each, so a reader can tell
    // which column is which.
    byProduct: { prod_wipes: 600, prod_mini: 400 },
    // Each product divided over the month with the same function the planner's
    // button uses, so the sandbox opens on exactly what a manager would get by
    // pressing it. `days` is the sum, as the app writes it.
    daysByProduct: ravi,
    days: dayTotalsFromProducts(ravi),
    note: 'Onam push — the month to make it up in.',
    setBy: USERS.manager.uid,
    setByName: USERS.manager.name,
    setAt: Date.now(),
  })

  /**
   * The second officer gets one too, and a smaller one.
   *
   * Only one rep had a target, so half of every "Everybody" view read "No
   * target" — which reads as the feature being broken rather than as a gap in
   * the seed. Two different figures also make the monitor's columns worth
   * comparing rather than identical down the page.
   */
  await db.doc(`sales_targets/${USERS.rep2.uid}_${month}`).set({
    uid: USERS.rep2.uid,
    name: USERS.rep2.name,
    month,
    units: 600,
    byProduct: { prod_wipes: 250, prod_mini: 350 },
    daysByProduct: priya,
    days: dayTotalsFromProducts(priya),
    setBy: USERS.manager.uid,
    setByName: USERS.manager.name,
    setAt: Date.now(),
  })

  // One order already placed, so both lines open on something other than zero
  // and cancelling it is one tap from showing what that does. On a day off it
  // is dated to the last working day — an order raised on a holiday would be
  // somebody working it.
  if (todayOff) {
    let back = 1
    while (isDayOff(dayBack(back))) back++
    await companyAllocation({ createdAt: new Date(`${dayBack(back)}T12:00:00`).getTime() })
  } else {
    await companyAllocation()
  }

  /**
   * Today, already worked and closed, for Ravi.
   *
   * The end-of-day expenses appear only once the day is over, so a world where
   * nobody has finished today is a world where that card cannot be looked at.
   * Only on a working day, though: on a Sunday or a holiday nobody works, and
   * a sandbox that put Ravi on the round anyway showed a holiday as worked.
   * The "Working day" switch on the sandbox bar reaches his last worked day,
   * which is left unclaimed for exactly this.
   *
   * 47 km: beyond 25, so the allowance opens on EX, and an odd number so the
   * fuel line shows paise rather than a round figure that hides the arithmetic.
   */
  const today = todayLocal()
  if (todayOff) return
  await db.doc(`duty_sessions/sandbox_today_${USERS.rep.uid}`).set({
    uid: USERS.rep.uid, name: USERS.rep.name, date: today,
    routeId: 'route_demo', routeName: 'Beach Road',
    startAt: new Date(`${today}T09:05:00`).getTime(),
    startOdometerKm: 42100, startOdometerPhoto: 'demo/odometer.jpg',
    odometerStatus: 'recorded',
    endAt: new Date(`${today}T17:50:00`).getTime(),
    endOdometerKm: 42147, endOdometerPhoto: 'demo/odometer.jpg',
    claimedDistanceKm: 47,
    status: 'closed',
  })

  /**
   * And Priya, still out today: started, three shops in, not ended. The day
   * Field activity calls "still out" and the end-of-day card has to call the
   * same thing — a running total, not an end of day.
   */
  const priyaStart = new Date(`${today}T09:20:00`).getTime()
  await db.doc(`duty_sessions/sandbox_today_${USERS.rep2.uid}`).set({
    uid: USERS.rep2.uid, name: USERS.rep2.name, date: today,
    routeId: 'route_market', routeName: 'Market Road',
    startAt: priyaStart, startOdometerKm: 23400, startOdometerPhoto: 'demo/odometer.jpg',
    startLocation: { lat: 9.9312, lng: 76.2673, accuracy: 18, capturedAt: priyaStart },
    odometerStatus: 'recorded', status: 'active',
  })
  await db.doc(`work_plans/${USERS.rep2.uid}_${today}`).set({
    uid: USERS.rep2.uid, name: USERS.rep2.name, date: today,
    routeId: 'route_market', routeName: 'Market Road',
    targets: { visits: 10, orderValue: 40000 },
    assignedBy: USERS.manager.uid, assignedByName: USERS.manager.name, createdAt: priyaStart,
  })
  const priyaShops = [['party_dist', 'Rajan Distributors', 'distributor'],
    ['sb_kaloor_1', 'Kaloor Baby Store', 'general'], ['sb_vytt_1', 'Vyttila Fresh', 'grocery']]
  for (const [i, [id, name, type]] of priyaShops.entries()) {
    const at = new Date(`${today}T${10 + i}:15:00`).getTime()
    await db.doc(`outlet_visits/sandbox_today_${USERS.rep2.uid}_${i}`).set({
      sessionId: `sandbox_today_${USERS.rep2.uid}`, uid: USERS.rep2.uid, name: USERS.rep2.name,
      role: USERS.rep2.role, date: today, partyId: id, partyName: name, outletType: type,
      punchInAt: at, punchInLocation: { lat: 9.96 + i * 0.01, lng: 76.29, accuracy: 18, capturedAt: at },
      punchOutAt: at + 20 * 60_000, durationMinutes: 20,
      stock: [], competitors: [], photos: [], orderPlaced: false,
      remarksCategory: 'no_order_stock_available', remarksText: '', status: 'closed',
    })
  }
}

/**
 * A month behind us, for every officer, with days that landed and days that did not.
 *
 * The sandbox was a world with one order in it, which is enough to see a
 * screen and not enough to see a report. A range only means something over
 * several days; a met/missed filter only means something when both exist; and
 * a per-person view only means something when more than one person has
 * anything in it.
 *
 * Shaped, not random. A fixed pattern per person per day means the same
 * sandbox comes back on every reseed, so a number somebody is puzzled by is
 * still there when they go back to look at it.
 */

/**
 * Where things are, so a day has positions to join.
 *
 * Without them every "between shops" figure is Nil, which is true of a day with
 * no fixes and useless for seeing what the figure is for. A few kilometres
 * apart, so the straight-line distance comes out well under the meter — which
 * is the honest relationship between the two, and the one worth seeing.
 */
const DEPOT = { lat: 9.9312, lng: 76.2673 }
const STOPS = [
  { lat: 9.9658, lng: 76.2421 },
  { lat: 9.9816, lng: 76.2999 },
  { lat: 10.0089, lng: 76.3110 },
]
const fix = (p, t) => ({ lat: p.lat, lng: p.lng, accuracy: 18, capturedAt: t })

/** Parties to visit, with the type each one reports as. */
const OUTLETS = [
  { id: 'party_shop', name: 'Anand Stores', type: 'general' },
  { id: 'party_pharmacy', name: 'Guardian Pharmacy', type: 'pharmacy' },
  { id: 'party_dist', name: 'Rajan Distributors', type: 'distributor' },
]

const dayAhead = (n) => dayBack(-n)
const dayBack = (n) => {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** A timestamp at an hour on a day, so the day it lands on is the day meant. */
const at = (date, hour, min = 0) =>
  new Date(`${date}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:00`).getTime()

/**
 * A third officer, who exists only here.
 *
 * Two people make a ranking that is a coin toss — one of them leads, the other
 * does not. Three is the smallest number where the order of the bars says
 * something. Kept out of the shared seed so no spec has to account for a rep
 * it never asked for.
 */
const ARJUN = {
  uid: 'sandbox_rep3', email: 'rep3@ocealgo.test', phone: '9800000007',
  name: 'Arjun Rep', role: 'offline_sales',
}

/**
 * A super admin, which the shared seed has none of. The app treats one
 * differently from an admin in a few places — only a super admin may touch an
 * admin's account, or make another super admin — so those are only testable
 * signed in as one. Emulator only, like everything here.
 */
const SUPER = {
  uid: 'sandbox_super', email: 'super@ocealgo.test', phone: '9800000008',
  name: 'Sara Superadmin', role: 'super_admin',
}

/**
 * A manager whose team is field reps only — Arjun reports to Kiran, and the two
 * reps nobody is named over show to every manager anyway. Nobody in the office
 * reports to Kiran, so their Overview has no Office work section: the view of a
 * manager who runs reps and nothing else. Manoj keeps the office team.
 */
const KIRAN = {
  uid: 'sandbox_manager3', email: 'manager3@ocealgo.test', phone: '9800000010',
  name: 'Kiran Manager', role: 'sales_manager',
}

/** Shops on each beat, in their own areas, so the Area column has places to name. */
const SHOPS = [
  { id: 'sb_fort_1', name: 'Fort Supermart', place: 'Fort Kochi', type: 'grocery', category: 'Supermarket' },
  { id: 'sb_matt_1', name: 'Mattancherry Medicals', place: 'Mattancherry', type: 'pharmacy', category: 'Pharma' },
  { id: 'sb_kaloor_1', name: 'Kaloor Baby Store', place: 'Kaloor', type: 'general', category: 'General Store' },
  { id: 'sb_vytt_1', name: 'Vyttila Fresh', place: 'Vyttila', type: 'grocery', category: 'Supermarket' },
  { id: 'sb_vytt_2', name: 'Hub Pharmacy', place: 'Vyttila', type: 'pharmacy', category: 'Pharma' },
  { id: 'sb_kakk_1', name: 'Infopark Mart', place: 'Kakkanad', type: 'grocery', category: 'Supermarket' },
  { id: 'sb_edap_1', name: 'Lulu Kids Corner', place: 'Edappally', type: 'general', category: 'General Store' },
  { id: 'sb_edap_2', name: 'Edappally Care Pharmacy', place: 'Edappally', type: 'pharmacy', category: 'Pharma' },
  // On a beat, and never visited — so Beat coverage has gaps to show, the way a
  // real beat does. Nobody's outlet list below includes these.
  { id: 'sb_quiet_1', name: 'Seaside Provisions', place: 'Fort Kochi', type: 'general', category: 'General Store' },
  { id: 'sb_quiet_2', name: 'Kaloor Corner Mart', place: 'Kaloor', type: 'general', category: 'General Store' },
  { id: 'sb_quiet_3', name: 'Vyttila Junction Medicals', place: 'Vyttila', type: 'pharmacy', category: 'Pharma' },
  { id: 'sb_quiet_4', name: 'Kakkanad Daily Needs', place: 'Kakkanad', type: 'general', category: 'General Store' },
  { id: 'sb_quiet_5', name: 'Thrikkakara Stores', place: 'Kakkanad', type: 'general', category: 'General Store' },
]
/**
 * Three more beats each, across the rest of Kochi, so Beat coverage is a long
 * list worth filtering — by person, by area — the way a real network is.
 *
 * Each beat has six to nine shops; the last one to three are never visited, so
 * every beat has a gap of its own size. Names are made up from the area so they
 * read plausibly and never collide.
 */
const EXTRA_BEATS = {
  rep: [
    { id: 'route_x_thevara', name: 'Thevara Loop', places: ['Thevara'], shops: 7, quiet: 2 },
    { id: 'route_x_panampilly', name: 'Panampilly Nagar', places: ['Panampilly Nagar'], shops: 8, quiet: 1 },
    { id: 'route_x_vypin', name: 'Vypin Island', places: ['Vypin'], shops: 6, quiet: 3 },
  ],
  rep2: [
    { id: 'route_x_kadavanthra', name: 'Kadavanthra', places: ['Kadavanthra'], shops: 9, quiet: 2 },
    { id: 'route_x_maradu', name: 'Maradu & Kundannoor', places: ['Maradu'], shops: 7, quiet: 1 },
    { id: 'route_x_tripunithura', name: 'Tripunithura Town', places: ['Tripunithura'], shops: 8, quiet: 3 },
  ],
  rep3: [
    { id: 'route_x_aluva', name: 'Aluva Market', places: ['Aluva'], shops: 9, quiet: 2 },
    { id: 'route_x_kalamassery', name: 'Kalamassery', places: ['Kalamassery'], shops: 7, quiet: 2 },
    { id: 'route_x_palarivattom', name: 'Palarivattom', places: ['Palarivattom'], shops: 6, quiet: 1 },
  ],
}
const KINDS = [
  ['general', 'General Store', 'Stores'], ['pharmacy', 'Pharma', 'Medicals'],
  ['grocery', 'Supermarket', 'Mart'], ['general', 'General Store', 'Baby Shop'],
]
for (const beats of Object.values(EXTRA_BEATS)) {
  for (const b of beats) {
    b.all = []
    for (let k = 0; k < b.shops; k++) {
      const [type, category, word] = KINDS[k % KINDS.length]
      const id = `${b.id.replace('route_x_', 'sb_x_')}_${k + 1}`
      SHOPS.push({ id, name: `${b.places[0]} ${word} ${k + 1}`, place: b.places[0], type, category })
      b.all.push(id)
    }
    b.visit = b.all.slice(0, b.shops - b.quiet)
  }
}
// One place typed the way people type: lower case, a trailing space. The
// report must count it as the Kadavanthra it is, not as a second place.
SHOPS.find(x => x.id === 'sb_x_kadavanthra_2').place = 'kadavanthra '

const SEEDED = {
  party_shop: { name: 'Anand Stores', type: 'general' },
  party_pharmacy: { name: 'Guardian Pharmacy', type: 'pharmacy' },
  party_dist: { name: 'Rajan Distributors', type: 'distributor' },
}
const outlet = (id) => {
  const s = SHOPS.find(x => x.id === id)
  return s ? { id, name: s.name, type: s.type } : { id, ...SEEDED[id] }
}

const PRODUCTS = {
  prod_wipes: { name: 'Baby Wet Wipes 72s', price: 60, perCarton: 24, step: 12 },
  prod_mini: { name: 'Baby Wet Wipes 30s', price: 30, perCarton: 48, step: 16 },
  prod_hand: { name: 'Hand & Facial Wipes', price: 45, perCarton: 36, step: 12 },
}

/**
 * Which orders also took Hand & Facial Wipes in the same visit.
 *
 * Every third order in the last 45 days — counted, not rolled, so the
 * person's random month (fixed seed) comes out exactly as it did before this
 * was added, and only the extra product is new.
 */
const HAND_EVERY = 3
const HAND_DAYS = 45

/**
 * Three people, three beats, a month of each.
 *
 * Each has a shape rather than a script: Ravi sells big and unevenly, Priya
 * steadily and smaller, Arjun is newer and patchy. `pace` is roughly the
 * packets a good day brings, and `wipesShare` how much of it is the 72s —
 * different mixes are what make the product filter reorder the graph rather
 * than shrink every bar by the same amount.
 *
 * Generated from a fixed seed per person, so every reseed brings back the same
 * month: a figure somebody is puzzled by is still there when they look again.
 */
const PEOPLE = [
  {
    key: 'rep', user: USERS.rep, seed: 11, pace: 44, wipesShare: 0.65, odoFrom: 36500,
    route: { id: 'route_demo', name: 'Beach Road', places: ['Kochi', 'Fort Kochi', 'Mattancherry'] },
    outlets: ['party_shop', 'party_pharmacy', 'sb_fort_1', 'sb_matt_1'],
    quiet: ['sb_quiet_1'],
    // Kept from the hand-made week this replaced, so those states stay findable.
    force: { 2: 'absent', 4: 'nothing' },
  },
  {
    key: 'rep2', user: USERS.rep2, seed: 23, pace: 26, wipesShare: 0.4, odoFrom: 18000,
    route: { id: 'route_market', name: 'Market Road', places: ['Ernakulam', 'Kaloor', 'Vyttila'] },
    outlets: ['party_dist', 'sb_kaloor_1', 'sb_vytt_1', 'sb_vytt_2'],
    quiet: ['sb_quiet_2', 'sb_quiet_3'],
    force: { 1: 'absent' },
  },
  {
    key: 'rep3', user: ARJUN, seed: 37, pace: 32, wipesShare: 0.55, odoFrom: 7200,
    route: { id: 'route_hill', name: 'Hill Road', places: ['Kakkanad', 'Edappally'] },
    outlets: ['sb_kakk_1', 'sb_edap_1', 'sb_edap_2'],
    quiet: ['sb_quiet_4', 'sb_quiet_5'],
    force: { 3: 'absent', 6: 'nothing' },
  },
]
/**
 * Four months of history. A month against the one before needs both to be
 * whole, and a growth rate needs several months of them — thirty days made
 * every comparison read "up 1300%" because the earlier period was nearly empty.
 */
const DAYS_BACK = 120

/** Each person's beats: their own round first, then the three more. */
const beatsOf = (p) => [
  { id: p.route.id, name: p.route.name, visit: p.outlets },
  ...EXTRA_BEATS[p.key].map(b => ({ id: b.id, name: b.name, visit: b.visit })),
]

/**
 * Leave as the app writes it. `auto` is the missed-punch-in sweep's record —
 * marked by the system, appealable; otherwise a manager approved it.
 */
function leaveDoc(u, date, leaveType, { auto, status = 'active', reason, appeal } = {}) {
  const at0 = new Date(`${date}T${leaveType === 'half_day' ? '10:00' : '14:00'}:00`).getTime()
  return {
    uid: u.uid, name: u.name, role: u.role, date, leaveType,
    ...(reason ? { reason } : {}),
    markedAt: at0,
    markedBy: auto ? 'system' : USERS.manager.uid,
    markedByName: auto ? 'Automatic' : USERS.manager.name,
    status,
    ...(auto ? { autoMarked: true } : {}),
    ...(appeal ? { unmarkReason: appeal, unmarkRequestedAt: at0 + 3600_000 } : {}),
    auditLog: [{ action: auto ? 'admin_marked' : 'leave_approved', by: auto ? 'system' : USERS.manager.uid,
                 byName: auto ? 'Automatic' : USERS.manager.name, at: at0 }],
  }
}

/** A small deterministic generator: the same seed, the same month. */
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const weekStartOf = (date) => {
  const d = new Date(date + 'T00:00:00')
  d.setDate(d.getDate() - (d.getDay() === 0 ? 6 : d.getDay() - 1))
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const plusDays = (date, n) => {
  const d = new Date(date + 'T00:00:00')
  d.setDate(d.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Working days of a month, divided per product the way the planner's button does it. */
function monthTarget(u, month, byProduct, extra = {}) {
  const [y, m] = month.split('-').map(Number)
  const workable = []
  for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`
    if (!isDayOff(date)) workable.push(date)
  }
  const daysByProduct = divideByProductAcrossDays(byProduct, workable)
  return {
    uid: u.uid, name: u.name, month,
    units: Object.values(byProduct).reduce((a, b) => a + b, 0),
    byProduct, daysByProduct, days: dayTotalsFromProducts(daysByProduct),
    setBy: USERS.manager.uid, setByName: USERS.manager.name, setAt: Date.now(),
    ...extra,
  }
}

async function recentMonth() {
  const db = getFirestore()

  // ── the third officer, and a super admin ──────────────────────────────────
  for (const u of [ARJUN, SUPER]) {
    await getAuth().createUser({
      uid: u.uid, email: u.email, password: PASSWORD, displayName: u.name,
      phoneNumber: `+91${u.phone}`,
    })
    await db.doc(`users/${u.uid}`).set({
      email: u.email, name: u.name, phone: `+91${u.phone}`,
      role: u.role, status: 'approved', createdAt: Date.now(),
    })
  }
  await getAuth().createUser({
    uid: KIRAN.uid, email: KIRAN.email, password: PASSWORD, displayName: KIRAN.name,
    phoneNumber: `+91${KIRAN.phone}`,
  })
  await db.doc(`users/${KIRAN.uid}`).set({
    email: KIRAN.email, name: KIRAN.name, phone: `+91${KIRAN.phone}`,
    role: KIRAN.role, status: 'approved', createdAt: Date.now(),
    permissions: DEFAULT_SALES_MANAGER_PERMISSIONS,
  })
  await db.doc(`users/${ARJUN.uid}`).update({ managerId: KIRAN.uid, managerName: KIRAN.name })

  // ── shops, in their places ────────────────────────────────────────────────
  for (const s of SHOPS) {
    await db.doc(`parties/${s.id}`).set({
      name: s.name, type: 'retailer', category: s.category, outletType: s.type,
      phone: `90000001${String(SHOPS.indexOf(s)).padStart(2, '0')}`,
      address: `${s.place} Main Road`, place: s.place,
      district: 'Ernakulam', state: 'Kerala', pincode: '682001',
      pricePerPacket: 0, packetsAllocated: 0, cartonsAllocated: 0, lowStockThreshold: 0,
      status: 'active',
      underDistributorId: 'party_dist', underDistributorName: 'Rajan Distributors',
      addedBy: USERS.admin.uid, addedByName: USERS.admin.name, createdAt: Date.now(),
    })
  }
  // The seeded shops get places of their own too, so Ravi's area is not just "Kochi".
  await db.doc('parties/party_pharmacy').set({ place: 'Fort Kochi', status: 'active' }, { merge: true })
  await db.doc('parties/party_dist').set({ place: 'Ernakulam' }, { merge: true })

  // ── beats ─────────────────────────────────────────────────────────────────
  for (const p of PEOPLE) {
    await db.doc(`sales_routes/${p.route.id}`).set({
      name: p.route.name,
      description: `${p.user.name.split(' ')[0]}'s round.`,
      places: p.route.places,
      outletIds: [...p.outlets, ...p.quiet],
      defaultTargets: { visits: 10, orderValue: 40000 },
      active: true,
      createdBy: USERS.manager.uid, createdByName: USERS.manager.name, createdAt: Date.now(),
    }, { merge: true })
    for (const b of EXTRA_BEATS[p.key]) {
      await db.doc(`sales_routes/${b.id}`).set({
        name: b.name, description: `One of ${p.user.name.split(' ')[0]}'s other rounds.`,
        places: b.places, outletIds: b.all,
        defaultTargets: { visits: 10, orderValue: 40000 },
        active: true,
        createdBy: USERS.manager.uid, createdByName: USERS.manager.name, createdAt: Date.now(),
      })
    }
  }

  // ── targets: last month for everyone, this month for Arjun ────────────────
  // Ravi's and Priya's current month are set above, with today's figures in.
  const thisMonth = todayLocal().slice(0, 7)
  const lastMonth = (() => {
    const [y, m] = thisMonth.split('-').map(Number)
    const d = new Date(y, m - 2, 1)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  })()
  await db.doc(`sales_targets/${USERS.rep.uid}_${lastMonth}`)
    .set(monthTarget(USERS.rep, lastMonth, { prod_wipes: 650, prod_mini: 350 }))
  await db.doc(`sales_targets/${USERS.rep2.uid}_${lastMonth}`)
    .set(monthTarget(USERS.rep2, lastMonth, { prod_wipes: 250, prod_mini: 350 }))
  await db.doc(`sales_targets/${ARJUN.uid}_${lastMonth}`)
    .set(monthTarget(ARJUN, lastMonth, { prod_wipes: 450, prod_mini: 300 }))
  await db.doc(`sales_targets/${ARJUN.uid}_${thisMonth}`)
    .set(monthTarget(ARJUN, thisMonth, { prod_wipes: 500, prod_mini: 350 }))

  // ── the month itself ──────────────────────────────────────────────────────
  const cfg = { hq: 200, ex: 300, os: 450, ratePerKm: 4.5 }
  const thisWeek = weekStartOf(todayLocal())

  // The three people at once: each has its own generator and its own records,
  // so nothing one writes depends on another, and four months take a third the time.
  await Promise.all(PEOPLE.map(async p => {
    const u = p.user
    const r = rng(p.seed)
    let odo = p.odoFrom
    const reports = new Map()   // weekStart → { id, total }
    let orders = 0, wipesOrders = 0

    // The sandbox's "Working day" switch lands on the latest working day. For
    // Ravi that day is worked and left unclaimed, so the end-of-day card has
    // something to offer when you look.
    let latestWork = 1
    while (isDayOff(dayBack(latestWork))) latestWork++
    const fresh = (back) => u.uid === USERS.rep.uid && back === latestWork
    // And the working day before that, Ravi was marked absent and is appealing
    // it — so the appeal has a day to sit on whatever weekday the sandbox starts.
    let appealDay = latestWork + 1
    while (isDayOff(dayBack(appealDay))) appealDay++
    const appealed = (back) => u.uid === USERS.rep.uid && back === appealDay

    for (let back = DAYS_BACK; back >= 1; back--) {
      const date = dayBack(back)
      if (isDayOff(date)) continue

      // What kind of day: mostly worked, now and then not started, now and
      // then out all day and nothing sold.
      const roll = r()
      const kind = fresh(back) ? 'sold' : appealed(back) ? 'absent'
        : p.force[back] ?? (roll < 0.07 ? 'absent' : roll < 0.15 ? 'nothing' : 'sold')
      // A day nobody started is what the sweep marks absent. The first one
      // in each person's history was booked leave instead — approved by the
      // manager — and Ravi's forced absence is under appeal.
      if (kind === 'absent') {
        const first = !p.hadLeave
        p.hadLeave = true
        const appeal = appealed(back)
        await db.doc(`leave_records/sb_${u.uid}_${date}`).set(first && !appeal
          ? leaveDoc(u, date, 'full_day', { auto: false, reason: 'Family' })
          : leaveDoc(u, date, 'full_day', {
              auto: true,
              ...(appeal ? { status: 'unmark_requested', appeal: 'Phone died at the depot — I was on the round.' } : {}),
            }))
        continue
      }

      // Now and then a late start: past the morning cutoff, so the sweep marked
      // half a day before the rep punched in at one.
      const late = !fresh(back) && r() < 0.06

      // Their own round on most days, one of their other three on the rest.
      // The forced days keep the main round, so the states they set up hold.
      const mine = beatsOf(p)
      const beat = fresh(back) || p.force[back] || r() < 0.55
        ? mine[0] : mine[1 + Math.floor(r() * 3)]

      const km = 18 + Math.round(r() * 60)
      const sessionId = `demo_${u.uid}_${date}`
      const start = odo
      odo += km
      await db.doc(`duty_sessions/${sessionId}`).set({
        uid: u.uid, name: u.name, date,
        routeId: beat.id, routeName: beat.name,
        startAt: late ? at(date, 13, 5) : at(date, 9, 10),
        startLocation: fix(DEPOT, late ? at(date, 13, 5) : at(date, 9, 10)),
        startOdometerKm: start, odometerStatus: 'recorded',
        startOdometerPhoto: 'demo/odometer.jpg', startOdometerPhotoVerified: false,
        endAt: at(date, 17, 40), endLocation: fix(DEPOT, at(date, 17, 40)),
        endOdometerKm: odo, endOdometerPhoto: 'demo/odometer.jpg',
        claimedDistanceKm: km, status: 'closed',
      })
      if (late) await db.doc(`leave_records/sb_${u.uid}_${date}`).set(leaveDoc(u, date, 'half_day', { auto: true }))
      await db.doc(`work_plans/${u.uid}_${date}`).set({
        uid: u.uid, name: u.name, date,
        routeId: beat.id, routeName: beat.name,
        targets: { visits: 10, orderValue: 40000 },
        assignedBy: USERS.manager.uid, assignedByName: USERS.manager.name,
        createdAt: at(date, 8, 0),
      })

      // Visits, and the orders that came out of some of them.
      const shops = 2 + Math.floor(r() * 4)
      const sellingTo = kind === 'sold' ? 1 + Math.floor(r() * Math.min(3, shops)) : 0
      const offset = Math.floor(r() * beat.visit.length)
      for (let i = 0; i < shops; i++) {
        const o = outlet(beat.visit[(offset + i) % beat.visit.length])
        const hour = 10 + Math.floor(i * 1.5)
        const sold = i < sellingTo
        const mins = 12 + Math.floor(r() * 30)
        await db.doc(`outlet_visits/${sessionId}_${i}`).set({
          sessionId, uid: u.uid, name: u.name, role: u.role, date,
          partyId: o.id, partyName: o.name, outletType: o.type,
          punchInAt: at(date, hour, (i * 20) % 60),
          punchInLocation: fix(STOPS[(offset + i) % STOPS.length], at(date, hour)),
          punchOutAt: at(date, hour, (i * 20) % 60) + mins * 60_000,
          durationMinutes: mins,
          stock: [], competitors: [], photos: [],
          orderPlaced: sold,
          remarksCategory: sold ? 'order_booked' : 'no_order_stock_available',
          remarksText: sold ? 'Took stock for the week.' : 'Shelf still full from the last drop.',
          status: 'closed',
        })

        if (sold) {
          // A day's pace spread over its orders, in each product's own steps.
          // The mix kept to the person's share rather than left to the dice,
          // which can deal one product a month of nothing.
          const pid = wipesOrders < p.wipesShare * (orders + 1) ? 'prod_wipes' : 'prod_mini'
          orders++
          if (pid === 'prod_wipes') wipesOrders++
          const pr = PRODUCTS[pid]
          // Selling builds over the four months — from about 70% of the
          // person's pace to about 130% — so month on month there is growth
          // to measure, as there would be in a business that is going well.
          const ramp = 0.7 + 0.6 * (1 - back / DAYS_BACK)
          const want = (p.pace * ramp / sellingTo) * (0.5 + r())
          const packets = Math.max(pr.step, Math.round(want / pr.step) * pr.step)
          const total = packets * pr.price
          const partyType = o.type === 'distributor' ? 'distributor' : 'retailer'
          const allocId = await companyAllocation({
            createdBy: u.uid, createdByName: u.name,
            createdAt: at(date, hour, 30),
            partyId: o.id, partyName: o.name, partyType,
            productId: pid, productName: pr.name,
            packets, cartons: Math.max(1, Math.round(packets / pr.perCarton)),
            pricePerPacket: pr.price, totalAmount: total,
            status: 'sent', sentAt: at(date, 15, 0), sentDate: date,
            month: date.slice(0, 7),
          })
          const bills = [{ allocId, total }]

          // One visit, two products: the shop added Hand & Facial Wipes to the
          // baby wipes, the way the order form now books them in one tap.
          if (back <= HAND_DAYS && orders % HAND_EVERY === 0) {
            const hp = PRODUCTS.prod_hand
            const hPackets = hp.step * (1 + (orders % 3))
            const hTotal = hPackets * hp.price
            const handId = await companyAllocation({
              createdBy: u.uid, createdByName: u.name,
              createdAt: at(date, hour, 31),
              partyId: o.id, partyName: o.name, partyType,
              productId: 'prod_hand', productName: hp.name,
              packets: hPackets, cartons: Math.max(1, Math.round(hPackets / hp.perCarton)),
              pricePerPacket: hp.price, totalAmount: hTotal,
              status: 'sent', sentAt: at(date, 15, 0), sentDate: date,
              month: date.slice(0, 7),
            })
            bills.push({ allocId: handId, total: hTotal })
          }

          // The visit names every order it produced, as the outlet screen does —
          // what "visits where this product was ordered" is read from.
          await db.doc(`outlet_visits/${sessionId}_${i}`).update({
            allocationIds: bills.map(b => b.allocId),
            ...(bills.length > 1 ? { remarksText: 'Took baby wipes and hand & facial wipes for the week.' } : {}),
          })
          const billed = bills.reduce((n, b) => n + b.total, 0)

          // Most bills are collected a week or so later, by the rep, the way
          // the outlet screen records it: the payment applied to the bill, the
          // bill marked paid. Older ones are approved; the last fortnight's are
          // still waiting on an admin. Some stay unpaid, so the credit book has
          // money outstanding.
          const payBack = back - (5 + Math.floor(r() * 6))
          if (payBack >= 1 && r() < 0.75) {
            const payDate = dayBack(payBack)
            const approved = payBack > 14
            await db.collection('payment_transactions').add({
              partyId: o.id, partyName: o.name, partyType,
              amount: billed, paymentMethod: r() < 0.6 ? 'cash' : 'upi',
              collectionType: 'collected_by_salesperson',
              collectedBy: u.uid, collectedByName: u.name,
              notes: '', date: payDate, createdAt: at(payDate, 13, 0),
              appliedTo: bills.map(b => ({ allocId: b.allocId, amount: b.total })),
              ...(approved
                ? { status: 'approved', approvedBy: USERS.admin.uid, approvedByName: USERS.admin.name,
                    approvedAt: at(payDate, 18, 0) }
                : { status: 'pending_approval' }),
            })
            for (const b of bills) {
              await db.doc(`allocations_v2/${b.allocId}`).update({
                paidAmount: b.total, status: 'paid', paidAt: at(payDate, 13, 0),
              })
            }
          }
        }
      }

      // Expenses on most worked days. The allowance follows the meter, fuel is
      // the meter's distance — except one of Ravi's, claimed above it with a
      // reason, which is the line the monitor calls out.
      if (r() < 0.8 && !fresh(back)) {
        const ws = weekStartOf(date)
        if (!reports.has(ws)) {
          const ref = db.collection('expense_reports').doc()
          // Weeks gone by are handed in; this one is still being filled — except
          // the two weeks Ravi logged and never sent, and Priya's last week that
          // came back to her, so "X weeks to submit" and the manager's
          // "Not filed yet" both have something to show.
          const lastWeek = plusDays(thisWeek, -7)
          const unsent = u.uid === USERS.rep.uid
            && (ws === lastWeek || ws === plusDays(thisWeek, -14))
          const sentBack = u.uid === USERS.rep2.uid && ws === lastWeek
          const done = ws !== thisWeek && !unsent
          await ref.set({
            userId: u.uid, userName: u.name, userRole: u.role,
            weekStart: ws, weekEnd: plusDays(ws, 6),
            status: sentBack ? 'rejected' : done ? 'submitted' : 'draft',
            ...(done ? { submittedAt: at(plusDays(ws, 6), 19, 0) } : {}),
            totalAmount: 0, createdAt: at(ws, 9, 0),
          })
          reports.set(ws, { id: ref.id, total: 0 })
        }
        const rep = reports.get(ws)
        const band = km <= 25 ? 'HQ' : km <= 70 ? 'EX' : 'OS'
        const allowance = cfg[band.toLowerCase()]
        const above = u.uid === USERS.rep.uid && back === 3
        const fuelKm = above ? km + 15 : km
        const fuel = Math.round(fuelKm * cfg.ratePerKm * 100) / 100
        await db.collection('expense_entries').add({
          reportId: rep.id, userId: u.uid, date, type: 'allowance', allowanceType: band,
          amount: allowance, allowanceFromKm: km, allowanceSuggested: band, createdAt: at(date, 18, 0),
        })
        await db.collection('expense_entries').add({
          reportId: rep.id, userId: u.uid, date, type: 'variable', category: 'fuel',
          amount: fuel, autoCalculated: true, distanceKm: fuelKm, ratePerKm: cfg.ratePerKm, meterKm: km,
          ...(above ? { aboveMeterReason: 'Meter reset at the garage at noon' } : {}),
          createdAt: at(date, 18, 1),
        })
        let total = allowance + fuel
        if (r() < 0.25) {
          const food = 80 + Math.round(r() * 8) * 10
          await db.collection('expense_entries').add({
            reportId: rep.id, userId: u.uid, date, type: 'variable', category: 'food',
            amount: food, notes: 'Lunch on the round', createdAt: at(date, 18, 2),
          })
          total += food
        }
        rep.total += total
      }
    }

    for (const rep of reports.values()) {
      await db.doc(`expense_reports/${rep.id}`).update({ totalAmount: Math.round(rep.total * 100) / 100 })
    }
  }))

  // One cancelled order, so the line that says cancellations are not counted
  // has something to not count.
  await companyAllocation({
    createdAt: at(dayBack(3), 12, 0),
    status: 'cancelled',
    month: dayBack(3).slice(0, 7),
  })
}

const PAD = Math.max(...Object.keys(USERS).map(k => k.length))

/**
 * A week of what the managers did, so Monitor managers has something to read
 * and to download. Meetings, a day out with a rep, office days — the three
 * kinds the log takes — spread over two managers, a few days back.
 */
async function managerWeek() {
  const db = getFirestore()
  const m1 = USERS.manager, m2 = USERS.managerPlus
  const ENTRIES = [
    { back: 6, who: m1, kind: 'meeting', title: 'Monday team review', with: [USERS.rep, USERS.rep2, ARJUN], minutes: 45,
      notes: 'Agreed the Onam scheme targets. Ravi to chase Anand Stores.' },
    { back: 5, who: m1, kind: 'joint_field', title: 'Out with Priya on Market Road', with: [USERS.rep2], minutes: 240,
      notes: 'Two new pharmacies interested. Kaloor Baby Store wants a better margin.' },
    { back: 5, who: m2, kind: 'office', title: 'Month-end stock reconciliation', minutes: 180 },
    { back: 4, who: m2, kind: 'meeting', title: 'Rajan Distributors — credit terms', party: { id: 'party_dist', name: 'Rajan Distributors' },
      minutes: 60, notes: 'They asked for 30 days. Said we would come back by Friday.' },
    { back: 3, who: m1, kind: 'joint_field', title: 'Out with Arjun, Hill Road', with: [ARJUN], minutes: 300,
      notes: 'Coached on the order pitch at Infopark Mart.' },
    { back: 2, who: m2, kind: 'office', title: 'Planning next week\'s beats' },
    { back: 1, who: m1, kind: 'meeting', title: 'Call with the Fort Kochi supermarket', party: { id: 'sb_fort_1', name: 'Fort Supermart' },
      minutes: 30 },
  ]
  for (const [i, e] of ENTRIES.entries()) {
    const date = dayBack(e.back)
    await db.doc(`manager_activities/sandbox_${i}`).set({
      uid: e.who.uid, name: e.who.name, date, kind: e.kind, title: e.title,
      // Always written, empty included — the rules read it on every entry.
      withUids: (e.with ?? []).map(u => u.uid),
      withNames: (e.with ?? []).map(u => u.name),
      ...(e.party ? { partyId: e.party.id, partyName: e.party.name } : {}),
      ...(e.minutes ? { minutes: e.minutes } : {}),
      ...(e.notes ? { notes: e.notes } : {}),
      createdAt: at(date, 18, i),
    })
  }
}

/**
 * Arjun's latest working day, left open and closed by the nightly job — the
 * day a rep forgets to end. Started with a reading, never given a closing one,
 * ended at 11:59 pm by the system, no distance claimed.
 */
async function autoClosedDay() {
  const db = getFirestore()
  // A holiday declared after the fact, on a day the sweep had already marked
  // Arjun absent — so attendance can be seen to put the holiday first.
  const month = todayLocal().slice(0, 7)
  const absences = await db.collection('leave_records').where('uid', '==', ARJUN.uid).get()
  const late = absences.docs.map(d => d.data())
    .filter(l => l.autoMarked && l.leaveType === 'full_day' && l.date.startsWith(month))
    // The earliest one, so it never lands on the day Ravi's appeal is about.
    .sort((x, y) => x.date.localeCompare(y.date))[0]
  if (late) {
    await db.doc(`holidays/${late.date}`).set({
      date: late.date, name: 'Hartal (declared late)',
      createdBy: USERS.admin.uid, createdByName: USERS.admin.name, createdAt: Date.now(),
    })
  }
  // A leave Arjun has asked for next week, not yet approved.
  let ahead = 7
  while (isDayOff(dayAhead(ahead))) ahead++
  await db.doc(`leave_records/sb_${ARJUN.uid}_request`).set(
    leaveDoc(ARJUN, dayAhead(ahead), 'full_day', { auto: false, status: 'pending_approval', reason: 'Personal' }))
  let back = 1
  while (isDayOff(dayBack(back))) back++
  const date = dayBack(back)
  await db.doc(`duty_sessions/demo_${ARJUN.uid}_${date}`).set({
    uid: ARJUN.uid, name: ARJUN.name, date,
    routeId: 'route_hill', routeName: 'Hill Road',
    startAt: at(date, 9, 40), startLocation: fix(DEPOT, at(date, 9, 40)),
    startOdometerKm: 9900, odometerStatus: 'recorded',
    startOdometerPhoto: 'demo/odometer.jpg', startOdometerPhotoVerified: false,
    endAt: at(date, 23, 59), autoClosed: true, autoClosedAt: at(date, 23, 59),
    status: 'closed',
  })
}

/**
 * A week in the office for Sana (staff), so Monitor office staff has days to
 * read: start and end times, the note written at the end of each day, a
 * blocker, a day she never ended (closed at 23:59 with no note), tasks ticked
 * and work logged as she went. Today is left alone for you to start and end.
 */
async function officeWeek() {
  const db = getFirestore()
  const S = USERS.staff, M = USERS.manager
  await db.doc(`users/${S.uid}`).update({ managerId: M.uid, managerName: M.name })
  const viewerUids = [S.uid, M.uid]
  // Oldest first.
  const DAYS = [
    { note: 'Planned next week\'s stories and booked the photographer.',
      tasks: ['Plan next week\'s stories'], logs: [['Photographer booking call', 30]] },
    { note: 'Pouch artwork done once the proofs came. Catalogue sheet caught up.',
      tasks: ['Pouch artwork', 'Catalogue sheet catch-up'], logs: [['Meeting with the packaging vendor', 60]] },
    { autoClosed: true, tasks: ['Update the product catalogue sheet'], logs: [] },
    { note: 'Brochure research most of the day; collected competitor price lists from three stores.',
      blockers: 'Waiting on label proofs from the printer — cannot finish the pouch artwork without them.',
      tasks: ['Brochure outline'], logs: [['Visited three stores for competitor prices', 120], ['Team stand-up', 15]] },
    { note: 'Wrote captions for the Onam posts and sent them for approval. Two calls with the label printer about the new pouch.',
      tasks: ['Onam post captions', 'Reply to distributor emails'], logs: [['Call with the label printer', 45]] },
  ]
  // The last working days before today, matched to DAYS oldest to newest.
  const dates = []
  for (let back = 1; dates.length < DAYS.length; back++) {
    if (!isDayOff(dayBack(back))) dates.unshift(dayBack(back))
  }
  for (const [i, d] of DAYS.entries()) {
    const date = dates[i]
    const startAt = at(date, 9, 20 + i * 3)
    await db.doc(`duty_sessions/office_${S.uid}_${date}`).set({
      uid: S.uid, name: S.name, date, kind: 'office', startAt, status: 'closed', createdAt: startAt,
      odometerStatus: 'no_vehicle', odometerIssueNote: 'Office day',
      ...(d.autoClosed
        ? { endAt: at(date, 23, 59), autoClosed: true, autoClosedAt: at(date, 23, 59) }
        : { endAt: at(date, 18, 10 + i * 4), endNote: d.note, blockers: d.blockers ?? '' }),
    })
    if (d.blockers) {
      await db.collection('alerts').add({
        type: 'day_blocked', message: `${S.name} is blocked: ${d.blockers.slice(0, 200)}`,
        relatedId: `office_${S.uid}_${date}`, aboutUid: S.uid, toUid: M.uid,
        url: '/?go=office', read: false, createdAt: at(date, 18, 15),
      })
    }
    const base = { date, priority: 'medium', assigneeUid: S.uid, assigneeName: S.name,
      reporterUid: S.uid, reporterName: S.name, viewerUids, commentCount: 0 }
    for (const [j, title] of d.tasks.entries()) {
      // The day she never ended also left its task open: it reads as overdue.
      const done = !d.autoClosed
      // Closing: Manoj has closed the first two days' work (one piece of it
      // after sending it back once, one finished a day late); the last two
      // days' work is Done and waiting in his To close list.
      const closedDay = i <= 1
      const late = i === 1 && j === 1
      const completedAt = late ? at(dates[i + 1] ?? date, 11, 0) : at(date, 16, j)
      await db.collection('tasks').add({ ...base, title,
        status: !done ? 'todo' : closedDay ? 'closed' : 'done',
        createdAt: at(date, 9, 30 + j),
        ...(done ? { completedAt } : {}),
        ...(done && closedDay ? { closedAt: at(dates[i + 1] ?? date, 10, j), closedByUid: M.uid, closedByName: M.name } : {}),
        ...(done && closedDay && i === 0 ? { reopenCount: 1, lastReopenNote: 'Add the story dates to the plan before closing' } : {}),
      })
    }
    for (const [j, [title, minutes]] of d.logs.entries()) {
      await db.collection('tasks').add({ ...base, title, status: 'done', logged: true, minutes,
        createdAt: at(date, 12 + j, 0), completedAt: at(date, 12 + j, 0) })
    }
  }
}

/**
 * Divya (an office worker the sign-in screen has always listed, created here)
 * and four weeks of office work for her and Sana, so the Office work report
 * has a month to draw: days in with notes, tasks finished on time and late,
 * some still overdue, most closed by Manoj and the last few days waiting on
 * him, a few sent back, work logged as they went, and the odd blocker.
 *
 * Counted, not rolled: the same month comes back on every reseed. Sana's
 * hand-written last week (officeWeek) is left as it is; her history starts
 * before it.
 */
const DIVYA = {
  uid: 'sandbox_office1', email: 'office1@ocealgo.test', phone: '9800000011',
  name: 'Divya Office', role: 'staff', designation: 'Graphic Designer',
}

async function officeHistory() {
  const db = getFirestore()
  const M = USERS.manager
  await getAuth().createUser({
    uid: DIVYA.uid, email: DIVYA.email, password: PASSWORD, displayName: DIVYA.name,
    phoneNumber: `+91${DIVYA.phone}`,
  })
  await db.doc(`users/${DIVYA.uid}`).set({
    email: DIVYA.email, name: DIVYA.name, phone: `+91${DIVYA.phone}`, role: DIVYA.role,
    designation: DIVYA.designation, managerId: M.uid, managerName: M.name,
    status: 'approved', createdAt: Date.now(),
  })

  const WORK = {
    [USERS.staff.uid]: ['Instagram story', 'Reply to distributor emails', 'Blog draft', 'Competitor price check',
      'Newsletter section', 'Caption set for the week', 'Influencer shortlist'],
    [DIVYA.uid]: ['Pouch label artwork', 'Story template', 'Carousel design', 'Banner resize',
      'Brochure layout', 'Product photo retouch', 'Festival poster'],
  }
  const LOGS = [['Call with the printer', 30], ['Team stand-up', 15], ['Supplier visit', 90], ['Helped Ravi with a shop display', 45]]
  const BLOCKERS = ['Waiting on product photos from the warehouse', 'Printer has not sent the proofs', 'Need approval on the new colours']

  // Working days back from today, newest first.
  const workdays = []
  for (let back = 1; workdays.length < 30; back++) if (!isDayOff(dayBack(back))) workdays.push(dayBack(back))

  const people = [
    { u: USERS.staff, days: workdays.slice(5, 20), every: 3 },   // before her hand-made week
    { u: DIVYA, days: workdays.slice(0, 20), every: 4 },
  ]
  let n = 0
  for (const { u, days, every } of people) {
    const viewerUids = [u.uid, M.uid]
    const titles = WORK[u.uid]
    for (const [k, date] of days.entries()) {
      n++
      const blocked = n % 7 === 0
      const missedEnd = n % 11 === 0
      const startAt = at(date, 9, 10 + (n % 30))
      await db.doc(`duty_sessions/office_${u.uid}_${date}`).set({
        uid: u.uid, name: u.name, date, kind: 'office', startAt, status: 'closed', createdAt: startAt,
        odometerStatus: 'no_vehicle', odometerIssueNote: 'Office day',
        ...(missedEnd
          ? { endAt: at(date, 23, 59), autoClosed: true, autoClosedAt: at(date, 23, 59) }
          : { endAt: at(date, 17, 50 + (n % 9)), endNote: `${titles[n % titles.length]} and the usual follow-ups.`,
              blockers: blocked ? BLOCKERS[n % BLOCKERS.length] : '' }),
      })

      // Two or three tasks a day. The newest three days are Done and waiting
      // on Manoj; older work is closed. One in five is late, a few are still
      // open (overdue), and one in nine came back once before it was closed.
      const count = 2 + (n % 2)
      for (let j = 0; j < count; j++) {
        const m = n * 3 + j
        const open = k > 2 && m % 13 === 0
        const late = !open && m % 5 === 0
        const waiting = k <= 2
        const reopened = !open && !waiting && m % 9 === 0
        const doneDate = late ? (days[k - 1] ?? date) : date
        const completedAt = at(doneDate, 16, j * 10)
        const assigned = m % every === 0
        await db.collection('tasks').add({
          title: titles[m % titles.length], date, priority: m % 6 === 0 ? 'high' : 'medium',
          assigneeUid: u.uid, assigneeName: u.name,
          reporterUid: assigned ? M.uid : u.uid, reporterName: assigned ? M.name : u.name,
          viewerUids, commentCount: 0, createdAt: at(date, 9, 30 + j),
          status: open ? 'in_progress' : waiting ? 'done' : 'closed',
          ...(open ? {} : { completedAt }),
          ...(!open && !waiting ? {
            closedAt: completedAt + (1 + (m % 3)) * 86400000 / 2,
            closedByUid: M.uid, closedByName: M.name,
          } : {}),
          ...(reopened ? { reopenCount: 1, lastReopenNote: 'Needs one more pass before it goes out' } : {}),
        })
      }
      if (n % 2 === 0) {
        const [title, minutes] = LOGS[n % LOGS.length]
        await db.collection('tasks').add({
          title, date, priority: 'medium', status: 'done', logged: true, minutes,
          assigneeUid: u.uid, assigneeName: u.name, reporterUid: u.uid, reporterName: u.name,
          viewerUids, commentCount: 0, createdAt: at(date, 13, 0), completedAt: at(date, 13, 0),
        })
      }
    }
  }
}

/**
 * Tasks for every filter on the Tasks screen, so each one has something to
 * show: every status, every priority, overdue by a day, a week, three weeks
 * and six (into last month), work carried forward but not late yet, today's
 * work, next week's and next month's, assigned and self-made, Done waiting to
 * be closed, Closed, reopened, logged, and one task with files, a comment and
 * a link. Spread over four office people: Sana, Divya and Rahul under Manoj,
 * and Neha with no manager (an admin's Everyone, not Manoj's My team). Manoj
 * and Asha have a few of their own for Mine.
 *
 * Dates are counted from the day it is seeded, so "overdue 3 days" stays true.
 */
const RAHUL = {
  uid: 'sandbox_office2', email: 'office2@ocealgo.test', phone: '9800000012',
  name: 'Rahul Office', role: 'staff', designation: 'Content Writer',
}
const NEHA = {
  uid: 'sandbox_office3', email: 'office3@ocealgo.test', phone: '9800000013',
  name: 'Neha Office', role: 'staff', designation: 'Accounts Assistant',
}

async function taskShowcase() {
  const db = getFirestore()
  const M = USERS.manager, A = USERS.admin, S = USERS.staff
  for (const [u, mgr] of [[RAHUL, M], [NEHA, null]]) {
    await getAuth().createUser({ uid: u.uid, email: u.email, password: PASSWORD, displayName: u.name, phoneNumber: `+91${u.phone}` })
    await db.doc(`users/${u.uid}`).set({
      email: u.email, name: u.name, phone: `+91${u.phone}`, role: u.role, designation: u.designation,
      ...(mgr ? { managerId: mgr.uid, managerName: mgr.name } : {}), status: 'approved', createdAt: Date.now(),
    })
  }
  const managerOf = { [S.uid]: M.uid, [DIVYA.uid]: M.uid, [RAHUL.uid]: M.uid }
  const D = (n) => dayBack(-n) // days from today: -3 is three days ago

  // [who, set by, day, title, status, priority, extra]
  const ROWS = [
    // Overdue: a day, days, a week, three weeks, six weeks (last month).
    [S, M, D(-45), 'Distributor price list', 'todo', 'urgent'],
    [S, M, D(-20), 'Diwali offer leaflet', 'in_progress', 'high', { targetDate: D(-12) }],
    [DIVYA, M, D(-8), 'Pouch label final', 'blocked', 'high'],
    [DIVYA, DIVYA, D(-3), 'Retailer standee design', 'in_review', 'medium'],
    [RAHUL, M, D(-1), 'Website product copy', 'todo', 'low'],
    [RAHUL, M, D(-5), 'Press release draft', 'in_progress', 'urgent', { targetDate: D(-2) }],
    [NEHA, A, D(-10), 'Stock sheet clean-up', 'todo', 'medium'],
    [M, M, D(-2), 'Review the brochure budget', 'todo', 'high'],
    // Kiran runs field reps only: no office team, but work of his own.
    [KIRAN, KIRAN, D(-4), 'Beat review for Arjun', 'todo', 'high'],
    [KIRAN, A, D(0), 'Distributor meeting notes', 'in_progress', 'medium'],
    // Carried forward, not late yet: planned earlier, target still ahead.
    [S, S, D(-6), 'Annual catalogue', 'in_progress', 'medium', { targetDate: D(5) }],
    [DIVYA, M, D(-4), 'Brand guide refresh', 'todo', 'low', { targetDate: D(10) }],
    // Today.
    [S, M, D(0), 'Instagram reel script', 'todo', 'high', { files: true }],
    [S, S, D(0), 'Reply to retailer queries', 'done', 'medium'],
    [DIVYA, M, D(0), 'Banner for the mall launch', 'in_progress', 'urgent'],
    [RAHUL, RAHUL, D(0), 'Blog: choosing baby wipes', 'in_review', 'medium'],
    [RAHUL, M, D(0), 'Proofread the label text', 'blocked', 'high'],
    [NEHA, NEHA, D(0), 'Reconcile November bills', 'in_progress', 'medium'],
    [A, A, D(0), 'Approve November expenses', 'todo', 'medium'],
    [M, M, D(0), 'Team review prep', 'in_progress', 'medium'],
    // Finished this week: waiting to be closed, closed, closed after a reopen, logged.
    [DIVYA, M, D(-2), 'Story template v2', 'done', 'medium'],
    [S, M, D(-1), 'Festival poster', 'closed', 'high'],
    [RAHUL, M, D(-3), 'December newsletter', 'closed', 'medium', { reopened: 'Add the offer dates' }],
    [S, S, D(-1), 'Call with the label printer', 'done', 'medium', { logged: 30 }],
    // Ahead: tomorrow, this week, next week, next month.
    [DIVYA, M, D(1), 'Packaging mock-up', 'todo', 'urgent'],
    [M, M, D(3), 'Hiring plan for the office', 'todo', 'low'],
    [S, M, D(7), 'Republic Day creatives', 'todo', 'high'],
    [DIVYA, DIVYA, D(14), 'Spring catalogue shoot plan', 'todo', 'medium', { targetDate: D(20) }],
    [RAHUL, M, D(25), 'Year-end report', 'todo', 'medium'],
  ]

  const bucket = getStorage().bucket('demo-ocealgo.appspot.com')
  for (const [who, by, date, title, status, priority, extra = {}] of ROWS) {
    const mgr = managerOf[who.uid]
    const viewerUids = [...new Set([who.uid, by.uid, ...(mgr ? [mgr] : [])])]
    const created = at(date, 9, 30)
    const finished = status === 'done' || status === 'closed'
    const ref = db.collection('tasks').doc()
    await ref.set({
      title, date, status, priority,
      ...(extra.targetDate ? { targetDate: extra.targetDate } : {}),
      assigneeUid: who.uid, assigneeName: who.name, reporterUid: by.uid, reporterName: by.name,
      viewerUids, commentCount: extra.files ? 1 : 0, createdAt: created,
      ...(finished ? { completedAt: at(date, 16, 0) } : {}),
      ...(status === 'closed' ? { closedAt: at(date, 18, 0), closedByUid: M.uid, closedByName: M.name } : {}),
      ...(extra.reopened ? { reopenCount: 1, lastReopenNote: extra.reopened } : {}),
      ...(extra.logged ? { logged: true, minutes: extra.logged } : {}),
    })
    await ref.collection('history').add({ action: 'created', to: who.name, by: by.uid, byName: by.name, at: created })
    if (extra.files) {
      const FILES = [
        ['brief.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')],
        ['reference.png', 'image/png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')],
      ]
      for (const [name, contentType, bytes] of FILES) {
        const fileRef = ref.collection('files').doc()
        const path = `tasks/${ref.id}/${fileRef.id}/${name}`
        await bucket.file(path).save(bytes, { contentType, metadata: { metadata: { byUid: by.uid } } })
        await fileRef.set({ name, path, size: bytes.length, contentType, byUid: by.uid, byName: by.name, at: created + 60000 })
        await ref.collection('history').add({ action: 'attached', to: name, by: by.uid, byName: by.name, at: created + 60000 })
      }
      await ref.collection('comments').add({ text: 'Keep it under 30 seconds, and end on the pack shot.', byUid: by.uid, byName: by.name, at: created + 120000 })
      await ref.collection('links').add({ url: 'https://drive.google.com/drive/folders/reel-references', label: 'Reel references', byUid: by.uid, byName: by.name, at: created + 180000 })
    }
  }
}

// ── CALLS, LEADS, CALL-BACKS, CALL TARGETS ──────────────────────────────────
/**
 * Five weeks of calls for the three reps and two managers: to their shops and
 * to leads (numbers not in Network yet), answered or not, so the Calls report
 * has a funnel to read and the calls screen has leads to work.
 *
 * Each lead's calls follow on from each other: a lead that said no is closed,
 * one that ordered became a shop (a prospect in Network) and is called as the
 * shop after that, and an interested call sets a call-back day, some of them
 * already gone, so there are overdue ones.
 *
 * Call-back tasks are made by the trigger's own code, replayed here call by
 * call in order; the calls carry `seeded` so the live trigger leaves them be.
 * Arjun reports to Kiran, so Arjun's call-backs are on Kiran's board. Ravi and
 * Priya have no manager, so theirs make none and show only on the lead.
 */
const LEAD_NAMES = [
  'Lakshmi Medicals', 'Joseph Agencies', 'Sreeja Stores', 'Thomas Traders', 'Nila Baby Store',
  'Amma Supermarket', 'Kairali Pharmacy', 'Green Valley Mart', 'Mother Care Kochi', 'Sunrise Provisions',
  'Little Steps Baby Shop', 'Periyar Medicals', 'Malabar Fresh', 'Cochin Kids World', 'St. Mary’s Pharmacy',
  'Royal Hypermarket', 'Anugraha Stores', 'Kerala Baby Hub', 'Medplus Kaloor', 'Happy Family Mart',
  'Vismaya Medicals', 'New India Stores', 'Tiny Tots Corner', 'Bethany Pharmacy', 'Al-Ameen Supermarket',
  'Grace Baby Store', 'Pearl Medicals', 'Kumar Provisions', 'Daily Fresh Mart', 'Angel Kids Shop',
]
const LEAD_NO = ['Price too high', 'Happy with another brand', 'No demand from their customers', 'Buys from a distributor already', 'Did not want to talk']
const SHOP_NO = [
  ['no_order_stock_available', 'Adequate inventory on hand'],
  ['no_order_stock_available', 'Next order expected in the following cycle'],
  ['no_order_competitor', 'Stocked with an alternative brand'],
  ['no_order_commercial', 'Scheme margin dissatisfaction'],
]

async function callFunnel() {
  const db = getFirestore()
  const require = createRequire(import.meta.url)
  const { callBackFor } = require('../functions/callBacks.js')._callBacks
  const r = rng(91)
  const pick = (xs) => xs[Math.floor(r() * xs.length)]
  const users = {}
  for (const u of [USERS.rep, USERS.rep2, ARJUN, USERS.manager, KIRAN]) users[u.uid] = u

  const CALLERS = [
    { u: USERS.rep, perDay: [3, 6], shops: PEOPLE[0].outlets, area: 'Fort Kochi', session: (d) => `demo_${USERS.rep.uid}_${d}` },
    { u: USERS.rep2, perDay: [2, 5], shops: PEOPLE[1].outlets, area: 'Kaloor', session: (d) => `demo_${USERS.rep2.uid}_${d}` },
    { u: ARJUN, perDay: [3, 6], shops: PEOPLE[2].outlets, area: 'Kakkanad', session: (d) => `demo_${ARJUN.uid}_${d}` },
    { u: USERS.manager, perDay: [5, 9], shops: ['party_dist', 'party_shop', 'sb_fort_1', 'sb_vytt_2'], area: 'Ernakulam', session: (d) => `calls_${USERS.manager.uid}_${d}` },
    { u: KIRAN, perDay: [4, 8], shops: ['sb_kakk_1', 'sb_edap_1', 'sb_edap_2'], area: 'Edappally', session: (d) => `calls_${KIRAN.uid}_${d}` },
  ]
  const managerOf = { [ARJUN.uid]: KIRAN.uid }

  // Six leads each to start with, more found as the weeks go on.
  const leads = new Map()           // phone → lead
  let phoneN = 0, nameN = 0
  const newLead = (c, date) => {
    const phone = `94470${String(10000 + phoneN++).padStart(5, '0')}`
    const name = LEAD_NAMES[nameN++ % LEAD_NAMES.length] + (nameN > LEAD_NAMES.length ? ` ${Math.ceil(nameN / LEAD_NAMES.length)}` : '')
    const l = {
      name, phone, area: pick([c.area, c.area, 'Aluva', 'Thrippunithura', 'Kalamassery']),
      ownerUid: c.u.uid, ownerName: c.u.name,
      viewerUids: managerOf[c.u.uid] ? [c.u.uid, managerOf[c.u.uid]] : [c.u.uid],
      status: 'open', createdAt: at(date, 9), updatedAt: at(date, 9),
    }
    leads.set(phone, l)
    return l
  }

  // A result, weighted: most calls go nowhere, a few order.
  const roll = (lead) => {
    const x = r()
    if (x < 0.27) return 'no_answer'
    if (x < 0.37) return 'busy'
    if (x < 0.41 && lead) return 'wrong_number'
    const y = r()
    if (y < (lead ? 0.14 : 0.32)) return 'ordered'
    if (y < 0.55) return 'interested'
    if (y < 0.88 || !lead) return 'not_interested'
    return 'not_a_fit'
  }

  const calls = []
  for (let back = 34; back >= 0; back--) {
    const date = dayBack(back)
    if (isDayOff(date)) continue
    for (const c of CALLERS) {
      const n = c.perDay[0] + Math.floor(r() * (c.perDay[1] - c.perDay[0] + 1))
      for (let i = 0; i < n; i++) {
        const t = at(date, 10 + Math.floor((i * 7) / n), Math.floor(r() * 59))
        // Owed call-backs first, on or after their day; then an open lead; a new number; or a shop.
        const mine = [...leads.values()].filter(l => l.ownerUid === c.u.uid && l.status === 'open')
        const due = mine.filter(l => l.followUpDate && l.followUpDate <= date && r() < 0.6)
        let lead = null
        if (due.length) lead = pick(due)
        else if (r() < 0.62) lead = mine.length && r() < 0.45 ? pick(mine) : newLead(c, date)
        // A lead's number is its id; the rest of the call is to a shop.
        let partyId, partyName
        if (lead && lead.partyId) { partyId = lead.partyId; partyName = lead.partyName }
        else if (!lead) { const o = outlet(pick(c.shops)); partyId = o.id; partyName = o.name }

        const result = roll(!!lead && !lead.partyId)
        const call = {
          uid: c.u.uid, name: c.u.name, role: c.u.role,
          sessionId: back === 0 && (c.u.uid === USERS.rep.uid || c.u.uid === USERS.rep2.uid)
            ? `sandbox_today_${c.u.uid}` : c.session(date),
          date, channel: r() < 0.8 ? 'phone' : 'whatsapp',
          partyName: partyName ?? lead.name,
          result, at: t, createdAt: t, seeded: true,
        }
        if (lead) call.leadId = lead.phone
        if (!['no_answer', 'busy', 'wrong_number'].includes(result) && r() < 0.6)
          call.contactPerson = pick(['Suresh', 'Mini', 'Rajesh', 'Anitha', 'Biju', 'Fathima', 'the owner'])
        if (result === 'interested') {
          call.followUpDate = dayBack(back - (2 + Math.floor(r() * 6)))
          if (r() < 0.4) call.remarks = pick(['Wants the scheme in writing first', 'Call after the 15th', 'Owner back next week', 'Asked for samples'])
        }
        if (result === 'not_interested') {
          if (lead && !lead.partyId) call.outcomeReason = pick(LEAD_NO)
          else { const [cat, why] = pick(SHOP_NO); call.outcomeCategory = cat; call.outcomeReason = why }
        }

        // A lead that orders becomes a shop, then and there.
        if (result === 'ordered' && lead && !lead.partyId) {
          const pid = `sb_lead_${lead.phone}`
          await db.doc(`parties/${pid}`).set({
            name: lead.name, type: 'retailer', outletType: 'general', category: 'General Store',
            phone: lead.phone, address: '', place: lead.area, district: '', state: '', pincode: '',
            pricePerPacket: 0, packetsAllocated: 0, cartonsAllocated: 0, lowStockThreshold: 0,
            status: 'prospect', addedBy: c.u.uid, addedByName: c.u.name, createdAt: t,
          })
          lead.partyId = pid; lead.partyName = lead.name; lead.status = 'converted'
          call.partyId = pid
        }
        if (result === 'ordered' && (partyId || call.partyId)) call.outcomeCategory = 'order_booked'
        if (partyId) call.partyId = partyId

        // The lead moves on, by the same rule the app uses.
        if (lead) {
          if (lead.status !== 'converted')
            lead.status = ['not_interested', 'not_a_fit', 'wrong_number'].includes(result) ? 'closed' : 'open'
          if (result === 'interested') lead.followUpDate = call.followUpDate
          else if (!['no_answer', 'busy'].includes(result)) delete lead.followUpDate
          lead.lastResult = result; lead.lastContactAt = t; lead.lastContactByName = c.u.name; lead.updatedAt = t
        }
        calls.push(call)
      }
    }
  }

  for (const l of leads.values()) await db.doc(`leads/${l.phone}`).set(l)
  // In order, so each call's call-back is made, moved or closed as it would have been.
  calls.sort((a, b) => a.at - b.at)
  let i = 0
  for (const call of calls) {
    const ref = db.doc(`remote_contacts/sb_call_${String(i++).padStart(4, '0')}`)
    await ref.set(call)
    await callBackFor(db, ref.id, call)
  }

  // Call targets: this month and last. Kiran sets Arjun's; the admin sets the rest.
  const admin = USERS.admin
  const thisMonth = todayLocal().slice(0, 7)
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1)
  const lastMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  // Every period on show: Ravi and Manoj daily, Arjun and Kiran weekly, Priya monthly.
  const TARGETS = [
    { u: USERS.rep, period: 'day', calls: 5, orders: 0, by: admin },
    { u: USERS.rep2, period: 'month', calls: 90, orders: 8, by: admin },
    { u: ARJUN, period: 'week', calls: 25, orders: 2, by: KIRAN },
    { u: USERS.manager, period: 'day', calls: 7, orders: 1, by: admin },
    { u: KIRAN, period: 'week', calls: 35, orders: 3, by: admin },
  ]
  for (const month of [lastMonth, thisMonth]) {
    for (const tg of TARGETS) {
      await db.doc(`call_targets/${tg.u.uid}_${month}`).set({
        uid: tg.u.uid, name: tg.u.name, month, period: tg.period, calls: tg.calls, orders: tg.orders,
        setByUid: tg.by.uid, setByName: tg.by.name, updatedAt: Date.now(),
      })
    }
  }
  console.log(` ${calls.length} calls, ${leads.size} leads`)
}

/**
 * Salaries for the people on the pay list, so the accountant's Salaries screen
 * (and an admin's Pay tab) has figures to read. Neha, the Accounts Assistant,
 * is who to switch the register and the salaries on for, from People as admin.
 */
async function salaries() {
  const db = getFirestore()
  const A = USERS.admin
  const PAID = [
    [USERS.rep, 24000], [USERS.rep2, 22000], [USERS.manager, 48000], [USERS.managerPlus, 52000],
    [USERS.staff, 26000], [DIVYA, 30000], [RAHUL, 28000], [NEHA, 32000],
  ]
  for (const [u, monthly] of PAID) {
    await db.doc(`salaries/${u.uid}`).set({
      uid: u.uid, adminOnly: false,
      steps: [{ from: '2026-10', monthly, by: A.uid, byName: A.name, at: Date.now() }],
    })
  }
}

async function main() {
  console.log(`\n  Rebuilding the ${PROJECT_ID} world…`)
  // A line per step, so a slow or stuck emulator shows where it stopped.
  const t0 = Date.now()
  const step = async (name, fn) => {
    process.stdout.write(`    ${name}…`)
    await fn()
    console.log(` ${((Date.now() - t0) / 1000).toFixed(0)}s`)
  }
  await step('clearing', resetWorld)
  await step('accounts and parties', seedWorld)
  await step('stock, products, beats, targets', sandboxExtras)
  await step('four months of field work', recentMonth)
  await step('a day closed by the system', autoClosedDay)
  await step('a week of manager activity', managerWeek)
  await step('a week in the office', officeWeek)
  await step('four weeks of office work', officeHistory)
  await step('tasks for every filter', taskShowcase)
  await step('calls, leads, call-backs and call targets', callFunnel)
  await step('salaries', salaries)
  await closeAdmin()

  console.log('\n  Signed-out and ready. Every account uses the same password.\n')
  for (const [key, u] of Object.entries(USERS)) {
    console.log(`    ${key.padEnd(PAD)}  ${u.email.padEnd(24)} ${u.phone}  ${u.role}`)
  }
  console.log(`    ${'rep3'.padEnd(PAD)}  ${ARJUN.email.padEnd(24)} ${ARJUN.phone}  ${ARJUN.role}  (sandbox only)`)
  console.log(`    ${'super'.padEnd(PAD)}  ${SUPER.email.padEnd(24)} ${SUPER.phone}  ${SUPER.role}  (sandbox only)`)
  console.log(`    ${'manager3'.padEnd(PAD)}  ${KIRAN.email.padEnd(24)} ${KIRAN.phone}  ${KIRAN.role}  (sandbox only)`)
  console.log(`    ${'office1'.padEnd(PAD)}  ${DIVYA.email.padEnd(24)} ${DIVYA.phone}  ${DIVYA.role}  (sandbox only)`)
  console.log(`    ${'office2'.padEnd(PAD)}  ${RAHUL.email.padEnd(24)} ${RAHUL.phone}  ${RAHUL.role}  (sandbox only)`)
  console.log(`    ${'office3'.padEnd(PAD)}  ${NEHA.email.padEnd(24)} ${NEHA.phone}  ${NEHA.role}  (sandbox only, no manager)`)
  console.log(`\n    password  ${PASSWORD}`)
  console.log('\n  Either the email or the mobile number signs them in.')
  console.log('\n  App: http://127.0.0.1:5174')
  console.log('\n  Fuel rate is ₹4.50/km, so fuel is claimed as a distance.')
  console.log('  Three reps (Ravi, Priya, Arjun) on three beats, with the last 30 days')
  console.log('  worked: visits in different areas, orders in both products, targets for')
  console.log('  this month and last, expenses on most days. Reports, then Monitor reps:')
  console.log('  End of day, or Report for the graph.')
  console.log('\n  Office staff: staff (Sana) reports to manager and has a week of office days —')
  console.log('  end-of-day notes, a blocker, a day never ended, and work logged as she went.')
  console.log('  As manager: Reports → Monitor office staff (pick Week). As staff: start the')
  console.log('  day, "Log what I did", then End day with a note.')
  console.log('  Closing: as manager, the To close tile has her Done work; Tasks → My team')
  console.log('  → Closed shows what was closed this week, with Excel and PDF.')
  console.log('  Reports → Office work report: a month of charts for Sana and Divya.')
  console.log('\n  Task filters: as manager, Tasks → My team → Person (Sana, Divya, Rahul, each')
  console.log('  with open and overdue counts); the Overdue chip (late work from any date, back')
  console.log('  six weeks); Calendar (‹ › for last and next month). As admin, Everyone adds')
  console.log('  Neha, who has no manager. As staff (Sana): "Still open from earlier" on the')
  console.log('  work screen; "Instagram reel script" today has two files, a comment and a link.')
  console.log('  As manager3 (Kiran, no office team): Tasks shows his own work only, one overdue.')
  console.log('\n  Field-only manager: manager3 (Kiran) has Arjun under them and no office')
  console.log('  staff, so their Overview has no Office work section. Arjun\'s leave request')
  console.log('  waits on Kiran, not on Manoj.')
  console.log('\n  Multi-product orders: a third product, Hand & Facial Wipes, is in stock.')
  console.log('  Sign in as rep, start the day, Log a visit → Anand Stores → Book an order,')
  console.log('  and tick Baby Wet Wipes 72s and Hand & Facial Wipes together. The last 45')
  console.log('  days already have visits that ordered both; tick several products under')
  console.log('  Products in Reports, or in Monitor reps → Report, to read them together.')
  console.log('\n  Calls: five weeks of calls for Ravi, Priya, Arjun, Manoj and Kiran, to shops')
  console.log('  and to leads, answered or not. Reports → Calls (admin or manager) for the')
  console.log('  funnel. Planner → Targets sets call targets: daily, weekly, monthly or none')
  console.log('  (Ravi and Manoj daily, Arjun and Kiran weekly, Priya monthly). As manager3 (Kiran): My tasks has Arjun\'s')
  console.log('  call-backs, some overdue; Log the call opens the lead. As rep, start the day')
  console.log('  and Log a call or message: the leads list, call-back days and a new number.')
  console.log('  Re-seed at any time without restarting: npm run sandbox:reseed\n')
}

main().catch(err => {
  console.error('\n  Could not build the sandbox world.')
  console.error('  Are the emulators up? This script expects to run inside')
  console.error('  `firebase emulators:exec` — use `npm run sandbox`.\n')
  console.error(err)
  process.exit(1)
})
