import { ReactNode, CSSProperties, useState } from 'react'
import { useTheme, DISPLAY_FONT } from '../context/ThemeContext'
import { Icon } from './icons'

/**
 * Shared UI primitives.
 *
 * House rules these encode so every screen does not have to remember them:
 *   · content sits on cards — white (or raised in dark) on a tinted page,
 *     18px corners, a soft shadow in light mode and a hairline in dark
 *   · headings and big numbers in the display face (Space Grotesk), the rest
 *     in Inter; weights 400, 500 and 600
 *   · sentence case everywhere except the small uppercase eyebrow
 *   · colour carries meaning: accent for the brand and what is active, warn
 *     for needs-action, danger for overdue, good for achieved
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
      fontSize: 11.5, letterSpacing: '0.12em', textTransform: 'uppercase',
      color: needed ? t.warn : t.text3, fontWeight: 600,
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

// ── Card ─────────────────────────────────────────────────────────────────────
/** The surface everything sits on. `pad` false for a list of rows, which pad themselves. */
export function Card({ children, pad = true, style, testId, className }: {
  children: ReactNode; pad?: boolean; style?: CSSProperties; testId?: string; className?: string
}) {
  return (
    <div data-testid={testId} className={`oc-cardbox${className ? ` ${className}` : ''}`}
      style={{ padding: pad ? '18px 20px' : 0, ...style }}>
      {children}
    </div>
  )
}

/** A number set big, in the display face. */
export function BigNumber({ children, size = 28, color, style }: {
  children: ReactNode; size?: number; color?: string; style?: CSSProperties
}) {
  const { t } = useTheme()
  return (
    <span className="oc-num" style={{
      fontSize: size, fontWeight: 600, lineHeight: 1.1, color: color ?? t.text, ...style,
    }}>{children}</span>
  )
}

/** A coloured dot and a word: a status that does not lean on colour alone. */
export function StatusDot({ tone = 'neutral', children }: {
  tone?: 'good' | 'warn' | 'danger' | 'accent' | 'neutral'; children: ReactNode
}) {
  const { t } = useTheme()
  const c = { good: t.good, warn: t.warn, danger: t.danger, accent: t.accent, neutral: t.text3 }[tone]
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 14,
                   fontWeight: 500, color: t.text, whiteSpace: 'nowrap' }}>
      <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', background: c, flexShrink: 0 }} />
      {children}
    </span>
  )
}

// ── Page header ──────────────────────────────────────────────────────────────
/**
 * A home screen's header is an eyebrow over a big display title. A screen you
 * drilled into has a back chevron beside a smaller title instead — the same
 * pair the phone's own apps use, so "where am I and how do I get out" is
 * answered in one glance.
 */
export function PageHeader({ eyebrow, title, subtitle, onBack, right }: {
  eyebrow?: string
  title: string
  subtitle?: ReactNode
  onBack?: () => void
  right?: ReactNode
  /** No longer drawn — cards separate the page now. Kept so call sites compile. */
  divider?: boolean
}) {
  const { t } = useTheme()
  return (
    <div style={{ padding: onBack ? '16px 20px 6px' : '26px 20px 8px' }}>
      {/* Wraps rather than squeezing: a long title next to an action button has
          to stack on a phone. */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: onBack ? 'center' : 'flex-end',
                    justifyContent: 'space-between', gap: 14 }}>
        <div style={{ minWidth: 0, flex: '1 1 240px' }}>
          {eyebrow && !onBack && <div style={{ marginBottom: 8 }}><Eyebrow>{eyebrow}</Eyebrow></div>}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {onBack && (
              <button className="oc-action" onClick={onBack} aria-label="Back"
                style={{ background: 'none', border: 'none', padding: '6px 6px 6px 0',
                         marginLeft: -2, color: t.text, cursor: 'pointer',
                         display: 'inline-flex', alignItems: 'center' }}>
                <Icon name="chevronLeft" size={24} stroke={2} />
                <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Back</span>
              </button>
            )}
            <div style={{ minWidth: 0 }}>
              {eyebrow && onBack && (
                <div style={{ fontSize: 11.5, letterSpacing: '0.1em', textTransform: 'uppercase',
                              color: t.text3, fontWeight: 600, marginBottom: 2 }}>{eyebrow}</div>
              )}
              <h1 className={onBack ? undefined : 'oc-display'} style={{
                fontFamily: onBack ? undefined : DISPLAY_FONT,
                fontSize: onBack ? 21 : 30, fontWeight: 600, color: t.text, margin: 0,
                lineHeight: 1.2, letterSpacing: onBack ? '-0.01em' : '-0.02em',
              }}>
                {title}
              </h1>
            </div>
          </div>
          {subtitle && (
            <div style={{ fontSize: 14, fontWeight: 400, color: t.text2, marginTop: 8, lineHeight: 1.5,
                          maxWidth: 640 }}>
              {subtitle}
            </div>
          )}
        </div>
        {right && <div style={{ flexShrink: 0 }}>{right}</div>}
      </div>
    </div>
  )
}

