/**
 * The leave policy as arithmetic, with no Firebase anywhere.
 * Run with: npm run test:unit (npm run test:rules runs these too).
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  balanceOf, categoryOf, creditsFrom, daysWord, groupLeaves, lengthOf, needsReason, planDays, planRequest,
} from '../../src/attendance/leaveBalance.ts'

const START = '2027-01'
const NONE = new Set()
let n = 0
const leave = (date, over = {}) => ({
  id: `l${++n}`, uid: 'p1', name: 'Sana', role: 'staff', date, leaveType: 'full_day', category: 'EL',
  status: 'active', markedAt: 1, markedBy: 'p1', markedByName: 'Sana', ...over,
})
const paid = (date, over) => leave(date, { lopDays: 0, ...over })
const bal = (cat, today, leaves = [], from = START, off = NONE) => balanceOf(cat, from, leaves, off, today)
/** Twelve paid days of a type, one in each month of a year. */
const oneAMonth = (year, category) => Array.from({ length: 12 }, (_, i) =>
  // The 13th, or the 14th where that is a Sunday: a Sunday would cost nothing.
  paid(['13', '14'].map(d => `${year}-${String(i + 1).padStart(2, '0')}-${d}`)
    .find(d => new Date(`${d}T00:00:00Z`).getUTCDay() !== 0), { category }))

describe('a reason for sick leave', () => {
  it('is asked for once a day of it is later than tomorrow, and never for earned leave', () => {
    const asks = (category, to) => needsReason({ category, to }, '2027-01-31')
    assert.deepEqual([asks('SL', '2027-01-31'), asks('SL', '2027-02-01'), asks('SL', '2027-02-02')], [false, false, true])
    assert.equal(asks('EL', '2027-03-01'), false)
  })
})

describe('credits', () => {
  it('nothing before the policy, one of each on 1 January, twelve of each by December', () => {
    assert.equal(bal('EL', '2026-12-31').available, 0)
    assert.equal(bal('EL', '2027-01-01').available, 1)
    assert.equal(bal('SL', '2027-01-01').available, 1)
    assert.equal(bal('EL', '2027-12-31').available, 12)
    assert.equal(bal('SL', '2027-12-31').credited, 12)
  })
  it('a joiner is credited from the month of joining, on the 1st to the 31st alike', () => {
    assert.equal(creditsFrom({ joinedOn: '2027-04-30' }), '2027-04')
    assert.equal(bal('EL', '2027-04-30', [], '2027-04').available, 1)
    assert.equal(bal('SL', '2027-06-10', [], '2027-04').available, 3)
  })
  it('anyone who joined before the policy starts with it; the date set by an admin wins', () => {
    assert.equal(creditsFrom({ joinedOn: '2024-02-01' }), START)
    assert.equal(creditsFrom({ createdAt: new Date('2025-05-05T12:00:00').getTime() }), START)
    assert.equal(creditsFrom({ createdAt: new Date('2027-05-05T12:00:00').getTime() }), '2027-05')
    assert.equal(creditsFrom({ joinedOn: '2027-03-01', createdAt: new Date('2027-05-05T12:00:00').getTime() }), '2027-03')
    assert.equal(creditsFrom({}), START)
  })
})

describe('the turn of the year', () => {
  it('unused EL carries over up to twelve, so a year never holds more than 24', () => {
    assert.deepEqual([bal('EL', '2028-01-01').available, bal('EL', '2028-01-01').carried], [13, 12])
    assert.equal(bal('EL', '2028-12-31').available, 24)
    assert.equal(bal('EL', '2029-01-01').available, 13)
    assert.equal(bal('EL', '2030-12-31').available, 24)
  })
  it('only what was unused carries', () => {
    const used = [paid('2027-08-02'), paid('2027-08-03'), paid('2027-11-09', { leaveType: 'half_day' })]
    assert.equal(bal('EL', '2028-01-15', used).carried, 9.5)
    assert.equal(bal('EL', '2028-01-15', oneAMonth(2027, 'EL')).available, 1)
  })
  it('SL lapses', () => {
    assert.equal(bal('SL', '2027-12-31').available, 12)
    assert.equal(bal('SL', '2028-01-01').available, 1)
    assert.equal(bal('SL', '2028-01-01').carried, 0)
  })
})

