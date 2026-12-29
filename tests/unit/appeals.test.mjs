/**
 * What a claim and a decision make of a day, with no Firebase anywhere.
 * Run with: npm run test:unit (npm run test:rules runs these too).
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { answersOf, atTime, buildClaim, correctionOf, decideClaim, needsFinish } from '../../src/attendance/appeals.ts'
import { dayOf, describe as say, MARK_LETTER, summaryOf } from '../../src/attendance/attendance.ts'

const { isSunday, upgradable } = createRequire(import.meta.url)('../../functions/attendanceRules.js')

const DAY = '2026-12-21' // a Monday
const NEXT = '2026-12-22'
const at = (hhmm, date = DAY) => atTime(date, hhmm)
const midday = '13:00'

const marked = (leaveType, over = {}) => ({
  id: 'lv1', uid: 'p1', name: 'Sana Staff', role: 'staff', date: DAY, leaveType,
  markedAt: 1, markedBy: 'system', markedByName: 'Automatic', status: 'active', autoMarked: true,
  auditLog: [{ action: 'admin_marked', by: 'system', byName: 'Automatic', at: 1 }], ...over,
})
const form = (over = {}) => ({ part: null, start: '09:00', end: '', stillWorking: false, reason: 'Phone died', ...over })
const claimAt = (now, leave, f) => buildClaim(leave, form(f), { now: at(now), today: DAY, midday })

const decide = (over) => decideClaim({
  role: 'staff', ownDay: null, today: DAY, now: at('15:00'), midday, ...over,
})
/** The record as the decision leaves it. */
const after = (leave, out, atMs = at('15:00')) => ({
  ...leave, ...out.leave,
  decision: { part: out.part, by: 'm1', byName: 'Manoj', at: atMs, startAt: out.startAt, ...(out.endAt ? { endAt: out.endAt } : {}) },
  auditLog: [...leave.auditLog, { action: 'unmark_approved', by: 'm1', byName: 'Manoj', at: atMs }],
})
const session = (out) => ({ id: 's1', uid: 'p1', date: DAY, fromAppeal: 'lv1', ...out.session })
const dayFor = (leave, sessions = [], today = DAY) => dayOf('p1', DAY, today, sessions, [leave], new Map())

describe('making a claim', () => {
  it('half marked: a finish by midday is the morning, past it the whole day, and so is still working', () => {
    const l = marked('half_day')
    assert.deepEqual(claimAt('15:00', l, { end: '13:00' }), { claim: { part: 'morning', startAt: at('09:00'), endAt: at('13:00') } })
    assert.equal(claimAt('15:00', l, { end: '14:30' }).claim.part, 'whole')
    assert.deepEqual(claimAt('10:30', l, { stillWorking: true }), { claim: { part: 'whole', startAt: at('09:00') } })
  })
  it('midday follows the setting', () => {
    const out = buildClaim(marked('half_day'), form({ end: '12:30' }), { now: at('15:00'), today: DAY, midday: '12:00' })
    assert.equal(out.claim.part, 'whole')
  })
  it('full day marked: the part has to be said, and the hours have to reach it', () => {
    const l = marked('full_day')
    assert.match(claimAt('18:00', l, { end: '17:00' }).error, /which part/)
    assert.equal(claimAt('18:00', l, { part: 'whole', end: '17:00' }).claim.part, 'whole')
    assert.match(claimAt('18:00', l, { part: 'whole', end: '12:00' }).error, /afternoon starts/)
    assert.match(claimAt('18:00', l, { part: 'morning', start: '14:00', end: '15:00' }).error, /morning ends/)
  })
  it('refuses a missing reason, future times, and a finish before the start', () => {
    const l = marked('half_day')
    assert.match(claimAt('12:00', l, { reason: '  ', end: '11:00' }).error, /Say what happened/)
    assert.match(claimAt('12:00', l, { start: '12:30', stillWorking: true }).error, /start time has not happened/)
    assert.match(claimAt('12:00', l, { end: '12:30' }).error, /finish time has not happened/)
    assert.match(claimAt('12:00', l, { start: '11:00', end: '10:00' }).error, /after the start/)
    assert.match(claimAt('12:00', l, {}).error, /when you finished/)
  })
  it('still working is only for today', () => {
    const out = buildClaim(marked('half_day'), form({ stillWorking: true }), { now: at('10:00', NEXT), today: NEXT, midday })
    assert.match(out.error, /when you finished/)
  })
})

