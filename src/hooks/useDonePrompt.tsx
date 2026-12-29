import { useState } from 'react'
import ConfirmModal from '../components/ConfirmModal'
import DateInput from '../components/DateInput'
import { useTheme } from '../context/ThemeContext'
import { doneDay, earliestDone, enteredDay, mayBeDoneOn } from '../data/doneDate'
import { localDateStr } from '../utils/date'
import type { Task } from '../types'

/**
 * "Mark it done?", with the day it was done: today unless they change it.
 *
 * The same question wherever a task is marked Done: the tick on the work
 * screen, the task's status, the board. "Change date" on the task asks it
 * again of work already Done. Resolves to the day picked, or null when
 * cancelled.
 */
export function useDonePrompt() {
  const { t } = useTheme()
  const [ask, setAsk] = useState<{ task: Task; detail?: string; resolve: (day: string | null) => void } | null>(null)
  const [day, setDay] = useState('')

  /** `detail`: anything to warn about first, such as steps not ticked. */
  const askDone = (task: Task, detail?: string): Promise<string | null> =>
    new Promise(resolve => { setDay(localDateStr()); setAsk({ task, detail, resolve }) })

  /** For work already Done: the day it has now, to change. Never past the day it was entered. */
  const askDoneDay = (task: Task): Promise<string | null> =>
    new Promise(resolve => { setDay(doneDay(task) ?? localDateStr()); setAsk({ task, detail: `“${task.title}”`, resolve }) })

  const close = (v: string | null) => { ask?.resolve(v); setAsk(null) }

  const today = localDateStr()
  const already = ask?.task.status === 'done'
  const last = (already && ask && enteredDay(ask.task)) || today
  const ok = !!ask && mayBeDoneOn(ask.task, day, last)
  const nice = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

  const doneModal = ask ? (
    <ConfirmModal message={already ? 'When was it done?' : 'Mark it done?'} detail={ask.detail} confirmLabel={already ? 'Save date' : 'Mark done'} confirmDisabled={!ok}
      onConfirm={() => close(day)} onCancel={() => close(null)}>
      <div data-testid="done-on" style={{ marginBottom: 22 }}>
        <div style={{ fontSize: 13, color: t.text2, marginBottom: 6 }}>Done on</div>
        <DateInput type="date" value={day} onChange={setDay} min={earliestDone(ask.task)} max={last} ariaLabel="Done on" />
        <div style={{ fontSize: 13, color: ok ? t.text3 : t.warn, marginTop: 6, lineHeight: 1.5 }}>
          {!ok ? `Pick a day from ${nice(earliestDone(ask.task))} to ${last === today ? 'today' : nice(last)}.`
            : already ? 'The history will show this change.'
            : day < today ? 'The history will show this day, and that you entered it today.'
            : 'Finished it earlier? Change the date.'}
        </div>
      </div>
    </ConfirmModal>
  ) : null

  return { doneModal, askDone, askDoneDay }
}
