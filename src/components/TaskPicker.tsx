import { useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useTheme } from '../context/ThemeContext'
import { useOpenTasks, useRecentlyFinished, RECENT_DAYS, matchesSearch, taskCode } from '../data/tasks'
import type { Task } from '../types'
import { GhostButton, inputStyle } from './ui'
import { localDateStr } from '../utils/date'

const addDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return localDateStr(d) }

/**
 * Pick one task this person can see: open work, and what was finished in the
 * last fortnight, searched by name or #code. Used for "Follow-up of" and for
 * linking tasks. `exclude` leaves out tasks that may not be picked (the task
 * itself, ones already linked).
 */
export default function TaskPicker({ picked, onPick, label, exclude = [] }: {
  picked: Task | null; onPick: (t: Task | null) => void; label: string; exclude?: string[]
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const [q, setQ] = useState('')
  const { tasks: open } = useOpenTasks(appUser)
  const { tasks: recent } = useRecentlyFinished(appUser, addDays(localDateStr(), -RECENT_DAYS))
  if (picked) return (
    <div data-testid="task-picked" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 14 }}>
      <span style={{ color: t.text }}>#{taskCode(picked.id)} · {picked.title}</span>
      <GhostButton onClick={() => onPick(null)}>Remove</GhostButton>
    </div>
  )
  const skip = new Set(exclude)
  const all = [...new Map([...open, ...recent].map(x => [x.id, x] as const)).values()].filter(x => !skip.has(x.id!))
  const found = q.trim() ? all.filter(x => matchesSearch(x, q)).slice(0, 6) : []
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <input type="search" value={q} onChange={e => setQ(e.target.value)} aria-label={label}
        placeholder="Search a task by name or #code" style={{ ...inputStyle(t), maxWidth: 420 }} />
      {found.map(x => (
        <button key={x.id} type="button" className="oc-row" onClick={() => { onPick(x); setQ('') }}
          style={{ textAlign: 'left', background: 'none', border: 'none', borderTop: `0.5px solid ${t.border}`,
                   padding: '8px 4px', cursor: 'pointer', fontSize: 14, color: t.text, maxWidth: 420 }}>
          {x.title}
          <span style={{ color: t.text3, fontSize: 12 }}>{` · #${taskCode(x.id)} · ${x.assigneeUid === appUser?.uid ? 'you' : x.assigneeName}`}</span>
        </button>
      ))}
      {q.trim() && !found.length && <span style={{ fontSize: 13, color: t.text3 }}>No task by that name.</span>}
    </div>
  )
}