describe('what is used', () => {
  it('a half day is half, and the two types never touch', () => {
    const l = [paid('2027-02-02', { leaveType: 'half_day' }), paid('2027-02-03', { category: 'SL' })]
    assert.equal(bal('EL', '2027-02-10', l).available, 1.5)
    assert.equal(bal('SL', '2027-02-10', l).available, 1)
  })
  it('used, booked, Loss of Pay and waiting are told apart', () => {
    const l = [paid('2027-03-02'), paid('2027-05-04'), leave('2027-03-03', { lopDays: 1 }), leave('2027-06-01', { status: 'pending_approval' })]
    const b = bal('EL', '2027-03-10', l)
    assert.deepEqual([b.used, b.booked, b.lop, b.waiting, b.credited], [1, 1, 1, 1, 3])
  })
  it('leave booked ahead is protected: what is available now cannot eat into it', () => {
    const ahead = [paid('2027-03-01'), paid('2027-03-02'), paid('2027-03-03')]
    assert.equal(bal('EL', '2027-01-10', ahead).available, 0)
    assert.equal(bal('EL', '2027-04-10', ahead).available, 1)
  })
  it('rejected, removed and automatic days cost nothing; one under a cancel request still does', () => {
    const l = [paid('2027-02-01', { status: 'removed' }), leave('2027-02-02', { status: 'rejected' }),
      leave('2027-02-03', { autoMarked: true, category: undefined })]
    assert.equal(bal('EL', '2027-02-20', l).available, 2)
    assert.equal(bal('EL', '2027-02-20', [paid('2027-02-01', { status: 'unmark_requested' })]).available, 1)
  })
  it('a holiday declared later gives the day back', () => {
    const l = [paid('2027-02-02')]
    assert.equal(bal('EL', '2027-02-20', l, START, new Set(['2027-02-02'])).available, 2)
  })
  it('leave from before types: Sick is SL, the rest EL, unpaid only once the balance is gone', () => {
    const old = (date, reason) => leave(date, { category: undefined, reason })
    assert.equal(categoryOf(old('2027-01-04', 'Sick')), 'SL')
    assert.equal(categoryOf(old('2027-01-04', 'Family')), 'EL')
    assert.equal(categoryOf({ autoMarked: true, reason: 'Sick' }), null)
    const b = bal('EL', '2027-01-31', [old('2027-01-05', 'Other'), old('2027-01-04', 'Personal')])
    assert.deepEqual([b.used, b.lop, b.available], [1, 1, 0])
    assert.equal(bal('EL', '2027-01-31', [old('2026-12-30', 'Personal')]).available, 1)
  })
})

const NO_HOLIDAYS = new Map()
/** Monday 1 February 2027, 08:00. */
const clock = (today = '2027-02-01', now = '08:00') => ({ today, now, cutoff: '10:00' })
const ask = (form, leaves = [], when = clock(), off = NO_HOLIDAYS) =>
  planRequest({ category: 'EL', to: form.from, ...form }, START, leaves, off, when)

