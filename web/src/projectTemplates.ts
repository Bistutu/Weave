import type { CopiedTopic } from './branchClipboard.ts'
import { tText } from './localeText.ts'
import type { ProjectColor } from './model.ts'

export type ProjectTemplateId = 'blank' | 'release' | 'agent-spec' | 'trip'

export interface ProjectTemplate {
  id: ProjectTemplateId
  name: string
  description: string
  suggestedName: string
  color: ProjectColor
  items: readonly CopiedTopic[]
}

export const projectTemplates: readonly ProjectTemplate[] = [
  {
    id: 'blank',
    name: '空白项目',
    description: '从一张纯净画纸开始自由拆解。',
    suggestedName: '',
    color: 'green',
    items: [],
  },
  {
    id: 'release',
    name: '版本发布清单',
    description: '涵盖冻结、测试回归、发布与回滚预案。',
    suggestedName: '版本发布清单',
    color: 'blue',
    items: [
      { key: 'r1', title: '发布前准备与冻结', status: 'todo' },
      { key: 'r1a', title: '确认变更日志与版本号', parent: 'r1', status: 'todo' },
      { key: 'r1b', title: '核对迁移脚本与配置项', parent: 'r1', status: 'todo' },
      { key: 'r2', title: '全量回归与性能校验', status: 'todo', dependsOnKeys: ['r1'] },
      { key: 'r2a', title: '运行自动化单测与 E2E', parent: 'r2', status: 'todo' },
      { key: 'r2b', title: '检查构建体积与启动耗时', parent: 'r2', status: 'todo' },
      { key: 'r3', title: '正式发布与回滚验证', status: 'todo', dependsOnKeys: ['r2'] },
      { key: 'r3a', title: '打包签名并发布产物', parent: 'r3', status: 'todo' },
      { key: 'r3b', title: '观察关键错误率与用户反馈', parent: 'r3', status: 'todo' },
    ],
  },
  {
    id: 'agent-spec',
    name: 'AI Agent 功能规格',
    description: '人类拆解验收标准，Agent 认领并提交 HITL 审查。',
    suggestedName: 'AI Agent 功能规格',
    color: 'violet',
    items: [
      { key: 'a1', title: '需求范围与验收标准', status: 'todo' },
      { key: 'a1a', title: '明确用户场景与非目标红线', parent: 'a1', status: 'todo' },
      { key: 'a1b', title: '定义 API 契约与数据结构', parent: 'a1', status: 'todo' },
      { key: 'a2', title: 'Agent 并行实现任务', status: 'todo', dependsOnKeys: ['a1'] },
      { key: 'a2a', title: '实现核心逻辑与边界处理', parent: 'a2', status: 'todo' },
      { key: 'a2b', title: '补齐单元测试与集成验证', parent: 'a2', status: 'todo' },
      { key: 'a3', title: 'HITL 人工验收与合入', status: 'todo', dependsOnKeys: ['a2'] },
      { key: 'a3a', title: '审阅 Diff、测试摘要与截图证据', parent: 'a3', status: 'todo' },
      { key: 'a3b', title: '通过验收并解锁后续发布', parent: 'a3', status: 'todo' },
    ],
  },
  {
    id: 'trip',
    name: '出行 / 活动计划',
    description: '行程路线、交通住宿、物资清单与现场备忘。',
    suggestedName: '出行活动计划',
    color: 'amber',
    items: [
      { key: 't1', title: '时间与路线安排', status: 'todo' },
      { key: 't1a', title: '确定日期与核心目的地', parent: 't1', status: 'todo' },
      { key: 't1b', title: '规划每日行程与备选方案', parent: 't1', status: 'todo' },
      { key: 't2', title: '交通与住宿预订', status: 'todo', dependsOnKeys: ['t1'] },
      { key: 't2a', title: '预订往返机票或车票', parent: 't2', status: 'todo' },
      { key: 't2b', title: '预订酒店并确认入住时间', parent: 't2', status: 'todo' },
      { key: 't3', title: '行前清单与现场备忘', status: 'todo' },
      { key: 't3a', title: '核对证件、充电设备与常用物品', parent: 't3', status: 'todo' },
    ],
  },
] as const

export function findProjectTemplate(id: ProjectTemplateId): ProjectTemplate {
  return projectTemplates.find(tpl => tpl.id === id) ?? projectTemplates[0]
}

export function buildTemplateTopics(
  id: ProjectTemplateId,
  translate: (text: string) => string = tText,
): CopiedTopic[] {
  const template = findProjectTemplate(id)
  return template.items.map(item => ({
    ...item,
    title: translate(item.title),
  }))
}
