import { useDutySession } from '../hooks/useDutySession'
import type { AppUser } from '../types'

/**
 * A sales manager works on tasks only once they have started the day.
 *
 * Their task activity counts as attendance, so it has to sit inside a day
 * they opened: a manager who has not pressed Start the day sees their tasks
 * but cannot create, move, comment on or tick anything. Once started, the day
 * stays open for task work until midnight, ended or not, so an evening reply
 * is not refused. Office staff, admins and everyone else are not gated here.
 */
export function useTaskGate(appUser: AppUser | null | undefined): { locked: boolean } {
  const gated = appUser?.role === 'sales_manager'
  const { session, loading } = useDutySession(gated ? appUser?.uid : undefined)
  return { locked: gated && !loading && !session }
}

export const TASK_GATE_TEXT =
  'Start your day first. Your tasks open for work once you press Start the day on Your day.'
