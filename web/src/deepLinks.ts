import { send } from './api.ts'
import { priorities } from './model.ts'
import type { Priority, Project, Task } from './model.ts'

export type DeepLinkDetail =
  | { kind: 'task'; id: number; url?: string }
  | { kind: 'project'; id: number; url?: string }
  | {
      kind: 'capture'
      title?: string
      notes?: string
      projectId?: number
      dueAt?: string
      tags?: string[]
      priority?: Priority
      url?: string
    }

export interface QuickCapturePreset {
  title?: string
  notes?: string
  projectId?: number
  dueAt?: string
  tags?: string[]
  priority?: Priority
}

export interface QuickCaptureInput {
  title: string
  notes?: string
  projectId?: number
  dueAt?: string
  tags?: string[]
  priority?: Priority
}

export interface QuickCaptureResult {
  revision: number
  project: Project
  task: Task
  projects?: Project[]
  tasks: Task[]
}

const deepLinkQueryKeys = [
  'deeplink',
  'taskId',
  'projectId',
  'captureTitle',
  'captureNotes',
  'captureDueAt',
  'capturePriority',
  'captureTags',
] as const

function parsePositiveId(value: unknown): number | undefined {
  const num = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN
  return Number.isSafeInteger(num) && num > 0 ? num : undefined
}

function parsePriority(value: unknown): Priority | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().toLowerCase()
  return priorities.find(p => p === trimmed)
}

export function parseTagList(raw: unknown): string[] | undefined {
  const parts = Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === 'string')
    : typeof raw === 'string'
      ? raw.split(/[,，\s]+/)
      : []
  const cleaned: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    const tag = part.trim().replace(/^#/, '')
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    cleaned.push(tag)
    if (cleaned.length >= 16) break
  }
  return cleaned.length ? cleaned : undefined
}

export function buildTaskDeepLink(taskId: number): string {
  return `weave://task/${taskId}`
}

export function buildProjectDeepLink(projectId: number): string {
  return `weave://project/${projectId}`
}

export function parseDeepLinkEventDetail(detail: unknown): DeepLinkDetail | undefined {
  if (!detail || typeof detail !== 'object') return undefined
  const record = detail as Record<string, unknown>
  const kind = record.kind
  const url = typeof record.url === 'string' ? record.url : undefined
  if (kind === 'task' || kind === 'project') {
    const id = parsePositiveId(record.id)
    return id ? { kind, id, url } : undefined
  }
  if (kind === 'capture') {
    return {
      kind: 'capture',
      title: typeof record.title === 'string' ? record.title.trim() || undefined : undefined,
      notes: typeof record.notes === 'string' ? record.notes.trim() || undefined : undefined,
      projectId: parsePositiveId(record.projectId),
      dueAt: typeof record.dueAt === 'string' ? record.dueAt.trim() || undefined : undefined,
      tags: parseTagList(record.tags),
      priority: parsePriority(record.priority),
      url,
    }
  }
  return undefined
}

export function parseStartupDeepLink(search: string): DeepLinkDetail | undefined {
  if (!search) return undefined
  const params = new URLSearchParams(search)
  const kind = params.get('deeplink')?.trim().toLowerCase()
  if (kind === 'task') {
    const id = parsePositiveId(params.get('taskId'))
    return id ? { kind: 'task', id } : undefined
  }
  if (kind === 'project') {
    const id = parsePositiveId(params.get('projectId'))
    return id ? { kind: 'project', id } : undefined
  }
  if (kind === 'capture') {
    return {
      kind: 'capture',
      title: params.get('captureTitle')?.trim() || undefined,
      notes: params.get('captureNotes')?.trim() || undefined,
      projectId: parsePositiveId(params.get('projectId')),
      dueAt: params.get('captureDueAt')?.trim() || undefined,
      tags: parseTagList(params.get('captureTags')),
      priority: parsePriority(params.get('capturePriority')),
    }
  }
  return undefined
}

export function stripDeepLinkQuery(search: string): string {
  if (!search) return ''
  const params = new URLSearchParams(search)
  let changed = false
  for (const key of deepLinkQueryKeys) {
    if (params.has(key)) {
      params.delete(key)
      changed = true
    }
  }
  if (!changed) return search
  const next = params.toString()
  return next ? '?' + next : ''
}

export function submitQuickCapture(input: QuickCaptureInput): Promise<QuickCaptureResult> {
  return send<QuickCaptureResult>('v1/capture', 'POST', input)
}

export async function copyDeepLink(url: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(url)
    return true
  } catch {
    return false
  }
}
