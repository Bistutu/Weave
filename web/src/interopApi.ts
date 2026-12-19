import { readJSON, request, send, workspaceResourceURL } from './api.ts'
import type { Project } from './model.ts'

export type InteropFormat = 'markdown' | 'xmind' | 'opml' | 'mermaid'
export type MermaidFormat = 'mindmap' | 'flowchart'

export interface InteropImportOptions {
  projectId?: number
  projectName?: string
  parentId?: number
}

export interface InteropImportResult {
  revision: number
  project: Project
  taskCount: number
  edgeCount: number
}

export const interopFormats: readonly { id: InteropFormat; label: string; ext: string; accept: string }[] = [
  { id: 'markdown', label: 'Markdown', ext: '.md', accept: '.md,.markdown,text/markdown,text/plain' },
  { id: 'xmind', label: 'XMind', ext: '.xmind', accept: '.xmind,application/vnd.xmind.workbook,application/zip' },
  { id: 'opml', label: 'OPML', ext: '.opml', accept: '.opml,.xml,text/x-opml,text/xml,application/xml' },
  { id: 'mermaid', label: 'Mermaid', ext: '.mmd', accept: '.mmd,.mermaid,text/plain' },
]

export function detectInteropFormat(filename: string): InteropFormat | undefined {
  const lower = filename.trim().toLowerCase()
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown'
  if (lower.endsWith('.xmind')) return 'xmind'
  if (lower.endsWith('.opml') || lower.endsWith('.xml')) return 'opml'
  if (lower.endsWith('.mmd') || lower.endsWith('.mermaid')) return 'mermaid'
  return undefined
}

export function exportFormatURL(format: InteropFormat, projectId: number, mermaidFormat?: MermaidFormat): string {
  const params = new URLSearchParams({ projectId: String(projectId) })
  if (format === 'mermaid' && mermaidFormat) params.set('format', mermaidFormat)
  return workspaceResourceURL(`/api/v1/export/${format}?${params.toString()}`)
}

function buildImportQuery(options?: InteropImportOptions): string {
  if (!options) return ''
  const params = new URLSearchParams()
  if (options.projectId && options.projectId > 0) params.set('projectId', String(options.projectId))
  if (options.parentId && options.parentId > 0) params.set('parentId', String(options.parentId))
  if (options.projectName?.trim()) params.set('projectName', options.projectName.trim())
  const query = params.toString()
  return query ? `?${query}` : ''
}

export async function importInteropFile(
  format: InteropFormat,
  file: File,
  options?: InteropImportOptions,
): Promise<InteropImportResult> {
  const path = `v1/import/${format}${buildImportQuery(options)}`
  const response = await request(path, 'POST', file, AbortSignal.timeout(30_000))
  return readJSON<InteropImportResult>(response)
}

export function importInteropText(
  format: Exclude<InteropFormat, 'xmind'>,
  content: string,
  options?: InteropImportOptions,
): Promise<InteropImportResult> {
  const payload = {
    content,
    ...(options?.projectId ? { projectId: options.projectId } : {}),
    ...(options?.parentId ? { parentId: options.parentId } : {}),
    ...(options?.projectName?.trim() ? { projectName: options.projectName.trim() } : {}),
  }
  return send<InteropImportResult>(`v1/import/${format}`, 'POST', payload, AbortSignal.timeout(30_000))
}
