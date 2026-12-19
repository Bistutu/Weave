import { isWorkspaceView } from './workspaceViews.ts'
import type { WorkspaceView } from './workspaceViews.ts'
import { taskState } from './completion.ts'

export const statuses = ['todo', 'doing', 'waiting', 'review', 'done'] as const
export type Status = typeof statuses[number]
export type State = Status | 'blocked'
export const statusLabels: Record<State, string> = {
  todo: '待开始', doing: '进行中', waiting: '等待中', review: '待验收', done: '已完成', blocked: '受阻',
}
export const priorities = ['urgent', 'high', 'medium', 'low'] as const
export type PriorityLevel = typeof priorities[number]
export type Priority = PriorityLevel | ''
export type PriorityFilter = Priority | 'any'
export const priorityLabels: Record<PriorityLevel, string> = {
  urgent: '紧急', high: '高', medium: '中', low: '低',
}
export type ProjectColor = 'violet' | 'blue' | 'amber' | 'green' | 'rose' | 'slate'
export type RecurrenceRule = '' | 'daily' | 'weekdays' | 'weekly' | 'monthly'

export interface TaskLink {
  url: string
  label?: string
}

export interface AcceptanceCriterion {
  text: string
  done: boolean
}

export interface ActiveRunSummary {
  id: number
  agentName: string
  status: string
  branch?: string
  leaseExpiresAt?: string
}

export interface DependencyEdge {
  prerequisiteId: number
  kind: string
}

export interface TaskRun {
  id: number
  taskId: number
  agentName: string
  sessionId?: string
  status: string
  branch?: string
  commitSha?: string
  diffSummary?: string
  testSummary?: string
  artifactLinks?: TaskLink[]
  reviewNote?: string
  leaseExpiresAt?: string
  heartbeatAt?: string
  startedAt: string
  finishedAt?: string
}

export interface SavedView {
  id: number
  name: string
  query: string
  projectId?: number
  position: number
  createdAt?: string
  updatedAt?: string
}

export interface Project {
  id: number
  name: string
  color: ProjectColor
  version: number
  position?: number
  archived?: boolean
}

export interface TaskFields {
  projectId: number
  owner: string
  status: Status
  priority?: Priority
  markers?: string[]
  notes?: string
  link?: string
  links?: TaskLink[]
  dueAt?: string
  deferUntil?: string
  recurrenceRule?: RecurrenceRule
  tags?: string[]
  acceptanceCriteria?: AcceptanceCriterion[]
  dependsOn: number[]
}

export interface Task extends TaskFields {
  id: number
  title: string
  version: number
  parentId: number
  position: number
  sortKey?: string
  images?: TaskImage[]
  noteSnippet?: string
  imageCount?: number
  coverImageId?: number
  hasLink?: boolean
  acceptanceTotal?: number
  acceptanceDone?: number
  focusSeconds?: number
  createdAt?: string
  updatedAt?: string
  completedAt?: string
  activeRun?: ActiveRunSummary
  dependencyEdges?: DependencyEdge[]
}

export interface TaskImage {
  id: number
  name: string
}

export interface ImageChange {
  taskId: number
  imageIds: number[]
  attached: boolean
  imageCount?: number
  coverImageId?: number
}

export interface Snapshot {
  format: number
  revision: number
  projects: Project[]
  tasks: Task[]
  savedViews?: SavedView[]
}

export interface Change {
  revision: number
  projects?: Project[]
  tasks?: Task[]
  spawnedTask?: Task
  removedProject?: number
  removedTask?: number
  removedTasks?: number[]
  reload?: boolean
  previousPlacement?: Placement
  previousMoves?: TopicMoveGroup[]
  imageChange?: ImageChange
  movedDescendants?: number[]
  replayed?: boolean
  taskPositions?: TaskPosition[]
  missingDependencies?: number
}

export type TaskPosition = Pick<Task, 'id' | 'position'>

export interface Placement {
  projectId: number
  parentId: number
  beforeId?: number
  afterId?: number
}

export type TaskVersion = Pick<Task, 'id' | 'version'>
export type TopicMoveGroup = Placement & { tasks: TaskVersion[] }

export type TaskBatch = TaskFields & Partial<Omit<Placement, 'projectId'>> & { titles: string[]; requestId?: string }

export interface TaskIndex {
  tasks: Map<number, Task>
  completed: Map<number, number>
  dependents: Map<number, Task[]>
  pending: Map<number, Task[]>
}

