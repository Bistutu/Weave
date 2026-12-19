import { send } from './api.ts'
import { tText } from './localeText.ts'

export interface DailyCompletedPoint {
  date: string
  count: number
}

export interface TagCountItem {
  tag: string
  count: number
}

export interface AnalyticsViewReply {
  generatedAt: string
  windowDays: number
  projectId?: number
  dailyCompleted: DailyCompletedPoint[]
  avgCycleHours: number
  medianCycleHours: number
  blockedCount: number
  waitingCount: number
  reviewCount: number
  totalFocusSeconds: number
  tagCounts: TagCountItem[]
}

export interface SparklineDot {
  x: number
  y: number
  date: string
  count: number
}

export interface SparklineGeometry {
  linePath: string
  areaPath: string
  dots: SparklineDot[]
  maxCount: number
  totalCompleted: number
}

export function fetchVelocityAnalytics(days = 14, projectId?: number, signal?: AbortSignal): Promise<AnalyticsViewReply> {
  const params = new URLSearchParams({ days: String(days) })
  if (projectId) params.set('projectId', String(projectId))
  return send<AnalyticsViewReply>('v1/views/analytics?' + params.toString(), 'GET', undefined, signal)
}

export function buildSparklineGeometry(
  points: readonly DailyCompletedPoint[],
  width = 280,
  height = 56,
): SparklineGeometry {
  if (!points.length) {
    return { linePath: '', areaPath: '', dots: [], maxCount: 0, totalCompleted: 0 }
  }
  const padX = 6
  const padTop = 8
  const padBottom = 6
  const innerW = Math.max(1, width - padX * 2)
  const innerH = Math.max(1, height - padTop - padBottom)
  const baseline = height - padBottom
  let maxCount = 0
  let totalCompleted = 0
  for (const pt of points) {
    if (pt.count > maxCount) maxCount = pt.count
    totalCompleted += pt.count
  }
  const scaleMax = Math.max(1, maxCount)
  const step = points.length > 1 ? innerW / (points.length - 1) : 0
  const dots: SparklineDot[] = points.map((pt, i) => {
    const x = Number((points.length > 1 ? padX + i * step : padX + innerW / 2).toFixed(2))
    const y = Number((baseline - (pt.count / scaleMax) * innerH).toFixed(2))
    return { x, y, date: pt.date, count: pt.count }
  })
  const linePath = dots.map((dot, i) => `${i === 0 ? 'M' : 'L'}${dot.x} ${dot.y}`).join(' ')
  const first = dots[0]
  const last = dots[dots.length - 1]
  const areaPath = `${linePath} L${last.x} ${baseline} L${first.x} ${baseline} Z`
  return { linePath, areaPath, dots, maxCount, totalCompleted }
}

export function formatCycleHours(
  hours: number,
  translate: (text: string, vars?: Record<string, string | number>) => string = tText,
): string {
  if (!hours || hours <= 0) return '—'
  if (hours < 24) return translate('{count} 小时', { count: Number(hours.toFixed(1)) })
  return translate('{count} 天', { count: Number((hours / 24).toFixed(1)) })
}
