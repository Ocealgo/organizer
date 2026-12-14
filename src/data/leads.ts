import { doc, getDoc, setDoc, updateDoc, collection, query, where, deleteField } from 'firebase/firestore'
import { db } from '../firebase'
import { AppUser, CallResult, Lead, leadStatusAfter } from '../types'

/**
 * Leads: numbers called that are not shops in Network yet. See Lead in types.
 *
 * The id is the phone number, so looking one up is a single read by id. The
 * rules let anyone approved make that read, which is what lets the duplicate
 * check say whose a number already is.
 */

/** [owner, owner's manager]: exactly what the rules check on create. */
export const leadViewers = (u: Pick<AppUser, 'uid' | 'managerId'>): string[] =>
  u.managerId ? [u.uid, u.managerId] : [u.uid]

/** The lead on this number, if anyone has called it before. */
export async function findLead(phone: string): Promise<Lead | null> {
  const snap = await getDoc(doc(db, 'leads', phone))
  return snap.exists() ? ({ id: snap.id, ...snap.data() } as Lead) : null
}

/** The leads this person lists: their own and, for a manager, their people's. */
export const myLeadsQuery = (u: Pick<AppUser, 'uid'>) =>
  query(collection(db, 'leads'), where('viewerUids', 'array-contains', u.uid))

export interface NewLead { name: string; phone: string; area?: string }

/**
 * The lead for this number, made now if it does not exist yet.
 *
 * Made only once something is saved against it (a call, or adding it to
 * Network), so a number typed in and then abandoned leaves nothing behind.
 * If somebody else made it in the meantime, theirs is used: one number is
 * one lead.
 */
export async function ensureLead(draft: NewLead, by: AppUser): Promise<Lead> {
  const existing = await findLead(draft.phone)
  if (existing) return existing
  const now = Date.now()
  const lead: Omit<Lead, 'id'> = {
    name: draft.name.trim(),
    phone: draft.phone,
    ...(draft.area?.trim() ? { area: draft.area.trim() } : {}),
    ownerUid: by.uid,
    ownerName: by.name,
    viewerUids: leadViewers(by),
    status: 'open',
    createdAt: now,
    updatedAt: now,
  }
  await setDoc(doc(db, 'leads', draft.phone), lead)
  return { id: draft.phone, ...lead }
}

/**
 * Move a lead along after a call: its status, its call-back day and its last
 * call. An unanswered or busy call keeps the call-back day it had, since that
 * follow-up is still owed; any other result replaces or clears it.
 */
export async function recordCallOnLead(
  lead: Lead, result: CallResult, followUpDate: string | undefined, by: AppUser,
): Promise<void> {
  const keepsFollowUp = result === 'no_answer' || result === 'busy'
  const next = result === 'interested' ? followUpDate
    : keepsFollowUp ? lead.followUpDate
    : undefined
  await updateDoc(doc(db, 'leads', lead.id!), {
    status: leadStatusAfter(result, lead.status),
    followUpDate: next ?? deleteField(),
    lastResult: result,
    lastContactAt: Date.now(),
    lastContactByName: by.name,
    updatedAt: Date.now(),
  })
}

/** The lead became a shop in Network. */
export async function convertLead(lead: Lead, partyId: string, partyName: string): Promise<void> {
  await updateDoc(doc(db, 'leads', lead.id!), {
    status: 'converted', partyId, partyName, updatedAt: Date.now(),
  })
}