export function indexTasks(tasks: Task[]): TaskIndex {
  const byId = new Map<number, Task>(), completed = new Map<number, number>()
  const push = <T>(m: Map<number, T[]>, k: number, v: T) => { const a = m.get(k); a ? a.push(v) : m.set(k, [v]) }
  for (const task of tasks) {
    byId.set(task.id, task)
    if (task.status === 'done') completed.set(task.id, task.id)
  }
  if (completed.size) {
    const branches = new Map<number, number[]>()
    for (const task of tasks) if (task.parentId && task.status !== 'done') push(branches, task.parentId, task.id)
    for (const [id, owner] of completed) for (const child of branches.get(id) ?? []) completed.set(child, owner)
  }
  const dependents = new Map<number, Task[]>(), pending = new Map<number, Task[]>()
  for (const task of tasks) {
    const complete = completed.has(task.id)
    let unfinished: Task[] | undefined
    for (const id of task.dependsOn) {
      const dep = byId.get(id)
      if (!dep) continue
      if (!complete && !completed.has(dep.id)) (unfinished ??= []).push(dep)
      push(dependents, id, task)
    }
    if (unfinished) pending.set(task.id, unfinished)
  }
  return { tasks: byId, completed, dependents, pending }
}

export const filters = ['all', 'ready', 'doing', 'waiting', 'review', 'blocked', 'done'] as const
export type Filter = typeof filters[number]
export const filterLabels: Record<Filter, string> = {
  all: '全部任务', ready: '可开始', doing: '进行中', waiting: '等待中', review: '待验收', blocked: '受阻任务', done: '已完成',
}

export function matches(task: Task, filter: Filter, index: TaskIndex) {
  return filter === 'all' || taskState(task, index) === (filter === 'ready' ? 'todo' : filter)
}

export function taskQuery(query: string): (task: Task) => boolean {
  if (query.startsWith('#')) {
    const prefix = query.slice(1).replace(/^0+(?=\d)/, '')
    return task => String(task.id).startsWith(prefix)
  }
  return task => task.title.toLowerCase().includes(query) || task.owner.toLowerCase().includes(query) ||
    Boolean(task.noteSnippet?.toLowerCase().includes(query) || task.notes?.toLowerCase().includes(query)) ||
    Boolean(task.markers?.some(m => m.toLowerCase().includes(query))) ||
    Boolean(task.tags?.some(tag => tag.toLowerCase().includes(query))) ||
    Boolean(task.priority && (priorityLabels[task.priority].includes(query) || task.priority.includes(query)))
}

export function matchesPriority(task: Task, priority: PriorityFilter) {
  return !priority || (priority === 'any' ? Boolean(task.priority) : task.priority === priority)
}

export function workspaceCounts(tasks: Task[], index: TaskIndex) {
  const counts = { all: tasks.length, ready: 0, blocked: 0, projects: new Map<number, number>() }
  const { projects } = counts
  for (const task of tasks) {
    projects.set(task.projectId, (projects.get(task.projectId) ?? 0) + 1)
    const state = taskState(task, index)
    if (state === 'todo') counts.ready++
    else if (state === 'blocked') counts.blocked++
  }
  return counts
}

export interface ViewState {
  view: WorkspaceView
  project: number | null
  filter: Filter
  priority: PriorityFilter
  task: number | null
  owner: string
  query: string
  branch: number | null
}

export function parseView(url: string): ViewState {
  const search = new URLSearchParams(url)
  const candidate = search.get('filter')
  const prio = search.get('priority')
  function id(name: string) {
    const value = Number(search.get(name))
    return Number.isSafeInteger(value) && value > 0 ? value : null
  }
  const view = search.get('view')
  return {
    view: isWorkspaceView(view) ? view : 'mind',
    project: id('project'),
    filter: filters.find(f => f === candidate) ?? 'all',
    priority: prio === 'any' ? 'any' : priorities.find(p => p === prio) ?? '',
    task: id('task'),
    branch: view === 'board' ? null : id('branch'),
    owner: search.get('owner')?.slice(0, 80) ?? '',
    query: search.get('q')?.slice(0, 140) ?? '',
  }
}

export function viewQuery(state: ViewState, omitView = false) {
  const s = new URLSearchParams()
  const put = (k: string, v: unknown) => { if (v) s.set(k, String(v)) }
  if (!omitView) put('view', state.view)
  if (state.view !== 'board') put('branch', state.branch)
  put('project', state.project)
  if (state.filter !== 'all') put('filter', state.filter)
  put('priority', state.priority); put('owner', state.owner); put('q', state.query); put('task', state.task)
  const q = s.toString()
  return q ? '?' + q : ''
}
