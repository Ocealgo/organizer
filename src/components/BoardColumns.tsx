import { useEffect, useState } from 'react'
import type { TaskStatus } from '../types'
import { STATUS_LABEL, STATUS_ORDER } from '../data/tasks'
import CustomSelect from './CustomSelect'

const keyFor = (uid?: string) => `oc.boardColumns.${uid ?? 'anon'}`

function read(uid?: string): TaskStatus[] {
  try {
    const raw = localStorage.getItem(keyFor(uid))
    const v = raw ? (JSON.parse(raw) as string[]).filter((s): s is TaskStatus => (STATUS_ORDER as string[]).includes(s)) : []
    return v.length ? STATUS_ORDER.filter(s => v.includes(s)) : STATUS_ORDER
  } catch { return STATUS_ORDER }
}

/**
 * Which board columns this person shows: all six to start, remembered on this
 * device for this person. At least one stays on.
 */
export function useBoardColumns(uid?: string) {
  const [cols, setCols] = useState<TaskStatus[]>(() => read(uid))
  useEffect(() => { setCols(read(uid)) }, [uid])
  const toggle = (s: TaskStatus) => setCols(cur => {
    const next = cur.includes(s) ? cur.filter(x => x !== s) : STATUS_ORDER.filter(x => x === s || cur.includes(x))
    if (next.length === 0) return cur
    try { localStorage.setItem(keyFor(uid), JSON.stringify(next)) } catch { /* private mode: not remembered */ }
    return next
  })
  return { cols, toggle }
}

/** The tick list: "Columns: To do, In progress, …". */
export function BoardColumnPicker({ cols, toggle }: { cols: TaskStatus[]; toggle: (s: TaskStatus) => void }) {
  return (
    <div data-testid="board-columns" style={{ maxWidth: 360 }}>
      <CustomSelect value="" onChange={() => {}} searchable={false}
        placeholder="Columns" values={cols} onToggle={v => toggle(v as TaskStatus)}
        options={STATUS_ORDER.map(s => ({
          value: s,
          label: STATUS_LABEL[s],
          ...(cols.length === 1 && cols[0] === s ? { sub: 'At least one column stays on' } : {}),
        }))} />
    </div>
  )
}
