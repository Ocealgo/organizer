import { createContext, useContext, useState, useEffect, ReactNode } from 'react'
import type { AppTheme, AppAccent } from '../types'
import { PALETTES, DISPLAY_FONT, type ThemeTokens } from './palettes'
export { ACCENTS, DISPLAY_FONT, paletteFor, type ThemeTokens } from './palettes'

/**
 * How big everything is, as a whole.
 *
 * Text, padding and buttons scale together rather than the type alone. A rep
 * who cannot read a 13px label usually cannot hit a 34px chip either, and
 * growing the words while leaving the targets where they are fixes the half of
 * the problem that gets reported and not the half that gets sworn at.
 *
 * Kept to three steps because this is a preference, not a slider: somebody
 * standing in a shop should be able to set it once and never think about it.
 */
export type TextScale = 'normal' | 'large' | 'larger'

export const TEXT_SCALE_VALUE: Record<TextScale, number> = {
  normal: 1,
  large: 1.15,
  larger: 1.3,
}

export const TEXT_SCALE_LABEL: Record<TextScale, string> = {
  normal: 'Normal',
  large: 'Large',
  larger: 'Larger',
}

interface ThemeContextType {
  theme: AppTheme
  toggle: () => void
  setTheme: (m: AppTheme) => void
  accent: AppAccent
  setAccent: (a: AppAccent) => void
  t: ThemeTokens
  scale: TextScale
  setScale: (s: TextScale) => void
}

const ThemeContext = createContext<ThemeContextType>({
  theme: 'light', toggle: () => {}, setTheme: () => {},
  accent: 'indigo', setAccent: () => {},
  t: PALETTES.light.indigo,
  scale: 'normal', setScale: () => {},
})

const isAccent = (v: unknown): v is AppAccent =>
  v === 'indigo' || v === 'green' || v === 'teal' || v === 'blue'

export function ThemeProvider({ children, userId }: { children: ReactNode; userId?: string }) {
  const storageKey = userId ? `ocealgo_theme_${userId}` : 'ocealgo_theme'
  const accentKey = userId ? `ocealgo_accent_${userId}` : 'ocealgo_accent'
  const scaleKey = userId ? `ocealgo_scale_${userId}` : 'ocealgo_scale'

  // Somebody who already chose dark or light keeps it; a first visit is light.
  const readTheme = (): AppTheme => {
    try {
      const v = localStorage.getItem(storageKey)
      return v === 'dark' || v === 'light' ? v : 'light'
    } catch { return 'light' }
  }
  const readAccent = (): AppAccent => {
    try {
      const v = localStorage.getItem(accentKey)
      return isAccent(v) ? v : 'indigo'
    } catch { return 'indigo' }
  }

  const [theme, setTheme] = useState<AppTheme>(readTheme)
  const [accent, setAccent] = useState<AppAccent>(readAccent)
  const [scale, setScale] = useState<TextScale>(() => {
    try {
      const saved = localStorage.getItem(scaleKey) as TextScale
      return saved in TEXT_SCALE_VALUE ? saved : 'normal'
    } catch { return 'normal' }
  })

  // The provider outlives a sign-in: when the person changes, so do their choices.
  useEffect(() => { setTheme(readTheme()); setAccent(readAccent()) }, [storageKey, accentKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const t = PALETTES[theme][accent]

  useEffect(() => {
    try { localStorage.setItem(scaleKey, scale) } catch {}
    // Read by the one CSS rule that zooms #root, and by --oc-screen, which
    // divides 100vh back down. Without that division a full-height page is
    // 1.3 screens tall at the largest step, because viewport units resolve
    // against the real viewport and do not know they are inside a zoom.
    document.documentElement.style.setProperty(
      '--oc-zoom', String(TEXT_SCALE_VALUE[scale]),
    )
  }, [scale, scaleKey])

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, theme)
      localStorage.setItem(accentKey, accent)
    } catch {}
    document.body.style.background = t.bg
    document.body.style.color = t.text
    document.documentElement.style.colorScheme = theme
    // Exposed as CSS variables so :hover and :focus-visible can be themed —
    // inline styles cannot express pseudo-classes.
    const root = document.documentElement.style
    const vars: Record<string, string> = {
      '--oc-bg': t.bg, '--oc-card': t.card, '--oc-bg3': t.bg3,
      '--oc-text': t.text, '--oc-text2': t.text2, '--oc-text3': t.text3,
      '--oc-hover': t.hover, '--oc-accent': t.accent, '--oc-brand': t.brand,
      '--oc-border': t.border, '--oc-border2': t.border2,
      '--oc-shadow': t.shadow, '--oc-card-border': t.cardBorder,
      '--oc-font-display': DISPLAY_FONT,
    }
    for (const [k, v] of Object.entries(vars)) root.setProperty(k, v)
    // The phone's status bar takes the page colour, not a fixed green.
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t.bg)
  }, [theme, accent, storageKey, accentKey, t])

  const toggle = () => setTheme(prev => prev === 'dark' ? 'light' : 'dark')

  return (
    <ThemeContext.Provider value={{ theme, toggle, setTheme, accent, setAccent, t, scale, setScale }}>
      {children}
    </ThemeContext.Provider>
  )
}

export const useTheme = () => useContext(ThemeContext)