/**
 * The big headline on a home screen: "5 things need you today", the number in
 * the brand colour. `lead` is the number (or any short emphasis) and `rest`
 * the words after it.
 */
export function Hero({ eyebrow, lead, rest, testId }: {
  eyebrow?: ReactNode; lead?: ReactNode; rest: ReactNode; testId?: string
}) {
  const { t } = useTheme()
  return (
    <div data-testid={testId} style={{ padding: '26px 20px 8px' }}>
      {eyebrow && <div style={{ marginBottom: 10 }}><Eyebrow>{eyebrow}</Eyebrow></div>}
      <h1 className="oc-display" style={{
        fontSize: 34, lineHeight: 1.12, fontWeight: 600, color: t.text, margin: 0, maxWidth: 560,
      }}>
        {lead !== undefined && lead !== null && <span style={{ color: t.accent }}>{lead} </span>}
        {rest}
      </h1>
    </div>
  )
}

// ── Tabs ─────────────────────────────────────────────────────────────────────
/**
 * A segmented control: a recessed track with the chosen option lifted out of
 * it as a card. Scrolls sideways rather than squeezing when the options do
 * not fit.
 */
export function TabBar<T extends string>({ tabs, value, onChange, inset = true }: {
  tabs: { id: T; label: string }[]
  value: T
  onChange: (id: T) => void
  /** Pad 20px either side, as a full-width strip under a header. */
  inset?: boolean
}) {
  return (
    <div style={{ padding: inset ? '8px 20px 4px' : 0 }}>
      <Segmented options={tabs} value={value} onChange={onChange} />
    </div>
  )
}

export function Segmented<T extends string>({ options, value, onChange, testId }: {
  options: readonly { id: T; label: string }[]
  value: T
  onChange: (id: T) => void
  testId?: string
}) {
  const { t, theme } = useTheme()
  return (
    <div className="oc-scroll-x" data-testid={testId} style={{
      display: 'flex', gap: 4, padding: 4, borderRadius: 14, background: t.bg3,
    }}>
      {options.map(o => {
        const on = value === o.id
        return (
          <button key={o.id} className="oc-action" onClick={() => onChange(o.id)} aria-pressed={on}
            style={{
              flex: '1 0 auto', minHeight: 40, padding: '9px 16px', borderRadius: 11, border: 'none',
              background: on ? t.card : 'transparent',
              boxShadow: on && theme === 'light' ? '0 1px 3px rgba(20,18,50,0.10)' : 'none',
              fontSize: 14, fontWeight: on ? 600 : 500, color: on ? t.text : t.text2,
              cursor: 'pointer', whiteSpace: 'nowrap',
            }}>
            {o.label}
          </button>
        )
      })}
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
        border: `1px solid ${open ? t.text3 : t.border2}`,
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
    <div className="oc-cardbox" style={{ padding: '16px 18px 15px' }}>
      <BigNumber size={27}>{value}</BigNumber>
      <div style={{ fontSize: 13.5, fontWeight: 500, color: t.text2, marginTop: 6 }}>
        {label}
        {explain && <ExplainDot label={label} text={explain} open={open} onToggle={() => setOpen(v => !v)} />}
      </div>
      {context && <div style={{ fontSize: 12.5, color: t.text3, marginTop: 2 }}>{context}</div>}
      {explain && open && (
        <div style={{
          fontSize: 12.5, color: t.text2, marginTop: 10, lineHeight: 1.55,
          borderTop: `0.5px solid ${t.border}`, paddingTop: 10,
        }}>
          {explain}
        </div>
      )}
    </div>
  )
}

