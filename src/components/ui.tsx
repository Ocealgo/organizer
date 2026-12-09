import { ReactNode, CSSProperties, useState } from 'react'
import { useTheme } from '../context/ThemeContext'

/**
 * Shared minimal UI primitives.
 *
 * House rules these encode so every screen does not have to remember them:
 *   · two font weights only — 400 and 500
 *   · hairlines at 0.5px, small radii, no shadows, no gradients
 *   · sentence case everywhere except the small uppercase eyebrow
 *   · colour only carries meaning: accent for links, warn for needs-action
 *   · whitespace separates, not boxes
 */

// ── Eyebrow ──────────────────────────────────────────────────────────────────
/**
 * `required` marks a field the form will not go without; `missing` says it is
 * still empty. Together they turn the label amber and say "Required" — warn is
 * the needs-action colour, and an unanswered required field is exactly that.
 * Once filled it drops back to the quiet grey, so in the sun a rep can see at a
 * glance what is left rather than reading every label to find out.
 */
export function Eyebrow({ children, required, missing }: {
  children: ReactNode; required?: boolean; missing?: boolean
}) {
  const { t } = useTheme()
  const needed = required && missing
  return (
    <div style={{
      fontSize: 11, letterSpacing: '0.09em', textTransform: 'uppercase',
      color: needed ? t.warn : t.text3, fontWeight: needed ? 500 : 400,
    }}>
      {children}
      {needed && <RequiredTag />}
    </div>
  )
}

/** The word, not only the colour — colour alone fails anyone who cannot tell amber apart. */
function RequiredTag() {
  return <span data-required-mark style={{ marginLeft: 6, textTransform: 'none', letterSpacing: 0 }}>· Required</span>
}

// ── Page header ──────────────────────────────────────────────────────────────
export function PageHeader({ eyebrow, title, subtitle, onBack, right, divider = true }: {
  eyebrow?: string
  title: string
  subtitle?: ReactNode
  onBack?: () => void
  right?: ReactNode
  /** Set false when a TabBar follows — the tab strip draws the rule instead,
   *  otherwise the tabs sit squeezed between two hairlines. */
  divider?: boolean
}) {
  const { t } = useTheme()
  return (
    <div style={{ padding: '22px 20px 20px', borderBottom: divider ? `0.5px solid ${t.border}` : 'none' }}>
      {onBack && (
        <button className="oc-action" onClick={onBack}
          style={{ background: 'none', border: 'none', padding: 0, marginBottom: 16,
                   fontSize: 13, fontWeight: 400, color: t.text2, cursor: 'pointer' }}>
          ← Back
        </button>
      )}
      {/* Wraps rather than squeezing: a long title next to an action button has
          to stack on a phone. */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start',
                    justifyContent: 'space-between', gap: 16 }}>
        <div style={{ minWidth: 0, flex: '1 1 240px' }}>
          {eyebrow && <div style={{ marginBottom: 6 }}><Eyebrow>{eyebrow}</Eyebrow></div>}
          <h1 style={{ fontSize: 21, fontWeight: 500, color: t.text, margin: 0, lineHeight: 1.3 }}>
            {title}
          </h1>
          {subtitle && (
            <div style={{ fontSize: 13, fontWeight: 400, color: t.text3, marginTop: 5, lineHeight: 1.5 }}>
              {subtitle}
            </div>
          )}
        </div>
        {right && <div style={{ flexShrink: 0 }}>{right}</div>}
      </div>
    </div>
  )
}

// ── Tabs ─────────────────────────────────────────────────────────────────────
export function TabBar<T extends string>({ tabs, value, onChange }: {
  tabs: { id: T; label: string }[]
  value: T
  onChange: (id: T) => void
}) {
  const { t } = useTheme()
  return (
    <div style={{ padding: '0 20px', borderBottom: `0.5px solid ${t.border}` }}>
      <div className="oc-scroll-x" style={{ display: 'flex', gap: 24 }}>
        {tabs.map(tab => (
          <button key={tab.id} className="oc-action" onClick={() => onChange(tab.id)}
            style={{
              // Symmetric vertical padding so the strip has room to breathe.
              background: 'none', border: 'none', padding: '15px 0 13px',
              fontSize: 14, fontWeight: value === tab.id ? 500 : 400,
              color: value === tab.id ? t.text : t.text2,
              borderBottom: `2px solid ${value === tab.id ? t.text : 'transparent'}`,
              marginBottom: '-0.5px', cursor: 'pointer', whiteSpace: 'nowrap',
            }}>
            {tab.label}
          </button>
        ))}
      </div>
    </div>
  )
}

