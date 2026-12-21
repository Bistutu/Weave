export interface FlexTreeInput {
  key: string
  height: number
  children: readonly FlexTreeInput[]
}

interface FlexNode {
  key: string
  rawHeight: number
  size: number
  bottom: number
  prelim: number
  mod: number
  shift: number
  change: number
  lExt: FlexNode
  lExtMod: number
  lThr: FlexNode | null
  rExt: FlexNode
  rExtMod: number
  rThr: FlexNode | null
  children: FlexNode[]
}

interface DepthBound {
  lowDepth: number
  index: number
  next: DepthBound | null
}

function makeFlexNode(input: FlexTreeInput, depth: number, rowGap: number): FlexNode {
  const node: FlexNode = {
    key: input.key,
    rawHeight: input.height,
    size: input.height + rowGap,
    bottom: depth + 1,
    prelim: 0,
    mod: 0,
    shift: 0,
    change: 0,
    lExt: null as unknown as FlexNode,
    lExtMod: 0,
    lThr: null,
    rExt: null as unknown as FlexNode,
    rExtMod: 0,
    rThr: null,
    children: [],
  }
  node.lExt = node
  node.rExt = node
  return node
}

function wrapTree(rootInput: FlexTreeInput, rowGap: number): FlexNode {
  const root = makeFlexNode(rootInput, 0, rowGap)
  const stack: { input: FlexTreeInput; node: FlexNode; depth: number }[] = [{ input: rootInput, node: root, depth: 0 }]
  while (stack.length) {
    const { input, node, depth } = stack.pop()!
    const len = input.children.length
    if (!len) continue
    const children = new Array<FlexNode>(len)
    for (let i = 0; i < len; i++) {
      const childInput = input.children[i]
      const childNode = makeFlexNode(childInput, depth + 1, rowGap)
      children[i] = childNode
      if (childInput.children.length) stack.push({ input: childInput, node: childNode, depth: depth + 1 })
    }
    node.children = children
  }
  return root
}

function nextLeftContour(node: FlexNode): FlexNode | null {
  return node.children.length ? node.children[0] : node.lThr
}

function nextRightContour(node: FlexNode): FlexNode | null {
  return node.children.length ? node.children[node.children.length - 1] : node.rThr
}

function moveSubtree(node: FlexNode, delta: number) {
  node.mod += delta
  node.lExtMod += delta
  node.rExtMod += delta
}

function distributeExtra(parent: FlexNode, curIdx: number, leftIdx: number, delta: number) {
  const span = curIdx - leftIdx
  if (span <= 1) return
  const step = delta / span
  parent.children[leftIdx + 1].shift += step
  const cur = parent.children[curIdx]
  cur.shift -= step
  cur.change -= delta - step
}

function setLeftThread(parent: FlexNode, curIdx: number, target: FlexNode, targetMod: number) {
  const first = parent.children[0]
  const cur = parent.children[curIdx]
  const ext = first.lExt
  ext.lThr = target
  const diff = targetMod - target.mod - first.lExtMod
  ext.mod += diff
  ext.prelim -= diff
  first.lExt = cur.lExt
  first.lExtMod = cur.lExtMod
}

function setRightThread(parent: FlexNode, curIdx: number, target: FlexNode, targetMod: number) {
  const cur = parent.children[curIdx]
  const prev = parent.children[curIdx - 1]
  const ext = cur.rExt
  ext.rThr = target
  const diff = targetMod - target.mod - cur.rExtMod
  ext.mod += diff
  ext.prelim -= diff
  cur.rExt = prev.rExt
  cur.rExtMod = prev.rExtMod
}

