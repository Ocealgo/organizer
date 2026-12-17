import type { AppTheme, AppAccent } from '../types'

/**
 * The colours, measured rather than chosen by eye.
 *
 * A theme is a mode (light or dark) and a colour (indigo, green, teal, blue):
 * eight palettes, picked on the Account screen. Every palette carries the same
 * tokens, so a screen never asks which one it is on.
 *
 *   bg       the page                card     a white (or raised) card on it
 *   bg2      popovers, menus          bg3      a recessed well, segmented track
 *   text     body                     text2    secondary   text3  tertiary
 *   brand    primary button fill      onBrand  text on it
 *   accent   brand colour as text — active tab, the hero number, links
 *   mark     a data bar               markSoft the bars that are not "now"
 *   warn     needs action             good     achieved     danger overdue
 *   goodSoft a well behind something achieved, under text and text3
 *
 * Every text colour clears 4.5:1 on the worst surface it sits on (card, bg and
 * bg3), accent included; brand clears 4.5:1 under white text. Checked by
 * scripts/theme-contrast.mjs — run it before changing any value here.
 */
export interface ThemeTokens {
  bg: string; bg2: string; bg3: string
  text: string; text2: string; text3: string
  border: string; border2: string
  card: string; cardHover: string
  /** A card's own edge. Light cards float on a shadow; dark ones need a line. */
  cardBorder: string
  shadow: string
  brand: string; onBrand: string
  /** Kept for old call sites: the same as brand / accent. */
  primary: string; primaryText: string
  accent: string; warn: string; good: string; mark: string; markSoft: string
  /** A soft wash of good, behind a met target. Text, text3 and good read on it. */
  goodSoft: string
  off: string; danger: string
  tint: string; hover: string
}

export const ACCENTS: { id: AppAccent; label: string; swatch: string }[] = [
  { id: 'indigo', label: 'Indigo', swatch: '#5547d6' },
  { id: 'green', label: 'Green', swatch: '#1a5c42' },
  { id: 'teal', label: 'Teal', swatch: '#0f6e73' },
  { id: 'blue', label: 'Blue', swatch: '#0b4f8a' },
]

// Shared by every light palette: meaning colours do not change with the brand.
const LIGHT_MEANING = {
  // #b45309 came to 4.44 on tint — a hair under, and warn is the one colour
  // that carries meaning on its own.
  warn: '#a1490a',
  // #16a34a is the obvious green and comes to 3.15 at the 12px it is read at.
  good: '#166534',
  goodSoft: '#e8f3ec',
  off: '#b91c1c', danger: '#b91c1c',
  card: '#ffffff', bg2: '#ffffff',
  cardBorder: 'transparent',
  onBrand: '#ffffff',
}

const DARK_MEANING = {
  warn: '#e0a458',
  good: '#4ade80',
  goodSoft: 'rgba(74,222,128,0.1)',
  off: '#f87171', danger: '#f87171',
  border: 'rgba(255,255,255,0.08)', border2: 'rgba(255,255,255,0.34)',
  cardBorder: 'rgba(255,255,255,0.07)',
  shadow: 'none',
  onBrand: '#ffffff',
  tint: 'rgba(255,255,255,0.05)', hover: 'rgba(255,255,255,0.04)',
}

/** A soft lift under a white card, tinted with the page's own hue. */
const lift = (rgb: string) =>
  `0 1px 2px rgba(${rgb},0.05), 0 6px 20px rgba(${rgb},0.07)`

