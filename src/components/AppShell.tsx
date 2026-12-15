import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, ReactNode } from 'react'
import { useTheme } from '../context/ThemeContext'
import { Icon, IconName } from './icons'
import NotificationBell from './NotificationBell'

/**
 * The frame around every signed-in screen: the header, and — for a home that
 * asks for one — its navigation. A tab bar along the bottom of a phone, a
 * sidebar down the left of a wide screen. Same items, same state, two shapes.
 *
 * A home registers its tabs with useShellNav rather than the shell knowing
 * every role's sections. The admin dashboard owns which tab is open and which
 * module is showing; the shell only draws it and reports the tap back.
 */

export interface NavItem { id: string; label: string; icon: IconName; badge?: number }
export interface NavSpec {
  items: NavItem[]
  /** The tab lit up. null when a module is open over the tabs. */
  active: string | null
  onSelect: (id: string) => void
  /** Wide screens only: every module, grouped, straight from the sidebar. */
  shortcuts?: { label: string; items: NavItem[] }[]
  activeShortcut?: string | null
  onShortcut?: (id: string) => void
}

interface ShellCtx { setNav: (n: NavSpec | null) => void }
const Ctx = createContext<ShellCtx>({ setNav: () => {} })

/**
 * Register a home's navigation. `build` is read after every render — in a
 * layout effect, so it sees values the component worked out further down its
 * body — and the shell is only told when what it draws has changed.
 */
export function useShellNav(build: () => NavSpec | null) {
  const { setNav } = useContext(Ctx)
  const buildRef = useRef(build)
  buildRef.current = build
  const lastKey = useRef('')
  useLayoutEffect(() => {
    const spec = buildRef.current()
    const key = spec
      ? JSON.stringify([spec.items, spec.active, spec.shortcuts, spec.activeShortcut])
      : 'none'
    if (key === lastKey.current) return
    lastKey.current = key
    setNav(spec && {
      ...spec,
      onSelect: id => buildRef.current()?.onSelect(id),
      onShortcut: id => buildRef.current()?.onShortcut?.(id),
    })
  })
  // Cleared on unmount — and the memory of what was sent with it, or a
  // remount (StrictMode does one on purpose) would skip re-registering.
  useEffect(() => () => { lastKey.current = ''; setNav(null) }, [setNav])
}

const SIDEBAR_KEY = 'oc-sidebar-closed'

export function AppShell({ children, onAccount, onSignOut, onLeaveOverlay, overlayOpen }: {
  children: ReactNode
  onAccount: () => void
  onSignOut: () => void
  /** Closes Account when a tab is pressed from it. */
  onLeaveOverlay: () => void
  overlayOpen: boolean
}) {
  const [nav, setNav] = useState<NavSpec | null>(null)
  const select = (id: string) => { onLeaveOverlay(); nav?.onSelect(id); window.scrollTo(0, 0) }
  const shortcut = (id: string) => { onLeaveOverlay(); nav?.onShortcut?.(id); window.scrollTo(0, 0) }
  const active = overlayOpen ? null : nav?.active ?? null
  const activeShortcut = overlayOpen ? null : nav?.activeShortcut ?? null
  // On a computer the sidebar folds down to its icons; the choice is kept on this device.
  const [sideClosed, setSideClosed] = useState(() => {
    try { return localStorage.getItem(SIDEBAR_KEY) === '1' } catch { return false }
  })
  const toggleSide = () => setSideClosed(c => {
    try { localStorage.setItem(SIDEBAR_KEY, c ? '0' : '1') } catch { /* private mode */ }
    return !c
  })

  return (
    <Ctx.Provider value={{ setNav }}>
      <div className={`oc-shell${nav ? ' oc-has-nav' : ''}${sideClosed ? ' oc-side-closed' : ''}`}>
        {nav && <Sidebar nav={nav} active={active} activeShortcut={activeShortcut}
          onSelect={select} onShortcut={shortcut} collapsed={sideClosed} onToggle={toggleSide} />}
        <div className="oc-shell-body">
          <TopBar onAccount={onAccount} onSignOut={onSignOut} accountOpen={overlayOpen} />
          <main className="oc-shell-main">{children}</main>
        </div>
        {nav && <BottomNav items={nav.items} active={active} onSelect={select} />}
      </div>
    </Ctx.Provider>
  )
}

