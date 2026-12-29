import { useMemo, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useTeam, scopesFor, inScope as scopeTest, type Scope } from '../../data/team'
import { useTasksWithStatus, closeTask, closeTasks, reopenTask, mayClose, doneDay, enteredDay, enteredLater, onTime, sourceOf, SOURCE_LABEL } from '../../data/tasks'
import { isAdminRole } from '../../auth/permissions'
import type { AppUser, Task } from '../../types'
import type { Team } from '../../data/team'
import { PageHeader, EmptyState, GhostButton, PrimaryButton, Note, inputStyle } from '../../components/ui'
import ScopePicker from '../../components/ScopePicker'
import { useConfirm } from '../../hooks/useConfirm'
import TaskDetail from './TaskDetail'

const short = (s: string | null) => s
  ? new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
  : '—'

/** The scopes the To close list offers: a manager only closes their team's, so no Mine. */
export const closeScopes = (viewer: AppUser | null | undefined): Scope[] =>
  isAdminRole(viewer) ? scopesFor(viewer) : scopesFor(viewer, { mine: false })

/** Done work this viewer may close, in a scope, oldest first. */
export function waitingToClose(viewer: AppUser | null | undefined, team: Team, done: Task[], scope: Scope): Task[] {
  const test = scopeTest(viewer, team, scope)
  return done
    .filter(x => test(x.assigneeUid) && mayClose(viewer, team.byUid.get(x.assigneeUid), x.assigneeUid))
    .sort((a, b) => (a.completedAt ?? 0) - (b.completedAt ?? 0))
}

/**
 * Done work waiting on this manager or admin to close: close each, close all
 * shown, or send one back with a note. Nothing here holds anybody up: Done
 * already counts as finished everywhere, so this is a manager catching up, not
 * a gate. My team (direct reports) to start.
 */
export default function ToClose({ onBack }: { onBack: () => void }) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const team = useTeam()
  const { modal, showConfirm } = useConfirm()
  const { tasks: done, loaded } = useTasksWithStatus(appUser, 'done')
  const scopes = closeScopes(appUser)
  const [scope, setScope] = useState<Scope>('team')
  const [busy, setBusy] = useState<string>('')
  const [error, setError] = useState('')
  const [reopenFor, setReopenFor] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [openId, setOpenId] = useState<string | undefined>()

  const shown = useMemo(() => waitingToClose(appUser, team, done, scope), [appUser, team, done, scope])

  if (!appUser) return null
  if (openId) return <TaskDetail id={openId} team={team} onBack={() => setOpenId(undefined)} />

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key); setError('')
    try { await fn() } catch (e: any) {
      setError(e?.code === 'permission-denied' ? 'That was refused.' : (e?.message || 'Could not save that. Try again.'))
    } finally { setBusy('') }
  }

  return (
    <div data-testid="to-close" style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow="Tasks" title="To close"
        subtitle={shown.length ? `${shown.length} done and waiting on you, oldest first` : 'Nothing waiting on you'}
        onBack={onBack} />
      <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <ScopePicker scopes={scopes} value={scope} onChange={setScope} testId="to-close-scope" />
        {shown.length > 1 && (
          <div>
            <PrimaryButton disabled={!!busy} onClick={async () => {
              if (!await showConfirm(`Close all ${shown.length}?`, 'Each person is told their task was closed.', 'Close all')) return
              await run('all', () => closeTasks(appUser, shown))
            }}>{busy === 'all' ? 'Closing…' : `Close all shown (${shown.length})`}</PrimaryButton>
          </div>
        )}
        {error && <Note tone="warn">{error}</Note>}

        {!loaded ? null : shown.length === 0 ? (
          <EmptyState title="All caught up"
            body={scope === 'team' ? 'When someone on your team marks a task Done, it shows here to close.' : 'Done tasks show here to close.'} />
        ) : (
          <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
            {shown.map(x => {
              const late = !onTime(x)
              return (
                <div key={x.id} data-testid={`to-close-${x.id}`} style={{ borderTop: `0.5px solid ${t.border}`, padding: '11px 0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                    <button className="oc-row" onClick={() => setOpenId(x.id)}
                      style={{ flex: '1 1 240px', minWidth: 0, textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}>
                      <span style={{ display: 'block', fontSize: 14, color: t.text }}>{x.title}</span>
                      <span style={{ display: 'block', fontSize: 12, color: t.text3, marginTop: 2 }}>
                        {x.assigneeName} · planned {short(x.date)} · done {short(doneDay(x))}
                        {enteredLater(x) ? ` · entered ${short(enteredDay(x))}` : ''}
                        <span style={{ color: late ? t.warn : t.text3 }}>{late ? ' · late' : ' · on time'}</span>
                        {' · '}{SOURCE_LABEL[sourceOf(x)]}
                        {x.reopenCount ? ` · reopened ${x.reopenCount}×` : ''}
                      </span>
                    </button>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <PrimaryButton disabled={!!busy} onClick={() => run(x.id!, () => closeTask(appUser, x))}>
                        {busy === x.id ? 'Closing…' : 'Close'}
                      </PrimaryButton>
                      <GhostButton disabled={!!busy} onClick={() => { setReopenFor(reopenFor === x.id ? null : x.id!); setNote('') }}>
                        Reopen
                      </GhostButton>
                    </div>
                  </div>
                  {reopenFor === x.id && (
                    <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                      <textarea rows={2} value={note} maxLength={500} onChange={e => setNote(e.target.value)}
                        aria-label={`Why "${x.title}" is going back`} placeholder="Why is it going back? They see this."
                        style={{ ...inputStyle(t, { missing: !note.trim() }), flex: '1 1 260px', width: 'auto', resize: 'vertical', fontFamily: 'inherit' }} />
                      <GhostButton disabled={!!busy || !note.trim()} onClick={() => run(x.id!, async () => {
                        await reopenTask(appUser, x, note); setReopenFor(null); setNote('')
                      })}>Send back</GhostButton>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
      {modal}
    </div>
  )
}