// ── Rows ─────────────────────────────────────────────────────────────────────
/** A card of rows. Two columns on a wide screen when asked, one on a phone. */
export function RowGroup({ children, columns = 1 }: { children: ReactNode; columns?: 1 | 2 }) {
  return (
    <div className={columns === 2 ? 'oc-cardbox oc-modules' : 'oc-cardbox'}>
      {children}
    </div>
  )
}

export function ListRow({ title, desc, value, warn, onClick, disabled, icon }: {
  title: string
  desc?: string
  value?: ReactNode
  warn?: boolean
  onClick?: () => void
  disabled?: boolean
  /** A small icon in a tinted circle, before the title. */
  icon?: import('./icons').IconName
}) {
  const { t } = useTheme()
  const opens = !!onClick && !disabled
  return (
    <button className={disabled ? 'oc-row-off' : 'oc-row'} onClick={disabled ? undefined : onClick}
      disabled={disabled}
      style={{
        display: 'flex', alignItems: 'center', gap: 14, width: '100%', textAlign: 'left',
        background: 'none', border: 'none',
        padding: '16px 18px', cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.5 : 1, minHeight: 64,
      }}>
      {icon && (
        <span aria-hidden style={{ width: 40, height: 40, borderRadius: 12, background: t.bg3,
                                   color: t.accent, display: 'inline-flex', alignItems: 'center',
                                   justifyContent: 'center', flexShrink: 0 }}>
          <Icon name={icon} size={20} />
        </span>
      )}
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 15.5, fontWeight: 600, color: t.text }}>
          {title}
        </span>
        {desc && (
          <span style={{ display: 'block', fontSize: 13.5, fontWeight: 400, color: t.text2, marginTop: 3, lineHeight: 1.45 }}>
            {desc}
          </span>
        )}
      </span>
      {value !== undefined && (
        <span style={{ fontSize: 14, fontWeight: 500, color: warn ? t.warn : t.text, whiteSpace: 'nowrap' }}>
          {value}
        </span>
      )}
      {opens && <span style={{ color: t.text3 }}><Icon name="chevronRight" size={18} /></span>}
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
      <div className="oc-display" style={{ fontSize: 19, fontWeight: 600, color: t.text, marginBottom: 6 }}>{title}</div>
      <div style={{ fontSize: 14, fontWeight: 400, color: t.text2, lineHeight: 1.6 }}>{body}</div>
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

/** The outlined button: a card-coloured face with a firm edge. */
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
        background: t.card, border: `1px solid ${t.border2}`, borderRadius: 14,
        padding: '10px 18px', minHeight: 44, fontSize: 14, fontWeight: 600, color: t.text,
        cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1,
        ...capFullWidth(style),
      }}>
      {children}
    </button>
  )
}

/**
 * One section of a task (Checklist, Comments, History, Linked tasks…): a thin
 * soft bar down its left side, so each area is plain without a box around it
 * (boxes, shadows, tints and lines were tried and read as heavy).
 */
export const panelStyle = (t: { bg3: string }): CSSProperties => ({
  borderLeft: `3px solid ${t.bg3}`, padding: '4px 0 4px 16px',
})

/**
 * A small borderless button for a row's own action (✕ to remove a step or a
 * file): it sits inside the row, clear of the lines between rows.
 */
