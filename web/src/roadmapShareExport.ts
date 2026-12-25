import { escapeXml, renderSceneToSvg } from './canvasExport.ts'
import type { ExportPalette } from './canvasExport.ts'
import { taskState } from './completion.ts'
import { priorityLabels, statusLabels } from './model.ts'
import type { Project, State, Task, TaskIndex } from './model.ts'
import type { MindScene, Outline } from './outline.ts'

export interface RoadmapHtmlOptions {
  title: string
  project?: Project
  tasks: readonly Task[]
  graph: Outline
  scene: MindScene
  index: TaskIndex
  palette: ExportPalette
  theme?: 'light' | 'dark'
  fontSize?: number
  generatedAt?: string
  locale?: 'zh-CN' | 'en'
}

export function escapeHtml(text: string): string {
  return escapeXml(text)
}

interface BranchGroup {
  rootTitle: string
  rootState: State
  done: number
  total: number
  items: { task: Task; depth: number; state: State }[]
}

function collectBranchGroups(graph: Outline, tasks: readonly Task[], index: TaskIndex): BranchGroup[] {
  const allowed = new Set(tasks.map(t => t.id))
  const rootTopic = graph.topics.get(graph.root)
  if (!rootTopic) return []

  const topKeys = rootTopic.task
    ? [rootTopic.key]
    : rootTopic.children.flatMap(key => {
        const child = graph.topics.get(key)
        return child?.task ? [key] : (child?.children ?? [])
      })

  const groups: BranchGroup[] = []
  for (const topKey of topKeys) {
    const top = graph.topics.get(topKey)
    if (!top?.task || !allowed.has(top.task.id)) continue
    const items: { task: Task; depth: number; state: State }[] = []
    const stack: { key: string; depth: number }[] = [{ key: topKey, depth: 0 }]
    while (stack.length) {
      const { key, depth } = stack.pop()!
      const topic = graph.topics.get(key)
      if (!topic?.task || !allowed.has(topic.task.id)) continue
      items.push({ task: topic.task, depth, state: taskState(topic.task, index) })
      for (let i = topic.children.length - 1; i >= 0; i--) {
        stack.push({ key: topic.children[i], depth: depth + 1 })
      }
    }
    let done = 0
    for (const item of items) if (item.state === 'done') done++
    groups.push({
      rootTitle: top.task.title,
      rootState: taskState(top.task, index),
      done,
      total: items.length,
      items,
    })
  }
  return groups
}

const enStateLabels: Record<State, string> = {
  todo: 'To Do',
  doing: 'In Progress',
  waiting: 'Waiting',
  review: 'In Review',
  done: 'Done',
  blocked: 'Blocked',
}

const enPriorityLabels: Record<keyof typeof priorityLabels, string> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
}

