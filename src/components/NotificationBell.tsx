import { useState, useEffect, useRef } from 'react'
import { collection, updateDoc, doc } from 'firebase/firestore'
import { onSnapshot } from '../data/live'
import { db } from '../firebase'
import { Alert } from '../types'
import { useAuth } from '../context/AuthContext'
import { isAdminRole, isManagement } from '../auth/permissions'
import { useCanSee } from '../data/team'
import { useTheme } from '../context/ThemeContext'
import { Icon } from './icons'

export default function NotificationBell() {
  const { appUser } = useAuth()
  const { t } = useTheme()
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  const isAdmin = isManagement(appUser)
  const sees = useCanSee(appUser)

  useEffect(() => {
    // No orderBy — sort client-side to avoid index requirement
    return onSnapshot(collection(db, 'alerts'), snap => {
      const all = snap.docs
        .map(d => ({ id: d.id, ...d.data() } as Alert))
        .filter(a => {
          // Skipped by name: the manager, on the admins' copy of a request
          // they already have. Same test as recipientsFor in functions/push.js.
          if (a.exceptUid && a.exceptUid === appUser?.uid) return false
          // Addressed to one person: only that person, whoever they are.
          if (a.toUid) return a.toUid === appUser?.uid
          // Genuinely for all hands. Nothing writes one yet; the door exists so
          // that the day something does, it does not need this rule changed.
          if (a.toRole === 'everyone') return true
          // The admins' copy of something that went to one person's manager.
          if (a.toRole === 'admins') return isAdminRole(appUser)
          // About one person: a manager hears only about their own team.
          if (a.aboutUid && !sees(a.aboutUid)) return false
          // Everything else is company business — approvals, new accounts,
          // allocations, credit, forgotten days. This used to fall through to
          // "show it to everybody", so a rep saw every party anyone added and
          // every order raised anywhere in the company. An alert nobody
          // addressed is now management's, which means a forgotten tag hides
          // something rather than broadcasting it.
          return isAdmin
        })
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 20)
      setAlerts(all)
    })
  }, [appUser?.uid, appUser?.role, isAdmin, sees])

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const unread = alerts.filter(a => !a.read).length

  const markRead = async (id: string) => {
    await updateDoc(doc(db, 'alerts', id), { read: true })
  }

  const markAllRead = () => {
    alerts.filter(a => !a.read).forEach(a => {
      updateDoc(doc(db, 'alerts', a.id!), { read: true })
    })
  }

  const timeAgo = (ts: number) => {
    const diff = Date.now() - ts
    const mins = Math.floor(diff / 60000)
    const hrs  = Math.floor(diff / 3600000)
    const days = Math.floor(diff / 86400000)
    if (mins < 1)  return 'Just now'
    if (mins < 60) return `${mins}m ago`
    if (hrs < 24)  return `${hrs}h ago`
    return `${days}d ago`
  }

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        className="oc-action"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={unread > 0 ? `Notifications ${unread > 99 ? '99+' : unread}` : 'Notifications'}
        style={{
          background: open ? t.bg3 : 'none', border: 'none', borderRadius: 12, padding: 8,
          color: t.text, cursor: 'pointer', position: 'relative', display: 'inline-flex',
        }}
      >
        <Icon name="bell" size={24} />
        {/* A dot, with the count on it — the PDF's badge. */}
        {unread > 0 && (
          <span aria-hidden style={{
            position: 'absolute', top: 3, right: 2, minWidth: 17, height: 17, padding: '0 4px',
            borderRadius: 9, background: t.brand, color: t.onBrand, fontSize: 10.5, fontWeight: 700,
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            boxShadow: `0 0 0 2px ${t.bg}`,
          }}>{unread > 99 ? '99+' : unread}</span>
        )}
      </button>

      {open && (
        <div className="oc-popover" style={{
          background: t.bg2, border: `0.5px solid ${t.border}`, borderRadius: 18, boxShadow: '0 12px 40px rgba(20,18,50,0.18)',
          overflow: 'hidden', zIndex: 1000,
        }}>
          <div style={{
            padding: '12px 16px', borderBottom: `0.5px solid ${t.border}`,
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          }}>
            <span style={{ fontWeight: 500, fontSize: 13, color: t.text }}>
              Notifications
              {unread > 0 && <span style={{ color: t.text3, fontWeight: 400 }}> · {unread} unread</span>}
            </span>
            {unread > 0 && (
              <button className="oc-action" onClick={markAllRead}
                style={{ background: 'none', border: 'none', padding: 0, color: t.accent, fontSize: 12, cursor: 'pointer' }}>
                Mark all as read
              </button>
            )}
          </div>

          <div style={{ maxHeight: 380, overflowY: 'auto', flex: '1 1 auto', minHeight: 0 }}>
            {alerts.length === 0 ? (
              <div style={{ padding: '28px 20px' }}>
                <div style={{ fontSize: 14, fontWeight: 500, color: t.text, marginBottom: 4 }}>
                  Nothing new
                </div>
                <div style={{ fontSize: 13, color: t.text3, lineHeight: 1.5 }}>
                  Alerts about stock, credit and approvals will land here.
                </div>
              </div>
            ) : alerts.map(a => (
              <button
                key={a.id}
                className="oc-row"
                onClick={() => !a.read && markRead(a.id!)}
                style={{
                  display: 'block', width: '100%', textAlign: 'left',
                  padding: '12px 16px', border: 'none',
                  borderTop: `0.5px solid ${t.border}`,
                  background: a.read ? 'transparent' : t.tint,
                  cursor: a.read ? 'default' : 'pointer',
                }}
              >
                <div style={{ fontSize: 13, color: a.read ? t.text3 : t.text, lineHeight: 1.5 }}>
                  {a.message}
                </div>
                <div style={{ fontSize: 11, color: t.text3, marginTop: 3 }}>{timeAgo(a.createdAt)}</div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