// ── Stats ────────────────────────────────────────────────────────────────────
export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="oc-stats">{children}</div>
}

/**
 * The "what does this actually count?" dot.
 *
 * A span rather than a button because some of the things it sits inside are
 * already buttons, and a button inside a button is not valid HTML. It carries
 * `title` for a mouse and toggles a line of text for a phone, which has no
 * hover at all — the phone is where most of this app is read.
 */
export function ExplainDot({ label, text, open, onToggle }: {
  label: string; text: string; open: boolean; onToggle: () => void
}) {
  const { t } = useTheme()
  return (
    <span
      role="button"
      aria-label={`What ${label} means`}
      title={text}
      onClick={e => { e.stopPropagation(); onToggle() }}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 16, height: 16, marginLeft: 6, borderRadius: '50%',
        border: `0.5px solid ${open ? t.text3 : t.border2}`,
        color: t.text3, fontSize: 10, lineHeight: 1,
        verticalAlign: 'middle', cursor: 'help', flexShrink: 0,
      }}
    >?</span>
  )
}

export function StatCard({ value, label, context, explain }: {
  value: ReactNode; label: string; context?: string
  /**
   * What the number counts, in a sentence — specifically whose money and over
   * what period. Three cards in a row can each be scoped differently and look
   * identical, which is exactly how somebody reads the middle one wrong.
   */
  explain?: string
}) {
  const { t } = useTheme()
  const [open, setOpen] = useState(false)
  return (
    <div style={{ background: t.tint, borderRadius: 6, padding: '16px 16px 14px' }}>
      <div style={{ fontSize: 26, fontWeight: 500, color: t.text, lineHeight: 1.1 }}>{value}</div>
      <div style={{ fontSize: 13, fontWeight: 400, color: t.text, marginTop: 6 }}>
        {label}
        {explain && <ExplainDot label={label} text={explain} open={open} onToggle={() => setOpen(v => !v)} />}
      </div>
      {context && <div style={{ fontSize: 12, color: t.text3, marginTop: 2 }}>{context}</div>}
      {explain && open && (
        <div style={{
          fontSize: 12, color: t.text2, marginTop: 10, lineHeight: 1.55,
          borderTop: `0.5px solid ${t.border}`, paddingTop: 10,
        }}>
          {explain}
        </div>
      )}
    </div>
  )
}

// ── Rows ─────────────────────────────────────────────────────────────────────
export function RowGroup({ children, columns = 1 }: { children: ReactNode; columns?: 1 | 2 }) {
  const { t } = useTheme()
  return (
    <div className={columns === 2 ? 'oc-modules' : undefined}
      style={{ borderBottom: `0.5px solid ${t.border}` }}>
      {children}
    </div>
  )
}

export function ListRow({ title, desc, value, warn, onClick, disabled }: {
  title: string
  desc?: string
  value?: ReactNode
  warn?: boolean
  onClick?: () => void
  disabled?: boolean
}) {
  const { t } = useTheme()
  return (
    <button className={disabled ? undefined : 'oc-row'} onClick={disabled ? undefined : onClick}
      disabled={disabled}
      style={{
        display: 'flex', alignItems: 'baseline', gap: 16, width: '100%', textAlign: 'left',
        background: 'none', border: 'none', borderTop: `0.5px solid ${t.border}`,
        padding: '16px 14px', cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1,
      }}>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 15, fontWeight: 500, color: t.text }}>
          {title}
        </span>
        {desc && (
          <span style={{ display: 'block', fontSize: 13, fontWeight: 400, color: t.text3, marginTop: 3 }}>
            {desc}
          </span>
        )}
      </span>
      {value !== undefined && (
        <span style={{ fontSize: 14, fontWeight: 400, color: warn ? t.warn : t.text2, whiteSpace: 'nowrap' }}>
          {value}
        </span>
      )}
    </button>
  )
}