export function IconButton({ onClick, children, disabled, ariaLabel }: {
  onClick?: () => void; children: ReactNode; disabled?: boolean; ariaLabel: string
}) {
  const { t } = useTheme()
  return (
    <button type="button" className="oc-action oc-iconbtn" onClick={onClick} disabled={disabled} aria-label={ariaLabel} title={ariaLabel}
      style={{ width: 32, height: 32, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        background: 'none', border: 'none', borderRadius: 8, padding: 0, fontSize: 14, color: t.text3,
        cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1 }}>
      {children}
    </button>
  )
}

/** The one filled button on a screen, in the brand colour. */
export function PrimaryButton({ onClick, children, disabled, style }: {
  onClick?: () => void; children: ReactNode; disabled?: boolean; style?: CSSProperties
}) {
  const { t } = useTheme()
  return (
    <button onClick={onClick} disabled={disabled}
      style={{
        background: t.brand, border: 'none', borderRadius: 14,
        padding: '12px 22px', minHeight: 46, fontSize: 15, fontWeight: 600, color: t.onBrand,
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
    background: t.card,
    border: opts?.missing ? `1.5px solid ${t.warn}` : `1px solid ${t.border2}`,
    borderRadius: 14, padding: '12px 15px',
    /**
     * 16px is not a taste decision. Safari on iOS force-zooms the whole page
     * whenever a focused input is smaller than 16px, and there is no way to
     * refuse — the page jumps, the layout reflows, and the field ends up
     * somewhere other than where the thumb was.
     */
    fontSize: 16, fontWeight: 400, color: t.text, outline: 'none',
    /** WCAG 2.5.5 and Apple's HIG agree on 44; the new look gives a little more. */
    minHeight: 48,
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
        fontSize: 13.5, fontWeight: needed ? 600 : 500,
        color: needed ? t.warn : t.text2, marginBottom: hint ? 3 : 8,
      }}>
        {label}
        {needed && <RequiredTag />}
      </div>
      {hint && <div style={{ fontSize: 12.5, color: t.text3, marginBottom: 8 }}>{hint}</div>}
      {children}
      {note && <div style={{ fontSize: 12.5, color: t.text3, marginTop: 6 }}>{note}</div>}
      {error && <div style={{ fontSize: 12.5, color: t.danger, marginTop: 6 }}>{error}</div>}
    </div>
  )
}

/**
 * A form in a card of its own, titled, so it is plain which piece of the screen
 * the inputs belong to.
 */
export function FormBox({ title, sub, children, testId }: {
  title: string; sub?: string; children: ReactNode; testId?: string
}) {
  const { t } = useTheme()
  return (
    <div data-testid={testId} className="oc-cardbox" style={{ padding: '18px 20px' }}>
      <div style={{ fontSize: 15.5, fontWeight: 600, color: t.text }}>{title}</div>
      {sub && <div style={{ fontSize: 13.5, color: t.text2, marginTop: 4, lineHeight: 1.5 }}>{sub}</div>}
      <div style={{ marginTop: 16 }}>{children}</div>
    </div>
  )
}

// ── Chip selector ────────────────────────────────────────────────────────────
/** A short list of mutually exclusive choices, as pills. The chosen one is
 *  filled in the text colour — dark on light, light on dark. */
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
              background: on ? t.text : t.card,
              border: `1px solid ${on ? t.text : t.border}`,
              borderRadius: 999, padding: '9px 17px', fontSize: 14,
              fontWeight: on ? 600 : 500, color: on ? t.bg : t.text, cursor: 'pointer',
              boxShadow: on ? 'none' : 'var(--oc-shadow)',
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
      background: t.tint, borderRadius: 14, padding: '12px 15px',
      fontSize: 13.5, fontWeight: 400, lineHeight: 1.5,
      color: tone === 'warn' ? t.warn : t.text2,
      border: tone === 'warn' ? `1px solid ${t.border}` : 'none',
    }}>
      {children}
    </div>
  )
}
