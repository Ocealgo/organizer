import { RemoteContact, callResultOf, isReached } from '../types'

/**
 * The call funnel, worked out from the calls themselves: made, reached,
 * interested, ordered, and the call-backs still owed.
 *
 * Nothing is accumulated anywhere. A call is a record that is never edited,
 * so every figure here is a count over them, and the report and anything
 * after it cannot drift apart.
 */

/** Which calls a figure counts: all of them, only those to shops, only those to leads. */
export type CallKind = 'all' | 'shops' | 'leads'

export const CALL_KIND_LABEL: Record<CallKind, string> = { all: 'All calls', shops: 'Shops', leads: 'Leads' }

/** A call to a lead counts as a lead's, including the one where it ordered and became a shop. */
export const isLeadCall = (c: Pick<RemoteContact, 'leadId'>) => !!c.leadId

export function ofKind(c: RemoteContact, kind: CallKind): boolean {
  return kind === 'all' || (kind === 'leads') === isLeadCall(c)
}

/** The lead or shop a call was to: the same key the call-back tasks use. */
export const callKey = (c: Pick<RemoteContact, 'leadId' | 'partyId'>) =>
  c.leadId ? `lead_${c.leadId}` : `party_${c.partyId}`

export interface Funnel {
  calls: number
  reached: number
  interested: number
  ordered: number
}

export const emptyFunnel = (): Funnel => ({ calls: 0, reached: 0, interested: 0, ordered: 0 })

/** Add one call to a funnel. */
export function addCall(f: Funnel, c: RemoteContact): void {
  const r = callResultOf(c)
  f.calls++
  if (isReached(r)) f.reached++
  if (r === 'interested') f.interested++
  if (r === 'ordered') f.ordered++
}

/** Orders as a share of calls made, as a whole percent. Null with no calls. */
export const hitRate = (f: Funnel): number | null =>
  f.calls ? Math.round((f.ordered / f.calls) * 100) : null

export interface OwedCallBack {
  key: string
  /** Who made the call that asked for it. */
  uid: string
  name: string
  /** Who it is to: the lead's or the shop's name. */
  partyName: string
  date: string
  lead: boolean
}

/**
 * The call-backs still owed today, one per lead or shop, by the same rule as
 * the call-back tasks: an interested call sets one, no answer and busy leave
 * it owed, anything else settles it.
 *
 * Read from the calls rather than the tasks, so it also counts the ones that
 * made no task (a rep with no manager) and needs no access to anybody's board.
 * Give it enough history to reach back to the interested call: a call-back
 * set before the calls passed in cannot be seen.
 */
export function owedCallBacks(calls: RemoteContact[]): OwedCallBack[] {
  const open = new Map<string, OwedCallBack>()
  for (const c of [...calls].sort((a, b) => a.at - b.at)) {
    const key = callKey(c)
    const r = callResultOf(c)
    if (r === 'interested' && c.followUpDate) {
      open.set(key, { key, uid: c.uid, name: c.name, partyName: c.partyName, date: c.followUpDate, lead: isLeadCall(c) })
    } else if (r !== 'no_answer' && r !== 'busy') {
      open.delete(key)
    }
  }
  return [...open.values()]
}
