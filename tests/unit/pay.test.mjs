/**
 * Loss of Pay, against months worked out by hand, with no Firebase anywhere.
 * Run with: npm run test:unit (npm run test:rules runs these too).
 *
 * January 2027 starts on a Friday: Sundays on 3, 10, 17, 24, 31, so 26 working
 * days, 25 with Republic Day off.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { figuresOf, monthPay, payOf, salaryIn, sweepCovers, withStep } from '../../src/attendance/pay.ts'
import { datesOfMonth } from '../../src/attendance/attendance.ts'

const P = { uid: 'p1', joinedOn: '2024-04-01' }
const HOLIDAYS = [{ id: 'h', name: 'Republic Day', date: '2027-01-26' }]
let n = 0
const leave = (date, over = {}) => ({
  id: `l${++n}`, uid: 'p1', name: 'Sana', role: 'staff', date, leaveType: 'full_day', category: 'EL',
  status: 'active', markedAt: 1, markedBy: 'p1', markedByName: 'Sana', ...over,
})
const auto = (date, over = {}) => { const { category: _, ...l } = leave(date, { autoMarked: true, ...over }); return l }
const working = (month, from = 1) => datesOfMonth(month).filter(d => Number(d.slice(8)) >= from
  && new Date(`${d}T00:00:00Z`).getUTCDay() !== 0 && !HOLIDAYS.some(h => h.date === d))
const worked = (dates) => dates.map(date => ({ id: `p1_${date}`, uid: 'p1', name: 'Sana', date, startAt: 1, endAt: 2 }))
/** The month with these days off it, everything else worked, read after it ended. */
const month = (leaves, { off = [], m = '2027-01', today = '2027-03-01', person = P, ...over } = {}) => {
  const away = new Set([...off, ...leaves.filter(l => l.leaveType === 'full_day').map(l => l.date)])
  return monthPay(person, m, {
    today, leaves, holidays: HOLIDAYS, punchesIn: true,
    sessions: worked(working(m).filter(d => !away.has(d))), ...over,
  })
}
const lines = (p) => p.lines.map(l => [l.date.slice(8), l.days, l.why])

