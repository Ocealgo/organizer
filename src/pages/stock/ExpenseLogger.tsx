import React, { useState, useEffect } from 'react'
import * as XLSX from 'xlsx'
import {
  collection,
  addDoc,
  query,
  where,
  updateDoc,
  doc,
  setDoc,
  getDoc,
  deleteDoc,
  getDocs,
  deleteField,
} from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import {
  AllowanceType, ExpenseCategory, ExpenseConfig,
  ExpenseReport, ExpenseEntry, LeaveRecord, AppUser, DailyVisitLog, Holiday,
  DutySession,
} from '../../types'
import { useAuth } from '../../context/AuthContext'
import { can, maySignOffFor, isAdminRole } from '../../auth/permissions'
import { useTheme } from '../../context/ThemeContext'
import { useConfirm } from '../../hooks/useConfirm'
import { addSignOffAlert, useTeam, useCanSee } from '../../data/team'
import { needsMeterReason, ABOVE_METER_MIN_REASON, roundClaim, unfiledPastWeeks } from '../../data/expenses'
import { localDateStr, isSunday } from '../../utils/date'
import DateInput from '../../components/DateInput'
import WeekPicker from '../../components/WeekPicker'
import DayPicker from '../../components/DayPicker'
import CustomSelect from '../../components/CustomSelect'
import {
  PageHeader, TabBar, StatGrid, StatCard, Section, EmptyState,
  Field, ChipGroup, Note, GhostButton, PrimaryButton, inputStyle,
} from '../../components/ui'
import { FilterBox, ScrollList } from '../../components/FilterBox'

interface Props { onBack: () => void; onViewVisitLog?: (userName: string, date: string) => void; onLogVisit?: (date: string) => void; defaultToDay?: boolean }

// ── Week helpers ──────────────────────────────────────────────────────────────
function getWeekStart(d: Date = new Date()): string {
  const day = d.getDay()
  const mon = new Date(d)
  mon.setDate(d.getDate() - (day === 0 ? 6 : day - 1))
  return localDateStr(mon)
}

function addDays(s: string, n: number): string {
  const d = new Date(s + 'T00:00:00')
  d.setDate(d.getDate() + n)
  return localDateStr(d)
}

function getWeekDates(ws: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(ws, i))
}

function fmtDate(s: string): string {
  return new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
}

function isWeekend(s: string): boolean {
  return isSunday(s)
}

function weekLabel(ws: string): string {
  const we = addDays(ws, 6)
  const s = new Date(ws + 'T00:00:00')
  const e = new Date(we + 'T00:00:00')
  return `${s.getDate()} ${s.toLocaleString('en-IN', { month: 'short' })} – ${e.getDate()} ${e.toLocaleString('en-IN', { month: 'short' })} ${e.getFullYear()}`
}

// ── Ocealgo sheet format parser ───────────────────────────────────────────────
function parseDDMMYY(s: string): string | null {
  const m = String(s).trim().match(/^(\d{1,2})[./](\d{1,2})[./](\d{2,4})$/)
  if (!m) return null
  const day = parseInt(m[1]), month = parseInt(m[2])
  let year = parseInt(m[3])
  if (year < 100) year += 2000
  if (isNaN(day) || isNaN(month) || isNaN(year) || month > 12 || day > 31) return null
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function isOcealgoFormat(rows: unknown[][]): boolean {
  return rows.slice(0, 10).some(row =>
    row.some(cell => /AREA WORKED|EXPENSE STATEMENT/i.test(String(cell ?? '')))
  )
}

function parseOcealgoSheet(rows: unknown[][]): Array<{ date: string; type: string; amount: string; notes: string }> {
  const result: Array<{ date: string; type: string; amount: string; notes: string }> = []
  const num = (v: unknown) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.]/g, '')); return isNaN(n) ? 0 : n }

  for (const row of rows) {
    const date = parseDDMMYY(String(row[0] ?? ''))
    if (!date) continue

    const area = String(row[1] ?? '').trim()
    const bus      = num(row[5])
    const train    = num(row[6])
    const incident = num(row[7])
    const roomMet  = num(row[8])
    const roomOth  = num(row[9])
    const daHQ     = num(row[10])
    const daEX     = num(row[11])
    const daOS     = num(row[12])
    const misc     = num(row[13])

    if (daOS > 0)      result.push({ date, type: 'OS', amount: '', notes: area })
    else if (daEX > 0) result.push({ date, type: 'EX', amount: '', notes: area })
    else if (daHQ > 0) result.push({ date, type: 'HQ', amount: '', notes: area })

    if (bus      > 0) result.push({ date, type: 'bus_fare', amount: String(bus),      notes: area })
    if (train    > 0) result.push({ date, type: 'bus_fare', amount: String(train),    notes: `Train — ${area}` })
    if (incident > 0) result.push({ date, type: 'other',    amount: String(incident), notes: 'Incidental charges' })
    if (roomMet  > 0) result.push({ date, type: 'lodging',  amount: String(roomMet),  notes: 'Metro room rent' })
    if (roomOth  > 0) result.push({ date, type: 'lodging',  amount: String(roomOth),  notes: 'Room rent' })
    if (misc     > 0) result.push({ date, type: 'other',    amount: String(misc),     notes: 'Miscellaneous' })
  }
  return result
}

function rowsToCsvText(rows: Array<{ date: string; type: string; amount: string; notes: string }>): string {
  const esc = (s: string) => s.includes(',') ? `"${s.replace(/"/g, '""')}"` : s
  return ['date,type,amount,notes', ...rows.map(r => `${r.date},${r.type},${r.amount},${esc(r.notes)}`)].join('\n')
}

function parseExpenseCsv(text: string): Array<{ date: string; type: string; amount: string; notes: string }> {
  const lines = text.trim().split(/\r?\n/)
  if (lines.length < 2) return []
  const hdr = lines[0].split(',').map(h => h.trim().toLowerCase())
  const idx = (k: string) => hdr.indexOf(k)
  return lines.slice(1).filter(l => l.trim()).map(line => {
    const v = line.split(',').map(s => s.trim())
    return { date: v[idx('date')] ?? '', type: v[idx('type')] ?? '', amount: v[idx('amount')] ?? '', notes: v[idx('notes')] ?? '' }
  })
}

// Deduplicates allowances (one per date) before summing — guards against duplicate Firestore docs
function totalOf(ents: ExpenseEntry[]): number {
  const seenAllowance = new Set<string>()
  return ents.reduce((s, e) => {
    if (e.type === 'allowance') {
      if (seenAllowance.has(e.date)) return s
      seenAllowance.add(e.date)
    }
    return s + e.amount
  }, 0)
}

// ── Constants ─────────────────────────────────────────────────────────────────
const ALLOW_INFO: Record<AllowanceType, { label: string; sub: string }> = {
  HQ: { label: 'HQ', sub: 'Within 25 km' },
  EX: { label: 'EX', sub: 'Beyond 25 km' },
  OS: { label: 'OS', sub: 'Outstation, staying over' },
}

const VAR_CATS: { value: ExpenseCategory; label: string }[] = [
  { value: 'bus_fare', label: 'Bus fare' },
  { value: 'fuel',     label: 'Fuel' },
  { value: 'food',     label: 'Food' },
  { value: 'lodging',  label: 'Lodging' },
  { value: 'printing', label: 'Printing' },
  { value: 'other',    label: 'Other' },
]

const DEFAULT_CONFIG: ExpenseConfig = { hq: 200, ex: 300, os: 450 }

/** Money, to the paisa. Keeps 13 km x 4.5 off the floating-point tail. */
const round2 = (n: number) => Math.round(n * 100) / 100

// ── Root ──────────────────────────────────────────────────────────────────────
export default function ExpenseLogger({ onBack, onViewVisitLog, onLogVisit, defaultToDay }: Props) {
  const { appUser } = useAuth()
  // Whole-team expense view is permission-gated; everyone else logs their own.
  const isAdmin = can(appUser, 'view_expenses')
  if (!appUser) return null
  return isAdmin
    ? <AdminView onBack={onBack} appUser={appUser} onViewVisitLog={onViewVisitLog} />
    : <SalesView onBack={onBack} appUser={appUser} onLogVisit={onLogVisit} defaultToDay={defaultToDay} />
}