describe('deciding one', () => {
  const open = { part: 'whole', startAt: at('09:00') }
  const full = { part: 'whole', startAt: at('09:00'), endAt: at('18:00') }
  const morning = { part: 'morning', startAt: at('09:00'), endAt: at('12:30') }

  it('worked all day, approved at 15:00: present from 09:00, still running', () => {
    const l = marked('half_day', { claim: open })
    const out = decide({ leave: l, part: 'whole' })
    assert.deepEqual(out.leave, { status: 'removed' })
    assert.deepEqual(out.session, { startAt: at('09:00'), status: 'active' })
    const day = dayFor(after(l, out), [session(out)])
    assert.equal(day.mark, 'present')
    assert.match(say(day), /claimed from .*still working · approved by Manoj/)
  })
  it('worked the morning only, approved at 15:00: morning present, afternoon leave', () => {
    const l = marked('half_day', { claim: morning })
    const out = decide({ leave: l, part: 'morning' })
    assert.deepEqual(out.leave, { status: 'active', leaveType: 'half_day', leaveHalf: 'afternoon' })
    assert.deepEqual(out.session, { startAt: at('09:00'), endAt: at('12:30'), status: 'closed' })
    const day = dayFor(after(l, out), [session(out)])
    assert.equal(day.mark, 'half')
    assert.match(say(day), /morning worked, afternoon is leave · claimed .* approved by Manoj/)
    assert.equal(summaryOf([day]).autoDays, 0.5)
  })
  it('whole day claimed, only the morning approved: it ends at midday, and the afternoon is leave', () => {
    const out = decide({ leave: marked('full_day', { claim: full }), part: 'morning', now: at('19:00') })
    assert.equal(out.leave.leaveHalf, 'afternoon')
    assert.deepEqual(out.session, { startAt: at('09:00'), endAt: at('13:00'), status: 'closed' })
  })
  it('only the afternoon approved: it starts at midday, and the morning is leave', () => {
    const out = decide({ leave: marked('full_day', { claim: full }), part: 'afternoon', now: at('19:00') })
    assert.equal(out.leave.leaveHalf, 'morning')
    assert.deepEqual(out.session, { startAt: at('13:00'), endAt: at('18:00'), status: 'closed' })
  })
  it('the time of approval never changes the result', () => {
    for (const [claim, part, times] of [
      [open, 'whole', ['10:15', '12:59', '13:01', '15:00', '23:00']],
      [open, 'morning', ['10:15', '12:59', '13:01', '15:00', '23:00']],
      [morning, 'morning', ['12:40', '13:01', '15:00', '23:00']],
      [open, 'afternoon', ['13:01', '15:00', '23:00']],
    ]) {
      const l = marked('half_day', { claim })
      const [first, ...rest] = times.map(now => decide({ leave: l, part, now: at(now) }))
      for (const r of rest) assert.deepEqual(r, first)
    }
  })
  it('the afternoon cannot be approved before it has started', () => {
    assert.match(decide({ leave: marked('half_day', { claim: open }), part: 'afternoon', now: at('11:00') }).error, /not started yet/)
  })
  it('approved the next day: a finish time is needed first, then the day is closed with it', () => {
    const l = marked('half_day', { claim: open })
    const next = { leave: l, part: 'whole', today: NEXT, now: at('10:00', NEXT) }
    assert.equal(needsFinish(l, 'whole', NEXT), true)
    assert.match(decide(next).error, /time they finished/)
    assert.match(decide({ ...next, finish: '08:00' }).error, /after the start/)
    const out = decide({ ...next, finish: '17:30' })
    assert.deepEqual(out.leave, { status: 'removed' })
    assert.deepEqual(out.session, { startAt: at('09:00'), endAt: at('17:30'), status: 'closed' })
    // Only the morning needs no finish.
    assert.deepEqual(decide({ ...next, part: 'morning' }).session, { startAt: at('09:00'), endAt: at('13:00'), status: 'closed' })
  })
  it('only the morning was marked and the afternoon was started: approving the morning makes the whole day present', () => {
    const l = marked('half_day', { claim: morning })
    const own = { id: 's2', uid: 'p1', date: DAY, startAt: at('13:05'), status: 'active' }
    const out = decide({ leave: l, part: 'morning', ownDay: own })
    assert.deepEqual(out.leave, { status: 'removed' })
    assert.equal(out.session, null)
    assert.equal(dayFor(after(l, out), [own]).mark, 'present')
  })
  it('field rep: no session is created, and the day still counts as present', () => {
    const l = marked('full_day', { claim: open, role: 'offline_sales' })
    const out = decide({ leave: l, part: 'whole', role: 'offline_sales' })
    assert.equal(out.session, null)
    const day = dayFor(after(l, out))
    assert.equal(day.mark, 'present')
    assert.match(say(day), /claimed from .*approved by Manoj/)
  })
  it('a manager gets one, as office staff do', () => {
    assert.equal(decide({ leave: marked('half_day', { claim: open }), part: 'whole', role: 'sales_manager' }).session.status, 'active')
  })
  it('a half that was not claimed cannot be approved', () => {
    assert.match(decide({ leave: marked('full_day', { claim: morning }), part: 'afternoon' }).error, /Only the morning was claimed/)
    assert.match(decide({ leave: marked('full_day', { claim: morning }), part: 'whole' }).error, /Only the morning was claimed/)
  })
})

