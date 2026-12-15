import { useDutySession } from '../hooks/useDutySession'
import type { AppUser } from '../types'
import { isOfficeStaff } from '../auth/permissions'

/**
 * Task work waits for the day to be started.
 *
 * Task activity counts as attendance, so it has to sit inside a day the person
 * opened. A sales manager or an office worker who has not pressed Start the
 * day sees their tasks but cannot create, move, edit, comment on or tick
 * anything — reading only.
 *
 * Once started, the day stays open for task work until midnight, ended or not,
 * so an evening reply is not refused. Admins and everyone else are not gated.
 * Held in the app, as the field app's outlet lock is: the day's record has no
 * fixed id for the rules to look up.
 */
export function useTaskGate(appUser: AppUser | null | undefined): { locked: boolean; text: string } {
  const manager = appUser?.role === 'sales_manager'
  const office = isOfficeStaff(appUser)
  const { session, loading } = useDutySession(manager || office ? appUser?.uid : undefined)
  return {
    locked: (manager || office) && !loading && !session,
    text: office ? OFFICE_GATE_TEXT : TASK_GATE_TEXT,
  }
}

export const TASK_GATE_TEXT =
  'Start your day first. Your tasks open for work once you press Start the day on Your day.'

export const OFFICE_GATE_TEXT =
  'Start your day first. Until then your tasks can be read, not changed — press Start day on Your work.'