describe('asking', () => {
  it('paid while there is balance, the rest Loss of Pay', () => {
    const { plan } = ask({ from: '2027-02-15', to: '2027-02-17' })
    assert.deepEqual([plan.total, plan.paid, plan.lop], [3, 2, 1])
    assert.deepEqual(plan.days.map(d => d.lop), [0, 0, 1])
  })
  it('a full day on half a day of balance is half paid', () => {
    const { plan } = ask({ from: '2027-02-15' }, [paid('2027-02-08', { leaveType: 'half_day' }), paid('2027-02-09')])
    assert.deepEqual([plan.paid, plan.lop], [0.5, 0.5])
  })
  it('counts the balance on the day of the leave, not today', () => {
    assert.equal(ask({ from: '2027-05-03', to: '2027-05-07' }).plan.lop, 0)
  })
  it('leave already waiting is taken into account', () => {
    const w = [leave('2027-02-08', { status: 'pending_approval' }), leave('2027-02-09', { status: 'pending_approval' })]
    assert.equal(ask({ from: '2027-02-15' }, w).plan.lop, 1)
  })
  it('carried EL can be used across the turn of the year', () => {
    const { plan } = ask({ from: '2028-01-03', to: '2028-01-08' }, [], clock('2027-12-01'))
    assert.deepEqual([plan.total, plan.lop], [6, 0])
  })
  it('Sundays and holidays inside it are not counted', () => {
    const { plan } = ask({ from: '2027-02-12', to: '2027-02-16' }, [], clock(), new Map([['2027-02-15', 'Festival']]))
    assert.deepEqual(plan.days.map(d => d.date), ['2027-02-12', '2027-02-13', '2027-02-16'])
  })
  it('three days of EL need seven days of notice; SL and two days do not', () => {
    assert.match(ask({ from: '2027-02-05', to: '2027-02-08' }).error, /7 days' notice/)
    assert.ok(ask({ from: '2027-02-08', to: '2027-02-10' }).plan)
    assert.ok(ask({ from: '2027-02-02', to: '2027-02-03' }).plan)
    assert.ok(ask({ category: 'SL', from: '2027-02-02', to: '2027-02-05' }).plan)
  })
  it('three days asked for in pieces are still three days together, a Sunday between them or not', () => {
    const l = [paid('2027-02-05'), paid('2027-02-06')]
    assert.match(ask({ from: '2027-02-04' }, l).error, /notice/)
    // Monday the 8th joins them over Sunday, but is itself seven days ahead: the run starts sooner, this request does not.
    assert.ok(ask({ from: '2027-02-08' }, l).plan)
  })
  it('today only before the cutoff', () => {
    assert.ok(ask({ from: '2027-02-01' }).plan)
    assert.match(ask({ from: '2027-02-01' }, [], clock('2027-02-01', '10:00')).error, /before 10:00/)
  })
  it('refuses the past, days off, a clash, and dates the wrong way round', () => {
    assert.match(ask({ from: '2027-01-30' }).error, /has passed/)
    assert.match(ask({ from: '2027-02-07' }).error, /Sunday/)
    assert.match(ask({ from: '2027-02-15' }, [], clock(), new Map([['2027-02-15', 'Festival']])).error, /Festival/)
    assert.match(ask({ from: '2027-02-15' }, [paid('2027-02-15')]).error, /already have leave/)
    assert.match(ask({ from: '2027-02-15', to: '2027-02-12' }).error, /on or after/)
    assert.match(ask({ from: '2027-02-15', to: '2027-04-15' }).error, /31 days/)
    assert.ok(ask({ from: '2027-02-15', to: '2027-03-17' }).plan)
    assert.match(ask({ from: '2027-02-15', to: '2027-03-18' }).error, /31 days/)
  })
  it('before the policy starts nothing is counted against anybody', () => {
    const { plan } = ask({ from: '2026-12-30', to: '2026-12-31' }, [], clock('2026-12-29'))
    assert.deepEqual([plan.total, plan.lop, plan.needsAdmin.length], [2, 0, 0])
  })
})

describe('who has to approve', () => {
  it('six days of EL together is the manager, seven an admin, even in two requests', () => {
    assert.equal(ask({ from: '2027-08-02', to: '2027-08-07' }).plan.needsAdmin.length, 0)
    assert.match(ask({ from: '2027-08-02', to: '2027-08-09' }).plan.needsAdmin[0], /7 days .* together/)
    const six = ['02', '03', '04', '05', '06', '07'].map(d => paid(`2027-08-${d}`))
    assert.match(ask({ from: '2027-08-09' }, six).plan.needsAdmin[0], /together/)
  })
  it('more than four days in a month is an admin, EL and SL added up', () => {
    const four = ['01', '03', '09', '11'].map((d, i) => paid(`2027-06-${d}`, { category: i % 2 ? 'SL' : 'EL' }))
    assert.match(ask({ from: '2027-06-21' }, four).plan.needsAdmin[0], /5 days of leave in June/)
    assert.equal(ask({ from: '2027-06-21' }, four.slice(1)).plan.needsAdmin.length, 0)
    assert.equal(ask({ from: '2027-07-05' }, four).plan.needsAdmin.length, 0)
  })
  it('a planned break does not use up the month, whether it is this request or an earlier one', () => {
    const sick = [paid('2027-08-17', { category: 'SL' }), paid('2027-08-19', { category: 'SL' })]
    assert.equal(ask({ from: '2027-08-02', to: '2027-08-06' }, sick).plan.needsAdmin.length, 0)
    const brk = ['02', '03', '04', '05', '06'].map(d => paid(`2027-08-${d}`))
    assert.equal(ask({ from: '2027-08-24' }, brk).plan.needsAdmin.length, 0)
  })
})

describe('approving', () => {
  it('is worked out again: a balance spent since then makes the day unpaid', () => {
    const day = [{ date: '2027-02-15', leaveType: 'full_day' }]
    assert.equal(planDays('EL', day, START, [], NONE).lop, 0)
    assert.equal(planDays('EL', day, START, [paid('2027-02-08'), paid('2027-02-09')], NONE).lop, 1)
  })
  it('what was approved as paid stays paid, whatever comes after', () => {
    const l = [paid('2027-02-20'), paid('2027-02-19'), leave('2027-02-08', { lopDays: 1 })]
    const b = bal('EL', '2027-02-28', l)
    assert.deepEqual([b.used, b.lop, b.available], [2, 1, 0])
  })
})

describe('a request as one thing', () => {
  it('groups its days, apart by status, and leaves others alone', () => {
    const l = [leave('2027-02-16', { requestId: 'r1' }), leave('2027-02-15', { requestId: 'r1' }),
      leave('2027-02-17', { requestId: 'r1', status: 'pending_approval' }), leave('2027-02-18')]
    const g = groupLeaves(l)
    assert.equal(g.length, 3)
    assert.deepEqual([g[0].from, g[0].to, lengthOf(g[0])], ['2027-02-15', '2027-02-16', '2 days'])
  })
  it('says lengths in words', () => {
    assert.deepEqual([0, 0.5, 1, 1.5, 3].map(daysWord), ['0 days', '½ day', '1 day', '1½ days', '3 days'])
    assert.equal(lengthOf(groupLeaves([leave('2027-02-18', { leaveType: 'half_day', leaveHalf: 'afternoon' })])[0]), 'Half day · afternoon')
  })
})