// ── Section ──────────────────────────────────────────────────────────────────
export function Section({ label, children, right }: {
  label?: string; children: ReactNode; right?: ReactNode
}) {
  return (
    <div>
      {(label || right) && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      gap: 12, marginBottom: 12 }}>
          {label ? <Eyebrow>{label}</Eyebrow> : <span />}
          {right}
        </div>
      )}
      {children}
    </div>
  )
}

// ── Show / hide ──────────────────────────────────────────────────────────────
/** The button that opens and closes a block; says which it will do, and what. */
export function ShowHide({ open, onToggle, what, testId }: {
  open: boolean; onToggle: () => void; what?: string; testId?: string
}) {
  const { t } = useTheme()
  return (
    <button className="oc-action" onClick={onToggle} aria-expanded={open} data-testid={testId}
      style={{ background: 'none', border: 'none', padding: 0, fontSize: 13, color: t.accent,
               cursor: 'pointer', whiteSpace: 'nowrap' }}>
      {open ? `Hide${what ? ` ${what}` : ''}` : `Show${what ? ` ${what}` : ''}`}
    </button>
  )
}

// ── Empty state ──────────────────────────────────────────────────────────────
export function EmptyState({ title, body, actionLabel, onAction }: {
  title: string; body: string; actionLabel?: string; onAction?: () => void
}) {
  const { t } = useTheme()
  // No top padding — the surrounding container owns the space above.
  return (
    <div style={{ padding: '0 0 40px', maxWidth: 420 }}>
      <div style={{ fontSize: 17, fontWeight: 500, color: t.text, marginBottom: 6 }}>{title}</div>
      <div style={{ fontSize: 14, fontWeight: 400, color: t.text3, lineHeight: 1.6 }}>{body}</div>
      {actionLabel && onAction && (
        <div style={{ marginTop: 18 }}>
          <GhostButton onClick={onAction}>{actionLabel}</GhostButton>
        </div>
      )}
    </div>
  )
}

// ── Buttons ──────────────────────────────────────────────────────────────────
/** `width: '100%'` on a button means "fill the phone". Left alone it also fills
 *  a desktop column, giving a 1000px-wide Save. The cap keeps the intent —
 *  full width where the screen is narrow, a thumb-sized button where it is
 *  not — without every call site having to say so. */
const FULL_WIDTH_CAP = 420
function capFullWidth(style?: CSSProperties): CSSProperties | undefined {
  if (!style || style.width !== '100%' || style.maxWidth !== undefined) return style
  return { ...style, maxWidth: FULL_WIDTH_CAP }
}

export function GhostButton({ onClick, children, disabled, style, ariaLabel }: {
  onClick?: () => void; children: ReactNode; disabled?: boolean; style?: CSSProperties
  /**
   * An accessible name, when the visible text is not enough on its own.
   *
   * A column of buttons all reading "Set" is unambiguous to somebody who can
   * see which row each one is in and ambiguous to everybody else.
   */
  ariaLabel?: string
}) {
  const { t } = useTheme()
  return (
    <button className="oc-action" onClick={onClick} disabled={disabled} aria-label={ariaLabel}
      style={{
        background: 'none', border: `0.5px solid ${t.border2}`, borderRadius: 6,
        padding: '9px 14px', fontSize: 13, fontWeight: 400, color: t.text,
        cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1,
        ...capFullWidth(style),
      }}>
      {children}
    </button>
  )
}

export function PrimaryButton({ onClick, children, disabled, style }: {
  onClick?: () => void; children: ReactNode; disabled?: boolean; style?: CSSProperties
}) {
  const { t } = useTheme()
  return (
    <button onClick={onClick} disabled={disabled}
      style={{
        background: t.text, border: 'none', borderRadius: 6,
        padding: '11px 16px', fontSize: 13, fontWeight: 500, color: t.bg,
        cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.45 : 1,
        ...capFullWidth(style),
      }}>
      {children}
    </button>
  )
}

