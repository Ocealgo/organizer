import { useEffect, useState, type ReactNode } from 'react'
import { collection, query, where } from 'firebase/firestore'
import { onSnapshot } from '../../data/live'
import { db } from '../../firebase'
import { useAuth } from '../../context/AuthContext'
import { useTheme } from '../../context/ThemeContext'
import { ROLE_LABELS_PLAIN } from '../../auth/permissions'
import type { LeaveRecord } from '../../types'
import { PageHeader, RowGroup, ListRow, Section } from '../../components/ui'
import LeaveHistory from '../sales/LeaveHistory'

/**
 * Home for everybody who works in the office rather than the field: in-house
 * staff, and the marketing roles, whose existing screen sits inside as one
 * row. Reps have SalesView; managers the dashboard.
 *
 * The task board and the monthly plan land here as further rows.
 */
export default function WorkView({ primary }: {
  /** The role's own screen, e.g. the content calendar for online marketing. */
  primary?: { title: string; desc: string; node: ReactNode }
}) {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const [screen, setScreen] = useState<'home' | 'primary' | 'leave'>('home')
  const [leaves, setLeaves] = useState<LeaveRecord[]>([])

  useEffect(() => {
    if (!appUser) return
    return onSnapshot(
      query(collection(db, 'leave_records'), where('uid', '==', appUser.uid)),
      snap => setLeaves(snap.docs.map(d => ({ id: d.id, ...d.data() } as LeaveRecord))),
    )
  }, [appUser?.uid])

  // Same deep links the push notifications carry, e.g. /?go=leaves.
  useEffect(() => {
    const go = new URLSearchParams(window.location.search).get('go')
    if (go === 'leaves') setScreen('leave')
  }, [])

  if (!appUser) return null

  if (screen === 'leave') return <LeaveHistory leaveRecords={leaves} onBack={() => setScreen('home')} />
  if (screen === 'primary' && primary) {
    return (
      <div>
        <div style={{ padding: '12px 20px 0' }}>
          <button className="oc-action" onClick={() => setScreen('home')}
            style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.text2, cursor: 'pointer', minHeight: 44 }}>
            ← Back
          </button>
        </div>
        {primary.node}
      </div>
    )
  }

  const pendingLeave = leaves.filter(l => l.status === 'pending_approval').length
  const who = [
    appUser.designation || ROLE_LABELS_PLAIN[appUser.role],
    appUser.managerName ? `Reports to ${appUser.managerName}` : 'No manager assigned yet',
  ].join(' · ')

  return (
    <div style={{ minHeight: 'var(--oc-screen)', background: t.bg, paddingBottom: 56 }}>
      <PageHeader eyebrow="Your work" title={`Hello, ${appUser.name.split(' ')[0]}`} subtitle={who} />
      <div style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: 28 }}>
        <Section label="Today">
          <RowGroup>
            {primary && (
              <ListRow title={primary.title} desc={primary.desc} onClick={() => setScreen('primary')} />
            )}
            <ListRow title="Leave"
              desc={pendingLeave > 0
                ? `${pendingLeave} request${pendingLeave === 1 ? '' : 's'} waiting on ${appUser.managerName || 'a manager'}`
                : 'Ask for a day off and see what was approved'}
              onClick={() => setScreen('leave')} />
          </RowGroup>
        </Section>
      </div>
    </div>
  )
}