describe('rejected', () => {
  it('the absence stays, and nothing is corrected', () => {
    const l = marked('full_day', { decision: { part: 'none', by: 'm1', byName: 'Manoj', at: 2 } })
    assert.equal(correctionOf(l), null)
    assert.equal(dayFor(l).mark, 'absent')
  })
})

describe('appeals from before claims', () => {
  const log = (action) => [{ action: 'unmark_requested', by: 'p1', byName: 'Sana', at: 2 }, { action, by: 'm1', byName: 'Manoj', at: 3 }]
  it('an approved one shows as present, with who approved it', () => {
    const day = dayFor(marked('half_day', { status: 'removed', auditLog: log('unmark_approved') }))
    assert.equal(day.mark, 'present')
    assert.match(say(day), /automatic absence taken off · approved by Manoj/)
  })
  it('one cancelled by a holiday does not', () => {
    const l = marked('half_day', { status: 'removed', auditLog: log('holiday_declared') })
    assert.equal(dayFor(l, [], NEXT).mark, 'none')
    assert.deepEqual(answersOf([l]), [])
  })
})

describe('the Decided list', () => {
  it('has every answer, newest first, with its claim, and leaves out what is waiting', () => {
    const claim = { part: 'morning', startAt: at('09:00'), endAt: at('12:30') }
    const appeal = marked('half_day', {
      id: 'a', leaveHalf: 'afternoon', claim, unmarkReason: 'Phone died',
      decision: { part: 'morning', by: 'm1', byName: 'Manoj', at: 20, startAt: claim.startAt, endAt: claim.endAt },
      auditLog: [{ action: 'unmark_approved', by: 'm1', byName: 'Manoj', at: 20 }],
    })
    const request = marked('full_day', {
      id: 'r', autoMarked: undefined, status: 'rejected', reason: 'Family',
      auditLog: [{ action: 'leave_requested', by: 'p1', byName: 'Sana', at: 5 }, { action: 'leave_rejected', by: 'm1', byName: 'Asha', at: 30 }],
    })
    const waiting = marked('full_day', { id: 'w', status: 'unmark_requested', claim })
    const list = answersOf([appeal, waiting, request])
    assert.deepEqual(list.map(a => [a.leave.id, a.result, a.byName, a.reason]), [
      ['r', 'Leave rejected', 'Asha', 'Family'],
      ['a', 'Morning approved — the afternoon is leave', 'Manoj', 'Phone died'],
    ])
    assert.deepEqual(list[1].claim, claim)
  })
})

describe('a Sunday', () => {
  const SUN = '2026-12-27'
  const marked = (over = {}) => ({ id: 's', uid: 'u', date: SUN, leaveType: 'full_day', status: 'active', autoMarked: true, ...over })
  const on = (leaves, sessions = []) => dayOf('u', SUN, '2026-12-30', sessions, leaves, new Map())

  it('is S, a day off, however the app marked it', () => {
    assert.equal(MARK_LETTER[on([]).mark], 'S')
    for (const l of [marked(), marked({ leaveType: 'half_day' }), marked({ status: 'unmark_requested' })]) {
      const d = on([l])
      assert.equal(d.mark, 'off')
      assert.equal(d.appealPending, false)
      const s = summaryOf([d])
      assert.deepEqual([s.absent, s.half, s.appealsPending], [0, 0, 0])
    }
  })

  it('worked is still present, whatever was marked', () => {
    const session = { uid: 'u', date: SUN, status: 'closed', startAt: 1, endAt: 2 }
    assert.equal(on([marked({ leaveType: 'half_day' })], [session]).mark, 'present')
  })

  it('leaves the same mark standing on a Monday', () => {
    const l = marked({ date: '2026-12-28' })
    assert.equal(dayOf('u', '2026-12-28', '2026-12-30', [], [l], new Map()).mark, 'absent')
  })
})

describe('the sweep', () => {
  it('rests on Sunday and only on Sunday', () => {
    // Saturday 26 December 2026 to the Saturday after, across the year's end.
    const week = ['2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']
    assert.deepEqual(week.filter(isSunday), ['2026-12-27'])
    assert.equal(isSunday('2027-01-03'), true)
  })

  it('leaves a half day settled by an approved appeal alone', () => {
    assert.equal(upgradable(marked('half_day', { leaveHalf: 'afternoon', decision: { part: 'morning' } })), false)
    assert.equal(upgradable(marked('half_day', { leaveHalf: 'morning', decision: { part: 'afternoon' } })), false)
  })
  it('still raises one nobody appealed, and one whose appeal was rejected', () => {
    assert.equal(upgradable(marked('half_day')), true)
    assert.equal(upgradable(marked('half_day', { decision: { part: 'none' } })), true)
  })
  it('never touches one under appeal, a full day, or leave a person asked for', () => {
    assert.equal(upgradable(marked('half_day', { status: 'unmark_requested' })), false)
    assert.equal(upgradable(marked('full_day')), false)
    assert.equal(upgradable(marked('half_day', { autoMarked: undefined })), false)
  })
})
