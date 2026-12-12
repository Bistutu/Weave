export type TerminalGrid = Readonly<{ margin: number; gap: number; width: number; maximum: number }>

export function terminalGridForViewport(viewport: number, previous?: TerminalGrid): TerminalGrid {
  const margin = viewport <= 600 ? 24 : 36
  const gap = 14
  const width = Math.min(224, Math.max(126, viewport - margin * 2))
  const maximum = Math.max(1, Math.floor((viewport - margin * 2 + gap) / (width + gap)))
  // Resizing within the same grid leaves the scene and its virtualized cards intact.
  if (previous?.margin === margin && previous.width === width && previous.maximum === maximum) return previous
  return { margin, gap, width, maximum }
}
