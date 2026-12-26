/**
 * What the missed-start sweep may still do to a leave record. On its own, with
 * no Firebase in it, so it can be tested as a plain function.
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

module.exports = { upgradable }
