// Checks every theme palette against WCAG contrast before it ships.
// Run: node scripts/theme-contrast.mjs   (Node 22.6+ loads the .ts directly)
import { PALETTES } from '../src/context/palettes.ts'

const hex = (c) => {
  const m = c.match(/^#([0-9a-f]{6})$/i)
  if (!m) return null
  return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255)
}
// rgba over a solid background, flattened.
const flat = (c, under) => {
  const m = c.match(/^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/)
  if (!m) return hex(c)
  const a = +m[4]
  return [1, 2, 3].map((i, k) => (+m[i] / 255) * a + under[k] * (1 - a))
}
const lum = ([r, g, b]) => {
  const f = v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

let fails = 0
for (const [mode, set] of Object.entries(PALETTES)) {
  for (const [accent, p] of Object.entries(set)) {
    const bg = hex(p.bg)
    const surfaces = { bg, card: hex(p.card), bg3: flat(p.bg3, bg), tint: flat(p.tint, hex(p.card)) }
    const rows = []
    for (const tok of ['text', 'text2', 'text3', 'accent', 'warn', 'good', 'danger']) {
      const worst = Math.min(...Object.values(surfaces).map(s => ratio(hex(p[tok]), s)))
      const ok = worst >= 4.5
      if (!ok) fails++
      rows.push(`${tok} ${worst.toFixed(2)}${ok ? '' : ' FAIL'}`)
    }
    // A met target's well: its words sit on goodSoft over a card.
    const soft = flat(p.goodSoft, hex(p.card))
    for (const tok of ['text', 'text3', 'good']) {
      const r = ratio(hex(p[tok]), soft)
      if (r < 4.5) fails++
      rows.push(`${tok}/goodSoft ${r.toFixed(2)}${r < 4.5 ? ' FAIL' : ''}`)
    }
    const onBrand = ratio(hex(p.onBrand), hex(p.brand))
    if (onBrand < 4.5) fails++
    rows.push(`onBrand ${onBrand.toFixed(2)}${onBrand < 4.5 ? ' FAIL' : ''}`)
    // Non-text: a data bar and an input edge need 3:1 against the card.
    for (const tok of ['mark', 'border2']) {
      const r = ratio(flat(p[tok], hex(p.card)), hex(p.card))
      if (r < 3) fails++
      rows.push(`${tok} ${r.toFixed(2)}${r < 3 ? ' FAIL' : ''}`)
    }
    console.log(`${mode.padEnd(5)} ${accent.padEnd(6)} ${rows.join('  ')}`)
  }
}
if (fails) { console.error(`\n${fails} below the line`); process.exit(1) }
console.log('\nAll palettes clear.')
