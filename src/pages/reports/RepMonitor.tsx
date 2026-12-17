import { Icon } from '../../components/icons'
import { useState, useEffect, useMemo } from 'react'
import { isFieldStaff } from '../../auth/permissions'
import { collection, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import {
  AppUser, OutletVisit, DutySession, WorkPlan, SalesRoute, SalesTarget,
  UnifiedAllocation, OutletType, OUTLET_TYPE_LABEL, ExpenseEntry, Party, Product, Holiday,
  LeaveRecord, dailyTargetFor, packetsOrderedOn, dateOfMs, routePlaces, productDailyTargets, productMatcher, prodsLabel,
} from '../../types'
import { dayOf, statusOf, summaryOf, Summary } from '../../attendance/attendance'
import { useTheme } from '../../context/ThemeContext'
import { useCanSee } from '../../data/team'
import { useAuth } from '../../context/AuthContext'
import CustomSelect from '../../components/CustomSelect'
import DateInput from '../../components/DateInput'
import DayPicker, { HolidayNote } from '../../components/DayPicker'
import WeekPicker from '../../components/WeekPicker'
import FieldReport from '../admin/FieldReport'
import { FilterBox } from '../../components/FilterBox'
import { usePaged } from '../../components/Pager'
import { PageHeader, Eyebrow, EmptyState, Note, TabBar, GhostButton } from '../../components/ui'
import RankedBars from '../../components/RankedBars'
import { localDateStr, localMonthStr, isSunday } from '../../utils/date'
import { pathLengthKm } from '../../device/location'

interface Props {
  onBack: () => void
  /** Which tab to open on — the dashboard's rep rows open Field activity. */
  initialTab?: Tab
  /** Field activity opened already filtered to one person. */
  initialWho?: string
}

type RangeMode = 'day' | 'week' | 'month' | 'custom'
type Outcome = 'all' | 'met' | 'missed' | 'untargeted'
type Tab = 'eod' | 'field' | 'report'
type ReportRange = 'day' | 'week' | 'month' | 'custom'
type Rank = 'packets' | 'orders' | 'value'
const RANK_TITLE: Record<Rank, string> = {
  packets: 'Packets ordered', orders: 'Orders placed', value: 'Order value',
}
const RANK_CHIP: Record<Rank, string> = {
  packets: 'Packets', orders: 'Orders placed', value: 'Order value',
}
const RANK_FORMAT: Record<Rank, (n: number) => string> = {
  packets: n => `${n.toLocaleString('en-IN')} pkts`,
  orders: n => `${n.toLocaleString('en-IN')} order${n === 1 ? '' : 's'}`,
  value: n => `₹${n.toLocaleString('en-IN')}`,
}

/**
 * One rep over the report's range — everything the table shows and the graph
 * ranks, worked out once so the two cannot disagree.
 */
export interface RepWeek {
  uid: string
  name: string
  /** Where they actually went: the places of the shops they punched into. */
  areas: string[]
  visits: number
  shops: number
  daysWorked: number
  orders: number
  packets: number
  value: number
  /** Sum of the days' targets in range, or null when no day carried one. */
  target: number | null
  daysTargeted: number
  daysMet: number
  meterKm: number
  expenses: number
  /** Attendance over the window, as the register reads it. */
  att: Summary
}

/**
 * One card per rep per day — the end of a day, said in six lines.
 *
 * The reports that existed answer different questions. Field activity is a
 * drill-down: one rep's day opened up, every remark and meter reading in it.
 * The sales report is a grid: totals per person over a range, for export. What
 * neither does is let somebody scan a week and see which days landed, which is
 * the question a manager actually opens the app with.
 *
 * So this is deliberately not another grid. A card is a fixed shape, and a
 * fixed shape can be read at a glance and compared with the one under it — the
 * whole value is in the sameness. Nothing here is computed that is not already
 * recorded somewhere else; it is the same facts, arranged to be scanned.
 */

/** Monday of the week containing `d`. */
function mondayOf(d: string): string {
  const x = new Date(d + 'T00:00:00')
  x.setDate(x.getDate() - (x.getDay() === 0 ? 6 : x.getDay() - 1))
  return localDateStr(x)
}

function addDays(d: string, n: number): string {
  const x = new Date(d + 'T00:00:00')
  x.setDate(x.getDate() + n)
  return localDateStr(x)
}

function lastDayOfMonth(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return localDateStr(new Date(y, m, 0))
}

function eachDay(from: string, to: string): string[] {
  const out: string[] = []
  let cur = from
  // A guard rather than trust: a custom range is two text inputs, and a
  // mistyped year should produce a short answer rather than a hung tab.
  let guard = 0
  while (cur <= to && guard++ < 200) { out.push(cur); cur = addDays(cur, 1) }
  return out
}

/** "Mon 12 Oct" — short enough to sit in a range. */
const shortDay = (d: string) =>
  new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })

const longDay = (d: string) =>
  new Date(d + 'T00:00:00').toLocaleDateString('en-IN',
    { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' })

/** dd/mm/yyyy — the way a date is written on paper here. */
const plainDate = (d: string) => {
  const [y, m, dd] = d.split('-')
  return `${dd}/${m}/${y}`
}

/** One rep's one day, with everything the card shows already worked out. */
interface Eod {
  uid: string
  name: string
  date: string
  /** The beat assigned, and the areas it covers. Absent when nobody assigned one. */
  routeName?: string
  routePlaces: string[]
  /** The holiday's name when the day was one. */
  holiday?: string
  shops: number
  byType: { type: OutletType; n: number }[]
  target: number | null
  packets: number
  orders: number
  /**
   * The day's target a product at a time, each against what was ordered of it.
   * A month set before products had their own figures has no split, and reads
   * as one "All products" tile with the day's total, as the card always did.
   * Empty when no target was set. A product set at nought is not a target and
   * is left out.
   */
  products: { id: string; name: string; target: number; packets: number; orders: number }[]
  /** How many of those products reached their figure. */
  metCount: number
  /** Whether they started the day at all — a card with no session says so. */
  present: boolean
  /**
   * Where the day stands — the same reading Field activity gives. A card for a
   * day still open is a running total, not an end of day, and must say so: its
   * meter has no closing reading yet, and its target is not missed yet.
   */
  day: 'not_started' | 'out' | 'finished' | 'auto_closed'
  startAt?: number
  endAt?: number
  /**
   * What the odometer said. Null whenever there is no reading to give — no
   * session, a broken meter, no vehicle, or a day closed automatically with no
   * closing reading — and the card says "Nil" rather than guessing.
   */
  meterKm: number | null
  /**
   * Straight-line kilometres through the day's stops: where it started, each
   * shop punched into in order, where it finished.
   *
   * Not a road distance and not claimed as one. Nothing records which roads
   * anybody took, so this is the shortest the day could have been — a floor
   * under the meter, never a substitute for it. Null when there are fewer
   * than two positions to join.
   */
  visitKm: number | null
  /** What the rep claimed for the day, if anything. */
  expense: { total: number; allowance: number; fuel: number; other: number } | null
  /** A fuel claim above what the meter said — the one worth a second look. */
  fuelAboveMeter: boolean
  /** The day's attendance in words — absent, on leave, appeal waiting — for a card with no session. */
  att: { text: string; tone: 'good' | 'warn' | 'off' | 'muted' }
}

export default function RepMonitor({ onBack, initialTab, initialWho }: Props) {
  const { t } = useTheme()

  const [repsRaw, setReps] = useState<AppUser[]>([])
  const [visitsRaw, setVisits] = useState<OutletVisit[]>([])
  const [sessionsRaw, setSessions] = useState<DutySession[]>([])
  const [plans, setPlans] = useState<WorkPlan[]>([])
  const [routes, setRoutes] = useState<SalesRoute[]>([])
  /** Declared holidays, so a day off reads as one on the cards and in the report. */
  const [holidays, setHolidays] = useState<Holiday[]>([])
  const holidayOn = useMemo(() => new Map(holidays.map(h => [h.date, h.name])), [holidays])
  const [targetsRaw, setTargets] = useState<SalesTarget[]>([])
  const [allocationsRaw, setAllocations] = useState<UnifiedAllocation[]>([])
  // A manager sees their own team here: their reportees, staff nobody is
  // assigned to yet, and themselves; never another manager or their people.
  // Admins see everyone. See canSee in data/team.ts.
  const seesViewer = useAuth().appUser
  const sees = useCanSee(seesViewer)
  const reps = useMemo(() => repsRaw.filter((x: any) => sees(x.uid)), [repsRaw, sees])
  const visits = useMemo(() => visitsRaw.filter((x: any) => sees(x.uid)), [visitsRaw, sees])
  const sessions = useMemo(() => sessionsRaw.filter((x: any) => sees(x.uid)), [sessionsRaw, sees])
  const targets = useMemo(() => targetsRaw.filter((x: any) => sees(x.uid)), [targetsRaw, sees])
  const allocations = useMemo(() => allocationsRaw.filter((x: any) => (!x.createdBy || sees(x.createdBy))), [allocationsRaw, sees])
  const [expenses, setExpenses] = useState<ExpenseEntry[]>([])
  const [leaves, setLeaves] = useState<LeaveRecord[]>([])
  const [parties, setParties] = useState<Party[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [readError, setReadError] = useState<string | null>(null)
  /**
   * Ranged reads still owed their first answer. Until it reaches zero the
   * figures on screen are part-loaded — fine to watch fill in, wrong to
   * freeze into a PDF, so the download waits for it.
   */
  const [pending, setPending] = useState(0)

  // Opens on the first tab, Field activity, unless asked for another.
  const [tab, setTab] = useState<Tab>(initialTab ?? 'field')

  // ── the report's own filters ───────────────────────────────────────────────
  // Separate from the end-of-day ones above, so moving between the tabs does not
  // drag one view's window into the other.
  const [rMode, setRMode] = useState<ReportRange>('week')
  const [rWeekStart, setRWeekStart] = useState(mondayOf(localDateStr()))
  const [rDay, setRDay] = useState(localDateStr())
  const [rMonth, setRMonth] = useState(localMonthStr())
  const [rFrom, setRFrom] = useState(addDays(localDateStr(), -6))
  const [rTo, setRTo] = useState(localDateStr())
  /** '' means every product. */
  /** Products picked for the report; none means all of them. */
  const [rProducts, setRProducts] = useState<string[]>([])
  const rProduct = rProducts.length ? rProducts : undefined
  const rProductLabel = rProduct ? prodsLabel(rProducts, products) : 'All products'
  const inRProduct = productMatcher(rProduct)
  const [rBeat, setRBeat] = useState('')
  const [rank, setRank] = useState<Rank>('packets')
  /** The PDF is being built; the button says so and is not pressed twice. */
  const [pdfBusy, setPdfBusy] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  /** Reps whose full list of areas is open in the table. */
  const [openAreas, setOpenAreas] = useState<Set<string>>(new Set())

  // ── filters ───────────────────────────────────────────────────────────────
  const [mode, setMode] = useState<RangeMode>('day')
  /**
   * The last day that could have been worked, not literally today.
   *
   * Opening on a Sunday meant opening on a day with no target on it by
   * definition — every card read "No target" and the screen looked broken on
   * one day in seven. A monitor should open on the last day there was
   * something to monitor.
   */
  const [day, setDay] = useState(() => {
    let d = localDateStr()
    while (isSunday(d)) d = addDays(d, -1)
    return d
  })
  const [weekStart, setWeekStart] = useState(mondayOf(localDateStr()))
  const [month, setMonth] = useState(localMonthStr())
  const [customFrom, setCustomFrom] = useState(addDays(localDateStr(), -6))
  const [customTo, setCustomTo] = useState(localDateStr())
  const [who, setWho] = useState('')
  const [beat, setBeat] = useState('')
  const [outcome, setOutcome] = useState<Outcome>('all')
  /** Sundays and days nobody worked are noise until somebody asks for them. */
  const [showQuiet, setShowQuiet] = useState(false)

  const [eodFrom, eodTo] = useMemo((): [string, string] => {
    if (mode === 'day') return [day, day]
    if (mode === 'week') return [weekStart, addDays(weekStart, 6)]
    if (mode === 'month') return [`${month}-01`, lastDayOfMonth(month)]
    return customFrom <= customTo ? [customFrom, customTo] : [customTo, customFrom]
  }, [mode, day, weekStart, month, customFrom, customTo])

  /**
   * The report's window. A week is Monday to Saturday, matching the planner,
   * which treats Sunday as off — a weekly report that counted Sundays would
   * divide the same work by a different number of days than the targets were.
   */
  const [repFrom, repTo] = useMemo((): [string, string] => {
    if (rMode === 'week') return [rWeekStart, addDays(rWeekStart, 5)]
    if (rMode === 'day') return [rDay, rDay]
    if (rMode === 'month') return [`${rMonth}-01`, lastDayOfMonth(rMonth)]
    return rFrom <= rTo ? [rFrom, rTo] : [rTo, rFrom]
  }, [rMode, rDay, rWeekStart, rMonth, rFrom, rTo])

  // One set of listeners, pointed at whichever window is on screen.
  const [from, to] = tab === 'report' ? [repFrom, repTo] : [eodFrom, eodTo]

  useEffect(() => {
    const u1 = onSnapshot(collection(db, 'users'), s =>
      setReps(s.docs.map(d => ({ uid: d.id, ...d.data() } as AppUser))
        .filter(u => u.status === 'approved'
          && isFieldStaff(u))
        .sort((a, b) => a.name.localeCompare(b.name))))
    const u2h = onSnapshot(collection(db, 'holidays'), s =>
      setHolidays(s.docs.map(d => ({ id: d.id, ...d.data() } as Holiday))))
    const u2 = onSnapshot(collection(db, 'sales_routes'), s =>
      setRoutes(s.docs.map(d => ({ id: d.id, ...d.data() } as SalesRoute))))
    // For the report: where a visited shop is, and the products to filter by.
    const u2p = onSnapshot(collection(db, 'parties'), s =>
      setParties(s.docs.map(d => ({ id: d.id, ...d.data() } as Party))))
    const u2q = onSnapshot(collection(db, 'products'), s =>
      setProducts(s.docs.map(d => ({ id: d.id, ...d.data() } as Product))
        .filter(x => x.active).sort((a, b) => a.name.localeCompare(b.name))))
    return () => { u1(); u2(); u2h(); u2p(); u2q() }
  }, [])

  useEffect(() => {
    if (tab === 'field') return
    setReadError(null)
    setPending(7)
    /** Wraps a listener so its first answer, good or bad, counts it as arrived. */
    const first = () => {
      let done = false
      return () => { if (!done) { done = true; setPending(n => Math.max(0, n - 1)) } }
    }
    const fail = (what: string, arrived: () => void) => (err: any) => {
      arrived()
      setReadError(err?.code === 'permission-denied'
        ? 'Firestore turned down a read. The deployed rules may be older than this build.'
        : `Could not load ${what}.`)
    }

    /**
     * Each collection by the field it is dated on, which is not the same field
     * in each. A visit and a session carry a `date` string; an order carries
     * `createdAt`, a timestamp — and that is the one a day's orders are counted
     * by, so it is bounded by the day's edges in milliseconds rather than by a
     * string compare that would not work on it.
     */
    const fromMs = new Date(from + 'T00:00:00').getTime()
    const toMs = new Date(to + 'T23:59:59.999').getTime()

    // Targets live one document per rep-month, so a range is asked for by the
    // months it touches rather than by its days.
    const months = [...new Set(eachDay(from, to).map(d => d.slice(0, 7)))].slice(0, 12)

    const arrived = Array.from({ length: 7 }, first)
    const unsubs = [
      onSnapshot(
        query(collection(db, 'outlet_visits'), where('date', '>=', from), where('date', '<=', to)),
        s => { arrived[0](); setVisits(s.docs.map(d => ({ id: d.id, ...d.data() } as OutletVisit))) },
        fail('the visits', arrived[0]),
      ),
      onSnapshot(
        query(collection(db, 'duty_sessions'), where('date', '>=', from), where('date', '<=', to)),
        s => { arrived[1](); setSessions(s.docs.map(d => ({ id: d.id, ...d.data() } as DutySession))) },
        fail('the days', arrived[1]),
      ),
      onSnapshot(
        query(collection(db, 'work_plans'), where('date', '>=', from), where('date', '<=', to)),
        s => { arrived[2](); setPlans(s.docs.map(d => ({ id: d.id, ...d.data() } as WorkPlan))) },
        fail('the beats assigned', arrived[2]),
      ),
      onSnapshot(
        query(collection(db, 'allocations_v2'),
          where('createdAt', '>=', fromMs), where('createdAt', '<=', toMs)),
        s => { arrived[3](); setAllocations(s.docs.map(d => ({ id: d.id, ...d.data() } as UnifiedAllocation))) },
        fail('the orders', arrived[3]),
      ),
      onSnapshot(
        query(collection(db, 'sales_targets'), where('month', 'in', months)),
        s => { arrived[4](); setTargets(s.docs.map(d => ({ id: d.id, ...d.data() } as SalesTarget))) },
        fail('the targets', arrived[4]),
      ),
      // Dated by the day the money was spent, a string, like visits.
      onSnapshot(
        query(collection(db, 'expense_entries'), where('date', '>=', from), where('date', '<=', to)),
        s => { arrived[5](); setExpenses(s.docs.map(d => ({ id: d.id, ...d.data() } as ExpenseEntry))) },
        fail('the expenses', arrived[5]),
      ),
      // Leave and automatic absences, so a rep who did not work says why.
      onSnapshot(
        query(collection(db, 'leave_records'), where('date', '>=', from), where('date', '<=', to)),
        s => { arrived[6](); setLeaves(s.docs.map(d => ({ id: d.id, ...d.data() } as LeaveRecord))) },
        fail('the leave', arrived[6]),
      ),
    ]
    return () => unsubs.forEach(u => u())
  }, [from, to, tab])

  // ── one card per rep per day ───────────────────────────────────────────────
  const cards = useMemo((): Eod[] => {
    const days = eachDay(from, to)
    const people = who ? reps.filter(r => r.uid === who) : reps
    const out: Eod[] = []

    for (const date of days) {
      for (const r of people) {
        const plan = plans.find(p => p.uid === r.uid && p.date === date)
        const route = plan?.routeId ? routes.find(x => x.id === plan.routeId) : undefined
        // A beat filter asks about the beat that was assigned, so a day with no
        // beat on it cannot match one and is not offered as though it might.
        if (beat && plan?.routeId !== beat) continue

        // Abandoned visits are left out. They are a form somebody opened and
        // walked away from, and counting them would make a day look worked.
        const theirs = visits.filter(v =>
          v.uid === r.uid && v.date === date && v.status !== 'abandoned')
        const counts = new Map<OutletType, number>()
        theirs.forEach(v => counts.set(v.outletType, (counts.get(v.outletType) ?? 0) + 1))

        const targetDoc = targets.find(x =>
          x.uid === r.uid && x.month === date.slice(0, 7))
        const target = dailyTargetFor(targetDoc, date)
        const packets = packetsOrderedOn(allocations as any, r.uid, date)
        const dayOrders = allocations.filter(a =>
          a.createdBy === r.uid && a.status !== 'cancelled'
          && a.createdAt && dateOfMs(a.createdAt) === date)
        const orders = dayOrders.length
        // A target a product at a time, so a day that sold plenty of one
        // product and none of another does not read as a met day.
        const split = productDailyTargets(targetDoc, date)
        const tiles: Eod['products'] = split
          ? Object.entries(split)
              .filter(([, n]) => n > 0)
              .map(([id, n]) => ({
                id,
                name: products.find(x => x.id === id)?.name
                  || (dayOrders.find(a => a.productId === id) as any)?.productName
                  || 'A product',
                target: n,
                packets: packetsOrderedOn(allocations as any, r.uid, date, [id]),
                orders: dayOrders.filter(a => a.productId === id).length,
              }))
              .sort((a, b) => a.name.localeCompare(b.name))
          : target !== null && target > 0
            ? [{ id: 'all', name: 'All products', target, packets, orders }]
            : []
        const metCount = tiles.filter(x => x.packets >= x.target).length
        const allMet = tiles.length > 0 && metCount === tiles.length
        const session = sessions.find(s => s.uid === r.uid && s.date === date)
        const present = !!session

        const meterKm = session
          && (session.odometerStatus ?? 'recorded') === 'recorded'
          && typeof session.claimedDistanceKm === 'number'
          ? session.claimedDistanceKm
          : null

        // The day's positions, in the order they happened. A stop without a
        // fix is left out rather than guessed at.
        const points = [
          ...(session?.startLocation ? [session.startLocation] : []),
          ...theirs
            .filter(v => v.punchInLocation)
            .sort((a, b) => a.punchInAt - b.punchInAt)
            .map(v => v.punchInLocation!),
          ...(session?.endLocation && !session.autoClosed ? [session.endLocation] : []),
        ]
        const visitKm = points.length >= 2
          ? Math.round(pathLengthKm(points) * 10) / 10
          : null

        const spent = expenses.filter(e => e.userId === r.uid && e.date === date)
        const sum = (f: (e: ExpenseEntry) => boolean) =>
          Math.round(spent.filter(f).reduce((n, e) => n + (e.amount || 0), 0) * 100) / 100
        const expense = spent.length === 0 ? null : {
          total: sum(() => true),
          allowance: sum(e => e.type === 'allowance'),
          fuel: sum(e => e.type === 'variable' && e.category === 'fuel'),
          other: sum(e => e.type === 'variable' && e.category !== 'fuel'),
        }
        const fuelAboveMeter = spent.some(e =>
          e.category === 'fuel' && typeof e.distanceKm === 'number'
          && typeof (e.meterKm ?? meterKm) === 'number'
          && e.distanceKm > (e.meterKm ?? meterKm)!)

        /**
         * A day nobody expected anything of and nothing happened on.
         *
         * `target === null` is part of it, and that is the important part: a
         * day somebody set a figure for and then nothing was delivered on is
         * the most important card on this screen, not a quiet one. Without it
         * the days worth looking at were exactly the days being hidden.
         *
         * A Sunday is quiet unless a target says otherwise, for the same
         * reason — if somebody put a number on a Sunday they meant it.
         */
        const expected = target !== null
        const happened = present || theirs.length > 0 || packets > 0
        /**
         * Quiet: nothing was asked of the day and nothing happened on it.
         *
         * A Sunday was hidden on the first half alone — no target, so quiet —
         * which made a rep who actually worked a Sunday invisible to the
         * manager monitoring them. That is the least quiet Sunday there is.
         * So a day only goes quiet when nothing happened as well, and on a
         * weekday also only when no beat was assigned: a day somebody planned
         * and nobody showed up for is worth seeing.
         */
        // Absent, on leave, asked for leave: a working day somebody missed is
        // never quiet — the day's picture is who worked, and who did not and why.
        const att = dayOf(r.uid, date, localDateStr(), sessions, leaves, holidayOn)
        const missedDay = ['absent', 'half', 'leave', 'requested'].includes(att.mark)
        const quiet = !expected && !happened && !missedDay && (isSunday(date) || holidayOn.has(date) || !plan)
        if (!showQuiet && quiet) continue

        // Met means every product with a target reached it, as the card says.
        if (outcome === 'met' && !allMet) continue
        const day: Eod['day'] = !session ? 'not_started'
          : session.autoClosed ? 'auto_closed'
          : session.endAt ? 'finished' : 'out'
        // A day still open is not short yet — it has hours left in it.
        if (outcome === 'missed' && !(tiles.length > 0 && !allMet && day !== 'out')) continue
        if (outcome === 'untargeted' && tiles.length > 0) continue

        out.push({
          uid: r.uid, name: r.name, date,
          routeName: plan?.routeName,
          routePlaces: route ? routePlaces(route) : [],
          holiday: holidayOn.get(date),
          shops: theirs.length,
          byType: [...counts.entries()]
            .map(([type, n]) => ({ type, n }))
            .sort((a, b) => b.n - a.n),
          target, packets, orders, products: tiles, metCount, present,
          day, startAt: session?.startAt, endAt: session?.endAt,
          meterKm, visitKm, expense, fuelAboveMeter,
          att: statusOf(att),
        })
      }
    }
    // Newest day first, people alphabetical inside it.
    return out.sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name))
  }, [from, to, reps, who, beat, outcome, showQuiet, visits, sessions, plans, routes,
      targets, allocations, expenses, holidayOn, leaves, products])

  // Ten cards a page; the page's cards are grouped by day.
  const cardPage = usePaged(cards)
  const byDay = useMemo(() => {
    const m = new Map<string, Eod[]>()
    cardPage.shown.forEach(c => { if (!m.has(c.date)) m.set(c.date, []); m.get(c.date)!.push(c) })
    return [...m.entries()]
  }, [cardPage.shown])

  /**
   * The report: one row per rep over the window, every figure from the same
   * pass.
   *
   * The product filter narrows what a product can be said to own — the
   * packets, their value, the targets and the days met — and nothing else.
   * A visit, a kilometre or a bus fare is not "of" a product, so filtering
   * those would be inventing a split the data does not have.
   *
   * The beat filter narrows the days: a day counts for a rep only when that
   * beat was the one assigned to them, which is the only way "how did Beach
   * Road go" has an answer when the same person works three beats a week.
   */
  /** The figure the graph ranks by, and the table sorts by. */
  const rankValue = (r: RepWeek) =>
    rank === 'packets' ? r.packets : rank === 'orders' ? r.orders : r.value

  const report = useMemo((): RepWeek[] => {
    if (tab !== 'report') return []
    // Up to today and no further. A month still under way is measured against
    // the days that have happened: holding a rep to the 30th on the 18th makes
    // every rep look a third short and every future day look missed.
    const today = localDateStr()
    const days = eachDay(repFrom, repTo).filter(d => d <= today)
    const placeOf = new Map(parties.map(pt => [pt.id!, pt.place || '']))

    return reps.map(r => {
      const planOn = (d: string) => plans.find(pl => pl.uid === r.uid && pl.date === d)
      const inScope = (d: string) => !rBeat || planOn(d)?.routeId === rBeat
      const scoped = days.filter(inScope)
      const inDays = new Set(scoped)

      const theirVisits = visits.filter(v =>
        v.uid === r.uid && inDays.has(v.date) && v.status !== 'abandoned')
      const theirOrders = allocations.filter(a =>
        a.createdBy === r.uid && a.status !== 'cancelled' && a.createdAt
        && inDays.has(dateOfMs(a.createdAt))
        && inRProduct(a.productId))
      const theirSessions = sessions.filter(se => se.uid === r.uid && inDays.has(se.date))
      const theirSpend = expenses.filter(e => e.userId === r.uid && inDays.has(e.date))
      // Attendance over the whole window, beat or not: it is the person's.
      const att = summaryOf(days.map(d => dayOf(r.uid, d, today, sessions, leaves, holidayOn)))

      // Targets and days met, a day at a time, for the product in question.
      let target = 0
      let daysTargeted = 0
      let daysMet = 0
      for (const d of scoped) {
        if (holidayOn.has(d)) continue
        const t = targets.find(x => x.uid === r.uid && x.month === d.slice(0, 7))
        const goal = rProduct
          ? rProduct.reduce<number | null>((n, id) => {
              const v = productDailyTargets(t, d)?.[id]
              return typeof v === 'number' ? (n ?? 0) + v : n
            }, null)
          : dailyTargetFor(t, d)
        if (goal === null || goal <= 0) continue
        target += goal
        daysTargeted++
        const did = packetsOrderedOn(allocations as any, r.uid, d, rProduct)
        if (did >= goal) daysMet++
      }

      // One entry per place, however it was typed: "Kadavanthra" and
      // "kadavanthra " are the same place. Genuinely different spellings are
      // left apart — merging those would be guessing which place was meant.
      // Shown as its tidiest spelling: the one typed most, and on a tie the
      // one with a capital — not whichever visit happened to come first.
      const byKey = new Map<string, Map<string, number>>()
      theirVisits.forEach(v => {
        const raw = (placeOf.get(v.partyId) ?? '').trim().replace(/\s+/g, ' ')
        if (!raw) return
        const key = raw.toLowerCase()
        const seen = byKey.get(key) ?? new Map<string, number>()
        seen.set(raw, (seen.get(raw) ?? 0) + 1)
        byKey.set(key, seen)
      })
      const capital = (x: string) => (x[0] !== x[0].toLowerCase() ? 1 : 0)
      const areas = [...byKey.values()]
        .map(seen => [...seen.entries()]
          .sort((a, b) => b[1] - a[1] || capital(b[0]) - capital(a[0]) || a[0].localeCompare(b[0]))[0][0])
        .sort((a, b) => a.localeCompare(b))

      return {
        uid: r.uid,
        name: r.name,
        areas,
        visits: theirVisits.length,
        shops: new Set(theirVisits.map(v => v.partyId)).size,
        daysWorked: theirSessions.length,
        orders: theirOrders.length,
        packets: theirOrders.reduce((n, a) => n + (a.packets || 0), 0),
        value: Math.round(theirOrders.reduce((n, a) => n + (a.totalAmount || 0), 0)),
        target: daysTargeted > 0 ? target : null,
        daysTargeted,
        daysMet,
        meterKm: Math.round(theirSessions.reduce((n, se) =>
          n + ((se.odometerStatus ?? 'recorded') === 'recorded' && typeof se.claimedDistanceKm === 'number'
            ? se.claimedDistanceKm : 0), 0)),
        expenses: Math.round(theirSpend.reduce((n, e) => n + (e.amount || 0), 0) * 100) / 100,
        att,
      }
    })
    // The table reads in the graph's order, so the two say the same thing in
    // the same sequence.
    .sort((a, b) => (rankValue(b) - rankValue(a))
      || a.name.localeCompare(b.name))
  }, [tab, repFrom, repTo, reps, plans, visits, allocations, sessions, expenses, targets,
      parties, rProducts, rBeat, rank, holidayOn, leaves])
  const reportPage = usePaged(report)

  /**
   * The report as a PDF, with whatever filters are on screen — the file says
   * which, so it still makes sense once it has left the app.
   */
  const downloadPdf = async () => {
    setPdfBusy(true)
    setPdfError(null)
    try {
      const { downloadRepReportPdf } = await import('./repReportPdf')
      const counted = repTo > localDateStr() ? ' · counted up to today' : ''
      await downloadRepReportPdf(report, {
        period: (repFrom === repTo ? shortDay(repFrom) : `${shortDay(repFrom)} – ${shortDay(repTo)}`)
          + (rMode === 'week' ? ' · Monday to Saturday' : '') + counted,
        product: rProductLabel,
        beat: rBeat ? routes.find(x => x.id === rBeat)?.name ?? 'One beat' : 'Any beat',
        rankTitle: RANK_TITLE[rank],
        rankValue,
        rankFormat: RANK_FORMAT[rank],
        from: repFrom,
        to: repTo,
      })
    } catch (e) {
      console.error('[RepMonitor] PDF failed', e)
      setPdfError('The PDF could not be made. Try again, or check the connection if this keeps happening.')
    } finally {
      setPdfBusy(false)
    }
  }

  /** Who is first — more than one when they are level. Nobody, when nothing was ordered. */
  const leaders = useMemo(() => {
    const top = report.length ? rankValue(report[0]) : 0
    return top > 0 ? report.filter(r => rankValue(r) === top) : []
  }, [report, rank])

  const tally = useMemo(() => ({
    met: cards.filter(c => c.products.length > 0 && c.metCount === c.products.length).length,
    missed: cards.filter(c => c.products.length > 0 && c.metCount < c.products.length && c.day !== 'out').length,
    untargeted: cards.filter(c => c.products.length === 0).length,
  }), [cards])

  // ── chrome ────────────────────────────────────────────────────────────────
  const chip = (active: boolean) => ({
    background: 'none',
    border: `0.5px solid ${active ? t.text2 : t.border}`,
    borderRadius: 99, padding: '6px 13px', fontSize: 12, fontWeight: 400 as const,
    color: active ? t.text : t.text3, cursor: 'pointer', whiteSpace: 'nowrap' as const,
  })

  /**
   * One figure of the card, label above value, sitting beside the next.
   *
   * Across rather than down, which is what makes a stack of these scannable:
   * the same figure is in the same column on every card, so a week of them
   * reads as four columns rather than as twenty-eight lines. Wrapping is left
   * to the row — on a phone they fall into two columns and then one.
   *
   * `met` carries meaning and nothing else does. A name wants weight, not a
   * colour saying the person succeeded.
   */
  const Cell = ({ label, value, sub, tone, grow }: {
    label: string
    value: React.ReactNode
    sub?: string
    tone?: 'warn' | 'met'
    /** Route is prose and needs the room; the numbers do not. */
    grow?: boolean
  }) => (
    <div style={{ flex: grow ? '2 1 190px' : '1 1 120px', minWidth: 0 }}>
      <div style={{ fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase',
                    color: t.text3, marginBottom: 4 }}>
        {label}
      </div>
      <div style={{
        fontSize: 14, lineHeight: 1.35,
        color: tone === 'warn' ? t.warn : tone === 'met' ? t.good : t.text,
        fontWeight: tone ? 500 : 400,
      }}>
        {value}
      </div>
      {sub && (
        <div style={{ fontSize: 12, color: t.text3, marginTop: 2, lineHeight: 1.4 }}>
          {sub}
        </div>
      )}
    </div>
  )

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader
        eyebrow="Reports"
        title="Monitor field reps"
        subtitle={tab === 'eod'
          ? 'The end of each day, one card per person — what they covered and whether it met the target.'
          : tab === 'field'
            ? 'Attendance, meter readings and every outlet visit with its remarks.'
            : 'Who is leading over a stretch of days, and what sits behind it.'}
        onBack={onBack}
      />
      <TabBar<Tab>
        tabs={[
          { id: 'field', label: 'Field activity' },
          { id: 'eod', label: 'End of day' },
          { id: 'report', label: 'Report' },
        ]}
        value={tab} onChange={setTab}
      />

      {tab === 'field' && (
        <div>
          <FieldReport embedded onBack={onBack} initialWho={initialWho} />
        </div>
      )}

      {tab !== 'field' && (
      <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: 24 }}>
        {readError && <Note tone="warn">{readError}</Note>}

        {tab === 'eod' && (<>
        <FilterBox title="End of day" testId="eod-box"
          note="The dates, person, beat and outcome you pick change everything in this box.">
        {/* ── WHEN ──────────────────────────────────────────────────────── */}
        <div>
          <div style={{ marginBottom: 8 }}><Eyebrow>When</Eyebrow></div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
            {(['day', 'week', 'month', 'custom'] as RangeMode[]).map(m => (
              <button key={m} className="oc-action" onClick={() => setMode(m)} style={chip(mode === m)}>
                {m === 'day' ? 'A day' : m === 'week' ? 'A week' : m === 'month' ? 'A month' : 'A range'}
              </button>
            ))}
          </div>
          <div className="oc-wrap" style={{ gap: 12 }}>
            {mode === 'day' && (
              <div style={{ flex: 1, minWidth: 150 }}>
                <DayPicker value={day} onChange={setDay} ariaLabel="Day" />
              </div>
            )}
            {mode === 'week' && (
              <div style={{ flex: 1, minWidth: 150 }}>
                <WeekPicker value={weekStart} onChange={setWeekStart} days={7} />
              </div>
            )}
            {mode === 'month' && (
              <div style={{ flex: 1, minWidth: 150 }}>
                <DateInput type="month" value={month} onChange={setMonth} />
              </div>
            )}
            {mode === 'custom' && (
              <>
                <div style={{ flex: 1, minWidth: 140 }}>
                  <DayPicker value={customFrom} onChange={setCustomFrom} />
                </div>
                <div style={{ flex: 1, minWidth: 140 }}>
                  <DayPicker value={customTo} onChange={setCustomTo} />
                </div>
              </>
            )}
          </div>
          {(mode === 'month' || mode === 'custom') && <HolidayNote from={eodFrom} to={eodTo} />}
        </div>

        {/* ── WHO, WHICH BEAT, WHAT HAPPENED ────────────────────────────── */}
        <div className="oc-wrap" style={{ gap: 14 }}>
          <div style={{ flex: 1, minWidth: 170 }}>
            <div style={{ marginBottom: 8 }}><Eyebrow>Who</Eyebrow></div>
            <CustomSelect
              value={who} onChange={setWho}
              options={[{ value: '', label: 'Everybody' },
                ...reps.map(r => ({ value: r.uid, label: r.name }))]}
              placeholder="Everybody"
            />
          </div>
          <div style={{ flex: 1, minWidth: 170 }}>
            <div style={{ marginBottom: 8 }}><Eyebrow>Beat</Eyebrow></div>
            <CustomSelect
              value={beat} onChange={setBeat}
              options={[{ value: '', label: 'Any beat' },
                ...routes.filter(r => r.active !== false)
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map(r => ({ value: r.id!, label: r.name, sub: routePlaces(r).join(', ') }))]}
              placeholder="Any beat"
            />
          </div>
        </div>

        <div>
          <div style={{ marginBottom: 8 }}><Eyebrow>Against the target</Eyebrow></div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {([
              ['all', `Everything · ${cards.length}`],
              ['met', `Met · ${tally.met}`],
              ['missed', `Missed · ${tally.missed}`],
              ['untargeted', `No target set · ${tally.untargeted}`],
            ] as [Outcome, string][]).map(([k, label]) => (
              <button key={k} className="oc-action" onClick={() => setOutcome(k)} style={chip(outcome === k)}>
                {label}
              </button>
            ))}
          </div>
          <div style={{ marginTop: 10 }}>
            <button className="oc-action" onClick={() => setShowQuiet(v => !v)}
              aria-pressed={showQuiet}
              style={{ background: 'none', border: 'none', padding: 0, fontSize: 13,
                       color: t.text3, cursor: 'pointer' }}>
              {showQuiet ? 'Hide days nothing happened on' : 'Show days nothing happened on'}
            </button>
          </div>
        </div>

        {/* ── THE CARDS ─────────────────────────────────────────────────── */}
        {byDay.length === 0 ? (
          <EmptyState
            title="No days to show"
            body={outcome === 'all'
              ? 'Nothing was logged in this window. Widen the dates, or show the days nothing happened on.'
              : 'No day in this window matches that. Try "Everything".'}
          />
        ) : (
        <div data-testid="eod-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 18, padding: '10px 0' }}>
        {byDay.map(([date, rows]) => (
          <div key={date}>
            <div style={{ marginBottom: 10 }}>
              <Eyebrow>{longDay(date)}</Eyebrow>
              {holidayOn.has(date) && (
                <span data-testid={`holiday-${date}`} style={{ fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase',
                               color: t.off, marginLeft: 8 }}>· Holiday — {holidayOn.get(date)}</span>
              )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {rows.map(c => {
                const n = c.products.length
                const met = n > 0 && c.metCount === n
                // A day still open is not short yet: it has hours left in it.
                const open = c.day === 'out'
                const hhmm = (ms?: number) => ms
                  ? new Date(ms).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : ''
                return (
                  <div key={`${c.uid}_${c.date}`} data-testid={`eod-card-${c.uid}-${c.date}`} style={{
                    background: t.card,
                    // A card floats on its shadow (a faint edge in dark), with no
                    // outline. Every target met adds a ring in good, so the day
                    // is found at a glance; the verdict says it in words too.
                    border: `1px solid ${t.cardBorder}`,
                    // Dark themes have no shadow ('none'), and 'none' cannot be
                    // listed with a ring, so the ring stands alone there.
                    boxShadow: met
                      ? (t.shadow === 'none' ? `0 0 0 1.5px ${t.good}` : `0 0 0 1.5px ${t.good}, ${t.shadow}`)
                      : t.shadow,
                    borderRadius: 16, padding: '16px 18px',
                  }}>
                    {/* Who and when, across the top. They are identity rather
                        than figures, so they head the card instead of taking a
                        column in the row below. */}
                    <div className="oc-wrap" style={{ alignItems: 'baseline', gap: 10, marginBottom: 12 }}>
                      <span style={{ fontSize: 11, letterSpacing: '0.06em',
                                     textTransform: 'uppercase', color: t.text3 }}>
                        EOD
                      </span>
                      <span style={{ fontSize: 15, fontWeight: 500, color: t.text }}>{c.name}</span>
                      <span style={{ fontSize: 13, color: t.text3 }}>{plainDate(c.date)}</span>
                      {/* The same words Field activity uses, so the two screens agree. */}
                      <span data-testid={`eod-day-${c.uid}-${c.date}`} style={{
                        fontSize: 12, whiteSpace: 'nowrap',
                        color: c.day === 'out' || c.day === 'auto_closed' ? t.warn
                          : c.day === 'not_started' && c.att.tone === 'warn' ? t.warn
                          : c.day === 'not_started' && c.att.tone === 'off' ? t.off : t.text3,
                        fontWeight: c.day === 'out' || (c.day === 'not_started' && c.att.tone === 'warn') ? 500 : 400,
                      }}>
                        {c.day === 'out' ? `Still out · since ${hhmm(c.startAt)}`
                          : c.day === 'finished' ? `Finished · ${hhmm(c.startAt)}–${hhmm(c.endAt)}`
                          : c.day === 'auto_closed' ? `${hhmm(c.startAt)}–${hhmm(c.endAt)}`
                          // No day started: what the attendance says instead —
                          // absent, on leave, an appeal waiting, a holiday.
                          : c.att.text || 'Not started'}
                      </span>
                      {/* Said by the system, not the rep — the end time is when
                          the nightly job closed it, and no distance was claimed. */}
                      {c.day === 'auto_closed' && (
                        <span style={{
                          fontSize: 11, fontWeight: 500, color: t.warn, whiteSpace: 'nowrap',
                          border: `0.5px solid ${t.warn}`, borderRadius: 99, padding: '1px 8px',
                        }}>
                          Auto-closed
                        </span>
                      )}
                      <span style={{ flex: 1 }} />
                      {/* The verdict, in words as well as colour. Colour alone
                          is not an answer for everybody reading it. */}
                      {n === 0 ? (
                        <span data-testid={`eod-verdict-${c.uid}-${c.date}`}
                          style={{ fontSize: 12, whiteSpace: 'nowrap', color: t.text3 }}>
                          No target
                        </span>
                      ) : (
                        // A pill: filled in good when every target is met,
                        // outlined otherwise, its words in red when the day
                        // ended short on all of them.
                        <span data-testid={`eod-verdict-${c.uid}-${c.date}`} style={{
                          display: 'inline-flex', alignItems: 'center', height: 32, padding: '0 14px',
                          borderRadius: 99, fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap',
                          ...(met
                            ? { background: t.good, color: t.card }
                            : { boxShadow: `inset 0 0 0 1px ${t.border2}`,
                                color: c.metCount === 0 && !open ? t.danger : t.text }),
                        }}>
                          {met ? (n === 1 ? '✓ Target met' : '✓ All targets met')
                            : c.metCount > 0 ? `${open ? 'So far · ' : ''}${c.metCount} of ${n} targets met`
                            : open ? (n === 1 ? `So far · ${c.products[0].packets} of ${c.products[0].target}` : 'So far · none met')
                            : n === 1 ? 'Short' : 'Short on every target'}
                        </span>
                      )}
                    </div>

                    {/* One tile a product, each against its own figure. Words as
                        well as colour: Met, short, to go. */}
                    {n > 0 && (
                      // A grid, so every tile is the same width however many
                      // products there are: two share the card, and a short
                      // last row keeps the column width instead of one tile
                      // stretching across the card.
                      <div style={{ display: 'grid', gap: 10, marginBottom: 14,
                                    gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))' }}>
                        {c.products.map(p => {
                          const ok = p.packets >= p.target
                          const pct = Math.min(100, Math.round((p.packets / p.target) * 100))
                          return (
                            <div key={p.id} data-testid={`eod-product-${c.uid}-${c.date}-${p.id}`} style={{
                              minWidth: 0, boxSizing: 'border-box',
                              display: 'flex', flexDirection: 'column', gap: 8,
                              padding: '12px 14px', borderRadius: 10,
                              background: ok ? t.goodSoft : t.tint,
                            }}>
                              {/* A fixed height, so a tile with the Met badge and one
                                  without keep their figures on the same line. */}
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, height: 22 }}>
                                <span title={p.name} style={{ fontSize: 13, fontWeight: 600, color: t.text, minWidth: 0,
                                               overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {p.name}
                                </span>
                                {ok ? (
                                  <span style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap',
                                                 background: t.good, color: t.card, borderRadius: 99, padding: '2px 9px' }}>
                                    ✓ Met
                                  </span>
                                ) : (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5,
                                                 fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap',
                                                 color: open ? t.text3 : t.danger }}>
                                    {!open && <Icon name="alert" size={14} stroke={1.8} />}
                                    {open ? `${p.target - p.packets} to go` : `${p.target - p.packets} short`}
                                  </span>
                                )}
                              </div>
                              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                                <span style={{ fontSize: 26, lineHeight: '30px', fontWeight: 600, color: t.text,
                                               fontVariantNumeric: 'tabular-nums' }}>
                                  {p.packets}
                                </span>
                                <span style={{ fontSize: 13, color: t.text3, whiteSpace: 'nowrap' }}>
                                  of {p.target} packets
                                </span>
                                <span style={{ marginLeft: 'auto', fontSize: 12, color: t.text3, whiteSpace: 'nowrap' }}>
                                  {p.orders} {p.orders === 1 ? 'order' : 'orders'}
                                </span>
                              </div>
                              <div role="img" aria-label={`${p.packets} of ${p.target} packets`}
                                style={{ height: 6, borderRadius: 3, background: t.bg3, overflow: 'hidden' }}>
                                <div style={{ width: `${pct}%`, height: '100%', borderRadius: 3,
                                              background: ok ? t.good : t.mark }} />
                              </div>
                              <span style={{ fontSize: 12, color: t.text }}>
                                {!ok ? `${pct}% of the target`
                                  : p.packets === p.target ? 'Exactly on the target'
                                  : `${p.packets - p.target} over the target`}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    )}

                    <div className="oc-wrap" style={{ gap: 18, alignItems: 'flex-start' }}>
                      <Cell
                        label="Route"
                        grow
                        value={c.routeName || 'No beat assigned'}
                        sub={c.routeName && c.routePlaces.length
                          ? c.routePlaces.join(', ')
                          : undefined}
                      />
                      <Cell
                        label="Shops"
                        value={c.shops}
                        sub={c.shops === 0
                          ? undefined
                          : c.byType.map(b => `${b.n} ${OUTLET_TYPE_LABEL[b.type]}`).join(' · ')}
                      />
                      {/* The day's total, quietly: the tiles above are the verdict. */}
                      <Cell
                        label="Order placed"
                        value={`${c.packets} packets · ${c.orders} ${c.orders === 1 ? 'order' : 'orders'}`}
                      />
                    </div>

                    {/* Travel and spend, on a row of their own under a rule.
                        The row above is what was sold; this is what it took,
                        and keeping them apart is what lets either be read at a
                        glance. */}
                    <div className="oc-wrap" style={{
                      gap: 18, alignItems: 'flex-start', marginTop: 12, paddingTop: 12,
                      borderTop: `0.5px solid ${t.border}`,
                    }}>
                      <Cell
                        label="Meter"
                        value={c.day === 'out' ? '—' : c.meterKm === null ? 'Nil' : `${c.meterKm} km`}
                        sub={c.day === 'out' ? 'pending — day still open'
                          : c.day === 'auto_closed' ? 'closed automatically — no closing reading'
                          : c.meterKm === null
                            ? (c.present ? 'no reading' : 'day not started')
                            : 'on the odometer'}
                      />
                      <Cell
                        label="Between shops"
                        value={c.visitKm === null ? 'Nil' : `${c.visitKm} km`}
                        // Said on the card, because two distances side by side
                        // invite the question of why they differ — and the
                        // answer has to be where the question is asked.
                        sub={c.visitKm === null ? 'not enough positions'
                          : c.day === 'out' ? 'so far, straight line' : 'straight line, a floor'}
                      />
                      <Cell
                        label="Expenses"
                        grow
                        value={c.expense === null ? 'No' : `Yes · ₹${c.expense.total.toLocaleString('en-IN')}`}
                        sub={c.expense === null ? 'nothing claimed for the day' : [
                          c.expense.allowance ? `Allowance ₹${c.expense.allowance.toLocaleString('en-IN')}` : null,
                          c.expense.fuel ? `Fuel ₹${c.expense.fuel.toLocaleString('en-IN')}` : null,
                          c.expense.other ? `Other ₹${c.expense.other.toLocaleString('en-IN')}` : null,
                        ].filter(Boolean).join(' · ')}
                      />
                    </div>

                    {c.fuelAboveMeter && (
                      // The one combination worth a second look, said where
                      // the person monitoring will read it.
                      <div style={{ fontSize: 12, color: t.warn, marginTop: 10, lineHeight: 1.5 }}>
                        Fuel claimed above the meter — the reason is on the expense sheet.
                      </div>
                    )}

                    {!c.present && (
                      // Worth saying rather than leaving as a row of zeroes: a
                      // day nobody punched in on is a different fact from a day
                      // that went badly.
                      <div style={{ fontSize: 12, color: t.warn, marginTop: 10, lineHeight: 1.5 }}>
                        Never started the day.
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        ))}
        </div>
        )}
        {cardPage.pager}
        </FilterBox>

        <div style={{ fontSize: 12, color: t.text3, lineHeight: 1.6, maxWidth: 600 }}>
          Shops counted here are visits that were not abandoned. Packets are the orders the
          rep placed that day, cancellations excluded — the same measure the target is set
          in, so the two compare directly. A day with no target shows one rather than
          implying it was missed.
        </div>
        </>)}

        {tab === 'report' && (<>
        <FilterBox title="Report" testId="report-box"
          note="The dates, product and beat you pick change everything in this box — the PDF too.">
        {/* ── FILTERS, one row of them ──────────────────────────────────── */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <div style={{ marginBottom: 8 }}><Eyebrow>When</Eyebrow></div>
            <div className="oc-wrap" style={{ gap: 6, alignItems: 'center' }}>
              {(['day', 'week', 'month', 'custom'] as ReportRange[]).map(m => (
                <button key={m} className="oc-action" onClick={() => setRMode(m)} style={chip(rMode === m)}>
                  {m === 'day' ? 'A day' : m === 'week' ? 'A week' : m === 'month' ? 'A month' : 'A range'}
                </button>
              ))}
              <div style={{ flex: '1 1 300px', display: 'flex', gap: 10, minWidth: 0 }}>
                {rMode === 'week' && (
                  <div style={{ flex: 1, minWidth: 140 }}>
                    <WeekPicker value={rWeekStart} onChange={setRWeekStart} days={6} ariaLabel="Week" />
                  </div>
                )}
                {rMode === 'day' && (
                  <div style={{ flex: 1, minWidth: 140 }}>
                    <DayPicker value={rDay} onChange={setRDay} ariaLabel="Report day" />
                  </div>
                )}
                {rMode === 'month' && (
                  <div style={{ flex: 1, minWidth: 140 }}>
                    <DateInput type="month" value={rMonth} onChange={setRMonth} ariaLabel="Month" />
                  </div>
                )}
                {rMode === 'custom' && (
                  <>
                    <div style={{ flex: 1, minWidth: 130 }}>
                      <DayPicker value={rFrom} onChange={setRFrom} ariaLabel="From" />
                    </div>
                    <div style={{ flex: 1, minWidth: 130 }}>
                      <DayPicker value={rTo} onChange={setRTo} ariaLabel="To" />
                    </div>
                  </>
                )}
              </div>
            </div>
            {(rMode === 'month' || rMode === 'custom') && <HolidayNote from={repFrom} to={repTo} />}
            <div style={{ fontSize: 12, color: t.text3, marginTop: 6 }}>
              {repFrom === repTo ? shortDay(repFrom) : `${shortDay(repFrom)} – ${shortDay(repTo)}`}{rMode === 'week' ? ' · Monday to Saturday' : ''}
              {repTo > localDateStr() ? ' · counted up to today' : ''}
            </div>
          </div>

          <div className="oc-wrap" style={{ gap: 14 }}>
            <div style={{ flex: 1, minWidth: 170 }}>
              <div style={{ marginBottom: 8, display: 'flex', alignItems: 'baseline', gap: 10 }}>
                <Eyebrow>Products</Eyebrow>
                {rProducts.length > 0 && (
                  <button className="oc-action" onClick={() => setRProducts([])} data-testid="report-products-clear"
                    style={{ background: 'none', border: 'none', padding: 0, fontSize: 12,
                             color: t.text2, cursor: 'pointer', marginLeft: 'auto' }}>
                    All products
                  </button>
                )}
              </div>
              <CustomSelect
                value="" onChange={() => {}}
                values={rProducts}
                onToggle={id => setRProducts(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])}
                options={products.map(x => ({ value: x.id!, label: x.name }))}
                placeholder="All products"
              />
            </div>
            <div style={{ flex: 1, minWidth: 170 }}>
              <div style={{ marginBottom: 8 }}><Eyebrow>Beat</Eyebrow></div>
              <CustomSelect
                value={rBeat} onChange={setRBeat}
                options={[{ value: '', label: 'Any beat' },
                  ...routes.filter(r => r.active !== false)
                    .sort((a, b) => a.name.localeCompare(b.name))
                    .map(r => ({ value: r.id!, label: r.name, sub: routePlaces(r).join(', ') }))]}
                placeholder="Any beat"
              />
            </div>
          </div>
        </div>

        {/* ── DOWNLOAD ──────────────────────────────────────────────────── */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {pdfError && <span style={{ fontSize: 12, color: t.warn }}>{pdfError}</span>}
          <GhostButton onClick={downloadPdf} disabled={pdfBusy || pending > 0 || report.length === 0}>
            {pdfBusy ? 'Making the PDF…' : pending > 0 ? 'Loading…' : 'Download PDF'}
          </GhostButton>
        </div>

        {/* ── THE GRAPH ─────────────────────────────────────────────────── */}
        <div style={{ border: `0.5px solid ${t.border}`, borderRadius: 12, padding: '16px 18px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
            <div style={{ flex: 1, minWidth: 180 }}>
              <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>
                {RANK_TITLE[rank]}
              </div>
              {leaders.length > 0 && (
                <div style={{ fontSize: 13, color: t.text, marginTop: 4 }}>
                  {leaders.length === 1 ? 'Leading: ' : 'Level at the top: '}
                  <span style={{ fontWeight: 500 }}>{leaders.map(l => l.name).join(' and ')}</span>
                  {' · '}{RANK_FORMAT[rank](rankValue(leaders[0]))}
                </div>
              )}
              <div style={{ fontSize: 12, color: t.text3, marginTop: 2 }}>
                {rProductLabel}
                {rBeat ? ` · ${routes.find(x => x.id === rBeat)?.name ?? 'one beat'}` : ''}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }} role="group" aria-label="Rank by">
              {(['packets', 'orders', 'value'] as Rank[]).map(k => (
                <button key={k} className="oc-action" onClick={() => setRank(k)}
                  aria-pressed={rank === k} style={chip(rank === k)}>
                  {RANK_CHIP[k]}
                </button>
              ))}
            </div>
          </div>
          <RankedBars
            rows={report.map(r => ({
              id: r.uid,
              label: r.name,
              value: rankValue(r),
              detail: [
                // Whatever the bar is not already saying.
                rank === 'orders'
                  ? `${r.packets.toLocaleString('en-IN')} packets`
                  : `${r.orders} order${r.orders === 1 ? '' : 's'}`,
                r.daysTargeted > 0 ? `${r.daysMet} of ${r.daysTargeted} days met` : 'no target set',
                `${r.shops} shop${r.shops === 1 ? '' : 's'}`,
              ].join(' · '),
            }))}
            format={RANK_FORMAT[rank]}
            showRank
            emptyText="Nothing ordered in this window yet."
          />
        </div>

        {/* ── THE TABLE: the same reps, in the graph's order ────────────── */}
        {report.length > 0 && (
          <>
          <div className="oc-scroll-x oc-stack-wrap" style={{ border: `0.5px solid ${t.border}`, borderRadius: 12 }}>
            <table className="oc-stack" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 820 }}>
              <thead>
                <tr>
                  {['Rep', 'Area', 'Present', 'Visits', 'Shops', 'Orders', 'Packets', 'Value', 'Target', 'Days met', 'Meter', 'Expenses']
                    .map((h, i) => (
                      <th key={h} style={{
                        textAlign: i < 2 ? 'left' : 'right', padding: '10px 9px',
                        fontSize: 11, fontWeight: 400, letterSpacing: '0.06em', textTransform: 'uppercase',
                        color: t.text3, borderBottom: `0.5px solid ${t.border}`, whiteSpace: 'nowrap',
                      }}>{h}</th>
                    ))}
                </tr>
              </thead>
              <tbody>
                {reportPage.shown.map(r => {
                  const num = { textAlign: 'right' as const, padding: '10px 9px', color: t.text,
                                fontVariantNumeric: 'tabular-nums' as const, whiteSpace: 'nowrap' as const,
                                borderBottom: `0.5px solid ${t.border}` }
                  const allMet = r.daysTargeted > 0 && r.daysMet === r.daysTargeted
                  return (
                    <tr key={r.uid} data-testid={`report-row-${r.uid}`}>
                      <td data-label="Rep" style={{ ...num, textAlign: 'left', fontWeight: 500 }}>
                        {r.name}
                        <div style={{ fontSize: 12, fontWeight: 400, color: t.text3 }}>
                          {r.daysWorked} day{r.daysWorked === 1 ? '' : 's'} worked
                        </div>
                      </td>
                      {/* Two places and a count, so one rep's long list cannot
                          stretch the row and push the figures out of line. The
                          rest is a tap away, and on hover. */}
                      <td data-label="Area" title={r.areas.join(', ')}
                        style={{ ...num, textAlign: 'left', whiteSpace: 'normal', color: r.areas.length ? t.text : t.text3,
                                 minWidth: 120, maxWidth: 220 }}>
                        {r.areas.length === 0 ? '—'
                          : openAreas.has(r.uid) || r.areas.length <= 2 ? r.areas.join(', ')
                          : r.areas.slice(0, 2).join(', ')}
                        {r.areas.length > 2 && (
                          <button className="oc-action"
                            onClick={() => setOpenAreas(prev => {
                              const next = new Set(prev)
                              next.has(r.uid) ? next.delete(r.uid) : next.add(r.uid)
                              return next
                            })}
                            aria-expanded={openAreas.has(r.uid)}
                            style={{ background: 'none', border: 'none', padding: 0, marginLeft: 4,
                                     fontSize: 12, color: t.accent, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                            {openAreas.has(r.uid) ? 'less' : `+ ${r.areas.length - 2} more`}
                          </button>
                        )}
                      </td>
                      {/* Present of working days, and what the rest were. */}
                      <td data-label="Present" data-testid={`report-att-${r.uid}`} style={num}>
                        {r.att.present} / {r.att.working}
                        {(r.att.half + r.att.leave + r.att.absent + r.att.appealsPending) > 0 && (
                          <div style={{ fontSize: 11, color: r.att.absent > 0 ? t.warn : t.text3 }}>
                            {[r.att.half && `${r.att.half} half`, r.att.leave && `${r.att.leave} leave`,
                              r.att.absent && `${r.att.absent} absent`,
                              r.att.appealsPending && `${r.att.appealsPending} appeal`].filter(Boolean).join(' · ')}
                          </div>
                        )}
                      </td>
                      <td data-label="Visits" style={num}>{r.visits}</td>
                      <td data-label="Shops" style={num}>{r.shops}</td>
                      <td data-label="Orders" style={num}>{r.orders}</td>
                      <td data-label="Packets" style={num}>{r.packets.toLocaleString('en-IN')}</td>
                      <td data-label="Value" style={num}>₹{r.value.toLocaleString('en-IN')}</td>
                      <td data-label="Target" style={{ ...num, color: r.target === null ? t.text3 : t.text }}>
                        {r.target === null ? 'Not set' : r.target.toLocaleString('en-IN')}
                      </td>
                      <td data-label="Days met" style={{ ...num, color: r.daysTargeted === 0 ? t.text3 : allMet ? t.good : t.text,
                                   fontWeight: allMet ? 500 : 400 }}>
                        {r.daysTargeted === 0 ? '—' : `${r.daysMet} / ${r.daysTargeted}`}
                      </td>
                      <td data-label="Meter" style={{ ...num, color: r.meterKm ? t.text : t.text3 }}>
                        {r.meterKm ? `${r.meterKm} km` : 'Nil'}
                      </td>
                      <td data-label="Expenses" style={{ ...num, color: r.expenses ? t.text : t.text3 }}>
                        {r.expenses ? `₹${Math.round(r.expenses).toLocaleString('en-IN')}` : 'None'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {reportPage.pager}
          </>
        )}
        </FilterBox>

        <div style={{ fontSize: 12, color: t.text3, lineHeight: 1.6, maxWidth: 600 }}>
          Present counts working days (not Sundays or holidays) up to today, as the
          attendance register reads them. The product filter narrows packets, value, targets
          and days met — the figures a product owns. Visits, shops, the meter and expenses are the rep's whole day either
          way. With a beat chosen, only the days that beat was assigned are counted.
          Cancelled orders and abandoned visits are left out.
        </div>
        </>)}
      </div>
      )}
    </div>
  )
}