// ── Text input ───────────────────────────────────────────────────────────────
/** `missing` outlines a required control that is still empty, in the same amber as its label. */
export function inputStyle(t: ReturnType<typeof useTheme>['t'], opts?: { missing?: boolean }): CSSProperties {
  return {
    width: '100%', boxSizing: 'border-box',
    background: 'transparent',
    border: opts?.missing ? `1px solid ${t.warn}` : `0.5px solid ${t.border2}`,
    borderRadius: 6, padding: '12px 13px',
    /**
     * 16px is not a taste decision. Safari on iOS force-zooms the whole page
     * whenever a focused input is smaller than 16px, and there is no way to
     * refuse — the page jumps, the layout reflows, and the field ends up
     * somewhere other than where the thumb was. This was 14px, which is why
     * typing on an iPhone felt like fighting the screen.
     */
    fontSize: 16, fontWeight: 400, color: t.text, outline: 'none',
    /** WCAG 2.5.5 and Apple's HIG agree on 44. This landed at about 42. */
    minHeight: 44,
  }
}

// ── Form field ───────────────────────────────────────────────────────────────
/** Label above, optional hint below the label, error below the control.
 *  Colour goes only to the error and to a required field still left empty —
 *  `required` and `missing` work as they do on Eyebrow. */
export function Field({ label, hint, note, error, required, missing, children }: {
  label: string; hint?: string; error?: string
  /**
   * Help shown under the input rather than between label and input. Use it
   * for a field that sits beside others in a row: a hint above would push
   * this input lower than its neighbours'.
   */
  note?: string
  required?: boolean; missing?: boolean
  children: ReactNode
}) {
  const { t } = useTheme()
  const needed = required && missing
  return (
    <div>
      <div style={{
        fontSize: 13, fontWeight: needed ? 500 : 400,
        color: needed ? t.warn : t.text, marginBottom: hint ? 3 : 7,
      }}>
        {label}
        {needed && <RequiredTag />}
      </div>
      {hint && <div style={{ fontSize: 12, color: t.text3, marginBottom: 7 }}>{hint}</div>}
      {children}
      {note && <div style={{ fontSize: 12, color: t.text3, marginTop: 6 }}>{note}</div>}
      {error && <div style={{ fontSize: 12, color: t.warn, marginTop: 6 }}>{error}</div>}
    </div>
  )
}

/**
 * A form in a box of its own, titled, so it is plain which piece of the screen
 * the inputs belong to. The same card the field app's Today's expenses uses.
 */
export function FormBox({ title, sub, children, testId }: {
  title: string; sub?: string; children: ReactNode; testId?: string
}) {
  const { t } = useTheme()
  return (
    <div data-testid={testId} style={{ border: `0.5px solid ${t.border2}`, borderRadius: 6, padding: '14px 16px' }}>
      <div style={{ fontSize: 14, fontWeight: 500, color: t.text }}>{title}</div>
      {sub && <div style={{ fontSize: 13, color: t.text3, marginTop: 4, lineHeight: 1.5 }}>{sub}</div>}
      <div style={{ marginTop: 14 }}>{children}</div>
    </div>
  )
}

// ── Chip selector ────────────────────────────────────────────────────────────
/** A short list of mutually exclusive choices. Selection is shown by weight and
 *  border, never by a filled colour block. */
export function ChipGroup<T extends string>({ options, value, onChange }: {
  options: readonly { id: T; label: string }[] | readonly T[]
  value: T
  onChange: (id: T) => void
}) {
  const { t } = useTheme()
  const items = options.map(o =>
    typeof o === 'string' ? { id: o as T, label: o } : o as { id: T; label: string })
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {items.map(o => {
        const on = value === o.id
        return (
          <button key={o.id} className="oc-action" onClick={() => onChange(o.id)} aria-pressed={on}
            style={{
              background: on ? t.tint : 'none',
              border: `0.5px solid ${on ? t.text2 : t.border2}`,
              borderRadius: 6, padding: '8px 13px', fontSize: 13,
              fontWeight: on ? 500 : 400, color: on ? t.text : t.text2, cursor: 'pointer',
            }}>
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

// ── Inline note ──────────────────────────────────────────────────────────────
/** A quiet strip of context above a form or list. `tone="warn"` for anything
 *  that needs the reader to act or take care. */
export function Note({ children, tone = 'plain' }: { children: ReactNode; tone?: 'plain' | 'warn' }) {
  const { t } = useTheme()
  return (
    <div style={{
      background: t.tint, borderRadius: 6, padding: '11px 13px',
      fontSize: 13, fontWeight: 400, lineHeight: 1.5,
      color: tone === 'warn' ? t.warn : t.text2,
    }}>
      {children}
    </div>
  )
}