export const PALETTES: Record<AppTheme, Record<AppAccent, ThemeTokens>> = {
  light: {
    indigo: {
      ...LIGHT_MEANING,
      bg: '#f4f3fa', bg3: '#e9e7f4',
      text: '#1c1b2e', text2: '#4f4d66', text3: '#5c5a74',
      border: 'rgba(28,27,46,0.09)', border2: '#8f8ca6',
      cardHover: '#faf9fe', shadow: lift('40,34,110'),
      brand: '#5547d6', primary: '#5547d6',
      accent: '#4b3ecb', primaryText: '#4b3ecb',
      mark: '#5547d6', markSoft: '#c5c0f1',
      tint: '#efeef8', hover: 'rgba(85,71,214,0.05)',
    },
    green: {
      ...LIGHT_MEANING,
      bg: '#eef4f0', bg3: '#e0eae4',
      text: '#10231a', text2: '#3e5248', text3: '#4b5f55',
      border: 'rgba(16,35,26,0.09)', border2: '#87988e',
      cardHover: '#f8fbf9', shadow: lift('16,60,40'),
      brand: '#1a5c42', primary: '#1a5c42',
      accent: '#17573e', primaryText: '#17573e',
      mark: '#1f7a55', markSoft: '#b7d6c6',
      tint: '#e7efea', hover: 'rgba(26,92,66,0.05)',
    },
    teal: {
      ...LIGHT_MEANING,
      bg: '#eef5f6', bg3: '#dfecee',
      text: '#0e2226', text2: '#3b5257', text3: '#4a6166',
      border: 'rgba(14,34,38,0.09)', border2: '#8498a0',
      cardHover: '#f8fbfc', shadow: lift('12,70,76'),
      brand: '#0f6e73', primary: '#0f6e73',
      accent: '#0c6166', primaryText: '#0c6166',
      mark: '#12808a', markSoft: '#b3dadd',
      tint: '#e6f0f1', hover: 'rgba(15,110,115,0.05)',
    },
    blue: {
      ...LIGHT_MEANING,
      bg: '#f1f3f6', bg3: '#e3e8ef',
      text: '#101a2b', text2: '#435064', text3: '#505d71',
      border: 'rgba(16,26,43,0.09)', border2: '#8a95a6',
      cardHover: '#f9fafc', shadow: lift('16,30,60'),
      brand: '#0b4f8a', primary: '#0b4f8a',
      accent: '#0b4f8a', primaryText: '#0b4f8a',
      mark: '#2a6fc4', markSoft: '#c1d4ee',
      tint: '#e9edf3', hover: 'rgba(11,79,138,0.05)',
    },
  },
  dark: {
    indigo: {
      ...DARK_MEANING,
      bg: '#0f0e17', bg2: '#1b1a2b', bg3: '#232137',
      card: '#181726', cardHover: '#1e1d2f',
      text: '#f1f0f8', text2: '#b4b1cb', text3: '#9895b3',
      brand: '#5b4ee0', primary: '#5b4ee0',
      accent: '#aaa1f8', primaryText: '#aaa1f8',
      mark: '#8b80f0', markSoft: '#3a3470',
    },
    green: {
      ...DARK_MEANING,
      bg: '#0b1410', bg2: '#16231d', bg3: '#1c2a23',
      card: '#121d18', cardHover: '#17241e',
      text: '#eef5f1', text2: '#a6b8ae', text3: '#8ca297',
      brand: '#1f6b4c', primary: '#1f6b4c',
      accent: '#6ee7b7', primaryText: '#6ee7b7',
      mark: '#34b37e', markSoft: '#21453a',
    },
    teal: {
      ...DARK_MEANING,
      bg: '#08171b', bg2: '#13282e', bg3: '#183139',
      card: '#0f2228', cardHover: '#14292f',
      text: '#eef6f7', text2: '#a3b9bd', text3: '#89a3a8',
      brand: '#12777c', primary: '#12777c',
      accent: '#5eead4', primaryText: '#5eead4',
      mark: '#2bb3a8', markSoft: '#1c4449',
    },
    blue: {
      ...DARK_MEANING,
      bg: '#0b1019', bg2: '#172131', bg3: '#1c2738',
      card: '#131b28', cardHover: '#182233',
      text: '#eef2f8', text2: '#a8b4c6', text3: '#8d9aaf',
      brand: '#1d5fa3', primary: '#1d5fa3',
      accent: '#93c5fd', primaryText: '#93c5fd',
      mark: '#4b8fe0', markSoft: '#22395a',
    },
  },
}

/** Exported for the contrast check and for anything that needs a palette by name. */
export function paletteFor(theme: AppTheme, accent: AppAccent): ThemeTokens {
  return PALETTES[theme][accent]
}

/** Display face: headings and big numbers. Body text is Inter, set on <body>. */
export const DISPLAY_FONT = "'Space Grotesk Variable', 'Inter Variable', system-ui, sans-serif"