// ─────────────────────────────────────────────────────────────────────────────
// SALES VIEW
// ─────────────────────────────────────────────────────────────────────────────
function SalesView({ onBack, appUser, onLogVisit, defaultToDay }: { onBack: () => void; appUser: AppUser; onLogVisit?: (date: string) => void; defaultToDay?: boolean }) {
  const { t } = useTheme()
  const { modal, showAlert, showConfirm } = useConfirm()
  const [config, setConfig] = useState<ExpenseConfig>(DEFAULT_CONFIG)
  const [reports, setReports] = useState<ExpenseReport[]>([])
  const [entries, setEntries] = useState<ExpenseEntry[]>([])
  const [leaves, setLeaves] = useState<LeaveRecord[]>([])
  const [mainTab, setMainTab] = useState<'log' | 'reports'>('log')
  /** Which of their weeks the Reports tab lists. Sent back counts as not submitted: it needs submitting again. */
  const [reportFilter, setReportFilter] = useState<'all' | 'open' | 'submitted' | 'cleared'>('all')
  const [viewMode, setViewMode] = useState<'week' | 'day'>(defaultToDay ? 'day' : 'week')
  const [weekStart, setWeekStart] = useState(getWeekStart())
  const [selectedDay, setSelectedDay] = useState(localDateStr())
  const [addVarDay, setAddVarDay] = useState<string | null>(null)
  const [varForm, setVarForm] = useState({ category: 'bus_fare' as ExpenseCategory, amount: '', km: '', customLabel: '', notes: '', noDutyReason: '', meterReason: '' })
  const [addDaDay, setAddDaDay] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [reopenReason, setReopenReason] = useState('')
  const [askingReopen, setAskingReopen] = useState(false)
  // Who reopens a submitted week: a manager's goes to an admin.
  const reopener = appUser.role === 'sales_manager' ? 'an admin' : 'your manager'
  const [csvMode, setCsvMode] = useState(false)
  const [csvText, setCsvText] = useState('')
  const [fileLoaded, setFileLoaded] = useState(false)
  const [importing, setImporting] = useState(false)
  const [visitedDates, setVisitedDates] = useState<Set<string>>(new Set())
  const [holidays, setHolidays] = useState<Holiday[]>([])
  const [sessions, setSessions] = useState<DutySession[]>([])

  // In day mode derive the week from the selected day
  const activeWeekStart = viewMode === 'day' ? getWeekStart(new Date(selectedDay + 'T00:00:00')) : weekStart
  const weekEnd = addDays(activeWeekStart, 6)
  const weekDates = getWeekDates(activeWeekStart)
  const today = localDateStr()
  const isCurrentWeek = activeWeekStart === getWeekStart()
  const isAfter6pmIST = new Date(Date.now() + 19800000).getUTCHours() >= 18

  const report = reports.find(r => r.weekStart === activeWeekStart) ?? null
  const weekEntries = entries.filter(e => e.reportId === report?.id)
  const holidayDates = new Set(holidays.map(h => h.date))
  const leaveDates = new Set([
    ...leaves.filter(l => weekDates.includes(l.date) && l.status === 'active').map(l => l.date),
    ...holidays.filter(h => weekDates.includes(h.date)).map(h => h.date),
  ])
  const allLeaveDates = new Set([
    ...leaves.filter(l => l.status === 'active').map(l => l.date),
    ...holidays.map(h => h.date),
  ])

  // In day mode only show the selected day's entries
  const visibleDates = viewMode === 'day' ? [selectedDay] : weekDates

  useEffect(() => {
    const u1 = onSnapshot(doc(db, 'expense_config', 'main'), snap => {
      if (snap.exists()) setConfig({ ...DEFAULT_CONFIG, ...(snap.data() as ExpenseConfig) })
    })
    const u2 = onSnapshot(query(collection(db, 'expense_reports'), where('userId', '==', appUser.uid)), snap => {
      setReports(snap.docs.map(d => ({ id: d.id, ...d.data() } as ExpenseReport)))
    })
    const u3 = onSnapshot(query(collection(db, 'expense_entries'), where('userId', '==', appUser.uid)), snap => {
      setEntries(snap.docs.map(d => ({ id: d.id, ...d.data() } as ExpenseEntry)))
    })
    const u4 = onSnapshot(query(collection(db, 'leave_records'), where('uid', '==', appUser.uid)), snap => {
      setLeaves(snap.docs.map(d => ({ id: d.id, ...d.data() } as LeaveRecord)))
    })
    const u5 = onSnapshot(collection(db, 'holidays'), snap => {
      setHolidays(snap.docs.map(d => ({ id: d.id, ...d.data() } as Holiday)))
    })
    // The days this person actually worked. The daily allowance is payment for
    // a working day, so it is the duty session that says whether there is one
    // to be paid for — see workedDays below.
    const u6 = onSnapshot(query(collection(db, 'duty_sessions'), where('uid', '==', appUser.uid)), snap => {
      setSessions(snap.docs.map(d => ({ id: d.id, ...d.data() } as DutySession)))
    })
    return () => { u1(); u2(); u3(); u4(); u5(); u6() }
  }, [appUser.uid])

  useEffect(() => {
    const unsub = onSnapshot(
      query(collection(db, 'visit_logs'),
        where('salesPersonId', '==', appUser.uid),
        where('date', 'in', weekDates),
      ),
      snap => setVisitedDates(new Set(snap.docs.map(d => d.data().date as string)))
    )
    return unsub
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWeekStart, appUser.uid])

  const getOrCreateReport = async (): Promise<ExpenseReport> => {
    if (report) return report
    return getOrCreateReportForWeek()
  }

  // Standalone version used by auto-init (avoids stale closure on `report`)
  const getOrCreateReportForWeek = async (): Promise<ExpenseReport> => {
    const existing = reports.find(r => r.weekStart === activeWeekStart)
    if (existing) return existing
    const newReport: Omit<ExpenseReport, 'id'> = {
      userId: appUser.uid, userName: appUser.name, userRole: appUser.role,
      weekStart: activeWeekStart, weekEnd, status: 'draft', totalAmount: 0, createdAt: Date.now(),
    }
    const ref = await addDoc(collection(db, 'expense_reports'), newReport)
    return { id: ref.id, ...newReport }
  }

  // The total read back from the stored lines, after the write. Adding a delta
  // to the listener's copy counted a change twice whenever the listener had
  // already seen it.
  const syncReportTotal = async (reportId: string, _delta?: number) => {
    const snap = await getDocs(query(collection(db, 'expense_entries'),
      where('userId', '==', appUser.uid), where('reportId', '==', reportId)))
    const total = totalOf(snap.docs.map(d => d.data() as ExpenseEntry))
    await updateDoc(doc(db, 'expense_reports', reportId), { totalAmount: total })
  }

  /**
   * The days this person actually worked.
   *
   * A daily allowance is payment for a working day, so a day nobody worked has
   * nothing to pay for — and until now nothing checked. An allowance could be
   * added to a Sunday, to a day of approved leave, or to a day the rep never
   * punched in at all, and the sheet would carry it through to an admin as if
   * it were ordinary.
   *
   * An auto-closed day counts. The officer started their day; what they failed
   * to do was tap once at the end of it, and that already costs them the
   * distance. Taking the allowance too would be two punishments for one slip,
   * and `autoClosed` is on the record for anyone who wants to look.
   */
  const dayWorked = (date: string) =>
    sessions.some(s => s.date === date && s.status === 'closed')

  /** The session behind a worked day, for the distance it recorded. */
  const sessionFor = (date: string) =>
    sessions.find(s => s.date === date && s.status === 'closed') ?? null

  /**
   * Whether they were at work that day at all — a lower bar than `dayWorked`,
   * and deliberately so.
   *
   * The allowance is payment for a completed day, so it wants a punch-out.
   * Money already spent only wants somebody to have been working: punching in
   * happens at the start of the day on a fresh phone, while punching out is
   * the tap that gets forgotten or lost to a flat battery at six. Holding a
   * bus fare hostage to the second would be a penalty for a clerical slip
   * rather than a rule about work.
   */
  const presentOn = (date: string) => sessions.some(s => s.date === date)

  /**
   * Which allowance the day's distance points at.
   *
   * HQ and EX are already defined by a distance — within or beyond 25 km — so
   * this applies a rule that is written on the screen rather than inventing
   * one. OS is not derivable: "staying over" is not visible in an odometer,
   * and a two hundred kilometre day that ended at home is EX.
   *
   * Null when there is no reading to go on — a broken meter, no vehicle, or a
   * day closed automatically. Guessing there would file the cheapest
   * allowance against somebody who spent the day on a bus, which is the app
   * quietly underpaying them in their own name.
   */
  const HQ_RADIUS_KM = 25
  const suggestedAllowance = (date: string): AllowanceType | null => {
    const km = sessionFor(date)?.claimedDistanceKm
    if (typeof km !== 'number') return null
    return km <= HQ_RADIUS_KM ? 'HQ' : 'EX'
  }

  const handleSetAllowance = async (date: string, type: AllowanceType) => {
    // The gate, not just the button state. A stale screen, a slow listener or
    // a second tab must not be able to walk around it.
    if (!dayWorked(date)) {
      await showAlert('No working day on record',
        `The daily allowance is paid for a day worked, and ${fmtDate(date)} has no finished duty session. Start and end the day first — anything you actually spent can still be claimed as an expense.`)
      return
    }
    const rpt = await getOrCreateReport()
    const existing = weekEntries.find(e => e.date === date && e.type === 'allowance')
    const amount = config[type.toLowerCase() as 'hq' | 'ex' | 'os']

    // What the day's meter said, and what that pointed at — kept whether or
    // not the rep took the suggestion, because a claim that departs from the
    // distance is the one worth being able to see later.
    const km = sessionFor(date)?.claimedDistanceKm
    const suggested = suggestedAllowance(date)
    const provenance = suggested && typeof km === 'number'
      ? { allowanceFromKm: km, allowanceSuggested: suggested }
      : {}

    if (existing) {
      if (existing.allowanceType === type) return
      await updateDoc(doc(db, 'expense_entries', existing.id!),
        { allowanceType: type, amount, ...provenance })
      await syncReportTotal(rpt.id!, amount - existing.amount)
    } else {
      await addDoc(collection(db, 'expense_entries'), {
        reportId: rpt.id!, userId: appUser.uid,
        date, type: 'allowance', allowanceType: type, amount,
        ...provenance,
        createdAt: Date.now(),
      })
      await syncReportTotal(rpt.id!, amount)
    }
  }

  const handleRemoveAllowance = async (date: string) => {
    const existing = weekEntries.find(e => e.date === date && e.type === 'allowance')
    if (!existing) return
    if (!await showConfirm('Remove the allowance?', `The ${existing.allowanceType} allowance for ${fmtDate(date)} is removed from this week.`, 'Remove')) return
    await deleteDoc(doc(db, 'expense_entries', existing.id!))
    await syncReportTotal(existing.reportId, -existing.amount)
  }

  const handleAddVariable = async () => {
    if (!addVarDay) return

    // Fuel is claimed as a distance and priced by the rate, so the rep never
    // types a rupee figure and the amount cannot drift from the rate the
    // manager set. Without a rate configured it falls back to a typed amount.
    const km = parseFloat(varForm.km)
    if (fuelByDistance) {
      if (isNaN(km) || km <= 0) { await showAlert('Distance needed', 'Enter how many kilometres you travelled.'); return }
    }

    /**
     * Above the meter needs a reason — here as well as at the end of the day.
     *
     * The same rule on both paths, or it is not a rule: a claim refused a
     * reason on the end-of-day card would simply be made here instead. Below
     * the meter never needs one; above it is the one case the odometer cannot
     * vouch for, so it is the case a reviewer most needs a sentence about.
     */
    const meterKm = sessionFor(addVarDay)?.claimedDistanceKm
    const overMeter = fuelByDistance && needsMeterReason(km, meterKm)
    if (overMeter && varForm.meterReason.trim().length < ABOVE_METER_MIN_REASON) {
      await showAlert('Say why',
        `That is more than the ${meterKm} km on the meter for ${fmtDate(addVarDay)}. Write a line saying why — it goes with the claim to whoever clears the week.`)
      return
    }
    // A typed amount is claimed in whole rupees — see roundClaim.
    const amount = fuelByDistance ? round2(km * fuelRate!) : roundClaim(parseFloat(varForm.amount))
    if (isNaN(amount) || amount <= 0) { await showAlert('Amount needed', 'Enter an amount above zero.'); return }

    // Spending on a day with no duty session is allowed and is not silent. The
    // reason is required, kept on the entry, and flagged to whoever clears it.
    const away = !presentOn(addVarDay)
    if (away && varForm.noDutyReason.trim().length < 5) {
      await showAlert('Say why',
        `There is no working day on record for ${fmtDate(addVarDay)}. You can still claim what you spent — write a line saying why, and an admin will see it when they clear the week.`)
      return
    }

    const rpt = await getOrCreateReport()
    await addDoc(collection(db, 'expense_entries'), {
      reportId: rpt.id!, userId: appUser.uid,
      date: addVarDay, type: 'variable',
      category: varForm.category,
      ...(varForm.category === 'other' && varForm.customLabel ? { customLabel: varForm.customLabel } : {}),
      amount,
      // The rate is recorded on the entry, not just applied to it. A rate
      // change later must not silently restate what was already claimed.
      ...(fuelByDistance ? { autoCalculated: true, distanceKm: km, ratePerKm: fuelRate } : {}),
      // What the meter said, kept beside the claim so a departure from it is
      // something a reviewer sees rather than something they have to infer.
      ...(fuelByDistance && typeof meterKm === 'number' ? { meterKm } : {}),
      ...(overMeter ? { aboveMeterReason: varForm.meterReason.trim() } : {}),
      ...(away ? { noDutyReason: varForm.noDutyReason.trim() } : {}),
      ...(varForm.notes ? { notes: varForm.notes } : {}),
      createdAt: Date.now(),
    })
    await syncReportTotal(rpt.id!, amount)
    setVarForm({ category: 'bus_fare', amount: '', km: '', customLabel: '', notes: '', noDutyReason: '', meterReason: '' })
    setAddVarDay(null)
  }

  const handleRemoveEntry = async (entry: ExpenseEntry) => {
    if (!await showConfirm('Remove this entry?', 'It comes off the weekly total straight away.', 'Remove')) return
    await deleteDoc(doc(db, 'expense_entries', entry.id!))
    await syncReportTotal(entry.reportId, -entry.amount)
  }

  /**
   * A week with nothing to claim, declared rather than left blank.
   *
   * Without this, a rep who genuinely spent nothing — company vehicle, on
   * leave, worked out of HQ — leaves no report at all, and looks exactly like
   * a rep who forgot. The reviewer cannot tell those apart, so a missing week
   * stops meaning anything. Declaring zero closes the week the same way any
   * other week closes: submitted, then cleared.
   */
  const handleSubmitNil = async () => {
    if (weekEntries.length > 0) return
    if (!await showConfirm(
      'Nothing to claim this week?',
      `You are declaring that you had no expenses for ${weekLabel(activeWeekStart)}. It goes to an admin like any other week, and you can still add entries and resubmit if that changes.`,
      'Declare nil',
    )) return

    setSubmitting(true)
    try {
      const rpt = await getOrCreateReport()
      await updateDoc(doc(db, 'expense_reports', rpt.id!), {
        status: 'submitted', totalAmount: 0, nilReturn: true, submittedAt: Date.now(),
      })
      await addSignOffAlert(appUser, {
        type: 'expense_submitted',
        message: `${appUser.name} declared nothing to claim for ${weekLabel(activeWeekStart)}`,
        relatedId: rpt.id!,
      })
    } finally { setSubmitting(false) }
  }

  const handleSubmitWeek = async () => {
    if (!report || weekEntries.length === 0) { await showAlert('Nothing to submit yet', 'Log at least one expense for the week first.'); return }
    if (!await showConfirm('Submit this week?', `Expenses for ${weekLabel(activeWeekStart)} go for review. After this the week is locked — to change anything, ask ${reopener} to reopen it.`, 'Submit')) return
    setSubmitting(true)
    try {
      const total = totalOf(weekEntries)
      await updateDoc(doc(db, 'expense_reports', report.id!), {
        status: 'submitted', totalAmount: total, nilReturn: false, submittedAt: Date.now(),
      })
      await addSignOffAlert(appUser, {
        type: 'expense_submitted',
        message: `${appUser.name} submitted expenses for ${weekLabel(activeWeekStart)} — ₹${total.toLocaleString('en-IN')}`,
        relatedId: report.id!,
      })
    } finally { setSubmitting(false) }
  }

  const handleImportCsv = async () => {
    const rows = parseExpenseCsv(csvText).filter(r =>
      r.date.match(/^\d{4}-\d{2}-\d{2}$/) &&
      !allLeaveDates.has(r.date) &&
      !isWeekend(r.date)
    )
    if (!rows.length) { await showAlert('No usable rows', 'Nothing in that file could be read. Check the four columns, and note that weekends, holidays and leave days are skipped.'); return }
    setImporting(true)
    try {
      const weekMap = new Map<string, typeof rows>()
      for (const row of rows) {
        const ws = getWeekStart(new Date(row.date + 'T00:00:00'))
        if (!weekMap.has(ws)) weekMap.set(ws, [])
        weekMap.get(ws)!.push(row)
      }
      for (const [ws, weekRows] of weekMap.entries()) {
        const existingRpt = reports.find(r => r.weekStart === ws)
        let rptId: string
        if (existingRpt) {
          rptId = existingRpt.id!
        } else {
          const ref = await addDoc(collection(db, 'expense_reports'), {
            userId: appUser.uid, userName: appUser.name, userRole: appUser.role,
            weekStart: ws, weekEnd: addDays(ws, 6),
            status: 'draft', totalAmount: 0, createdAt: Date.now(),
          })
          rptId = ref.id
        }
        let importedDelta = 0
        const addedAllowanceDates = new Set<string>()
        for (const row of weekRows) {
          const typeUp = row.type.toUpperCase()
          if (['HQ', 'EX', 'OS'].includes(typeUp)) {
            // Skip duplicate: check both persisted entries and those added earlier in this loop
            const isDup = addedAllowanceDates.has(row.date)
              || entries.some(e => e.reportId === rptId && e.date === row.date && e.type === 'allowance')
            if (isDup) continue
            const at = typeUp as AllowanceType
            const amt = config[at.toLowerCase() as 'hq' | 'ex' | 'os']
            await addDoc(collection(db, 'expense_entries'), {
              reportId: rptId, userId: appUser.uid, date: row.date,
              type: 'allowance', allowanceType: at,
              amount: amt, createdAt: Date.now(),
            })
            addedAllowanceDates.add(row.date)
            importedDelta += amt
          } else {
            const amt = roundClaim(parseFloat(row.amount))
            if (isNaN(amt) || amt <= 0) continue
            const cat = VAR_CATS.find(c => c.value === row.type.toLowerCase())?.value ?? 'other'
            // Skip duplicate: same date + category + amount already exists
            const isDup = entries.some(e =>
              e.reportId === rptId && e.date === row.date &&
              e.type === 'variable' && e.category === cat && e.amount === amt
            )
            if (isDup) continue
            await addDoc(collection(db, 'expense_entries'), {
              reportId: rptId, userId: appUser.uid, date: row.date,
              type: 'variable', category: cat,
              ...(cat === 'other' && row.type ? { customLabel: row.type } : {}),
              amount: amt,
              ...(row.notes ? { notes: row.notes } : {}),
              createdAt: Date.now(),
            })
            importedDelta += amt
          }
        }
        if (importedDelta > 0) await syncReportTotal(rptId, importedDelta)
      }
      setCsvMode(false); setCsvText(''); setFileLoaded(false)
      await showAlert('Imported', 'The entries were added to the matching weeks.')
    } finally { setImporting(false) }
  }

  const weekTotal = totalOf(weekEntries.filter(e => !leaveDates.has(e.date)))
  const dayTotal = leaveDates.has(selectedDay) ? 0 : totalOf(weekEntries.filter(e => e.date === selectedDay))
  const displayTotal = viewMode === 'day' ? dayTotal : weekTotal
  // Submitted is locked as well as cleared: what the reviewer is reading must
  // not change underneath them. Reopening is a request (below).
  const isLocked = report?.status === 'cleared' || report?.status === 'submitted'

  const handleAskReopen = async () => {
    if (!report) return
    if (!reopenReason.trim()) { await showAlert('Reason needed', 'Say what needs changing, so they know why.'); return }
    setAskingReopen(true)
    try {
      await updateDoc(doc(db, 'expense_reports', report.id!), {
        reopenRequest: { reason: reopenReason.trim(), at: Date.now(), byName: appUser.name },
      })
      await addSignOffAlert(appUser, {
        type: 'expense_submitted',
        message: `${appUser.name} asks to reopen expenses for ${weekLabel(report.weekStart)}: ${reopenReason.trim()}`,
        relatedId: report.id!,
      })
      setReopenReason('')
    } finally { setAskingReopen(false) }
  }

  const money = (n: number) => `₹${n.toLocaleString('en-IN')}`

  // Fuel is priced by the rate a manager set, not by what the rep types. No
  // rate configured means the feature is simply off and the old typed amount
  // stands — a zero rate would otherwise make every fuel claim worth nothing.
  const fuelRate = config.ratePerKm && config.ratePerKm > 0 ? config.ratePerKm : null
  const fuelByDistance = varForm.category === 'fuel' && fuelRate !== null

  /** Past weeks still to submit, sent-back ones included — they need the same tap. */
  const toSubmit = unfiledPastWeeks(reports, { includeSentBack: true })

  const STATUS_TEXT: Record<string, string> = {
    draft: 'Draft',
    submitted: 'Submitted, awaiting review',
    rejected: 'Sent back — edit and resubmit',
    cleared: 'Paid',
  }

  const action = (label: string, onClick: () => void, disabled?: boolean) => (
    <button className="oc-action" onClick={onClick} disabled={disabled}
      style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, fontWeight: 400,
               color: t.text2, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1 }}>
      {label}
    </button>
  )

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 40 }}>
      <PageHeader
        eyebrow="My expenses"
        title={isCurrentWeek && viewMode === 'week' ? 'This week' : weekLabel(activeWeekStart)}
        subtitle={
          report
            ? `${money(displayTotal)} ${viewMode === 'day' ? 'that day' : 'this week'} · ${STATUS_TEXT[report.status] ?? report.status}`
            : `${money(displayTotal)} ${viewMode === 'day' ? 'that day' : 'this week'}`
        }
        onBack={onBack}
        divider={false}
      />
      <TabBar
        value={mainTab}
        onChange={setMainTab}
        tabs={[{ id: 'log', label: 'Log' }, { id: 'reports', label: 'Reports' }]}
      />

      <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 28 }}>

        {/* Said on both tabs. A rep lands on Log, and the weeks that need
            submitting are listed under Reports — a note only there was a note
            the people who need it would never open. */}
        {toSubmit.length > 0 && (
          <div data-testid="weeks-to-submit" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Note tone="warn">
              {toSubmit.length === 1 ? '1 past week has' : `${toSubmit.length} past weeks have`} not
              reached your manager. Logging an expense does not send it — open each week marked
              “Not submitted”, scroll down and press Submit this week for review.
            </Note>
            {mainTab === 'log' && (
              <div>{action(`Show ${toSubmit.length === 1 ? 'it' : 'them'}`, () => setMainTab('reports'))}</div>
            )}
          </div>
        )}

        {/* ── REPORTS ── */}
        {mainTab === 'reports' && (() => {
          // Newest week first, by the week itself. Sorting by when the report
          // was created put a week back-filled later above the weeks after it.
          const all = [...reports].sort((a, b) => b.weekStart.localeCompare(a.weekStart))
          const sorted = all.filter(r =>
            reportFilter === 'all' ? true
              : reportFilter === 'open' ? r.status === 'draft' || r.status === 'rejected'
              : r.status === reportFilter)
          if (!all.length) return (
            <EmptyState
              title="No expense reports yet"
              body="Log a day under the Log tab and a weekly report is created for you."
              actionLabel="Start logging"
              onAction={() => setMainTab('log')}
            />
          )
          return (
            <>
            <div data-testid="report-filter">
              <ChipGroup value={reportFilter} onChange={setReportFilter}
                options={[
                  { id: 'all' as const, label: 'All' },
                  { id: 'open' as const, label: 'Not submitted' },
                  { id: 'submitted' as const, label: 'Submitted' },
                  { id: 'cleared' as const, label: 'Paid' },
                ]} />
            </div>
            {sorted.length === 0 ? (
              <EmptyState title="Nothing here"
                body={reportFilter === 'open' ? 'Every week is submitted.'
                  : reportFilter === 'submitted' ? 'No week is waiting to be paid.'
                  : 'No week has been paid yet.'} />
            ) : (
            <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
              {sorted.map(r => {
                const rTotal = totalOf(entries.filter(e => e.reportId === r.id))
                const needsAction = r.status === 'draft' || r.status === 'rejected'
                const thisWeek = r.weekStart >= getWeekStart()
                const label = r.status === 'draft'
                  ? thisWeek ? 'This week · submit it after Sunday' : 'Not submitted · tap to submit'
                  : r.status === 'submitted' && r.verifiedAt
                    ? `Checked by ${r.verifiedByName} · waiting for payment`
                    : STATUS_TEXT[r.status] ?? r.status
                return (
                  <button key={r.id} className="oc-row"
                    onClick={() => { setWeekStart(r.weekStart); setViewMode('week'); setMainTab('log') }}
                    style={{
                      display: 'flex', alignItems: 'baseline', gap: 16, width: '100%', textAlign: 'left',
                      background: 'none', border: 'none', borderTop: `0.5px solid ${t.border}`,
                      padding: '16px 14px', cursor: 'pointer',
                    }}>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: 'block', fontSize: 15, fontWeight: 500, color: t.text }}>
                        {weekLabel(r.weekStart)}
                      </span>
                      <span style={{ display: 'block', fontSize: 13, fontWeight: 400, marginTop: 3,
                                     color: needsAction && !thisWeek && rTotal > 0 ? t.warn : t.text3 }}>
                        {label}
                      </span>
                      {r.status === 'rejected' && (r as any).rejectNote && (
                        <span style={{ display: 'block', fontSize: 13, fontWeight: 400, color: t.warn, marginTop: 3 }}>
                          {(r as any).rejectNote}
                        </span>
                      )}
                    </span>
                    <span style={{ fontSize: 14, fontWeight: 400, whiteSpace: 'nowrap',
                                   color: needsAction ? t.warn : t.text2 }}>
                      {money(rTotal)}
                    </span>
                  </button>
                )
              })}
            </div>
            )}
            </>
          )
        })()}

        {/* ── LOG ── */}
        {mainTab === 'log' && (<>
          <Section label="View">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <ChipGroup
                value={viewMode}
                onChange={setViewMode}
                options={[
                  { id: 'week' as const, label: 'A whole week' },
                  { id: 'day' as const, label: 'One day' },
                ]}
              />
              {viewMode === 'week' ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <GhostButton onClick={() => setWeekStart(w => addDays(w, -7))}>Earlier</GhostButton>
                  <span style={{ fontSize: 13, fontWeight: 400, color: t.text3 }}>
                    {weekLabel(weekStart)}{isCurrentWeek ? ' · this week' : ''}
                  </span>
                  <GhostButton onClick={() => setWeekStart(w => addDays(w, 7))} disabled={isCurrentWeek}>
                    Later
                  </GhostButton>
                </div>
              ) : (
                <div style={{ maxWidth: 220 }}>
                  <DateInput type="date" value={selectedDay} max={today} onChange={setSelectedDay} />
                </div>
              )}
            </div>
          </Section>

          {!isLocked && (
            csvMode ? (
              <Section label="Import from a file" right={action('Cancel', () => { setCsvMode(false); setCsvText(''); setFileLoaded(false) })}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 560 }}>
                  <div style={{ fontSize: 13, fontWeight: 400, color: t.text3, lineHeight: 1.6 }}>
                    Four columns: date, type, amount, notes. Type is one of HQ, EX, OS, bus_fare,
                    fuel, food, lodging, printing or other. Weekends, holidays and days you were on
                    leave are skipped.
                  </div>

                  <label style={{ display: 'block', border: `0.5px dashed ${t.border2}`, borderRadius: 12,
                                  padding: 18, cursor: 'pointer' }}>
                    <input type="file" accept=".csv,.xlsx,.xls,text/csv" style={{ display: 'none' }}
                      onChange={e => {
                        const file = e.target.files?.[0]
                        if (!file) return
                        const isExcel = file.name.match(/\.xlsx?$/i)
                        const reader = new FileReader()
                        reader.onload = ev => {
                          const result = ev.target?.result
                          if (!result) return
                          if (isExcel) {
                            const wb = XLSX.read(result, { type: 'array' })
                            const ws = wb.Sheets[wb.SheetNames[0]]
                            const rows: unknown[][] = XLSX.utils.sheet_to_json(ws, { header: 1 })
                            if (isOcealgoFormat(rows)) {
                              setCsvText(rowsToCsvText(parseOcealgoSheet(rows)))
                            } else {
                              setCsvText(XLSX.utils.sheet_to_csv(ws))
                            }
                          } else {
                            setCsvText(result as string)
                          }
                          setFileLoaded(true)
                        }
                        isExcel ? reader.readAsArrayBuffer(file) : reader.readAsText(file)
                        e.target.value = ''
                      }} />
                    <div style={{ fontSize: 14, fontWeight: 400, color: t.text }}>
                      {csvText ? 'File loaded. Tap to replace it.' : 'Choose a .csv or .xlsx file'}
                    </div>
                  </label>

                  <Field label="Or paste the rows here">
                    <textarea value={csvText} onChange={e => { setCsvText(e.target.value); setFileLoaded(false) }} rows={5}
                      placeholder={'date,type,amount,notes\n2026-05-01,HQ,,\n2026-05-01,bus_fare,45,Morning auto'}
                      style={{ ...inputStyle(t), resize: 'vertical', fontFamily: 'monospace', fontSize: 12, lineHeight: 1.6 }} />
                  </Field>

                  <div>
                    <PrimaryButton onClick={handleImportCsv} disabled={importing || !fileLoaded}>
                      {importing ? 'Importing' : 'Import'}
                    </PrimaryButton>
                  </div>
                </div>
              </Section>
            ) : (
              <div>
                <GhostButton onClick={() => setCsvMode(true)}>Import from a file</GhostButton>
              </div>
            )
          )}

          {/* Daily rows */}
          <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
            {visibleDates.map(date => {
              const isHoliday = holidayDates.has(date)
              const isLeave = !isHoliday && leaveDates.has(date)
              const isWknd = isWeekend(date)
              const isToday = date === today
              const isWorking = !isLeave && !isHoliday && !isWknd
              const dayEntries = weekEntries.filter(e => e.date === date)
              const allowanceEntry = dayEntries.find(e => e.type === 'allowance')
              const variableEntries = dayEntries.filter(e => e.type === 'variable')
              const dayTot = isLeave || isWknd ? 0 : totalOf(dayEntries)
              const isAddingVar = addVarDay === date
              const isFuture = date > today

              const note = isHoliday ? 'Holiday'
                : isLeave ? 'On leave'
                : isWknd ? 'Weekend'
                : isFuture && dayEntries.length === 0 ? 'Not yet'
                : null

              return (
                <div key={date} style={{ borderTop: `0.5px solid ${t.border}`, padding: '16px 0',
                                         opacity: isWknd ? 0.5 : 1 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 16 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 15, fontWeight: 500, color: t.text }}>
                        {fmtDate(date)}
                        {isToday && (
                          <span style={{ fontSize: 13, fontWeight: 400, color: t.text3, marginLeft: 8 }}>Today</span>
                        )}
                      </div>
                      {note && (
                        <div style={{ fontSize: 13, fontWeight: 400, color: t.text3, marginTop: 3 }}>{note}</div>
                      )}
                    </div>
                    {dayTot > 0 && (
                      <div style={{ fontSize: 15, fontWeight: 500, color: t.text, whiteSpace: 'nowrap' }}>
                        {money(dayTot)}
                      </div>
                    )}
                  </div>

                  {isWorking && (
                    <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
                      {/* Daily allowance */}
                      {allowanceEntry ? (
                        <div>
                          <div style={{ display: 'flex', alignItems: 'baseline', gap: 16 }}>
                            <span style={{ flex: 1, fontSize: 14, fontWeight: 400, color: t.text }}>
                              {ALLOW_INFO[allowanceEntry.allowanceType!].label} allowance
                              <span style={{ color: t.text3 }}>
                                {' · '}{ALLOW_INFO[allowanceEntry.allowanceType!].sub}
                              </span>
                            </span>
                            <span style={{ fontSize: 14, fontWeight: 400, color: t.text2, whiteSpace: 'nowrap' }}>
                              {money(allowanceEntry.amount)}
                            </span>
                          </div>
                          {/* The working, shown. A claim that departs from what
                              the meter said is the one an admin wants to see,
                              so it says both rather than only the answer. */}
                          {allowanceEntry.allowanceFromKm !== undefined && (
                            <div style={{ fontSize: 12, color: t.text3, marginTop: 3 }}>
                              {allowanceEntry.allowanceFromKm} km on the meter{''}
                              {allowanceEntry.allowanceSuggested &&
                               allowanceEntry.allowanceSuggested !== allowanceEntry.allowanceType
                                ? ` · ${allowanceEntry.allowanceSuggested} was suggested`
                                : ''}
                            </div>
                          )}
                          {!isLocked && (
                            <div style={{ display: 'flex', gap: 14, marginTop: 8, flexWrap: 'wrap' }}>
                              {(['HQ', 'EX', 'OS'] as AllowanceType[])
                                .filter(a => a !== allowanceEntry.allowanceType)
                                .map(a => action(`Change to ${a}`, () => handleSetAllowance(date, a)))}
                              {action('Remove', () => handleRemoveAllowance(date))}
                            </div>
                          )}
                        </div>
                      ) : !isLocked && addDaDay === date ? (
                        <Field label="Which allowance applies"
                          hint={(() => {
                            const km = sessionFor(date)?.claimedDistanceKm
                            const suggested = suggestedAllowance(date)
                            // The distance does the arithmetic; the rep still
                            // presses. Nothing is claimed that nobody chose.
                            if (suggested && typeof km === 'number')
                              return `Your meter recorded ${km} km that day, which is ${km <= HQ_RADIUS_KM ? 'within' : 'beyond'} ${HQ_RADIUS_KM} km — so ${suggested} is picked out for you. Change it if the day was different, and pick OS if you stayed over.`
                            return 'No meter reading on that day, so nothing is picked out for you — choose the one that matches where you worked.'
                          })()}>
                          <ChipGroup
                            value={(suggestedAllowance(date) ?? '') as AllowanceType}
                            onChange={async (a: AllowanceType) => { await handleSetAllowance(date, a); setAddDaDay(null) }}
                            options={(['HQ', 'EX', 'OS'] as AllowanceType[]).map(a => ({
                              id: a,
                              label: `${a} · ${ALLOW_INFO[a].sub} · ${money(config[a.toLowerCase() as 'hq' | 'ex' | 'os'])}`,
                            }))}
                          />
                          <div style={{ marginTop: 10 }}>{action('Cancel', () => setAddDaDay(null))}</div>
                        </Field>
                      ) : null}

                      {/* Variable entries */}
                      {variableEntries.map(e => {
                        const cat = VAR_CATS.find(c => c.value === e.category)
                        return (
                          <div key={e.id} style={{ display: 'flex', alignItems: 'baseline', gap: 16 }}>
                            <span style={{ flex: 1, minWidth: 0 }}>
                              <span style={{ display: 'block', fontSize: 14, fontWeight: 400, color: t.text }}>
                                {e.customLabel || cat?.label}
                              </span>
                              {/* Shows its own arithmetic, so a claim can be
                                  checked without knowing today's rate. */}
                              {e.distanceKm !== undefined && (
                                <span style={{ display: 'block', fontSize: 13, fontWeight: 400, color: t.text3, marginTop: 3 }}>
                                  {e.distanceKm} km{e.ratePerKm ? ` at ${money(e.ratePerKm)} per km` : ''}
                                  {typeof e.meterKm === 'number' && e.distanceKm > e.meterKm
                                    ? ` · meter said ${e.meterKm} km` : ''}
                                </span>
                              )}
                              {e.aboveMeterReason && (
                                <span style={{ display: 'block', fontSize: 13, color: t.text2, marginTop: 3 }}>
                                  You said: {e.aboveMeterReason}
                                </span>
                              )}
                              {e.notes && (
                                <span style={{ display: 'block', fontSize: 13, fontWeight: 400, color: t.text3, marginTop: 3 }}>
                                  {e.notes}
                                </span>
                              )}
                            </span>
                            <span style={{ fontSize: 14, fontWeight: 400, color: t.text2, whiteSpace: 'nowrap' }}>
                              {money(e.amount)}
                            </span>
                            {!isLocked && action('Remove', () => handleRemoveEntry(e))}
                          </div>
                        )
                      })}

                      {/* Nudges */}
                      {isToday && dayEntries.length === 0 && (
                        <Note>Nothing logged for today yet.</Note>
                      )}
                      {isToday && !visitedDates.has(date) && isAfter6pmIST && !isHoliday && (
                        <div>
                          <Note tone="warn">Today has no visit log.</Note>
                          {onLogVisit && (
                            <div style={{ marginTop: 10 }}>{action('Log the visit now', () => onLogVisit(date))}</div>
                          )}
                        </div>
                      )}
                      {!isToday && dayEntries.length > 0 && !visitedDates.has(date) && date < today && (
                        <div>
                          <Note tone="warn">This day has expenses but no visit log.</Note>
                          {onLogVisit && (
                            <div style={{ marginTop: 10 }}>{action('Log the visit now', () => onLogVisit(date))}</div>
                          )}
                        </div>
                      )}

                      {/* Add an expense */}
                      {!isLocked && (
                        isAddingVar ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 460,
                                        borderTop: `0.5px solid ${t.border}`, paddingTop: 16 }}>
                            <Field label="What was it for">
                              <ChipGroup
                                value={varForm.category}
                                onChange={c => setVarForm(f => ({ ...f, category: c }))}
                                options={VAR_CATS.map(c => ({ id: c.value, label: c.label }))}
                              />
                            </Field>
                            {varForm.category === 'other' && (
                              <Field label="Describe it">
                                <input value={varForm.customLabel}
                                  onChange={e => setVarForm(f => ({ ...f, customLabel: e.target.value }))}
                                  placeholder="What was this expense" style={inputStyle(t)} />
                              </Field>
                            )}

                            {fuelByDistance ? (
                              <Field label="Distance travelled" required missing={!(parseFloat(varForm.km) > 0)}
                                hint={`Paid at ${money(fuelRate!)} per km. You do not enter the amount — it is worked out from this.`}>
                                <input type="number" inputMode="decimal" value={varForm.km}
                                  onChange={e => setVarForm(f => ({ ...f, km: e.target.value }))}
                                  placeholder={typeof sessionFor(addVarDay ?? '')?.claimedDistanceKm === 'number'
                                    ? String(sessionFor(addVarDay ?? '')!.claimedDistanceKm)
                                    : 'Kilometres'}
                                  style={inputStyle(t, { missing: !(parseFloat(varForm.km) > 0) })} />
                                <div style={{ fontSize: 13, fontWeight: 400, color: t.text3, marginTop: 7 }}>
                                  {parseFloat(varForm.km) > 0
                                    ? `That is ${money(round2(parseFloat(varForm.km) * fuelRate!))}.`
                                    : 'Enter the distance to see what it comes to.'}
                                  {typeof sessionFor(addVarDay ?? '')?.claimedDistanceKm === 'number'
                                    && ` The meter says ${sessionFor(addVarDay ?? '')!.claimedDistanceKm} km.`}
                                </div>
                                {fuelByDistance && needsMeterReason(
                                  parseFloat(varForm.km), sessionFor(addVarDay ?? '')?.claimedDistanceKm) && (
                                  <input
                                    aria-label="Reason for claiming above the meter"
                                    value={varForm.meterReason}
                                    onChange={e => setVarForm(f => ({ ...f, meterReason: e.target.value }))}
                                    placeholder="Why more than the meter? Goes with the claim."
                                    style={{ ...inputStyle(t, { missing: varForm.meterReason.trim().length < ABOVE_METER_MIN_REASON }), marginTop: 8 }} />
                                )}
                              </Field>
                            ) : (
                              <Field label="Amount" required missing={!(parseFloat(varForm.amount) > 0)}
                                hint={varForm.category === 'fuel'
                                  ? 'No ₹ per km rate has been set, so enter the amount yourself.'
                                  : undefined}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                  <input type="number" inputMode="decimal" value={varForm.amount}
                                    onChange={e => setVarForm(f => ({ ...f, amount: e.target.value }))}
                                    placeholder="45" style={{ ...inputStyle(t, { missing: !(parseFloat(varForm.amount) > 0) }), flex: 1, minWidth: 0 }} />
                                  {/* Said beside the box, so the rounding is never a surprise on the sheet. */}
                                  {(() => {
                                    const typed = parseFloat(varForm.amount)
                                    const r = roundClaim(typed)
                                    return typed > 0 && r !== typed && (
                                      <span data-testid="amount-rounded" style={{ fontSize: 13, color: t.text2, whiteSpace: 'nowrap' }}>
                                        Counted as {money(r)}
                                      </span>
                                    )
                                  })()}
                                </div>
                              </Field>
                            )}
                            <Field label="Notes">
                              <input value={varForm.notes}
                                onChange={e => setVarForm(f => ({ ...f, notes: e.target.value }))}
                                placeholder="Optional" style={inputStyle(t)} />
                            </Field>
                            {/* Only on a day nobody worked. Not a refusal — the
                                days that go wrong are the expensive ones — but
                                somebody has to read it before it is cleared. */}
                            {!presentOn(date) && (
                              <Field label="Why were you spending on a day you did not work?"
                                required missing={varForm.noDutyReason.trim().length < 5}
                                hint="There is no duty session on this date. You can still claim it, and an admin will read this when they clear the week.">
                                <input value={varForm.noDutyReason}
                                  onChange={e => setVarForm(f => ({ ...f, noDutyReason: e.target.value }))}
                                  placeholder="Travelled the night before an outstation market"
                                  style={inputStyle(t, { missing: varForm.noDutyReason.trim().length < 5 })} />
                              </Field>
                            )}
                            <div style={{ display: 'flex', gap: 10 }}>
                              <PrimaryButton onClick={handleAddVariable}>Add</PrimaryButton>
                              <GhostButton onClick={() => {
                                setAddVarDay(null)
                                setVarForm({ category: 'bus_fare', amount: '', km: '', customLabel: '', notes: '', noDutyReason: '', meterReason: '' })
                              }}>
                                Cancel
                              </GhostButton>
                            </div>
                          </div>
                        ) : (
                          <div style={{ display: 'flex', gap: 14 }}>
                            {action('Add an expense', () => { setAddVarDay(date); setAddDaDay(null) })}
                            {/* Only offered on a day that was worked. Money
                                already spent is a different question and is
                                never gated on it — that is the expense above,
                                which stays available whatever the day did. */}
                            {!allowanceEntry && dayWorked(date) &&
                              action(
                                suggestedAllowance(date)
                                  ? `Add the ${suggestedAllowance(date)} allowance`
                                  : 'Add the daily allowance',
                                () => { setAddDaDay(date); setAddVarDay(null) })}
                            {!allowanceEntry && !dayWorked(date) && (
                              <span style={{ fontSize: 13, color: t.text3 }}>
                                No allowance — the day was not started and finished
                              </span>
                            )}
                          </div>
                        )
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {/* Submit / status */}
          {(report?.status === 'draft' || report?.status === 'rejected') && weekEntries.length > 0 && viewMode === 'week' && (
            <Section label="Submit">
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between',
                            gap: 16, marginBottom: 14, maxWidth: 460 }}>
                <span style={{ fontSize: 14, fontWeight: 400, color: t.text2 }}>Total for the week</span>
                <span style={{ fontSize: 15, fontWeight: 500, color: t.text }}>{money(weekTotal)}</span>
              </div>
              <PrimaryButton onClick={handleSubmitWeek} disabled={submitting}>
                {submitting ? 'Submitting' : 'Submit this week for review'}
              </PrimaryButton>
            </Section>
          )}

          {viewMode === 'week' && weekEntries.length === 0 && !isLocked
            && (!report || report.status === 'draft' || report.status === 'rejected') && (
            <Section label="Submit">
              <div style={{ maxWidth: 460 }}>
                <div style={{ fontSize: 14, fontWeight: 400, color: t.text3, lineHeight: 1.6, marginBottom: 14 }}>
                  Nothing is logged for this week. If you genuinely had no expenses, say so — left
                  blank it is indistinguishable from a week you forgot to fill in.
                </div>
                <PrimaryButton onClick={handleSubmitNil} disabled={submitting}>
                  {submitting ? 'Submitting' : 'Nothing to claim this week'}
                </PrimaryButton>
              </div>
            </Section>
          )}

          {report?.status === 'submitted' && (
            <Note>
              {report.nilReturn && weekTotal === 0 ? 'Declared as nothing to claim' : 'Submitted'}
              {report.submittedAt
                ? ` on ${new Date(report.submittedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`
                : ''} and waiting for review. It is locked now — to change anything, ask {reopener} to reopen it.
            </Note>
          )}
          {report?.status === 'submitted' && (
            report.reopenRequest ? (
              <Note tone="warn">
                You asked to reopen it: {report.reopenRequest.reason}. Waiting on {reopener}.
              </Note>
            ) : (
              <Section label="Need to change something?">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 460 }}>
                  <input value={reopenReason} onChange={e => setReopenReason(e.target.value)}
                    placeholder="Missed Tuesday's bus fare" aria-label="Why reopen"
                    style={inputStyle(t)} />
                  <div>
                    <GhostButton onClick={handleAskReopen} disabled={askingReopen}>
                      {askingReopen ? 'Asking' : `Ask ${reopener} to reopen it`}
                    </GhostButton>
                  </div>
                </div>
              </Section>
            )
          )}

          {report?.status === 'rejected' && (
            <Note tone="warn">
              This week was sent back{(report as any).rejectNote ? `: ${(report as any).rejectNote}` : '.'}
              {' '}Edit the entries and submit again.
            </Note>
          )}

          {report?.status === 'cleared' && (
            <Note>
              Cleared{report.clearedAt
                ? ` on ${new Date(report.clearedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`
                : ''}{report.clearedByName ? ` by ${report.clearedByName}` : ''}.
              {report.clearNote ? ` ${report.clearNote}` : ''}
            </Note>
          )}
        </>)}
      </div>
      {modal}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// ADMIN VIEW
