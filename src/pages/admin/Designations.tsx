import { useEffect, useState } from 'react'
import { addDoc, collection, doc, updateDoc } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { useConfirm } from '../../hooks/useConfirm'
import type { Designation } from '../../types'
import { PageHeader, EmptyState, GhostButton, Field, inputStyle } from '../../components/ui'
import { useTeam } from '../../data/team'

/**
 * Job titles for in-house staff ("Digital Marketing Executive", "Accountant").
 *
 * A title is chosen on each person's card in Team. Titles are switched off
 * rather than deleted, so people who already hold one keep it on their record.
 * The duties each title carries (and the monthly plan built from them) are
 * added here in a later phase.
 */
export default function Designations({ onBack }: { onBack: () => void }) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const team = useTeam()
  const { modal, showAlert } = useConfirm()
  const [list, setList] = useState<Designation[]>([])
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [editName, setEditName] = useState('')

  useEffect(() => onSnapshot(collection(db, 'designations'), snap => {
    setList(snap.docs.map(d => ({ id: d.id, ...d.data() } as Designation))
      .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name)))
  }), [])

  const holders = (id: string) => team.approved.filter(u => u.designationId === id).length
  const taken = (n: string, except?: string) =>
    list.some(d => d.id !== except && d.name.trim().toLowerCase() === n.trim().toLowerCase())

  const add = async () => {
    const n = name.trim()
    if (!n) return
    if (taken(n)) { await showAlert('Already on the list', `"${n}" is already a job title.`); return }
    setSaving(true)
    try {
      await addDoc(collection(db, 'designations'), {
        name: n, active: true, createdAt: Date.now(), createdBy: appUser!.uid,
      })
      setName('')
    } catch (e: any) {
      await showAlert('Could not add it', e?.message || 'Try again.')
    } finally { setSaving(false) }
  }

  const rename = async (d: Designation) => {
    const n = editName.trim()
    if (!n || n === d.name) { setEditing(null); return }
    if (taken(n, d.id)) { await showAlert('Already on the list', `"${n}" is already a job title.`); return }
    try {
      await updateDoc(doc(db, 'designations', d.id!), { name: n, updatedAt: Date.now() })
      setEditing(null)
    } catch (e: any) {
      await showAlert('Could not rename it', e?.message || 'Try again.')
    }
  }

  const toggle = async (d: Designation) => {
    try {
      await updateDoc(doc(db, 'designations', d.id!), { active: !d.active, updatedAt: Date.now() })
    } catch (e: any) {
      await showAlert('Could not change it', e?.message || 'Try again.')
    }
  }

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow="Admin" title="Job titles"
        subtitle="What people do. Give someone a title on their card in Team."
        onBack={onBack} />
      <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: 24 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 240px' }}>
            <Field label="New job title">
              <input value={name} onChange={e => setName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') add() }}
                placeholder="e.g. Digital Marketing Executive" style={inputStyle(t)} />
            </Field>
          </div>
          <GhostButton onClick={add} disabled={saving || !name.trim()}>Add</GhostButton>
        </div>

        {list.length === 0 ? (
          <EmptyState title="No job titles yet"
            body="Add the roles your in-house team does. Each one will later carry its own list of monthly duties." />
        ) : (
          <div style={{ borderBottom: `0.5px solid ${t.border}` }}>
            {list.map(d => (
              <div key={d.id} style={{
                borderTop: `0.5px solid ${t.border}`, padding: '14px 0',
                display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
              }}>
                {editing === d.id ? (
                  <input autoFocus value={editName} onChange={e => setEditName(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') rename(d); if (e.key === 'Escape') setEditing(null) }}
                    style={{ ...inputStyle(t), flex: '1 1 200px' }} />
                ) : (
                  <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                    <div style={{ fontSize: 15, color: d.active ? t.text : t.text3 }}>{d.name}</div>
                    <div style={{ fontSize: 13, color: t.text3, marginTop: 2 }}>
                      {holders(d.id!)} {holders(d.id!) === 1 ? 'person' : 'people'}
                      {d.active ? '' : ' · switched off'}
                    </div>
                  </div>
                )}
                <div style={{ display: 'flex', gap: 8 }}>
                  {editing === d.id ? (
                    <>
                      <GhostButton onClick={() => rename(d)}>Save</GhostButton>
                      <GhostButton onClick={() => setEditing(null)}>Cancel</GhostButton>
                    </>
                  ) : (
                    <>
                      <GhostButton onClick={() => { setEditing(d.id!); setEditName(d.name) }}>Rename</GhostButton>
                      <GhostButton onClick={() => toggle(d)}>{d.active ? 'Switch off' : 'Switch on'}</GhostButton>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {modal}
    </div>
  )
}
