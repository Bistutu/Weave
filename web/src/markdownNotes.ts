export type MarkdownInlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'italic'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'taskRef'; text: string; taskId: number }

export type MarkdownBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; tokens: MarkdownInlineToken[] }
  | { kind: 'checkbox'; lineIndex: number; checked: boolean; tokens: MarkdownInlineToken[] }
  | { kind: 'bullet'; tokens: MarkdownInlineToken[] }
  | { kind: 'code'; text: string }
  | { kind: 'paragraph'; tokens: MarkdownInlineToken[] }

const safeHrefPattern = /^https?:\/\/[^\s<>]+$/i
const inlinePattern = /(\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|(https?:\/\/[^\s<>()]+)|(weave:\/\/task\/([1-9]\d*))|(#([1-9]\d*)))/gi

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[0-9a-zA-Z_]/.test(ch))
}

export function parseInlineMarkdown(input: string): MarkdownInlineToken[] {
  const tokens: MarkdownInlineToken[] = []
  let lastIndex = 0
  inlinePattern.lastIndex = 0
  for (const match of input.matchAll(inlinePattern)) {
    const start = match.index!
    const end = start + match[0].length
    if (match[8] && match[9]) {
      const before = start > 0 ? input[start - 1] : undefined
      const after = end < input.length ? input[end] : undefined
      if (isWordChar(before) || isWordChar(after)) continue
      if (start > lastIndex) tokens.push({ kind: 'text', text: input.slice(lastIndex, start) })
      tokens.push({ kind: 'taskRef', text: match[8], taskId: Number(match[9]) })
      lastIndex = end
      continue
    }
    if (match[10] && match[11]) {
      const before = start > 0 ? input[start - 1] : undefined
      const after = end < input.length ? input[end] : undefined
      if (isWordChar(before) || before === '#' || isWordChar(after)) continue
      if (start > lastIndex) tokens.push({ kind: 'text', text: input.slice(lastIndex, start) })
      tokens.push({ kind: 'taskRef', text: match[10], taskId: Number(match[11]) })
      lastIndex = end
      continue
    }
    if (start > lastIndex) tokens.push({ kind: 'text', text: input.slice(lastIndex, start) })
    if (match[2] && match[3] && safeHrefPattern.test(match[3])) {
      tokens.push({ kind: 'link', text: match[2], href: match[3] })
    } else if (match[4]) {
      tokens.push({ kind: 'code', text: match[4] })
    } else if (match[5]) {
      tokens.push({ kind: 'bold', text: match[5] })
    } else if (match[6]) {
      tokens.push({ kind: 'italic', text: match[6] })
    } else if (match[7]) {
      tokens.push({ kind: 'link', text: match[7], href: match[7] })
    }
    lastIndex = end
  }
  if (lastIndex < input.length) tokens.push({ kind: 'text', text: input.slice(lastIndex) })
  return tokens
}

export function parseMarkdownNotes(input: string): MarkdownBlock[] {
  const lines = input.replace(/\r\n?/g, '\n').split('\n')
  const blocks: MarkdownBlock[] = []
  let inCode = false
  let codeLines: string[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.trimStart().startsWith('```')) {
      if (inCode) {
        blocks.push({ kind: 'code', text: codeLines.join('\n') })
        codeLines = []
        inCode = false
      } else {
        inCode = true
      }
      continue
    }
    if (inCode) {
      codeLines.push(line)
      continue
    }
    const trimmed = line.trim()
    if (!trimmed) continue

    const heading = trimmed.match(/^(#{1,3})\s+(.+)$/)
    if (heading) {
      blocks.push({
        kind: 'heading',
        level: heading[1].length as 1 | 2 | 3,
        tokens: parseInlineMarkdown(heading[2]),
      })
      continue
    }

    const checkbox = line.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/)
    if (checkbox) {
      blocks.push({
        kind: 'checkbox',
        lineIndex: i,
        checked: checkbox[1].toLowerCase() === 'x',
        tokens: parseInlineMarkdown(checkbox[2]),
      })
      continue
    }

    const bullet = line.match(/^\s*[-*]\s+(.+)$/)
    if (bullet) {
      blocks.push({ kind: 'bullet', tokens: parseInlineMarkdown(bullet[1]) })
      continue
    }

    blocks.push({ kind: 'paragraph', tokens: parseInlineMarkdown(line) })
  }

  if (inCode && codeLines.length) blocks.push({ kind: 'code', text: codeLines.join('\n') })
  return blocks
}

export function toggleMarkdownCheckbox(input: string, lineIndex: number): string {
  const normalized = input.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  if (lineIndex < 0 || lineIndex >= lines.length) return input
  const line = lines[lineIndex]
  const match = line.match(/^(\s*[-*]\s+\[)([ xX])(\]\s*.*)$/)
  if (!match) return input
  lines[lineIndex] = `${match[1]}${match[2].toLowerCase() === 'x' ? ' ' : 'x'}${match[3]}`
  return lines.join('\n')
}
