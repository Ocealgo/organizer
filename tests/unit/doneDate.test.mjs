/**
 * The day a task counts as done, and whether that was on time.
 * Run with: npm run test:unit
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { doneDay, doneOnFor, earliestDone, enteredDay, enteredLater, mayBeDoneOn, onTime } from '../../src/data/doneDate.ts'

const at = (day, hhmm = '09:40') => new Date(`${day}T${hhmm}:00`).getTime()
const MON = '2026-12-28', TUE = '2026-12-29', WED = '2026-12-30'
const task = (over = {}) => ({ date: MON, createdAt: at('2026-12-21'), completedAt: at(TUE), ...over })

describe('the day a task was done', () => {
  it('is the day it was marked, when no other was given: late if that is past its day', () => {
    assert.equal(doneDay(task()), TUE)
    assert.equal(onTime(task()), false)
    assert.equal(enteredLater(task()), false)
  })
  it('is the day given, and on time by it, while the day it was entered stays', () => {
    const t = task({ doneOn: MON })
    assert.equal(doneDay(t), MON)
    assert.equal(onTime(t), true)
    assert.equal(enteredDay(t), TUE)
    assert.equal(enteredLater(t), true)
  })
  it('is still late when the day given is past its due day, and is judged by the target date when there is one', () => {
    assert.equal(onTime(task({ completedAt: at(WED), doneOn: TUE })), false)
    assert.equal(onTime(task({ completedAt: at(WED), doneOn: TUE, targetDate: TUE })), true)
  })
  it('is no day at all until it is done', () => {
    assert.equal(doneDay(task({ completedAt: null, doneOn: MON })), null)
    assert.equal(onTime(task({ completedAt: null })), false)
  })
})

describe('the days that may be picked', () => {
  it('start at the planned day, or the day it was made if that is earlier', () => {
    assert.equal(earliestDone(task()), '2026-12-21')
    assert.equal(earliestDone(task({ createdAt: at(WED) })), MON)
  })
  it('end today, and a cleared or half-typed date is refused', () => {
    const t = task({ createdAt: at(MON) })
    assert.equal(mayBeDoneOn(t, MON, WED), true)
    assert.equal(mayBeDoneOn(t, WED, WED), true)
    assert.equal(mayBeDoneOn(t, '2026-12-27', WED), false)
    assert.equal(mayBeDoneOn(t, '2026-12-31', WED), false)
    assert.equal(mayBeDoneOn(t, '', WED), false)
    assert.equal(mayBeDoneOn(t, '0002-12-29', WED), false)
  })
  it('today is not stored: only an earlier day is', () => {
    assert.equal(doneOnFor(WED, at(WED)), null)
    assert.equal(doneOnFor(undefined, at(WED)), null)
    assert.equal(doneOnFor(TUE, at(WED, '00:05')), TUE)
  })
})
