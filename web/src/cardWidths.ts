import type { Task } from './model.ts'
import type { CardSize } from './preferences.ts'

const minCardWidth = 128
const maxCardWidth = 388
const minCardHeight = 54
const maxCardHeight = 120
export const cardPreviewHeight = 22
export const cardMarkersHeight = 24
const lineBreak = /\r\n?|[\n\u2028\u2029]/

export function clampCardWidth(width: number) {
  return Math.max(minCardWidth, Math.min(maxCardWidth, Math.round(width)))
}

export function clampCardHeight(height: number) {
  return Math.max(minCardHeight, Math.min(maxCardHeight, Math.round(height)))
}

export function defaultCardWidth(size: CardSize) {
  return size === 'roomy' ? 236 : 204
}

export function defaultCardHeight(fontSize = 14) {
  return Math.max(58, 48 + fontSize)
}

export function hasCardPreview(task?: Pick<Task, 'noteSnippet' | 'imageCount' | 'hasLink'>) {
  return Boolean(task && (task.noteSnippet || task.imageCount || task.hasLink))
}

export function hasCardMarkers(task?: Pick<Task, 'markers'>) {
  return Boolean(task?.markers?.length)
}

const titleLinesCacheLimit = 50_000
let titleCacheWidth = -1
let titleCacheFontSize = -1
let titleCacheMaxLines = -1
const titleLinesCache = new Map<string, number>()

function hasLineBreakFast(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === 10 || code === 13 || code === 0x2028 || code === 0x2029) return true
  }
  return false
}

function asciiGlyphWidth(code: number): number {
  if (code === 77 || code === 87 || code === 109 || code === 119 || code === 64 || code === 37 || code === 38) return 14
  return code >= 65 && code <= 90 ? 11 : 9
}

function measureAsciiLines(title: string, room: number, maxLines: number): number {
  let lines = 1
  let occupied = 0
  const len = title.length
  let i = 0
  while (i < len) {
    const c = title.charCodeAt(i)
    if (c >= 128) return -1
    if (c === 13 || c === 10) {
      if (c === 13 && i + 1 < len && title.charCodeAt(i + 1) === 10) i++
      if (++lines >= maxLines) return maxLines
      occupied = 0
      i++
      continue
    }
    if (c === 32 || c === 9 || c === 11 || c === 12) {
      i++
      continue
    }
    const wordStart = i
    let wordWidth = 0
    while (i < len) {
      const wc = title.charCodeAt(i)
      if (wc >= 128) return -1
      if (wc === 32 || (wc >= 9 && wc <= 13)) break
      wordWidth += asciiGlyphWidth(wc)
      i++
    }
    if (occupied && occupied + 5 + wordWidth > room) {
      if (++lines >= maxLines) return maxLines
      occupied = 0
    }
    if (occupied) occupied += 5
    if (wordWidth <= room) {
      occupied += wordWidth
    } else {
      for (let j = wordStart; j < i; j++) {
        const letter = asciiGlyphWidth(title.charCodeAt(j))
        if (occupied + letter > room) {
          if (++lines >= maxLines) return maxLines
          occupied = 0
        }
        occupied += letter
      }
    }
  }
  return lines
}

function measureUnicodeLines(title: string, room: number, maxLines: number): number {
  let lines = 0
  for (const paragraph of title.split(lineBreak)) {
    let occupied = 0
    if (++lines >= maxLines) return maxLines
    for (const word of paragraph.trim().split(/\s+/)) {
      let length = 0
      for (const character of word) length += titleGlyphWidth(character)
      if (occupied && occupied + 5 + length > room) {
        if (++lines >= maxLines) return maxLines
        occupied = 0
      }
      if (occupied) occupied += 5
      if (length <= room) {
        occupied += length
        continue
      }
      for (const character of word) {
        const letter = titleGlyphWidth(character)
        if (occupied + letter > room) {
          if (++lines >= maxLines) return maxLines
          occupied = 0
        }
        occupied += letter
      }
    }
  }
  return Math.min(lines, maxLines)
}

export function cardTitleHeight(title: string, width: number, minimum: number, fontSize = 14, maxLines = Infinity) {
  if (maxLines <= 1) return minimum
  if (width !== titleCacheWidth || fontSize !== titleCacheFontSize || maxLines !== titleCacheMaxLines) {
    titleLinesCache.clear()
    titleCacheWidth = width
    titleCacheFontSize = fontSize
    titleCacheMaxLines = maxLines
  }
  let lines = titleLinesCache.get(title)
  if (lines === undefined) {
    const room = Math.max(32, width - 26) * 14 / fontSize
    // An astral glyph uses two UTF-16 units, so 15 per unit bounds every estimated glyph.
    if (title.length * 15 <= room && !hasLineBreakFast(title)) {
      lines = 1
    } else {
      const ascii = measureAsciiLines(title, room, maxLines)
      lines = ascii >= 0 ? ascii : measureUnicodeLines(title, room, maxLines)
    }
    if (titleLinesCache.size >= titleLinesCacheLimit) titleLinesCache.clear()
    titleLinesCache.set(title, lines)
  }
  return minimum + (lines - 1) * (fontSize + 4)
}

function titleGlyphWidth(character: string) {
  const point = character.codePointAt(0)!
  if (point >= 128) return point >= 0x1f000 ? 18 : 15
  return asciiGlyphWidth(point)
}