describe('Loss of Pay in a month', () => {
  it('a month worked in full costs nothing, and Sundays and holidays are never missing', () => {
    const p = month([])
    assert.deepEqual([p.lop, p.check, p.open, p.nothing], [0, [], 0, false])
  })

  it('the hand-worked January: paid leave, leave beyond it, absences, a request turned down and one unanswered', () => {
    const p = month([
      leave('2027-01-04', { lopDays: 0 }),                                     // the one EL
      leave('2027-01-05', { lopDays: 1 }),                                     // beyond it
      leave('2027-01-06', { category: 'SL', leaveType: 'half_day', lopDays: 0 }), // half of the SL, afternoon worked
      auto('2027-01-07'),                                                      // no punch-in
      auto('2027-01-08', { leaveType: 'half_day' }),                           // no punch-in in the morning
      leave('2027-01-11', { status: 'rejected' }),
      leave('2027-01-12', { status: 'pending_approval' }),
      auto('2027-01-13', { status: 'unmark_requested' }),                      // appeal waiting
      leave('2027-01-14', { status: 'removed' }),                              // cancelled, then nothing recorded
    ])
    assert.deepEqual(lines(p), [
      ['05', 1, 'Earned leave beyond the balance'],
      ['07', 1, 'No punch-in'],
      ['08', 0.5, 'No punch-in'],
      ['11', 1, 'Leave was not approved'],
      ['12', 1, 'Leave request not answered'],
      ['13', 1, 'No punch-in, appeal waiting'],
    ])
    assert.deepEqual([p.lop, p.EL, p.SL, p.open, p.check], [5.5, 1, 0.5, 2, ['2027-01-14']])
  })

  it('two days of leave in January, one of each kind, are both paid; two of earned are not', () => {
    assert.equal(month([leave('2027-01-04'), leave('2027-01-05', { category: 'SL' })]).lop, 0)
    assert.equal(month([leave('2027-01-04'), leave('2027-01-05')]).lop, 1)
  })

  it('a day turned down and worked anyway costs nothing', () => {
    const off = leave('2027-01-11', { status: 'rejected' })
    const p = month([off], { sessions: worked(working('2027-01')) })
    assert.deepEqual([p.lop, p.check], [0, []])
  })

  it('leave approved but worked is not deducted', () => {
    assert.equal(month([leave('2027-01-05', { lopDays: 1 })], { sessions: worked(working('2027-01')) }).lop, 0)
  })

  it('an appeal approved, whole or half, costs only what is left', () => {
    const whole = auto('2027-01-07', { status: 'removed', decision: { part: 'whole', byName: 'M', at: 1 } })
    const half = auto('2027-01-08', { leaveType: 'half_day', leaveHalf: 'afternoon', decision: { part: 'morning', byName: 'M', at: 1 } })
    const p = month([whole, half], { off: ['2027-01-08'] })
    assert.deepEqual([p.lop, p.check], [0.5, []])
  })

  it('an absence counted as sick leave is paid from the balance', () => {
    assert.equal(month([leave('2027-01-07', { category: 'SL', lopDays: 0, wasAuto: true })]).lop, 0)
  })

  it('an absence on a Sunday or a holiday costs nothing', () => {
    assert.equal(month([auto('2027-01-03'), auto('2027-01-26')]).lop, 0)
  })

  it('no day costs more than itself, however many records sit on it', () => {
    assert.equal(month([auto('2027-01-07'), leave('2027-01-07', { lopDays: 1 })]).lop, 1)
  })

  it('half a day of leave with no punch-in for the other half is to be checked', () => {
    const p = month([leave('2027-01-06', { leaveType: 'half_day', lopDays: 0 })], { off: ['2027-01-06'] })
    assert.deepEqual([p.lop, p.check], [0, ['2027-01-06']])
  })

  it('somebody who does not punch in has no missing days, and a request turned down is only to be checked', () => {
    const p = month([leave('2027-01-11', { status: 'rejected' })], { sessions: [], punchesIn: false })
    assert.deepEqual([p.lop, p.check], [0, ['2027-01-11']])
  })

  it('counts up to today, and never before joining or before the policy', () => {
    const later = [leave('2027-01-20', { lopDays: 1 })]
    assert.equal(month(later, { today: '2027-01-15' }).lop, 0)
    const joiner = month([], { sessions: [], person: { uid: 'p1', joinedOn: '2027-01-28' } })
    assert.deepEqual(joiner.check, ['2027-01-28', '2027-01-29', '2027-01-30'])
    const before = month([auto('2026-12-07')], { m: '2026-12', sessions: [] })
    assert.deepEqual([before.lop, before.check], [0, []])
  })

  it('knows a month with no work and no paid leave from one with a single day', () => {
    const all = working('2027-02').map(d => auto(d))
    assert.equal(month(all, { m: '2027-02' }).nothing, true)
    assert.equal(month(all.slice(1), { m: '2027-02' }).nothing, false)
    assert.equal(month(all.slice(1).concat(leave('2027-02-01', { lopDays: 0 })), { m: '2027-02' }).nothing, false)
    // Not until the month is over.
    assert.equal(month(all.slice(0, 5), { m: '2027-02', today: '2027-02-05', sessions: [] }).nothing, false)
  })

  it('one day is read the same as the month it is in', () => {
    const leaves = [auto('2027-01-07')]
    assert.equal(payOf(P, ['2027-01-07'], { today: '2027-03-01', leaves, sessions: [], holidays: [], punchesIn: true }).lop, 1)
  })
})