/** The Ocealgo wave, traced from the supplied artwork and drawn in the accent. */
export function WaveMark({ height = 18 }: { height?: number }) {
  return (
    <svg viewBox="262 800 1404 330" height={height} width={height * 4.25} aria-hidden fill="currentColor"
      style={{ display: 'block', flexShrink: 0, maxWidth: 'none' }}>
      <path d="M270 1027 C430 1030 540 950 650 885 C760 822 860 805 930 808 C1030 808 1110 840 1242 913 C1170 890 1110 880 1040 885 C900 895 780 945 660 990 C520 1040 380 1070 270 1027 Z" />
      <path d="M687 1103 C760 1020 880 955 1010 952 C1150 950 1220 970 1330 1015 C1450 1065 1500 1078 1660 1078 C1560 1125 1450 1122 1370 1118 C1250 1110 1120 1070 1000 1052 C860 1040 760 1065 687 1103 Z" />
    </svg>
  )
}

/** The brand mark: the wave and the name, spaced out. */
export function Logo({ size = 15 }: { size?: number }) {
  const { t } = useTheme()
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, color: t.text }}>
      <span style={{ color: t.accent }}><WaveMark height={size + 5} /></span>
      <span className="oc-logo-word" style={{ fontSize: size, fontWeight: 600, letterSpacing: '0.24em' }}>OCEALGO</span>
    </span>
  )
}

function TopBar({ onAccount, onSignOut, accountOpen }: {
  onAccount: () => void; onSignOut: () => void; accountOpen: boolean
}) {
  const { t } = useTheme()
  return (
    <header className="oc-safe-top" style={{
      background: t.bg, position: 'sticky', top: 0, zIndex: 50,
    }}>
      <div className="oc-page oc-topbar-inner" style={{
        padding: '12px 20px', display: 'flex', alignItems: 'center',
        justifyContent: 'space-between', gap: 16, minHeight: 60,
      }}>
        <span className="oc-topbar-logo" style={{ display: 'inline-flex' }}><Logo /></span>
        <span />
        <nav style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
          <NotificationBell />
          <button className="oc-action" onClick={onAccount} aria-label="Account" aria-pressed={accountOpen}
            style={{
              background: accountOpen ? t.bg3 : 'none', border: 'none', borderRadius: 12,
              padding: 8, color: t.text, cursor: 'pointer', display: 'inline-flex',
            }}>
            <Icon name="user" size={24} />
          </button>
          <button className="oc-action" onClick={onSignOut} aria-label="Sign out" title="Sign out"
            style={{
              background: 'none', border: 'none', borderRadius: 12,
              padding: 8, color: t.text, cursor: 'pointer', display: 'inline-flex',
            }}>
            <Icon name="logout" size={24} />
          </button>
        </nav>
      </div>
    </header>
  )
}

function BottomNav({ items, active, onSelect }: {
  items: NavItem[]; active: string | null; onSelect: (id: string) => void
}) {
  const { t } = useTheme()
  return (
    <nav className="oc-bottomnav oc-no-print" aria-label="Sections">
      <div style={{ display: 'flex', maxWidth: 640, margin: '0 auto' }}>
        {items.map(it => {
          const on = active === it.id
          return (
            <button key={it.id} onClick={() => onSelect(it.id)} aria-current={on ? 'page' : undefined}
              data-testid={`nav-${it.id}`}
              style={{
                flex: 1, minWidth: 0, background: 'none', border: 'none', cursor: 'pointer',
                padding: '9px 2px 8px', display: 'flex', flexDirection: 'column',
                alignItems: 'center', gap: 4, color: on ? t.accent : t.text2, position: 'relative',
              }}>
              <Icon name={it.icon} size={24} stroke={on ? 1.9 : 1.6} />
              <span style={{ fontSize: 11.5, fontWeight: on ? 600 : 500, whiteSpace: 'nowrap',
                             overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }}>
                {it.label}
              </span>
              {!!it.badge && <Badge n={it.badge} />}
            </button>
          )
        })}
      </div>
    </nav>
  )
}

