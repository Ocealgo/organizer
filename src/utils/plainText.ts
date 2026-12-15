// The shorthand that comments are formatted with (see components/RichText).

/** The same text with the shorthand taken out, for alerts and previews. */
export function plainText(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*#{1,3}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '• ')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/\*([^*\s](?:[^*\n]*?[^*\s])?)\*/g, '$1')
    .replace(/\n{2,}/g, '\n')
}