export function renderRoadmapShareHtml(options: RoadmapHtmlOptions): string {
  const isEn = options.locale === 'en'
  const lang = isEn ? 'en' : 'zh-CN'
  const theme = options.theme === 'dark' ? 'dark' : 'light'
  const generatedAt = (options.generatedAt ?? new Date().toISOString()).slice(0, 16).replace('T', ' ')
  const stateLabel = (s: State) => (isEn ? enStateLabels[s] : statusLabels[s])
  const prioLabel = (p: keyof typeof priorityLabels) => (isEn ? enPriorityLabels[p] : priorityLabels[p])

  const total = options.tasks.length
  let doneCount = 0
  let activeCount = 0
  let blockedCount = 0
  for (const task of options.tasks) {
    const s = taskState(task, options.index)
    if (s === 'done') doneCount++
    else if (s === 'blocked') blockedCount++
    else if (s === 'doing' || s === 'review' || s === 'waiting') activeCount++
  }
  const pct = total ? Math.round((doneCount / total) * 100) : 0
  const svg = renderSceneToSvg(options.scene, options.index, options.palette, {
    title: options.title,
    fontSize: options.fontSize ?? 14,
  })
  const groups = collectBranchGroups(options.graph, options.tasks, options.index)

  const labels = isEn
    ? {
        badge: 'Read-Only Roadmap Snapshot',
        toggleTheme: 'Toggle theme',
        completed: 'Completed',
        inProgress: 'Active',
        blocked: 'Blocked',
        mapHeading: 'Visual Task Map',
        checklistHeading: 'Progress Checklist',
        all: 'All',
        empty: 'No tasks match this filter.',
        generatedBy: 'Exported from Weave (Local-First) · Static offline snapshot',
      }
    : {
        badge: '只读路线图快照',
        toggleTheme: '切换主题',
        completed: '已完成',
        inProgress: '推进中',
        blocked: '受阻',
        mapHeading: '可视化任务导图',
        checklistHeading: '分组进度清单',
        all: '全部',
        empty: '当前筛选下暂无任务。',
        generatedBy: '由 Weave（Local-First）离线导出 · 单文件只读快照',
      }

  const filterButtons: { id: 'all' | State; label: string }[] = [
    { id: 'all', label: labels.all },
    { id: 'doing', label: stateLabel('doing') },
    { id: 'review', label: stateLabel('review') },
    { id: 'blocked', label: stateLabel('blocked') },
    { id: 'todo', label: stateLabel('todo') },
    { id: 'done', label: stateLabel('done') },
  ]

  const groupMarkup = groups.map(group => {
    const groupPct = group.total ? Math.round((group.done / group.total) * 100) : 0
    const rows = group.items.map(({ task, depth, state }) => {
      const metaParts: string[] = []
      if (task.priority) metaParts.push(`<span class="chip prio">${escapeHtml(prioLabel(task.priority))}</span>`)
      if (task.owner) metaParts.push(`<span class="meta-item">${escapeHtml(task.owner)}</span>`)
      if (task.dueAt) metaParts.push(`<span class="meta-item">${escapeHtml(task.dueAt.slice(0, 10))}</span>`)
      for (const tag of task.tags ?? []) metaParts.push(`<span class="chip">#${escapeHtml(tag)}</span>`)
      const note = task.notes?.trim() || task.noteSnippet?.trim()
      const indent = Math.min(depth, 5) * 18
      return [
        `<li class="task-row" data-state="${state}" style="--indent:${indent}px">`,
        `<span class="state-pill" data-state="${state}">${escapeHtml(stateLabel(state))}</span>`,
        `<div class="task-main">`,
        `<div class="task-title-line"><span class="task-title">${escapeHtml(task.title)}</span>${metaParts.join('')}</div>`,
        note ? `<p class="task-note">${escapeHtml(note)}</p>` : '',
        `</div>`,
        `</li>`,
      ].join('')
    }).join('\n')

    return [
      `<section class="branch-card" data-branch>`,
      `<header class="branch-head">`,
      `<h3>${escapeHtml(group.rootTitle)}</h3>`,
      `<div class="branch-progress"><span>${group.done}/${group.total} (${groupPct}%)</span><div class="bar"><i style="width:${groupPct}%"></i></div></div>`,
      `</header>`,
      `<ul class="task-list">${rows}</ul>`,
      `</section>`,
    ].join('\n')
  }).join('\n')

  const safeCss = (value: string | undefined, fallback: string) => {
    const trimmed = value?.trim()
    return trimmed && !/[<>{};]/.test(trimmed) ? trimmed : fallback
  }
  const palette = options.palette
  const lightTokens = {
    font: safeCss(theme === 'light' ? palette.font : undefined, '"PingFang SC","Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif'),
    paper: safeCss(theme === 'light' ? palette.paper : undefined, '#fff'),
    surface: '#fbfcfe',
    control: '#f4f6f9',
    line: safeCss(theme === 'light' ? palette.line : undefined, '#e3e8e8'),
    lineSubtle: '#edf0f3',
    ink: safeCss(theme === 'light' ? palette.ink : undefined, '#232a2e'),
    muted: safeCss(theme === 'light' ? palette.muted : undefined, '#5c6870'),
    brand: safeCss(theme === 'light' ? palette.brand : undefined, '#324e78'),
    onBrand: '#fff',
    doneTitle: '#385445',
    todo: safeCss(theme === 'light' ? palette.cards.todo.ink : undefined, '#4c5761'),
    doing: safeCss(theme === 'light' ? palette.cards.doing.ink : undefined, '#14509e'),
    waiting: safeCss(theme === 'light' ? palette.cards.waiting.ink : undefined, '#7d4b06'),
    review: safeCss(theme === 'light' ? palette.cards.review.ink : undefined, '#553c8c'),
    done: safeCss(theme === 'light' ? palette.cards.done.ink : undefined, '#145c36'),
    blocked: safeCss(theme === 'light' ? palette.cards.blocked.ink : undefined, '#9e2c1e'),
    cardTodo: safeCss(theme === 'light' ? palette.cards.todo.bg : undefined, '#f4f5f6'),
    cardDoing: safeCss(theme === 'light' ? palette.cards.doing.bg : undefined, '#e8f2fd'),
    cardWaiting: safeCss(theme === 'light' ? palette.cards.waiting.bg : undefined, '#fdf8ee'),
    cardReview: safeCss(theme === 'light' ? palette.cards.review.bg : undefined, '#f6f3fb'),
    cardDone: safeCss(theme === 'light' ? palette.cards.done.bg : undefined, '#e9f6ee'),
    cardBlocked: safeCss(theme === 'light' ? palette.cards.blocked.bg : undefined, '#fdf2f0'),
  }
  const darkTokens = {
    paper: safeCss(theme === 'dark' ? palette.paper : undefined, '#111419'),
    surface: '#151921',
    control: '#1d222d',
    line: safeCss(theme === 'dark' ? palette.line : undefined, '#272f3d'),
    lineSubtle: '#1f2633',
    ink: safeCss(theme === 'dark' ? palette.ink : undefined, '#e6ebf2'),
    muted: safeCss(theme === 'dark' ? palette.muted : undefined, '#94a3b8'),
    brand: safeCss(theme === 'dark' ? palette.brand : undefined, '#82aae8'),
    onBrand: '#0e131b',
    doneTitle: '#9ad6b6',
    todo: safeCss(theme === 'dark' ? palette.cards.todo.ink : undefined, '#a8b3bf'),
    doing: safeCss(theme === 'dark' ? palette.cards.doing.ink : undefined, '#7cc0ff'),
    waiting: safeCss(theme === 'dark' ? palette.cards.waiting.ink : undefined, '#ecc06d'),
    review: safeCss(theme === 'dark' ? palette.cards.review.ink : undefined, '#c4aef0'),
    done: safeCss(theme === 'dark' ? palette.cards.done.ink : undefined, '#74d6a3'),
    blocked: safeCss(theme === 'dark' ? palette.cards.blocked.ink : undefined, '#f49386'),
    cardTodo: safeCss(theme === 'dark' ? palette.cards.todo.bg : undefined, '#1b1e24'),
    cardDoing: safeCss(theme === 'dark' ? palette.cards.doing.bg : undefined, '#142a44'),
    cardWaiting: safeCss(theme === 'dark' ? palette.cards.waiting.bg : undefined, '#262015'),
    cardReview: safeCss(theme === 'dark' ? palette.cards.review.bg : undefined, '#221c30'),
    cardDone: safeCss(theme === 'dark' ? palette.cards.done.bg : undefined, '#15261e'),
    cardBlocked: safeCss(theme === 'dark' ? palette.cards.blocked.bg : undefined, '#2c1b1a'),
  }

  const css = `
:root{color-scheme:light dark;--ui-font:${lightTokens.font};--ui-radius-xs:4px;--ui-radius-sm:6px;--ui-radius-card:8px;--ui-paper:${lightTokens.paper};--ui-surface:${lightTokens.surface};--ui-control:${lightTokens.control};--ui-line:${lightTokens.line};--ui-line-subtle:${lightTokens.lineSubtle};--ui-ink:${lightTokens.ink};--ui-muted:${lightTokens.muted};--ui-brand:${lightTokens.brand};--ui-on-brand:${lightTokens.onBrand};--ui-done-title:${lightTokens.doneTitle};--ui-todo:${lightTokens.todo};--ui-doing:${lightTokens.doing};--ui-waiting:${lightTokens.waiting};--ui-review:${lightTokens.review};--ui-done:${lightTokens.done};--ui-blocked:${lightTokens.blocked};--ui-card-todo:${lightTokens.cardTodo};--ui-card-doing:${lightTokens.cardDoing};--ui-card-waiting:${lightTokens.cardWaiting};--ui-card-review:${lightTokens.cardReview};--ui-card-done:${lightTokens.cardDone};--ui-card-blocked:${lightTokens.cardBlocked}}
:root[data-theme="dark"]{color-scheme:dark;-webkit-font-smoothing:antialiased;--ui-paper:${darkTokens.paper};--ui-surface:${darkTokens.surface};--ui-control:${darkTokens.control};--ui-line:${darkTokens.line};--ui-line-subtle:${darkTokens.lineSubtle};--ui-ink:${darkTokens.ink};--ui-muted:${darkTokens.muted};--ui-brand:${darkTokens.brand};--ui-on-brand:${darkTokens.onBrand};--ui-done-title:${darkTokens.doneTitle};--ui-todo:${darkTokens.todo};--ui-doing:${darkTokens.doing};--ui-waiting:${darkTokens.waiting};--ui-review:${darkTokens.review};--ui-done:${darkTokens.done};--ui-blocked:${darkTokens.blocked};--ui-card-todo:${darkTokens.cardTodo};--ui-card-doing:${darkTokens.cardDoing};--ui-card-waiting:${darkTokens.cardWaiting};--ui-card-review:${darkTokens.cardReview};--ui-card-done:${darkTokens.cardDone};--ui-card-blocked:${darkTokens.cardBlocked}}
*{box-sizing:border-box}
body{margin:0;background:var(--ui-paper);color:var(--ui-ink);font:14px/1.55 var(--ui-font)}
.wrap{max-width:1080px;margin:0 auto;padding:28px 20px 56px}
.top{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:14px;padding-bottom:18px;border-bottom:1px solid var(--ui-line)}
.eyebrow{display:inline-block;padding:2px 8px;border-radius:var(--ui-radius-xs);background:var(--ui-control);color:var(--ui-muted);font-size:11.5px;font-weight:600}
h1{margin:8px 0 4px;font-size:24px;line-height:1.25;letter-spacing:-.02em}
.sub{margin:0;color:var(--ui-muted);font-size:12.5px}
.theme-btn{padding:6px 12px;border:1px solid var(--ui-line);border-radius:var(--ui-radius-card);background:var(--ui-control);color:var(--ui-ink);font:600 12.5px/1.2 var(--ui-font);cursor:pointer}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:18px 0 24px}
.metric{padding:12px 14px;border:1px solid var(--ui-line);border-radius:var(--ui-radius-card);background:var(--ui-surface)}
.metric span{display:block;color:var(--ui-muted);font-size:12px}
.metric strong{display:block;margin-top:4px;font-size:20px;font-variant-numeric:tabular-nums}
.bar{height:4px;border-radius:var(--ui-radius-xs);background:var(--ui-line-subtle);overflow:hidden;margin-top:8px}
.bar i{display:block;height:100%;background:var(--ui-brand)}
section.block{margin-top:24px}
section.block>h2{margin:0 0 12px;font-size:15px;font-weight:650}
.svg-frame{border:1px solid var(--ui-line);border-radius:var(--ui-radius-card);background:var(--ui-surface);overflow:auto;padding:12px}
.svg-frame svg{display:block;max-width:100%;height:auto}
.filters{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px}
.filter-btn{padding:4px 10px;border:1px solid var(--ui-line);border-radius:var(--ui-radius-sm);background:var(--ui-paper);color:var(--ui-muted);font:500 12px/1.4 var(--ui-font);cursor:pointer}
.filter-btn[aria-pressed="true"]{background:var(--ui-brand);border-color:var(--ui-brand);color:var(--ui-on-brand)}
.branch-card{border:1px solid var(--ui-line);border-radius:var(--ui-radius-card);background:var(--ui-surface);margin-bottom:12px;overflow:hidden}
.branch-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;border-bottom:1px solid var(--ui-line-subtle)}
.branch-head h3{margin:0;font-size:14.5px;font-weight:650}
.branch-progress{display:flex;align-items:center;gap:10px;color:var(--ui-muted);font-size:12px;font-variant-numeric:tabular-nums}
.branch-progress .bar{width:92px;margin:0}
.task-list{list-style:none;margin:0;padding:4px 0}
.task-row{display:flex;align-items:flex-start;gap:10px;padding:8px 14px 8px calc(14px + var(--indent,0px));border-top:1px solid var(--ui-line-subtle)}
.task-row:first-child{border-top:0}
.task-row[hidden],.branch-card[hidden]{display:none}
.state-pill{flex:none;padding:2px 7px;border-radius:var(--ui-radius-xs);font-size:11px;font-weight:600;line-height:1.4}
.state-pill[data-state="todo"]{background:var(--ui-card-todo);color:var(--ui-todo)}
.state-pill[data-state="doing"]{background:var(--ui-card-doing);color:var(--ui-doing)}
.state-pill[data-state="waiting"]{background:var(--ui-card-waiting);color:var(--ui-waiting)}
.state-pill[data-state="review"]{background:var(--ui-card-review);color:var(--ui-review)}
.state-pill[data-state="done"]{background:var(--ui-card-done);color:var(--ui-done)}
.state-pill[data-state="blocked"]{background:var(--ui-card-blocked);color:var(--ui-blocked)}
.task-main{min-width:0;flex:1}
.task-title-line{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.task-title{font-weight:500}
.task-row[data-state="done"] .task-title{color:var(--ui-done-title)}
.chip,.meta-item{font-size:11.5px;color:var(--ui-muted)}
.chip{padding:1px 6px;border-radius:var(--ui-radius-xs);background:var(--ui-control)}
.task-note{margin:4px 0 0;color:var(--ui-muted);font-size:12.5px;white-space:pre-wrap}
.empty{display:none;margin:16px 0;color:var(--ui-muted);text-align:center}
.empty[data-show="true"]{display:block}
footer{margin-top:36px;padding-top:14px;border-top:1px solid var(--ui-line);color:var(--ui-muted);font-size:12px}
`.trim()

  const script = `
(function(){
  var root=document.documentElement;
  var tBtn=document.getElementById('theme-toggle');
  if(tBtn){tBtn.addEventListener('click',function(){root.dataset.theme=root.dataset.theme==='dark'?'light':'dark';});}
  var buttons=Array.prototype.slice.call(document.querySelectorAll('.filter-btn'));
  var cards=Array.prototype.slice.call(document.querySelectorAll('[data-branch]')).map(function(card){
    return { el: card, rows: Array.prototype.slice.call(card.querySelectorAll('.task-row')) };
  });
  var empty=document.getElementById('filter-empty');
  buttons.forEach(function(btn){
    btn.addEventListener('click',function(){
      var target=btn.getAttribute('data-filter');
      buttons.forEach(function(b){b.setAttribute('aria-pressed',String(b===btn));});
      var shown=0;
      cards.forEach(function(card){
        var visibleCount=0;
        card.rows.forEach(function(row){
          var ok=target==='all'||row.getAttribute('data-state')===target;
          row.hidden=!ok;
          if(ok)visibleCount++;
        });
        card.el.hidden=visibleCount===0;
        shown+=visibleCount;
      });
      if(empty)empty.setAttribute('data-show',String(shown===0));
    });
  });
})();
`.trim()

  return [
    `<!DOCTYPE html>`,
    `<html lang="${lang}" data-theme="${theme}">`,
    `<head>`,
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<title>${escapeHtml(options.title)} · Weave</title>`,
    `<style>${css}</style>`,
    `</head>`,
    `<body>`,
    `<div class="wrap">`,
    `<header class="top">`,
    `<div>`,
    `<span class="eyebrow">${escapeHtml(labels.badge)}</span>`,
    `<h1>${escapeHtml(options.title)}</h1>`,
    `<p class="sub">${escapeHtml(generatedAt)} · ${doneCount}/${total} (${pct}%)</p>`,
    `</div>`,
    `<button id="theme-toggle" type="button" class="theme-btn">${escapeHtml(labels.toggleTheme)}</button>`,
    `</header>`,
    `<div class="metrics">`,
    `<div class="metric"><span>${escapeHtml(labels.completed)}</span><strong>${doneCount}/${total} (${pct}%)</strong><div class="bar"><i style="width:${pct}%"></i></div></div>`,
    `<div class="metric"><span>${escapeHtml(labels.inProgress)}</span><strong>${activeCount}</strong></div>`,
    `<div class="metric"><span>${escapeHtml(labels.blocked)}</span><strong>${blockedCount}</strong></div>`,
    `</div>`,
    `<section class="block">`,
    `<h2>${escapeHtml(labels.mapHeading)}</h2>`,
    `<div class="svg-frame">${svg}</div>`,
    `</section>`,
    `<section class="block">`,
    `<h2>${escapeHtml(labels.checklistHeading)}</h2>`,
    `<div class="filters" role="group">`,
    filterButtons.map((btn, i) =>
      `<button type="button" class="filter-btn" data-filter="${btn.id}" aria-pressed="${i === 0 ? 'true' : 'false'}">${escapeHtml(btn.label)}</button>`,
    ).join(''),
    `</div>`,
    groupMarkup,
    `<p id="filter-empty" class="empty" data-show="${total === 0 ? 'true' : 'false'}">${escapeHtml(labels.empty)}</p>`,
    `</section>`,
    `<footer>${escapeHtml(labels.generatedBy)}</footer>`,
    `</div>`,
    `<script>${script}</script>`,
    `</body>`,
    `</html>`,
  ].join('\n')
}

export function exportRoadmapHtmlBlob(options: RoadmapHtmlOptions): Blob {
  return new Blob([renderRoadmapShareHtml(options)], { type: 'text/html;charset=utf-8' })
}