// ─────────────────────────────────────────────────────────────────────────────
function AdminView({ onBack, appUser, onViewVisitLog }: { onBack: () => void; appUser: AppUser; onViewVisitLog?: (userName: string, date: string) => void }) {
  const { t } = useTheme()
  const { modal, showAlert, showConfirm } = useConfirm()
  const [tab, setTab] = useState<'reports' | 'config'>('reports')
  const [config, setConfig] = useState<ExpenseConfig>(DEFAULT_CONFIG)
  const [configForm, setConfigForm] = useState({ hq: '200', ex: '300', os: '450', ratePerKm: '' })
  const canSetRates = can(appUser, 'clear_expenses')
  const [savingConfig, setSavingConfig] = useState(false)
  const [reportsRaw, setReports] = useState<ExpenseReport[]>([])
  const [entriesRaw, setEntries] = useState<ExpenseEntry[]>([])
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [statusFilter, setStatusFilter] = useState<'submitted' | 'verified' | 'draft' | 'cleared' | 'rejected' | 'all'>('submitted')
  /** Who can be asked to clear a verified week: approved admins, by name. */
  const [admins, setAdmins] = useState<{ uid: string; name: string }[]>([])
  const [verifyTo, setVerifyTo] = useState('')
  const [verifyNote, setVerifyNote] = useState('')
  const [verifyingId, setVerifyingId] = useState<string | null>(null)
  /** Only an admin pays. A manager verifies and passes the week on. */
  const iClear = isAdminRole(appUser)
  /** A week going back to the rep is no longer the week that was verified. */
  const unverify = {
    verifiedAt: deleteField(), verifiedBy: deleteField(), verifiedByName: deleteField(),
    verifyNote: deleteField(), clearRequest: deleteField(),
  }
  /** Reps already reminded from this screen, so a second tap does not send a second push. */
  const team = useTeam()
  // A manager sees their own team's weeks only: their reportees, staff nobody
  // is assigned to yet, and their own. Not another manager's, nor their people.
  const sees = useCanSee(appUser, team)
  const reports = React.useMemo(() => reportsRaw.filter(r => sees(r.userId)), [reportsRaw, sees])
  const entries = React.useMemo(() => {
    const ids = new Set(reports.map(r => r.id))
    return entriesRaw.filter(e => ids.has(e.reportId) || sees(e.userId))
  }, [entriesRaw, reports, sees])
  const [reminded, setReminded] = useState<Set<string>>(new Set())
  const [clearingId, setClearingId] = useState<string | null>(null)
  const [clearNote, setClearNote] = useState('')
  const [rejectingId, setRejectingId] = useState<string | null>(null)
  const [rejectNote, setRejectNote] = useState('')
  const [visitLogMap, setVisitLogMap] = useState<Map<string, Set<string>>>(new Map())
  const [allLeaves, setAllLeaves] = useState<LeaveRecord[]>([])
  const [allHolidays, setAllHolidays] = useState<Holiday[]>([])
  // Which claims the list shows: a week (this one, to start), a day, or every
  // week — and everybody or one person.
  const [when, setWhen] = useState<'week' | 'day' | 'all'>('week')
  const [pickWeek, setPickWeek] = useState(getWeekStart())
  const [pickDay, setPickDay] = useState(localDateStr())
  const [person, setPerson] = useState('')

  useEffect(() => {
    const u1 = onSnapshot(doc(db, 'expense_config', 'main'), snap => {
      if (snap.exists()) {
        const d = snap.data() as ExpenseConfig
        setConfig({ ...DEFAULT_CONFIG, ...d })
        setConfigForm({
          hq: String(d.hq ?? 200), ex: String(d.ex ?? 300), os: String(d.os ?? 450),
          ratePerKm: d.ratePerKm !== undefined ? String(d.ratePerKm) : '',
        })
      }
    })
    const u2 = onSnapshot(collection(db, 'expense_reports'), snap => {
      setReports(snap.docs.map(d => ({ id: d.id, ...d.data() } as ExpenseReport)).sort((a, b) => b.createdAt - a.createdAt))
    })
    const u3 = onSnapshot(collection(db, 'expense_entries'), snap => {
      setEntries(snap.docs.map(d => ({ id: d.id, ...d.data() } as ExpenseEntry)))
    })
    const u4 = onSnapshot(query(collection(db, 'leave_records'), where('status', '==', 'active')), snap => {
      setAllLeaves(snap.docs.map(d => ({ id: d.id, ...d.data() } as LeaveRecord)))
    })
    const u5 = onSnapshot(collection(db, 'holidays'), snap => {
      setAllHolidays(snap.docs.map(d => ({ id: d.id, ...d.data() } as Holiday)))
    })
    const u6 = onSnapshot(query(collection(db, 'users'), where('role', 'in', ['admin', 'super_admin'])), snap => {
      setAdmins(snap.docs
        .map(d => ({ uid: d.id, ...(d.data() as { name?: string; status?: string }) }))
        .filter(u => u.status === 'approved')
        .map(u => ({ uid: u.uid, name: u.name || 'Admin' }))
        .sort((a, b) => a.name.localeCompare(b.name)))
    })
    return () => { u1(); u2(); u3(); u4(); u5(); u6() }
  }, [])

  const handleSaveConfig = async () => {
    const hq = parseFloat(configForm.hq), ex = parseFloat(configForm.ex), os = parseFloat(configForm.os)
    if ([hq, ex, os].some(isNaN)) { await showAlert('Amounts needed', 'Enter a number for each of the three rates.'); return }

    // Left blank the ₹/km rate is simply unset, and the fuel claim falls back
    // to a typed amount. Zero is not the same as unset and is rejected — it
    // would silently make every fuel claim worth nothing.
    const rateRaw = configForm.ratePerKm.trim()
    const ratePerKm = rateRaw === '' ? undefined : parseFloat(rateRaw)
    if (ratePerKm !== undefined && (isNaN(ratePerKm) || ratePerKm <= 0)) {
      await showAlert('Check the fuel rate', 'Enter a rate above zero, or leave it blank to let reps type the amount themselves.')
      return
    }

    setSavingConfig(true)
    try {
      await setDoc(doc(db, 'expense_config', 'main'), {
        hq, ex, os,
        ...(ratePerKm !== undefined ? { ratePerKm } : {}),
        updatedAt: Date.now(), updatedBy: appUser.uid,
      })
    } catch (e: any) {
      await showAlert('Could not save',
        e?.code === 'permission-denied'
          ? 'Setting the rates needs the “Verify expense reports” permission.'
          : 'Something went wrong. Try again.')
    } finally { setSavingConfig(false) }
  }

  const handleClear = async (r: ExpenseReport) => {
    if (!can(appUser, 'clear_expenses')) {
      await showAlert('Not allowed', 'Clearing an expense report needs the “Verify expense reports” permission.')
      return
    }
    if (!maySignOffFor(appUser, 'clear_expenses', ownerOf(r))) {
      await showAlert(
        'An admin has to clear this one',
        r.userId === appUser.uid
          ? 'You cannot clear your own claim, whatever else you can clear.'
          : `${r.userName} is a manager too, so an admin handles their claim, not another manager.`,
      )
      return
    }
    const liveTotal = reportTotal(r.id!)
    const isNil = r.nilReturn && liveTotal === 0
    // Paying is an admin's job. A manager verifies and passes it on; a nil
    // week has nothing to pay, so a manager may still close one off.
    if (!isNil && !iClear) {
      await showAlert('An admin clears this', 'Verify the week and choose an admin to clear it.')
      return
    }
    if (!await showConfirm(
      isNil ? 'Acknowledge this week?' : 'Clear this report?',
      isNil
        ? `${r.userName} declared nothing to claim for ${weekLabel(r.weekStart)}. Nothing is paid — this just closes the week off.

This cannot be undone.`
        : `${r.userName} is marked as paid ₹${liveTotal.toLocaleString('en-IN')} for ${weekLabel(r.weekStart)}.${
            r.verifiedAt ? '' : '\n\nNo manager has verified this week.'}

This cannot be undone.`,
      isNil ? 'Acknowledge' : 'Clear it')) return
    setClearingId(r.id!)
    try {
      await updateDoc(doc(db, 'expense_reports', r.id!), {
        status: 'cleared', clearedAt: Date.now(),
        totalAmount: liveTotal,
        clearedBy: appUser.uid, clearedByName: appUser.name,
        ...(clearNote ? { clearNote } : {}),
      })
      await addDoc(collection(db, 'alerts'), {
        type: 'expense_submitted',
        message: isNil
          ? `Your nil return for ${weekLabel(r.weekStart)} was acknowledged${clearNote ? `. ${clearNote}` : '.'}`
          : `Your expenses for ${weekLabel(r.weekStart)} were cleared — ₹${liveTotal.toLocaleString('en-IN')}${clearNote ? `. ${clearNote}` : '.'}`,
        relatedId: r.id!, read: false, toUid: r.userId, createdAt: Date.now(),
      })
      setClearNote('')
    } finally { setClearingId(null) }
  }

  const handleReject = async (r: ExpenseReport) => {
    if (!can(appUser, 'clear_expenses')) {
      await showAlert('Not allowed', 'Sending a report back needs the “Verify expense reports” permission.')
      return
    }
    // Sending back is the same authority as clearing — it decides whether
    // somebody gets paid this week — so it answers to the same question.
    if (!maySignOffFor(appUser, 'clear_expenses', ownerOf(r))) {
      await showAlert(
        'An admin has to handle this one',
        r.userId === appUser.uid
          ? 'You cannot action your own claim, whatever else you can action.'
          : `${r.userName} is a manager too, so an admin handles their claim, not another manager.`,
      )
      return
    }
    if (!rejectNote.trim()) { await showAlert('Reason needed', 'Say why it is going back, so they know what to fix.'); return }
    if (!await showConfirm('Send this back?', `${r.userName} is notified and can edit and resubmit the week.`, 'Send back')) return
    setRejectingId(r.id!)
    try {
      await updateDoc(doc(db, 'expense_reports', r.id!), {
        status: 'rejected', rejectedAt: Date.now(),
        rejectedBy: appUser.uid, rejectedByName: appUser.name,
        rejectNote: rejectNote.trim(),
        ...unverify,
      })
      await addDoc(collection(db, 'alerts'), {
        type: 'expense_submitted',
        message: `Your expenses for ${weekLabel(r.weekStart)} were sent back: ${rejectNote.trim()} Please edit and submit again.`,
        relatedId: r.id!, read: false, toUid: r.userId, createdAt: Date.now(),
      })
      setRejectNote('')
    } finally { setRejectingId(null) }
  }

  /** A filer's request for a submitted week back: reopen it (sent back for edits) or refuse. */
  const handleReopen = async (r: ExpenseReport, yes: boolean) => {
    if (!can(appUser, 'clear_expenses')) {
      await showAlert('Not allowed', 'Reopening a week needs the “Verify expense reports” permission. An admin can reopen it, or turn the permission on for you under Team → Show permissions.')
      return
    }
    if (!maySignOffFor(appUser, 'clear_expenses', ownerOf(r))) {
      await showAlert('An admin has to handle this one',
        r.userId === appUser.uid
          ? 'You cannot reopen your own claim.'
          : `${r.userName} is a manager too, so an admin decides their request, not another manager.`)
      return
    }
    const why = r.reopenRequest?.reason ?? ''
    if (!await showConfirm(yes ? 'Reopen this week?' : 'Refuse to reopen?',
      yes ? `${r.userName} can edit ${weekLabel(r.weekStart)} and submit it again.`
          : `${weekLabel(r.weekStart)} stays submitted as it is.`,
      yes ? 'Reopen' : 'Refuse')) return
    setRejectingId(r.id!)
    try {
      await updateDoc(doc(db, 'expense_reports', r.id!), yes ? {
        status: 'rejected', rejectedAt: Date.now(),
        rejectedBy: appUser.uid, rejectedByName: appUser.name,
        rejectNote: `Reopened at your request — ${why}`,
        reopenRequest: deleteField(),
        ...unverify,
      } : { reopenRequest: deleteField() })
      await addDoc(collection(db, 'alerts'), {
        type: 'expense_submitted',
        message: yes
          ? `${appUser.name} reopened your expenses for ${weekLabel(r.weekStart)}. Make the change and submit again.`
          : `${appUser.name} kept your expenses for ${weekLabel(r.weekStart)} as submitted.`,
        relatedId: r.id!, read: false, toUid: r.userId, createdAt: Date.now(),
      })
    } finally { setRejectingId(null) }
  }

  /**
   * Checked, and passed to an admin to pay.
   *
   * The week stays `submitted` — verified is a note on it, not a new state —
   * so everything that already waits on submitted weeks still sees it, and
   * the admin's Clear is the one place money changes hands. Asking again,
   * of the same admin or a different one, is the same call.
   */
  /** The pick, else whoever was asked last time, else the only admin there is. */
  /** Whose week this is, with their reporting line, for the sign-off checks. */
  const ownerOf = (r: ExpenseReport) =>
    ({ uid: r.userId, role: r.userRole, managerId: team.byUid.get(r.userId)?.managerId })

  const chosenAdmin = (r: ExpenseReport) =>
    verifyTo || r.clearRequest?.toUid || (admins.length === 1 ? admins[0].uid : '')

  /**
   * Why this person cannot verify or send back this week, or null if they can.
   *
   * Three different reasons, said as three different things. They used to be
   * folded into one — "X is at your own level" — which a manager without the
   * permission was shown about an ordinary rep, and rightly found baffling.
   */
  const whyCannotSignOff = (r: ExpenseReport): string | null => {
    if (maySignOffFor(appUser, 'clear_expenses', ownerOf(r))) return null
    if (r.userId === appUser.uid) return 'This is your own claim, so an admin checks and clears it.'
    if (!can(appUser, 'clear_expenses')) {
      return 'You do not have the "Verify expense reports" permission, so an admin checks and clears this week. '
        + 'An admin can turn it on for you under Team → Active → your name → Show permissions.'
    }
    if (r.userRole === 'sales_manager' || r.userRole === 'admin' || r.userRole === 'super_admin') {
      return `${r.userName} is a manager too, and one manager's claim is checked by an admin, not by another manager.`
    }
    const owner = team.byUid.get(r.userId)
    return `${r.userName} reports to ${owner?.managerName || 'another manager'}, so they or an admin check this week.`
  }

  const handleVerify = async (r: ExpenseReport) => {
    const why = whyCannotSignOff(r)
    if (why) { await showAlert('An admin has to handle this one', why); return }
    const to = admins.find(a => a.uid === chosenAdmin(r))
    if (!to) { await showAlert('Choose an admin', 'Pick the admin who should clear this week.'); return }
    const total = reportTotal(r.id!)
    const again = !!r.verifiedAt
    if (!await showConfirm(again ? `Ask ${to.name} to clear it?` : 'Verify this week?',
      `${r.userName}'s ${money(total)} for ${weekLabel(r.weekStart)} goes to ${to.name} to clear. ${to.name} is notified.`,
      again ? 'Ask' : 'Verify and send')) return
    setVerifyingId(r.id!)
    try {
      const note = verifyNote.trim()
      const now = Date.now()
      await updateDoc(doc(db, 'expense_reports', r.id!), {
        ...(again ? {} : {
          verifiedAt: now, verifiedBy: appUser.uid, verifiedByName: appUser.name,
          ...(note ? { verifyNote: note } : {}),
        }),
        clearRequest: { toUid: to.uid, toName: to.name, byUid: appUser.uid, byName: appUser.name, at: now },
      })
      await addDoc(collection(db, 'alerts'), {
        type: 'expense_verified',
        message: `${appUser.name} verified ${r.userName}'s expenses for ${weekLabel(r.weekStart)} (${money(total)}) `
          + `and asks you to clear them${note ? `: ${note}` : '.'}`,
        relatedId: r.id!, read: false, toUid: to.uid, url: '/', createdAt: now,
      })
      if (!again) {
        await addDoc(collection(db, 'alerts'), {
          type: 'expense_submitted',
          message: `${appUser.name} checked your expenses for ${weekLabel(r.weekStart)} and sent them to ${to.name} for payment.`,
          relatedId: r.id!, read: false, toUid: r.userId, createdAt: now,
        })
      }
      setVerifyNote('')
    } catch (e: any) {
      await showAlert('Could not verify', e?.code === 'permission-denied'
        ? 'You are not allowed to verify this week.' : 'Something went wrong. Try again.')
    } finally { setVerifyingId(null) }
  }

  const reportTotal = (rId: string) => totalOf(entries.filter(e => e.reportId === rId))

  /**
   * Drafts are listed now. They used to be left out of every filter, "Everything"
   * included, on the reasoning that a manager only reviews what was sent — and
   * the result was a manager who could not see a single rupee of a rep who had
   * logged five weeks and never pressed Submit, with nothing saying why. A draft
   * still cannot be cleared; it can be seen, and chased.
   *
   * An empty draft is a week somebody opened and spent nothing in, and is left
   * out: listing it would bury the ones with money in them.
   */
  const byStatus = (r: ExpenseReport) => {
    if (r.status === 'draft' && reportTotal(r.id!) === 0) return false
    // Verified is a narrower Submitted: still waiting to be paid, and a
    // manager has checked it. Submitted keeps both, so an admin's main
    // list is never missing the weeks that are actually ready for them.
    if (statusFilter === 'verified') return r.status === 'submitted' && !!r.verifiedAt
    return statusFilter === 'all' || r.status === statusFilter
  }
  /**
   * A nudge to the rep, through the same alert that reaches their bell and
   * their phone. Says which weeks and how much, so they can find them.
   */
  const remind = async (userId: string) => {
    const theirs = unfiledPastWeeks(reports).filter(r => r.userId === userId)
    if (theirs.length === 0) return
    const total = theirs.reduce((n, r) => n + reportTotal(r.id!), 0)
    try {
      await addDoc(collection(db, 'alerts'), {
        type: 'expense_unfiled',
        message: `${appUser.name} is waiting for your expenses: ${theirs.length} week${theirs.length > 1 ? 's' : ''} `
          + `(${money(total)}) not submitted yet. Open Expense reports → Reports, tap each Draft week and press Submit.`,
        relatedId: theirs[0].id!, toUid: userId, url: '/?go=expenses',
        read: false, createdAt: Date.now(),
      })
      setReminded(prev => new Set(prev).add(userId))
    } catch (e: any) {
      await showAlert('Could not send the reminder', e?.message ?? 'Try again.')
    }
  }
  const byPerson = (r: ExpenseReport) => !person || r.userId === person
  const filtered = reports.filter(r => byStatus(r) && byPerson(r)
    && (when !== 'week' || r.weekStart === pickWeek))
  /** Past weeks with money in them that the rep has not submitted. */
  const unfiled = unfiledPastWeeks(reports).filter(byPerson)
  const unfiledTotal = unfiled.reduce((n, r) => n + reportTotal(r.id!), 0)
  const unfiledElsewhere = when === 'week' ? unfiled.filter(r => r.weekStart !== pickWeek).length : 0
  /**
   * Claims awaiting review that the week picked hides. Reps file a week after
   * it ends, so "this week" is often empty while last week waits — said, so
   * the default view never quietly hides work.
   */
  const waitingElsewhere = when === 'week'
    ? reports.filter(r => r.status === 'submitted' && byPerson(r) && r.weekStart !== pickWeek).length : 0

  /** Everybody who has ever filed, for the person filter. */
  const people = [...new Map(reports.map(r => [r.userId, r.userName])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1]))
    .map(([value, label]) => ({ value, label }))

  /**
   * One day's spending, person by person. Drafts included: a week is filed
   * after it ends, so a day this week lives only in a draft — and what was
   * spent today is exactly what a day view is for. Each says where its week is.
   */
  const dayRows = when !== 'day' ? [] : (() => {
    const reportOf = new Map(reports.map(r => [r.id!, r]))
    const out = new Map<string, { report: ExpenseReport; entries: ExpenseEntry[] }>()
    for (const e of entries) {
      if (e.date !== pickDay) continue
      const r = reportOf.get(e.reportId)
      if (!r || !byPerson(r)) continue
      const row = out.get(r.id!) ?? { report: r, entries: [] }
      row.entries.push(e)
      out.set(r.id!, row)
    }
    return [...out.values()].sort((a, b) => a.report.userName.localeCompare(b.report.userName))
  })()
  const dayTotal = dayRows.reduce((n, r) => n + totalOf(r.entries), 0)

  /** From a day to the week it belongs to, opened, where it can be cleared. */
  const openWeek = (r: ExpenseReport) => {
    setWhen('week')
    setPickWeek(r.weekStart)
    setStatusFilter(r.status)
    setExpandedId(r.id!)
  }

  useEffect(() => {
    if (!expandedId) return
    const r = reports.find(x => x.id === expandedId)
    if (!r) return
    const key = `${r.userId}_${r.weekStart}`
    const weekDates = getWeekDates(r.weekStart)
    getDocs(query(
      collection(db, 'visit_logs'),
      where('salesPersonId', '==', r.userId),
      where('date', 'in', weekDates),
    )).then(snap => {
      const logged = new Set(
        snap.docs
          .map(d => d.data() as DailyVisitLog)
          .filter(l => !l.isNoEntry)
          .map(l => l.date)
      )
      setVisitLogMap(prev => new Map(prev).set(key, logged))
    })
  }, [expandedId])

  /**
   * What is waiting on the person looking. An admin is waiting to pay every
   * submitted week; a manager only has the ones nobody has verified yet.
   */
  const waitingOnMe = (r: ExpenseReport) => r.status === 'submitted' && (iClear || !r.verifiedAt)
  const pendingTotal = reports.filter(waitingOnMe).reduce((s, r) => s + reportTotal(r.id!), 0)
  const clearedTotal = reports.filter(r => r.status === 'cleared').reduce((s, r) => s + reportTotal(r.id!), 0)

  const money = (n: number) => `₹${n.toLocaleString('en-IN')}`

  const STATUS_TEXT: Record<string, string> = {
    submitted: 'Submitted',
    rejected: 'Sent back',
    cleared: 'Paid',
    draft: 'Not submitted',
  }
  /** A draft for the week still running is not late — it is filed after the week ends. */
  const statusText = (r: ExpenseReport) => {
    if (r.status === 'draft' && r.weekStart >= getWeekStart()) return 'This week · still open'
    if (r.status === 'submitted' && r.verifiedAt) {
      if (r.clearRequest?.toUid === appUser.uid) return 'Verified · asked you to clear'
      return r.clearRequest ? `Verified · with ${r.clearRequest.toName}` : 'Verified'
    }
    return STATUS_TEXT[r.status] ?? r.status
  }

  const action = (label: string, onClick: () => void, disabled?: boolean) => (
    <button className="oc-action" onClick={onClick} disabled={disabled}
      style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, fontWeight: 400,
               color: t.text2, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1 }}>
      {label}
    </button>
  )

  const pendingCount = reports.filter(waitingOnMe).length

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 40 }}>
      <PageHeader
        eyebrow="Admin"
        title="Expenses"
        subtitle={pendingCount > 0
          ? `${money(pendingTotal)} across ${pendingCount} report${pendingCount > 1 ? 's' : ''} waiting on you`
          : 'Nothing is waiting for review'}
        onBack={onBack}
        divider={false}
      />
      <TabBar
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'reports', label: 'Reports' },
          // Setting what a day is worth is a money decision, so it follows the
          // same permission as signing one off.
          ...(canSetRates ? [{ id: 'config' as const, label: 'Rates' }] : []),
        ]}
      />

      <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 28 }}>

        {/* ── ALLOWANCE CONFIG ── */}
        {tab === 'config' && (
          <Section label="Daily allowance rates">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 460 }}>
              <div style={{ fontSize: 14, fontWeight: 400, color: t.text3, lineHeight: 1.6 }}>
                What a salesperson is paid per working day, depending on how far they travelled.
                Changing a rate affects new entries only.
              </div>
              {(['hq', 'ex', 'os'] as const).map(key => {
                const info = ALLOW_INFO[key.toUpperCase() as AllowanceType]
                return (
                  <Field key={key} label={`${info.label} — ${info.sub}`}
                    hint={`Currently ${money(config[key])}.`}>
                    <input type="number" inputMode="decimal" value={configForm[key]}
                      onChange={e => setConfigForm(f => ({ ...f, [key]: e.target.value }))}
                      style={inputStyle(t)} />
                  </Field>
                )
              })}
              <div style={{ borderTop: `0.5px solid ${t.border}`, paddingTop: 20 }}>
                <Field label="Fuel rate — ₹ per km"
                  hint={config.ratePerKm
                    ? `Currently ${money(config.ratePerKm)} per km. A rep logging fuel enters the distance and the amount is worked out from it.`
                    : 'Not set. Until it is, a rep logging fuel types the amount themselves.'}>
                  <input type="number" inputMode="decimal" value={configForm.ratePerKm}
                    onChange={e => setConfigForm(f => ({ ...f, ratePerKm: e.target.value }))}
                    placeholder="Leave blank to let reps type the amount" style={inputStyle(t)} />
                </Field>
              </div>

              <div>
                <PrimaryButton onClick={handleSaveConfig} disabled={savingConfig}>
                  {savingConfig ? 'Saving' : 'Save rates'}
                </PrimaryButton>
              </div>
            </div>
          </Section>
        )}

        {/* ── REPORTS ── */}
        {tab === 'reports' && (
          <>
            <StatGrid>
              <StatCard value={money(pendingTotal)} label="Submitted"
                context={pendingCount > 0 ? `${pendingCount} report${pendingCount > 1 ? 's' : ''}` : undefined} />
              <StatCard value={money(clearedTotal)} label="Paid" context="Cleared so far" />
              <StatCard value={reports.filter(r => r.status === 'rejected').length} label="Sent back"
                context="Waiting on a rep to fix" />
              <StatCard value={money(unfiledTotal)} label="Not submitted"
                context={unfiled.length > 0
                  ? `${unfiled.length} past week${unfiled.length > 1 ? 's' : ''} logged but never submitted`
                  : 'Every past week is submitted'} />
            </StatGrid>

            <FilterBox title="Expense reports" testId="expenses-box"
              note="When, who and the status you pick change the list in this box.">
            <div className="oc-wrap" style={{ gap: 16, alignItems: 'flex-end' }}>
              <div>
                <div style={{ fontSize: 12, color: t.text3, marginBottom: 6 }}>When</div>
                <ChipGroup value={when} onChange={setWhen}
                  options={[{ id: 'week' as const, label: 'A week' }, { id: 'day' as const, label: 'A day' },
                            { id: 'all' as const, label: 'All weeks' }]} />
              </div>
              {when === 'week' && (
                <div style={{ flex: '1 1 220px', maxWidth: 300 }}>
                  <WeekPicker value={pickWeek} onChange={setPickWeek} days={7} ariaLabel="Expense week" />
                </div>
              )}
              {when === 'day' && (
                <div style={{ flex: '1 1 200px', maxWidth: 260 }}>
                  <DayPicker value={pickDay} onChange={setPickDay} ariaLabel="Expense day" />
                </div>
              )}
              <div data-testid="expense-person" style={{ flex: '1 1 180px', maxWidth: 260 }}>
                <div style={{ fontSize: 12, color: t.text3, marginBottom: 6 }}>Person</div>
                <CustomSelect value={person} onChange={setPerson}
                  options={[{ value: '', label: 'Everybody' }, ...people]} placeholder="Everybody" />
              </div>
            </div>

            {when !== 'day' && (
            <Section label="Status">
              <ChipGroup
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  { id: 'submitted' as const, label: 'Submitted' },
                  { id: 'verified' as const, label: 'Verified' },
                  { id: 'draft' as const, label: 'Not submitted' },
                  { id: 'rejected' as const, label: 'Sent back' },
                  { id: 'cleared' as const, label: 'Paid' },
                  { id: 'all' as const, label: 'All' },
                ]}
              />
            </Section>
            )}

            {waitingElsewhere > 0 && (
              <div data-testid="waiting-elsewhere" style={{ fontSize: 13, color: t.warn }}>
                {waitingElsewhere} more submitted in other weeks ·{' '}
                <button className="oc-action" onClick={() => { setWhen('all'); setStatusFilter('submitted') }}
                  style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.accent, cursor: 'pointer' }}>
                  Show them
                </button>
              </div>
            )}

            {unfiled.length > 0 && statusFilter !== 'draft' && (when !== 'week' || unfiledElsewhere > 0) && (
              <div data-testid="unfiled-elsewhere" style={{ fontSize: 13, color: t.warn }}>
                {unfiled.length} past week{unfiled.length > 1 ? 's' : ''} ({money(unfiledTotal)}) logged but not submitted ·{' '}
                <button className="oc-action" onClick={() => { setWhen('all'); setStatusFilter('draft') }}
                  style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.accent, cursor: 'pointer' }}>
                  Show them
                </button>
              </div>
            )}

            {when === 'day' ? (
              dayRows.length === 0 ? (
                <EmptyState title="Nothing spent"
                  body={`No expense is logged for ${fmtDate(pickDay)}${person ? ' by this person' : ''}.`} />
              ) : (
                <div data-testid="expense-day">
                  <div style={{ fontSize: 13, color: t.text2, marginBottom: 8 }}>
                    {fmtDate(pickDay)} · <b style={{ color: t.text }}>{money(dayTotal)}</b> across {dayRows.length}{' '}
                    {dayRows.length === 1 ? 'person' : 'people'}
                  </div>
                  <ScrollList count={dayRows.length} label="people">
                  <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
                    {dayRows.map(({ report: r, entries: es }) => (
                      <div key={r.id} data-testid={`expense-day-${r.userId}`}
                        style={{ borderTop: `0.5px solid ${t.border}`, padding: '14px 0' }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 16 }}>
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <span style={{ display: 'block', fontSize: 15, fontWeight: 500, color: t.text }}>{r.userName}</span>
                            <span style={{ display: 'block', fontSize: 13, color: t.text3, marginTop: 3 }}>
                              {es.map(e => `${e.type === 'allowance'
                                ? `${ALLOW_INFO[e.allowanceType!].label} allowance`
                                : (e.customLabel || VAR_CATS.find(c => c.value === e.category)?.label || 'Expense')} ${money(e.amount)}`).join(' · ')}
                            </span>
                          </span>
                          <span style={{ textAlign: 'right', flexShrink: 0 }}>
                            <span style={{ display: 'block', fontSize: 15, fontWeight: 500, color: t.text }}>{money(totalOf(es))}</span>
                            <span style={{ display: 'block', fontSize: 13, marginTop: 3,
                                           color: r.status === 'submitted' ? t.warn : t.text3 }}>
                              {r.status === 'draft' ? 'Week not filed yet' : STATUS_TEXT[r.status] ?? r.status}
                            </span>
                          </span>
                        </div>
                        <div style={{ marginTop: 8 }}>
                          {action(`Open the week · ${weekLabel(r.weekStart)}`, () => openWeek(r))}
                        </div>
                      </div>
                    ))}
                  </div>
                  </ScrollList>
                </div>
              )
            ) : filtered.length === 0 ? (
              <EmptyState
                title="Nothing here"
                body={when === 'week'
                  ? `No report ${statusFilter === 'submitted' ? 'is waiting for review' : 'matches'} for ${weekLabel(pickWeek)}${person ? ' from this person' : ''}.`
                  : statusFilter === 'submitted'
                    ? 'No expense report is waiting for review.'
                    : statusFilter === 'draft'
                      ? 'Every week with expenses in it has been submitted.'
                      : statusFilter === 'verified'
                        ? 'No verified week is waiting to be paid.'
                      : 'No report matches that filter.'}
              />
            ) : (
              <ScrollList count={filtered.length} label="reports" height={760}>
              <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
                {filtered.map(r => {
                  const rEntries = entries.filter(e => e.reportId === r.id)
                  const isExpanded = expandedId === r.id
                  const key = `${r.userId}_${r.weekStart}`
                  const logged = visitLogMap.get(key)

                  // How many of the days they were due to log a visit actually have one.
                  let logSummary: string | null = null
                  let logShort = false
                  if (logged) {
                    const todayStr = localDateStr()
                    const userLeaveDates = new Set(allLeaves.filter(l => l.uid === r.userId).map(l => l.date))
                    const allHolidayDates = new Set(allHolidays.map(h => h.date))
                    const dueDays = getWeekDates(r.weekStart).filter(d =>
                      !isWeekend(d) && d <= todayStr && !userLeaveDates.has(d) && !allHolidayDates.has(d))
                    if (dueDays.length) {
                      const count = dueDays.filter(d => logged.has(d)).length
                      logSummary = `${count} of ${dueDays.length} days have a visit log`
                      logShort = count < dueDays.length
                    }
                  }

                  return (
                    <div key={r.id} style={{ borderTop: `0.5px solid ${t.border}`, padding: '18px 0' }}>
                      <button className="oc-action" onClick={() => { setExpandedId(isExpanded ? null : r.id!); setVerifyTo('') }}
                        style={{ display: 'flex', alignItems: 'baseline', gap: 16, width: '100%',
                                 textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}>
                        <span style={{ flex: 1, minWidth: 0 }}>
                          <span style={{ display: 'block', fontSize: 15, fontWeight: 500, color: t.text }}>
                            {r.userName}
                          </span>
                          <span style={{ display: 'block', fontSize: 13, fontWeight: 400, color: t.text3, marginTop: 3 }}>
                            {weekLabel(r.weekStart)}
                            {r.nilReturn && reportTotal(r.id!) === 0 && ' · nothing to claim'}
                            {r.status === 'submitted' && r.submittedAt &&
                              ` · submitted ${new Date(r.submittedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`}
                            {r.status === 'cleared' && r.clearedAt &&
                              ` · paid ${new Date(r.clearedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}${r.clearedByName ? ` by ${r.clearedByName}` : ''}`}
                          </span>
                          {logSummary && (
                            <span style={{ display: 'block', fontSize: 13, fontWeight: 400, marginTop: 3,
                                           color: logShort ? t.warn : t.text3 }}>
                              {logSummary}
                            </span>
                          )}
                        </span>
                        <span style={{ textAlign: 'right', flexShrink: 0 }}>
                          <span style={{ display: 'block', fontSize: 15, fontWeight: 500, color: t.text }}>
                            {money(reportTotal(r.id!))}
                          </span>
                          <span style={{ display: 'block', fontSize: 13, fontWeight: 400, marginTop: 3,
                                         color: r.status === 'submitted' || statusText(r) === STATUS_TEXT.draft ? t.warn : t.text3 }}>
                            {statusText(r)}{r.status === 'submitted' && r.reopenRequest ? ' · asks to reopen' : ''}
                          </span>
                        </span>
                      </button>

                      {isExpanded && (
                        <div style={{ marginTop: 16 }}>
                          {(() => {
                            const byDate = new Map<string, ExpenseEntry[]>()
                            const seenAllowance = new Set<string>()
                            rEntries.sort((a, b) => a.date.localeCompare(b.date)).forEach(e => {
                              if (e.type === 'allowance') {
                                if (seenAllowance.has(e.date)) return
                                seenAllowance.add(e.date)
                              }
                              if (!byDate.has(e.date)) byDate.set(e.date, [])
                              byDate.get(e.date)!.push(e)
                            })
                            const loggedDates = logged
                            const todayStr = localDateStr()
                            const userLeaveDates = new Set(allLeaves.filter(l => l.uid === r.userId).map(l => l.date))
                            const adminHolidayDates = new Set(allHolidays.map(h => h.date))
                            const weekdays = getWeekDates(r.weekStart).filter(d => !isWeekend(d))
                            const visibleDates = weekdays.filter(d =>
                              userLeaveDates.has(d) || adminHolidayDates.has(d) || byDate.has(d))
                            if (visibleDates.length === 0) return (
                              <div style={{ fontSize: 13, fontWeight: 400, color: t.text3 }}>
                                Nothing was logged in this week.
                              </div>
                            )
                            return visibleDates.map(date => {
                              const isHolidayDate = adminHolidayDates.has(date)
                              const isLeave = !isHolidayDate && userLeaveDates.has(date)
                              const dayE = byDate.get(date) ?? []
                              const didLog = loggedDates?.has(date)
                              const isPast = date <= todayStr
                              return (
                                <div key={date} style={{ marginBottom: 18 }}>
                                  <div style={{ fontSize: 11, letterSpacing: '0.09em', textTransform: 'uppercase',
                                                color: t.text3, marginBottom: 8 }}>
                                    {fmtDate(date)}
                                  </div>
                                  {isHolidayDate ? (
                                    <div style={{ fontSize: 14, fontWeight: 400, color: t.text3 }}>
                                      {allHolidays.find(h => h.date === date)?.name ?? 'Holiday'}
                                    </div>
                                  ) : isLeave ? (
                                    <div style={{ fontSize: 14, fontWeight: 400, color: t.text3 }}>On leave</div>
                                  ) : (
                                    <>
                                      {dayE.map(e => {
                                        const cat = VAR_CATS.find(c => c.value === e.category)
                                        return (
                                          <div key={e.id} style={{ display: 'flex', alignItems: 'baseline',
                                                                   gap: 16, marginTop: 5 }}>
                                            <span style={{ flex: 1, fontSize: 14, fontWeight: 400, color: t.text }}>
                                              {e.type === 'allowance'
                                                ? `${ALLOW_INFO[e.allowanceType!].label} allowance · ${ALLOW_INFO[e.allowanceType!].sub}`
                                                : (e.customLabel || cat?.label)}
                                              {/* The claim carries its own working, so the
                                                  rate in force then is what is shown now. */}
                                              {e.distanceKm !== undefined && (
                                                <span style={{ color: t.text3 }}>
                                                  {' · '}{e.distanceKm} km
                                                  {e.ratePerKm ? ` at ${money(e.ratePerKm)}/km` : ''}
                                                </span>
                                              )}
                                              {/* A fuel claim above the meter, said
                                                  where the person clearing it will
                                                  read it. The reason the rep gave is
                                                  worthless if the reviewer never sees
                                                  it, and a departure they have to
                                                  work out from two numbers is one
                                                  they will miss. */}
                                              {typeof e.meterKm === 'number' && e.distanceKm !== undefined
                                                && e.distanceKm > e.meterKm && (
                                                <span style={{ display: 'block', color: t.warn, marginTop: 3 }}>
                                                  {e.distanceKm - e.meterKm} km above the meter's {e.meterKm} km
                                                  {e.aboveMeterReason ? ` — "${e.aboveMeterReason}"` : ''}
                                                </span>
                                              )}
                                              {/* An allowance that departs from what the
                                                  meter said is the one to look at, so it
                                                  is coloured rather than merely printed. */}
                                              {e.allowanceFromKm !== undefined && (
                                                <span style={{
                                                  color: e.allowanceSuggested && e.allowanceSuggested !== e.allowanceType
                                                    ? t.warn : t.text3,
                                                }}>
                                                  {' · '}{e.allowanceFromKm} km on the meter
                                                  {e.allowanceSuggested && e.allowanceSuggested !== e.allowanceType
                                                    ? `, ${e.allowanceSuggested} suggested`
                                                    : ''}
                                                </span>
                                              )}
                                              {/* Spent on a day with no duty session.
                                                  Not refused, but the whole point is
                                                  that somebody reads it. */}
                                              {e.noDutyReason && (
                                                <span style={{ color: t.warn }}>
                                                  {' · '}no working day — “{e.noDutyReason}”
                                                </span>
                                              )}
                                              {e.notes && (
                                                <span style={{ color: t.text3 }}>{' · '}{e.notes}</span>
                                              )}
                                            </span>
                                            <span style={{ fontSize: 14, fontWeight: 400, color: t.text2, whiteSpace: 'nowrap' }}>
                                              {money(e.amount)}
                                            </span>
                                          </div>
                                        )
                                      })}
                                      {loggedDates && isPast && (
                                        didLog ? (
                                          <div style={{ marginTop: 8 }}>
                                            {action('View the visit log', () => onViewVisitLog?.(r.userName, date))}
                                          </div>
                                        ) : (
                                          <div style={{ fontSize: 13, fontWeight: 400, color: t.warn, marginTop: 8 }}>
                                            No visit log for this day.
                                          </div>
                                        )
                                      )}
                                    </>
                                  )}
                                </div>
                              )
                            })
                          })()}

                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline',
                                        gap: 16, borderTop: `0.5px solid ${t.border}`, paddingTop: 14 }}>
                            <span style={{ fontSize: 14, fontWeight: 400, color: t.text2 }}>Total</span>
                            <span style={{ fontSize: 15, fontWeight: 500, color: t.text }}>
                              {money(reportTotal(r.id!))}
                            </span>
                          </div>

                          {r.status === 'draft' && (
                            <div data-testid="unfiled-week" style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 460 }}>
                              <Note tone={r.weekStart < getWeekStart() ? 'warn' : 'plain'}>
                                {r.weekStart < getWeekStart()
                                  ? `${r.userName} logged this week but has not submitted it, so it cannot be cleared yet. They open Expense reports → Reports, tap the week and press Submit.`
                                  : `This week is still running. ${r.userName} submits it once it ends.`}
                              </Note>
                              {r.weekStart < getWeekStart() && (
                                reminded.has(r.userId)
                                  ? <div style={{ fontSize: 13, color: t.text3 }}>Reminder sent to {r.userName}.</div>
                                  : <div>{action(`Remind ${r.userName} to submit`, () => remind(r.userId))}</div>
                              )}
                            </div>
                          )}

                          {r.status === 'submitted' && (
                            <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 460 }}>
                              {r.reopenRequest && (
                                <div data-testid="reopen-request" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                  <Note tone="warn">
                                    {r.userName} asks to reopen this week: {r.reopenRequest.reason}
                                  </Note>
                                  {!maySignOffFor(appUser, 'clear_expenses', ownerOf(r)) ? (
                                    <div style={{ fontSize: 13, color: t.text3 }}>
                                      {can(appUser, 'clear_expenses')
                                        ? `${r.userName} is a manager too, so an admin decides this, not another manager.`
                                        : 'Waiting on an admin — reopening needs the “Verify expense reports” permission.'}
                                    </div>
                                  ) : (
                                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                                    <PrimaryButton onClick={() => handleReopen(r, true)} disabled={!!clearingId || !!rejectingId}>
                                      Reopen for editing
                                    </PrimaryButton>
                                    <GhostButton onClick={() => handleReopen(r, false)} disabled={!!clearingId || !!rejectingId}>
                                      Refuse
                                    </GhostButton>
                                  </div>
                                  )}
                                </div>
                              )}
                              {(() => {
                                const isNilWeek = !!r.nilReturn && reportTotal(r.id!) === 0
                                const verified = r.verifiedAt ? (
                                  <Note>
                                    Verified by {r.verifiedByName} on{' '}
                                    {new Date(r.verifiedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                                    {r.verifyNote ? ` — ${r.verifyNote}` : ''}.
                                    {r.clearRequest && (r.clearRequest.toUid === appUser.uid
                                      ? ` ${r.clearRequest.byName} asked you to clear it.`
                                      : ` Waiting on ${r.clearRequest.toName} to clear it.`)}
                                  </Note>
                                ) : null

                                // An admin — or anyone on a nil week, where nothing is paid — closes it.
                                if (iClear || isNilWeek) return (
                                  <>
                                    {verified ?? (!isNilWeek && (
                                      <Note tone="warn">
                                        No manager has verified this week yet. You can still clear it.
                                      </Note>
                                    ))}
                                    {isNilWeek ? (
                                      <Note>
                                        They declared nothing to claim for this week. Nothing is paid —
                                        acknowledging it just closes the week off.
                                      </Note>
                                    ) : (
                                      <Note tone="warn">
                                        Clear this only once the money has physically reached the salesperson
                                        and the payment is recorded in Zoho Inventory. It cannot be undone.
                                      </Note>
                                    )}
                                    <Field label="Note on clearing" hint="Optional. How it was paid, for example.">
                                      <input value={clearNote} onChange={e => setClearNote(e.target.value)}
                                        placeholder="Paid via UPI" style={inputStyle(t)} />
                                    </Field>
                                    <div>
                                      <PrimaryButton onClick={() => handleClear(r)} disabled={!!clearingId || !!rejectingId}>
                                        {clearingId === r.id ? 'Clearing'
                                          : isNilWeek ? 'Acknowledge the week'
                                          : `Clear ${money(reportTotal(r.id!))}`}
                                      </PrimaryButton>
                                    </div>
                                  </>
                                )

                                // A manager who may not sign this one off is told why, once,
                                // instead of being offered buttons that would refuse.
                                const why = whyCannotSignOff(r)
                                if (why) return (
                                  <div data-testid="verify-week" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                                    {verified}
                                    <Note>{why}</Note>
                                  </div>
                                )

                                // A manager: check it, then hand it to an admin to pay.
                                return (
                                  <div data-testid="verify-week" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                                    {verified ?? (
                                      <Note>
                                        Check the days and amounts above. If they are right, verify the week and
                                        choose the admin who should clear it. If not, send it back below.
                                      </Note>
                                    )}
                                    <div data-testid="verify-admin">
                                      <div style={{ fontSize: 12, color: t.text3, marginBottom: 6 }}>
                                        {r.verifiedAt ? 'Ask an admin again' : 'Admin to clear it'}
                                      </div>
                                      <CustomSelect value={chosenAdmin(r)} onChange={setVerifyTo}
                                        options={admins.map(a => ({ value: a.uid, label: a.name }))}
                                        placeholder="Choose an admin" />
                                    </div>
                                    {!r.verifiedAt && (
                                      <Field label="Note for the admin" hint="Optional.">
                                        <input value={verifyNote} onChange={e => setVerifyNote(e.target.value)}
                                          placeholder="Bills checked, all fine" style={inputStyle(t)} />
                                      </Field>
                                    )}
                                    <div>
                                      <PrimaryButton onClick={() => handleVerify(r)} disabled={!!verifyingId || !!rejectingId}>
                                        {verifyingId === r.id ? 'Sending'
                                          : r.verifiedAt ? 'Send the reminder'
                                          : `Verify ${money(reportTotal(r.id!))} and send`}
                                      </PrimaryButton>
                                    </div>
                                  </div>
                                )
                              })()}

                              {!whyCannotSignOff(r) && (<>
                              <Field label="Reason for sending it back" hint="Required if you send it back.">
                                <input value={rejectNote} onChange={e => setRejectNote(e.target.value)}
                                  placeholder="Fuel bill missing for Tuesday" style={inputStyle(t)} />
                              </Field>
                              <div>
                                <GhostButton onClick={() => handleReject(r)} disabled={!!clearingId || !!rejectingId}>
                                  {rejectingId === r.id ? 'Sending back' : 'Send back for edits'}
                                </GhostButton>
                              </div>
                              </>)}
                            </div>
                          )}

                          {r.status === 'cleared' && r.clearNote && (
                            <div style={{ fontSize: 13, fontWeight: 400, color: t.text3, marginTop: 12 }}>
                              {r.clearNote}
                            </div>
                          )}
                          {r.status === 'rejected' && (r as any).rejectNote && (
                            <div style={{ fontSize: 13, fontWeight: 400, color: t.warn, marginTop: 12 }}>
                              {(r as any).rejectNote}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
              </ScrollList>
            )}
            </FilterBox>
          </>
        )}
      </div>
      {modal}
    </div>
  )
}
