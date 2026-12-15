import { Fragment, type ReactNode } from 'react'
import { useTheme } from '../context/ThemeContext'

/**
 * Plain text written with the usual shorthand, shown formatted: **bold**,
 * *italic*, `code`, lines starting "- " or "1. " as lists, "# " as a heading,
 * "> " as a quote, a blank line between paragraphs, and web addresses as links.
 *
 * Built from React elements, never as HTML, so nothing typed can run in the
 * page. Text that uses none of it reads exactly as typed.
 *
 * `decorate` gets each run of plain text (for picking out @names).
 */
export default function RichText({ text, decorate = s => s }: {
  text: string
  decorate?: (s: string) => ReactNode
}) {
  const { t } = useTheme()
  const inline = (s: string, key: string) => <Fragment key={key}>{inlineNodes(s, decorate, t.accent, t.bg3)}</Fragment>
  const blocks = parseBlocks(text)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {blocks.map((b, i) => {
        const k = String(i)
        switch (b.kind) {
          case 'heading':
            return <div key={k} style={{ fontWeight: 600, color: t.text, fontSize: b.level === 1 ? 16 : 15 }}>{inline(b.text, k)}</div>
          case 'quote':
            return (
              <div key={k} style={{ borderLeft: `3px solid ${t.cardBorder}`, paddingLeft: 10, color: t.text3 }}>
                {b.lines.map((l, j) => <div key={j}>{inline(l, `${k}.${j}`)}</div>)}
              </div>
            )
          case 'ul':
          case 'ol': {
            const List = b.kind
            return (
              <List key={k} style={{ margin: 0, paddingLeft: 22, display: 'flex', flexDirection: 'column', gap: 2 }}>
                {b.items.map((it, j) => <li key={j}>{inline(it, `${k}.${j}`)}</li>)}
              </List>
            )
          }
          default:
            return (
              <div key={k}>
                {b.lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l, `${k}.${j}`)}</Fragment>)}
              </div>
            )
        }
      })}
    </div>
  )
}

type Block =
  | { kind: 'p'; lines: string[] }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'ul' | 'ol'; items: string[] }

const BULLET = /^\s*[-*•]\s+(.*)$/
const NUMBER = /^\s*\d{1,3}[.)]\s+(.*)$/
const HEADING = /^\s*(#{1,3})\s+(.*)$/
const QUOTE = /^\s*>\s?(.*)$/

function parseBlocks(text: string): Block[] {
  const out: Block[] = []
  const last = () => out[out.length - 1]
  let gap = true // a blank line ends the paragraph or list before it
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!raw.trim()) { gap = true; continue }
    let m: RegExpExecArray | null
    if ((m = HEADING.exec(raw))) {
      out.push({ kind: 'heading', level: m[1].length, text: m[2] })
    } else if ((m = BULLET.exec(raw)) || (m = NUMBER.exec(raw))) {
      const kind = BULLET.test(raw) ? 'ul' : 'ol'
      const b = last()
      if (b && b.kind === kind && !gap) b.items.push(m[1])
      else out.push({ kind, items: [m[1]] })
    } else if ((m = QUOTE.exec(raw))) {
      const b = last()
      if (b && b.kind === 'quote' && !gap) b.lines.push(m[1])
      else out.push({ kind: 'quote', lines: [m[1]] })
    } else {
      const b = last()
      if (b && b.kind === 'p' && !gap) b.lines.push(raw)
      else out.push({ kind: 'p', lines: [raw] })
    }
    gap = false
  }
  return out
}

// `code`, **bold**, *italic*, and a web address, in that order of precedence.
const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+?\*\*)|(\*[^*\s](?:[^*\n]*?[^*\s])?\*)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g

function inlineNodes(s: string, decorate: (s: string) => ReactNode, link: string, codeBg: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let at = 0
  let m: RegExpExecArray | null
  const re = new RegExp(INLINE.source, 'g')
  while ((m = re.exec(s))) {
    if (m.index > at) nodes.push(<Fragment key={`t${at}`}>{decorate(s.slice(at, m.index))}</Fragment>)
    const k = `m${m.index}`
    if (m[1]) {
      nodes.push(<code key={k} style={{ background: codeBg, borderRadius: 6, padding: '1px 5px', fontSize: '0.92em',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }}>{m[1].slice(1, -1)}</code>)
    } else if (m[2]) {
      nodes.push(<strong key={k} style={{ fontWeight: 600 }}>{inlineNodes(m[2].slice(2, -2), decorate, link, codeBg)}</strong>)
    } else if (m[3]) {
      nodes.push(<em key={k}>{inlineNodes(m[3].slice(1, -1), decorate, link, codeBg)}</em>)
    } else if (m[4]) {
      nodes.push(<a key={k} href={m[4]} target="_blank" rel="noopener noreferrer"
        style={{ color: link, wordBreak: 'break-all' }}>{m[4]}</a>)
    }
    at = m.index + m[0].length
  }
  if (at < s.length) nodes.push(<Fragment key={`t${at}`}>{decorate(s.slice(at))}</Fragment>)
  return nodes
}
