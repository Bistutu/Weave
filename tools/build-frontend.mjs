import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'

const stageOwner = /^([1-9]\d*)-[A-Za-z0-9]{6}$/
export const startupScriptBudget = 65 * 1024

function processExists(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

function recoverPrevious(previous, destination) {
  if (!existsSync(previous) || existsSync(destination)) return
  try {
    renameSync(previous, destination)
  } catch (error) {
    if (existsSync(previous) && !existsSync(destination)) throw error
  }
}

function removeStage(stage) {
  rmSync(stage, { recursive: true, force: true, maxRetries: 2 })
}

function recoverInterruptedBuild(destination, prefix) {
  const parent = dirname(destination)
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue
    const owner = stageOwner.exec(entry.name.slice(prefix.length))
    if (!owner || processExists(Number(owner[1]))) continue
    const stage = join(parent, entry.name)
    recoverPrevious(join(stage, 'previous'), destination)
    removeStage(stage)
  }
}

function validateOutput(output, document = 'index.html') {
  const html = readFileSync(join(output, document), 'utf8')
  if (!/<script\b[^>]*\bsrc\s*=\s*["']\/assets\/[^"'?#]+\.js["']/.test(html)) {
    throw new Error('前端产物缺少 JavaScript 入口。')
  }
  const references = new Set(Array.from(html.matchAll(/\b(?:src|href)\s*=\s*["'](\/assets\/[^"'?#]+)["']/g), match => match[1]))
  for (const reference of references) {
    const file = reference.includes('\\') || reference.split('/').includes('..')
      ? undefined : statSync(join(output, reference.slice(1)), { throwIfNoEntry: false })
    if (!file?.isFile() || file.size === 0) throw new Error(`前端产物缺少完整文件 ${reference}`)
  }
  return references
}

export function measureStartupScripts(output) {
  const scripts = []
  let gzipBytes = 0
  for (const path of validateOutput(output)) {
    if (!path.endsWith('.js')) continue
    const bytes = gzipSync(readFileSync(join(output, path.slice(1)))).length
    gzipBytes += bytes
    scripts.push({ path, gzipBytes: bytes })
  }
  return { scripts, gzipBytes, budgetBytes: startupScriptBudget }
}

export function measureStartupAssets(output, document = 'index.html') {
  const scripts = []
  const styles = []
  let scriptGzipBytes = 0
  let styleGzipBytes = 0
  for (const path of validateOutput(output, document)) {
    const bytes = gzipSync(readFileSync(join(output, path.slice(1)))).length
    if (path.endsWith('.js')) {
      scriptGzipBytes += bytes
      scripts.push({ path, gzipBytes: bytes })
    } else if (path.endsWith('.css')) {
      styleGzipBytes += bytes
      styles.push({ path, gzipBytes: bytes })
    }
  }
  return {
    scripts,
    styles,
    scriptGzipBytes,
    styleGzipBytes,
    totalGzipBytes: scriptGzipBytes + styleGzipBytes,
    budgetBytes: startupScriptBudget,
  }
}

function checkStartupBudget({ gzipBytes, budgetBytes }) {
  if (gzipBytes >= budgetBytes) {
    throw new Error(`首屏入口脚本的 gzip 体积须小于 ${budgetBytes} 字节，实际为 ${gzipBytes} 字节。`)
  }
}

export async function compileBrowserPages(outDir, options = {}) {
  const { build } = await import('vite')
  const web = resolve(import.meta.dirname, '../web')
  // Keep the workspace's compressed entry intact while giving native settings an independent entry.
  for (const document of ['index.html', 'settings.html']) {
    await build({
      ...options,
      build: {
        ...options.build,
        outDir,
        emptyOutDir: document === 'index.html',
        reportCompressedSize: false,
        rolldownOptions: { input: resolve(web, document) },
      },
    })
    validateOutput(outDir, document)
  }
}

export async function buildFrontend(destination, compile) {
  const prefix = '.parallel-frontend-' + basename(destination) + '-'
  recoverInterruptedBuild(destination, prefix)
  const stage = mkdtempSync(join(dirname(destination), prefix + process.pid + '-'))
  const output = join(stage, 'output')
  const previous = join(stage, 'previous')
  let published = false

  function cleanup() {
    // A build interrupted during publication can still recover the last complete output.
    if (published || !existsSync(previous)) removeStage(stage)
  }
  function stop(signal) {
    try { cleanup() }
    finally {
      process.removeAllListeners(signal)
      process.kill(process.pid, signal)
    }
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    await compile(output)
    checkStartupBudget(measureStartupScripts(output))
    try {
      renameSync(destination, previous)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    try {
      renameSync(output, destination)
      published = true
    } catch (error) {
      recoverPrevious(previous, destination)
      throw error
    }
  } finally {
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
    cleanup()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const output = resolve(import.meta.dirname, '../web/dist')
  if (process.argv[2] === '--check-startup') {
    const measurement = measureStartupScripts(output)
    const assets = measureStartupAssets(output)
    console.log(JSON.stringify({ ...measurement, assets }, null, 2))
    try { checkStartupBudget(measurement) }
    catch (error) {
      console.error(error.message)
      process.exitCode = 1
    }
  } else {
    await buildFrontend(output, compileBrowserPages)
  }
}
