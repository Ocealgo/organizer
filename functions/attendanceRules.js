/**
 * What the missed-start sweep decides from plain values. On its own, with no
 * Firebase in it, so it can be tested as plain functions.
 */

/**
 * Whether the full-day stage may turn this half day into a whole day, and so
 * whether its owner is warned that it will.
 *
 * Only the sweep's own half day, and only while nobody has answered for it. A
 * half day left by an approved appeal is a manager's decision about the hours
 * worked: `leaveHalf` says which half is leave, and the other half was worked.
 * A rejected appeal settles nothing, so that half day goes on as before.
 */
function upgradable(leave) {
  const settled = !!leave.leaveHalf || (!!leave.decision && leave.decision.part !== 'none')
  return leave.autoMarked === true
    && leave.leaveType === 'half_day'
    && leave.status === 'active'
    && !settled
}

/**
 * Whether a calendar date (YYYY-MM-DD) is a Sunday, from the date alone.
 *
 * Read off midnight in IST with getUTCDay it was a day out, because that moment
 * is still the day before in UTC: Sundays were swept and Mondays skipped.
 */
function isSunday(date) {
  return new Date(`${date}T00:00:00Z`).getUTCDay() === 0
}

module.exports = { isSunday, upgradable }
