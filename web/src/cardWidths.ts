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

export function cardTitleHeight(title: string, width: number, minimum: number, fontSize = 14, maxLines = Infinity) {
  const room = Math.max(32, width - 26) * 14 / fontSize
  // An astral glyph uses two UTF-16 units, so 15 per unit bounds every estimated glyph.
  if (title.length * 15 <= room && !lineBreak.test(title)) return minimum
  let lines = 0
  for (const paragraph of title.split(lineBreak)) {
    let occupied = 0
    lines++
    for (const word of paragraph.trim().split(/\s+/)) {
      let length = 0
      for (const character of word) length += titleGlyphWidth(character)
      if (occupied && occupied + 5 + length > room) {
        lines++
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
          lines++
          occupied = 0
        }
        occupied += letter
      }
    }
  }
  return minimum + (Math.min(lines, maxLines) - 1) * (fontSize + 4)
}

function titleGlyphWidth(character: string) {
  const point = character.codePointAt(0)!
  if (point >= 128) return point >= 0x1f000 ? 18 : 15
  if ('MWmw@%&'.includes(character)) return 14
  return point >= 65 && point <= 90 ? 11 : 9
}