describe('the month in rupees', () => {
  const days = (lop, nothing = false) => ({ lop, nothing })
  it('a day is the monthly salary ÷ 30, whatever the month', () => {
    // 26,000 / 30 = 866.67 a day, in January and in February alike.
    assert.deepEqual(figuresOf(26000, '2027-01', days(2)), {
      monthly: 26000, daysInMonth: 31, employedDays: 31, base: 26000, lop: 2, deduction: 1733, net: 24267, nothing: false,
    })
    assert.equal(figuresOf(26000, '2027-02', days(1)).deduction, 867)
    assert.equal(figuresOf(26000, '2028-02', days(1)).deduction, 867)
  })
  it('a whole month is the whole salary, in a short month and a long one', () => {
    assert.equal(figuresOf(30000, '2027-02', days(0)).base, 30000)
    assert.equal(figuresOf(30000, '2027-01', days(0), '2027-01-01').base, 30000)
    // Every day of a 31-day month unpaid takes the salary, not more than it.
    assert.equal(figuresOf(30000, '2027-01', days(31)).net, 0)
  })
  it('is rounded once: five and a half days are not eleven rounded halves', () => {
    assert.equal(figuresOf(26000, '2027-01', days(5.5)).deduction, 4767)
  })
  it('nothing to deduct leaves the salary as it is', () => {
    assert.equal(figuresOf(26000, '2027-01', days(0)).net, 26000)
  })
  it('a month with no work and no paid leave has no salary, Sundays included', () => {
    const f = figuresOf(26000, '2027-02', days(24, true))
    assert.deepEqual([f.deduction, f.net], [26000, 0])
  })
  it('somebody who joined on the 16th is paid from the 16th', () => {
    const f = figuresOf(31000, '2027-01', days(1), '2027-01-16')
    assert.deepEqual([f.employedDays, f.base, f.deduction, f.net], [16, 16533, 1033, 15500])
    // Joined on the 2nd of a 31-day month: 30 days at a thirtieth each, the whole salary and no more.
    assert.equal(figuresOf(31000, '2027-01', days(0), '2027-01-02').base, 31000)
    assert.equal(figuresOf(31000, '2027-02', days(0), '2027-01-16').base, 31000)
    assert.equal(figuresOf(31000, '2027-01', days(0), '2027-02-01').net, 0)
  })
  it('never goes below nothing', () => {
    assert.equal(figuresOf(31000, '2027-01', days(20), '2027-01-30').net, 0)
  })
})

describe('the salary in a month', () => {
  const step = (from, monthly) => ({ from, monthly, by: 'a', byName: 'A', at: 1 })
  it('a raise counts from its month and never before', () => {
    const s = { steps: [step('2027-04', 30000), step('2027-01', 26000)] }
    assert.deepEqual(['2026-12', '2027-01', '2027-03', '2027-04', '2028-01'].map(m => salaryIn(s, m)), [null, 26000, 26000, 30000, 30000])
    assert.equal(salaryIn(undefined, '2027-01'), null)
  })
  it('a second figure for the same month replaces the first', () => {
    const s = withStep(withStep([], step('2027-01', 26000)), step('2027-01', 27000))
    assert.deepEqual(s.map(x => x.monthly), [27000])
  })
})

describe('who the sweep covers', () => {
  it('matches functions/attendance.js: old lists gain Office staff, new ones are taken as saved', () => {
    const staff = { uid: 'p1', role: 'staff' }
    assert.equal(sweepCovers({}, staff), true)
    assert.equal(sweepCovers({ roles: ['offline_sales'] }, staff), true)
    assert.equal(sweepCovers({ roles: ['offline_sales'], rolesVersion: 2 }, staff), false)
    assert.equal(sweepCovers({ exemptUids: ['p1'] }, staff), false)
    assert.equal(sweepCovers({ enabled: false }, staff), false)
    assert.equal(sweepCovers({}, { uid: 'a', role: 'admin' }), false)
  })
})
