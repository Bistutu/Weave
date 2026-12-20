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

  const css = `
:root{--ui-font:"PingFang SC","Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif;--ui-paper:#fff;--ui-surface:#fbfcfe;--ui-control:#f4f6f9;--ui-line:#e3e8e8;--ui-line-subtle:#edf0f3;--ui-ink:#232a2e;--ui-muted:#5c6870;--ui-brand:#324e78;--ui-todo:#606972;--ui-doing:#1d63b8;--ui-waiting:#9a6718;--ui-review:#67509d;--ui-done:#26744c;--ui-blocked:#b54333;--ui-card-todo:#f4f5f6;--ui-card-doing:#e8f2fd;--ui-card-waiting:#fdf8ee;--ui-card-review:#f6f3fb;--ui-card-done:#eef8f1;--ui-card-blocked:#fdf2f0}
:root[data-theme="dark"]{--ui-paper:#111419;--ui-surface:#161a22;--ui-control:#1d222d;--ui-line:#272f3d;--ui-line-subtle:#1e2531;--ui-ink:#e6ebf2;--ui-muted:#94a3b8;--ui-brand:#7aa2e3;--ui-todo:#98a2ad;--ui-doing:#6cb4ff;--ui-waiting:#e2b15c;--ui-review:#b69ee6;--ui-done:#6ec498;--ui-blocked:#ea8679;--ui-card-todo:#1b1e24;--ui-card-doing:#142a44;--ui-card-waiting:#262015;--ui-card-review:#221c30;--ui-card-done:#15261e;--ui-card-blocked:#2c1b1a}
*{box-sizing:border-box}
body{margin:0;background:var(--ui-paper);color:var(--ui-ink);font:14px/1.55 var(--ui-font)}
.wrap{max-width:1080px;margin:0 auto;padding:28px 20px 56px}
.top{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:14px;padding-bottom:18px;border-bottom:1px solid var(--ui-line)}
.eyebrow{display:inline-block;padding:2px 8px;border-radius:4px;background:var(--ui-control);color:var(--ui-muted);font-size:11.5px;font-weight:600}
h1{margin:8px 0 4px;font-size:24px;line-height:1.25;letter-spacing:-.02em}
.sub{margin:0;color:var(--ui-muted);font-size:12.5px}
.theme-btn{padding:6px 12px;border:1px solid var(--ui-line);border-radius:8px;background:var(--ui-control);color:var(--ui-ink);font:600 12.5px/1.2 var(--ui-font);cursor:pointer}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:18px 0 24px}
.metric{padding:12px 14px;border:1px solid var(--ui-line);border-radius:8px;background:var(--ui-surface)}
.metric span{display:block;color:var(--ui-muted);font-size:12px}
.metric strong{display:block;margin-top:4px;font-size:20px;font-variant-numeric:tabular-nums}
.bar{height:4px;border-radius:4px;background:var(--ui-line-subtle);overflow:hidden;margin-top:8px}
.bar i{display:block;height:100%;background:var(--ui-brand)}
section.block{margin-top:24px}
section.block>h2{margin:0 0 12px;font-size:15px;font-weight:650}
.svg-frame{border:1px solid var(--ui-line);border-radius:8px;background:var(--ui-surface);overflow:auto;padding:12px}
.svg-frame svg{display:block;max-width:100%;height:auto}
.filters{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px}
.filter-btn{padding:4px 10px;border:1px solid var(--ui-line);border-radius:6px;background:var(--ui-paper);color:var(--ui-muted);font:500 12px/1.4 var(--ui-font);cursor:pointer}
.filter-btn[aria-pressed="true"]{background:var(--ui-brand);border-color:var(--ui-brand);color:var(--ui-paper)}
.branch-card{border:1px solid var(--ui-line);border-radius:8px;background:var(--ui-surface);margin-bottom:12px;overflow:hidden}
.branch-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;border-bottom:1px solid var(--ui-line-subtle)}
.branch-head h3{margin:0;font-size:14.5px;font-weight:650}
.branch-progress{display:flex;align-items:center;gap:10px;color:var(--ui-muted);font-size:12px;font-variant-numeric:tabular-nums}
.branch-progress .bar{width:92px;margin:0}
.task-list{list-style:none;margin:0;padding:4px 0}
.task-row{display:flex;align-items:flex-start;gap:10px;padding:8px 14px 8px calc(14px + var(--indent,0px));border-top:1px solid var(--ui-line-subtle)}
.task-row:first-child{border-top:0}
.task-row[hidden],.branch-card[hidden]{display:none}
.state-pill{flex:none;padding:2px 7px;border-radius:4px;font-size:11px;font-weight:600;line-height:1.4}
.state-pill[data-state="todo"]{background:var(--ui-card-todo);color:var(--ui-todo)}
.state-pill[data-state="doing"]{background:var(--ui-card-doing);color:var(--ui-doing)}
.state-pill[data-state="waiting"]{background:var(--ui-card-waiting);color:var(--ui-waiting)}
.state-pill[data-state="review"]{background:var(--ui-card-review);color:var(--ui-review)}
.state-pill[data-state="done"]{background:var(--ui-card-done);color:var(--ui-done)}
.state-pill[data-state="blocked"]{background:var(--ui-card-blocked);color:var(--ui-blocked)}
.task-main{min-width:0;flex:1}
.task-title-line{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.task-title{font-weight:500}
.task-row[data-state="done"] .task-title{color:var(--ui-muted)}
.chip,.meta-item{font-size:11.5px;color:var(--ui-muted)}
.chip{padding:1px 6px;border-radius:4px;background:var(--ui-control)}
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