function Badge({ n }: { n: number }) {
  const { t } = useTheme()
  return (
    <span aria-label={`${n} waiting`} style={{
      position: 'absolute', top: 5, left: '50%', marginLeft: 6, minWidth: 17, height: 17,
      padding: '0 5px', borderRadius: 9, background: t.danger, color: '#fff',
      fontSize: 10.5, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    }}>{n > 99 ? '99+' : n}</span>
  )
}

function Sidebar({ nav, active, activeShortcut, onSelect, onShortcut, collapsed, onToggle }: {
  nav: NavSpec; active: string | null; activeShortcut: string | null
  onSelect: (id: string) => void; onShortcut: (id: string) => void
  /** Folded down to a strip of icons; each icon names itself on hover. */
  collapsed: boolean; onToggle: () => void
}) {
  const { t } = useTheme()
  // Links, not buttons: they move between screens. It also keeps them apart from
  // the page's own buttons of the same name (a module row and its shortcut).
  const row = (it: NavItem, on: boolean, go: () => void, small = false) => (
    <button key={it.id} role="link" className="oc-navitem" onClick={go} aria-current={on ? 'page' : undefined}
      aria-label={collapsed ? it.label : undefined} title={collapsed ? it.label : undefined}
      style={{
        display: 'flex', alignItems: 'center', gap: 12, width: '100%', textAlign: 'left',
        justifyContent: collapsed ? 'center' : undefined, position: 'relative',
        border: 'none', borderRadius: 12, cursor: 'pointer',
        padding: collapsed ? (small ? '9px 0' : '11px 0') : small ? '8px 12px' : '11px 12px',
        background: on ? t.bg3 : 'transparent', color: on ? t.text : t.text2,
        fontSize: small ? 14 : 15, fontWeight: on ? 600 : 500,
      }}>
      <span style={{ color: on ? t.accent : t.text3 }}><Icon name={it.icon} size={small ? 18 : 21} /></span>
      {!collapsed && (
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {it.label}
        </span>
      )}
      {!!it.badge && (collapsed
        ? <span aria-hidden style={{ position: 'absolute', top: 7, right: 14, width: 7, height: 7,
                                     borderRadius: 4, background: t.danger }} />
        : <span style={{ fontSize: 12, fontWeight: 600, color: t.danger }}>{it.badge}</span>
      )}
    </button>
  )
  return (
    <aside className="oc-sidebar oc-no-print" aria-label="Sections">
      <div style={{
        padding: collapsed ? '14px 12px 10px' : '14px 12px 10px 22px', minHeight: 60,
        display: 'flex', alignItems: 'center', justifyContent: collapsed ? 'center' : 'space-between', gap: 8,
      }}>
        {!collapsed && <Logo size={14} />}
        <button className="oc-action" onClick={onToggle}
          aria-label={collapsed ? 'Expand menu' : 'Collapse menu'} title={collapsed ? 'Expand menu' : 'Collapse menu'}
          aria-expanded={!collapsed}
          style={{
            background: 'none', border: 'none', borderRadius: 12, padding: 8,
            color: t.text2, cursor: 'pointer', display: 'inline-flex',
          }}>
          <Icon name={collapsed ? 'menu' : 'chevronLeft'} size={22} />
        </button>
      </div>
      <div style={{ padding: '0 12px', display: 'flex', flexDirection: 'column', gap: 2 }}>
        {nav.items.map(it => row(it, active === it.id, () => onSelect(it.id)))}
      </div>
      {(nav.shortcuts ?? []).map(g => (
        <div key={g.label} style={{ padding: '18px 12px 0' }}>
          {collapsed
            ? <div aria-hidden style={{ borderTop: `1px solid ${t.cardBorder}`, margin: '0 8px 8px' }} />
            : <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', textTransform: 'uppercase',
                            color: t.text3, padding: '0 12px 6px' }}>{g.label}</div>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {g.items.map(it => row(it, activeShortcut === it.id, () => onShortcut(it.id), true))}
          </div>
        </div>
      ))}
      <div style={{ height: 28, flexShrink: 0 }} />
    </aside>
  )
}
