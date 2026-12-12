import type { Page } from '@playwright/test'

export function percentile(times: number[], fraction: number) {
  const sorted = [...times].sort((a, b) => a - b)
  return Math.round(sorted[Math.ceil(sorted.length * fraction) - 1] * 10) / 10
}

export function frameTiming(samples: number[]) {
  return { n: samples.length, p50: percentile(samples, .50), p95: percentile(samples, .95) }
}

export function frameIntervals(page: Page, frames: number) {
  return page.evaluate(async frames => {
    const samples: number[] = []
    let previous = 0
    for (let frame = 0; frame < frames + 6; frame++) {
      const timestamp = await new Promise<number>(resolve => requestAnimationFrame(resolve))
      if (frame >= 6) samples.push(timestamp - previous)
      previous = timestamp
    }
    return samples
  }, frames)
}
