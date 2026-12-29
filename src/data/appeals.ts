import { useEffect, useState } from 'react'
import { addDoc, collection, doc, getDocs, query, updateDoc, where, writeBatch } from 'firebase/firestore'
import { onSnapshot } from './live'
import { db } from '../firebase'
import type { AppUser, DutySession, LeaveClaim, LeavePart, LeaveRecord } from '../types'
import { addSignOffAlert } from './team'
import { localDateStr } from '../utils/date'
import { DEFAULT_MIDDAY, claimText, clockOf, decideClaim } from '../attendance/appeals'

/**
 * Sending an appeal against an automatic absence, and answering one.
 * What a claim or a decision means is worked out in src/attendance/appeals.ts.
 */

/** When the afternoon starts: attendance.halfDayResumeAt in Settings. */
export function useMidday(): string {
  const [midday, setMidday] = useState(DEFAULT_MIDDAY)
  useEffect(() => onSnapshot(doc(db, 'config', 'settings'), snap => {
    const at = (snap.data() as any)?.attendance?.halfDayResumeAt
    if (typeof at === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(at)) setMidday(at)
  }, () => {}), [])
  return midday
}

const daysWord = (l: LeaveRecord) => (l.leaveType === 'full_day' ? 'full day' : 'half day')

/** The person says the absence is wrong: their hours, and what happened. */
export async function sendAppeal(me: AppUser, leave: LeaveRecord, claim: LeaveClaim, reason: string) {
  const why = reason.trim()
  await updateDoc(doc(db, 'leave_records', leave.id!), {
    status: 'unmark_requested', unmarkRequestedAt: Date.now(), unmarkReason: why, claim,
    auditLog: [...(leave.auditLog || []), {
      action: 'unmark_requested', by: me.uid, byName: me.name, at: Date.now(),
    }],
  })
  await addSignOffAlert(me, {
    type: 'leave_requested',
    message: `${me.name} asked to cancel a ${daysWord(leave)} of leave on ${leave.date} · ${claimText(claim)} — ${why}`,
    relatedId: leave.id!,
  })
}

const tellPerson = (leave: LeaveRecord, message: string) => addDoc(collection(db, 'alerts'), {
  type: 'leave_approved', message, relatedId: leave.id!, toUid: leave.uid,
  url: '/?go=leaves&tab=attendance', read: false, createdAt: Date.now(),
})

/**
 * Approve all or half of a claim. The leave and the duty day it opens are one
 * batch: neither can land without the other. Returns what stopped it, if
 * anything did.
 */
export async function approveClaim(
  by: AppUser, leave: LeaveRecord, part: LeavePart,
  opts: { role: string | undefined; finish?: string; midday: string },
): Promise<string | null> {
  // Read now rather than when the screen opened: they may have started since.
  const days = (await getDocs(query(collection(db, 'duty_sessions'),
    where('uid', '==', leave.uid), where('date', '==', leave.date)))).docs.map(d => d.data() as DutySession)
  const now = Date.now()
  const today = localDateStr()
  const out = decideClaim({
    leave, part, finish: opts.finish, role: opts.role, ownDay: days[0] ?? null, now, today, midday: opts.midday,
  })
  if ('error' in out) return out.error

  const batch = writeBatch(db)
  batch.update(doc(db, 'leave_records', leave.id!), {
    ...out.leave,
    decision: {
      part: out.part, by: by.uid, byName: by.name, at: now, startAt: out.startAt,
      ...(out.endAt !== undefined ? { endAt: out.endAt } : {}),
    },
    auditLog: [...(leave.auditLog || []), { action: 'unmark_approved', by: by.uid, byName: by.name, at: now }],
  })
  if (out.session) {
    const office = opts.role === 'staff'
    // One day per appeal, by its id, so a second approval cannot write another.
    batch.set(doc(db, 'duty_sessions', `appeal_${leave.id}`), {
      uid: leave.uid, name: leave.name, date: leave.date,
      ...(office ? { kind: 'office' } : {}),
      ...out.session,
      // An ended office day always carries a note field; see dayNoteOk in the rules.
      ...(office && out.session.status === 'closed' ? { endNote: '' } : {}),
      odometerStatus: 'no_vehicle', odometerIssueNote: 'From an approved appeal',
      fromAppeal: leave.id!, createdAt: now,
    } satisfies Omit<DutySession, 'id'>)
  }
  await batch.commit()

  const half = out.leave.leaveHalf
  await tellPerson(leave, half
    ? `${by.name} approved the ${half === 'afternoon' ? 'morning' : 'afternoon'} of ${leave.date}. The ${half} is still leave.`
    : `${by.name} approved your appeal for ${leave.date}. You are marked present for the day.`
      + (out.session?.status === 'active' ? ` Your day is running from ${clockOf(out.startAt)}: end it when you finish.`
        : !out.session && !days.length && leave.date === today ? ' Start your day now so your meter reading is recorded.' : ''))
  return null
}

/** The absence stays, exactly as it was. */
export async function rejectClaim(by: AppUser, leave: LeaveRecord) {
  const now = Date.now()
  await updateDoc(doc(db, 'leave_records', leave.id!), {
    status: 'active',
    decision: { part: 'none', by: by.uid, byName: by.name, at: now },
    auditLog: [...(leave.auditLog || []), { action: 'unmark_rejected', by: by.uid, byName: by.name, at: now }],
  })
  await tellPerson(leave, `${by.name} rejected your appeal for ${leave.date}, so the ${daysWord(leave)} stays. `
    + 'Speak to them if you think that is wrong.')
}

