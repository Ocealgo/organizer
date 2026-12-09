import { useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { logWork } from '../../data/tasks'
import { ChipGroup, GhostButton, PrimaryButton, inputStyle } from '../../components/ui'

type Spent = '' | '15' | '30' | '60' | '120' | 'other'

/**
 * "Log what I did": a line for work that was never a task — a call, a meeting,
 * something somebody asked for — so the day shows it. Saved as a task already
 * done; the time and the link are optional.
 */
export default function LogWorkForm({ date, onDone, onCancel }: {
  date: string
  onDone: () => void
  onCancel: () => void
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const [title, setTitle] = useState('')
  const [spent, setSpent] = useState<Spent>('')
  const [other, setOther] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const minutes = spent === 'other' ? Math.round(parseFloat(other) || 0) : spent ? Number(spent) : 0
  const urlOk = !url.trim() || /^https?:\/\/.+/.test(url.trim())
  const problem = !title.trim() ? 'Say what you did.'
    : spent === 'other' && (minutes <= 0 || minutes > 720) ? 'Time spent is in minutes, up to 720.'
    : !urlOk ? 'A link starts with http:// or https://'
    : null

  async function save() {
    if (!appUser || problem) return
    setBusy(true); setError(null)
    try {
      await logWork(appUser, { title, date, minutes: minutes || undefined, url: url.trim() || undefined })
      onDone()
    } catch (e: any) {
      setError(e?.message || 'Could not save it.')
    } finally { setBusy(false) }
  }

  return (
    <div data-testid="log-work-form" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <input value={title} onChange={e => setTitle(e.target.value)} maxLength={300}
        aria-label="What you did" placeholder="What did you do? e.g. Call with the printer about labels"
        style={inputStyle(t, { missing: !title.trim() })} />
      <div>
        <div style={{ fontSize: 13, color: t.text2, marginBottom: 6 }}>Time it took (optional)</div>
        <ChipGroup value={spent} onChange={setSpent}
          options={[
            { id: '15' as const, label: '15m' }, { id: '30' as const, label: '30m' },
            { id: '60' as const, label: '1h' }, { id: '120' as const, label: '2h' },
            { id: 'other' as const, label: 'Other' },
          ]} />
        {spent === 'other' && (
          <input type="number" inputMode="numeric" value={other} onChange={e => setOther(e.target.value)}
            aria-label="Minutes" placeholder="Minutes" style={{ ...inputStyle(t), marginTop: 8, maxWidth: 160 }} />
        )}
      </div>
      <input value={url} onChange={e => setUrl(e.target.value)} inputMode="url"
        aria-label="Link" placeholder="Link to the work (optional)" style={inputStyle(t)} />
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <PrimaryButton disabled={busy || !!problem} onClick={save}>{busy ? 'Saving' : 'Log it'}</PrimaryButton>
        <GhostButton disabled={busy} onClick={onCancel}>Cancel</GhostButton>
        {title.trim() && problem && <span style={{ fontSize: 13, color: t.warn }}>{problem}</span>}
        {error && <span style={{ fontSize: 13, color: t.warn }}>{error}</span>}
      </div>
    </div>
  )
}