function separate(parent: FlexNode, curIdx: number, lows: DepthBound) {
  const leftSib = parent.children[curIdx - 1]
  const cur = parent.children[curIdx]
  let rCont: FlexNode | null = leftSib
  let rMod = leftSib.mod
  let lCont: FlexNode | null = cur
  let lMod = cur.mod
  let bound: DepthBound = lows
  let first = true

  while (rCont && lCont) {
    while (rCont.bottom > bound.lowDepth && bound.next) bound = bound.next
    const dist = (rMod + rCont.prelim) - (lMod + lCont.prelim) + (rCont.size + lCont.size) / 2
    if (dist > 0 || (dist < 0 && first)) {
      lMod += dist
      moveSubtree(cur, dist)
      distributeExtra(parent, curIdx, bound.index, dist)
    }
    first = false
    const rb = rCont.bottom
    const lb = lCont.bottom
    if (rb <= lb) {
      rCont = nextRightContour(rCont)
      if (rCont) rMod += rCont.mod
    }
    if (rb >= lb) {
      lCont = nextLeftContour(lCont)
      if (lCont) lMod += lCont.mod
    }
  }

  if (!rCont && lCont) setLeftThread(parent, curIdx, lCont, lMod)
  else if (rCont && !lCont) setRightThread(parent, curIdx, rCont, rMod)
}

function updateBounds(lowDepth: number, index: number, prev: DepthBound | null): DepthBound {
  let head = prev
  while (head && lowDepth >= head.lowDepth) head = head.next
  return { lowDepth, index, next: head }
}

function applyShifts(parent: FlexNode) {
  let shiftSum = 0
  let changeSum = 0
  for (const child of parent.children) {
    shiftSum += child.shift
    changeSum += shiftSum + child.change
    child.mod += changeSum
  }
}

function centerParent(node: FlexNode) {
  if (!node.children.length) return
  const first = node.children[0]
  const last = node.children[node.children.length - 1]
  node.prelim = (first.prelim + first.mod - first.size / 2 + last.prelim + last.mod + last.size / 2) / 2
  node.lExt = first.lExt
  node.lExtMod = first.lExtMod
  node.rExt = last.rExt
  node.rExtMod = last.rExtMod
}

function firstWalk(root: FlexNode) {
  const stack: { node: FlexNode; index: number; lows: DepthBound | null }[] = [{ node: root, index: 0, lows: null }]
  while (stack.length) {
    const frame = stack[stack.length - 1]
    const { node, index } = frame
    if (index > 0) {
      const prevChild = node.children[index - 1]
      const lowDepth = (index === 1 ? prevChild.lExt : prevChild.rExt).bottom
      if (index > 1) separate(node, index - 1, frame.lows!)
      frame.lows = updateBounds(lowDepth, index - 1, frame.lows)
    }
    if (index < node.children.length) {
      frame.index = index + 1
      const child = node.children[index]
      if (child.children.length) stack.push({ node: child, index: 0, lows: null })
    } else {
      if (node.children.length) {
        applyShifts(node)
        centerParent(node)
      }
      stack.pop()
    }
  }
}

function resolvePositions(root: FlexNode, out: Map<string, number>) {
  const stack: { node: FlexNode; modSum: number }[] = [{ node: root, modSum: 0 }]
  while (stack.length) {
    const { node, modSum } = stack.pop()!
    const sum = modSum + node.mod
    if (node.bottom > 0) out.set(node.key, sum + node.prelim - node.rawHeight / 2)
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push({ node: node.children[i], modSum: sum })
    }
  }
}

export function layoutFlexTree(roots: readonly FlexTreeInput[], rowGap: number, startY: number): Map<string, number> {
  const out = new Map<string, number>()
  if (!roots.length) return out
  const virtual: FlexNode = {
    key: '',
    rawHeight: 0,
    size: 0,
    bottom: 0,
    prelim: 0,
    mod: 0,
    shift: 0,
    change: 0,
    lExt: null as unknown as FlexNode,
    lExtMod: 0,
    lThr: null,
    rExt: null as unknown as FlexNode,
    rExtMod: 0,
    rThr: null,
    children: roots.map(root => wrapTree(root, rowGap)),
  }
  virtual.lExt = virtual
  virtual.rExt = virtual
  firstWalk(virtual)
  resolvePositions(virtual, out)
  let minY = Infinity
  for (const y of out.values()) if (y < minY) minY = y
  const offset = startY - minY
  for (const [key, y] of out) out.set(key, Math.round(y + offset))
  return out
}
