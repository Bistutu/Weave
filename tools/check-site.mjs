#!/usr/bin/env node
/**
 * Verify, stage, or locally preview Weave's static website & docs bundle (site/dist).
 *
 * Usage:
 *   node tools/check-site.mjs                                    # Verify site/dist integrity
 *   node tools/check-site.mjs --stage _site                      # Verify and stage for GitHub Pages
 *   node tools/check-site.mjs --stage _site --cname weave.app    # Stage with CNAME
 *   node tools/check-site.mjs --serve --port 4173 --base /weave  # Local preview (root or subpath)
 */

import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_SITE_DIR = join(ROOT, 'site', 'dist')

const REQUIRED_FILES = [
  'index.html',
  'docs.html',
  'site.css',
  'assets/ui-tokens.css',
  'assets/brand.svg',
]

const SYNC_PAIRS = [
  { site: 'assets/ui-tokens.css', source: join(ROOT, 'web', 'src', 'ui-tokens.css') },
  { site: 'assets/brand.svg', source: join(ROOT, 'web', 'public', 'brand.svg') },
]

const RELEASE_START = '<!-- release-downloads:start -->'
const RELEASE_END = '<!-- release-downloads:end -->'

const EXTERNAL_SCHEME = /^(?:https?:|mailto:|tel:|data:|javascript:|blob:)/i
const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i

const IGNORED_STAGE_NAMES = new Set(['.DS_Store', 'Thumbs.db'])

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff2': 'font/woff2',
}

function parseArgs(argv) {
  const options = {
    dir: DEFAULT_SITE_DIR,
    stage: null,
    cname: '',
    serve: false,
    port: 4173,
    base: '/',
    skipTokenSync: false,
    requirePagesFiles: false,
    noCheck: false,
    json: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    switch (arg) {
      case '--dir':
        options.dir = resolve(argv[++i] ?? '')
        break
      case '--stage':
        options.stage = resolve(argv[++i] ?? '')
        break
      case '--cname':
        options.cname = (argv[++i] ?? '').trim()
        break
      case '--serve':
        options.serve = true
        break
      case '--port':
        options.port = Number.parseInt(argv[++i] ?? '', 10)
        if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
          throw new Error(`Invalid --port value: ${argv[i]}`)
        }
        break
      case '--base':
        options.base = argv[++i] ?? '/'
        break
      case '--skip-token-sync':
        options.skipTokenSync = true
        break
      case '--require-pages-files':
        options.requirePagesFiles = true
        break
      case '--no-check':
        options.noCheck = true
        break
      case '--json':
        options.json = true
        break
      case '-h':
      case '--help':
        printHelp()
        process.exit(0)
        break
      default:
        throw new Error(`Unknown argument: ${arg}`)
    }
  }

  if (!options.cname && process.env.SITE_CNAME) {
    options.cname = process.env.SITE_CNAME.trim()
  }

  return options
}

function printHelp() {
  console.log(`Usage: node tools/check-site.mjs [options]

Options:
  --dir <path>            Static site directory to verify (default: site/dist)
  --stage <dest>          Verify and stage clean GitHub Pages artifact into <dest>
  --cname <domain>        Write validated CNAME into staged artifact (or use SITE_CNAME env)
  --serve                 Start a local loopback HTTP preview server for site/dist
  --port <number>         Port for --serve (default: 4173)
  --base <prefix>         URL subpath prefix for --serve, e.g. /weave (default: /)
  --skip-token-sync       Skip byte-equality checks against web/src and web/public
  --require-pages-files   Fail if .nojekyll or 404.html is missing in source dir
  --no-check              Skip verification before --serve
  --json                  Output verification report as JSON
`)
}

function walkFiles(dir) {
  const results = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...walkFiles(full))
    } else if (entry.isFile()) {
      results.push(full)
    }
  }
  return results.sort()
}

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '')
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function isWithinRoot(rootDir, targetPath) {
  const normalizedRoot = rootDir.endsWith(sep) ? rootDir : rootDir + sep
  return targetPath === rootDir || targetPath.startsWith(normalizedRoot)
}

function checkLocalRef(siteDir, sourceFile, rawRef, attrName, errors) {
  const ref = rawRef.trim()
  if (!ref || ref.startsWith('#') || ref.startsWith('?') || EXTERNAL_SCHEME.test(ref)) {
    return
  }

  const relSource = relative(siteDir, sourceFile)

  if (ref.startsWith('//')) {
    errors.push(`${relSource}: ${attrName}="${ref}" uses protocol-relative URL (use explicit https:// or relative path)`)
    return
  }

  if (ref.startsWith('/')) {
    errors.push(
      `${relSource}: ${attrName}="${ref}" uses a root-absolute path which breaks GitHub Pages /<repo>/ subpaths (use a relative path instead)`,
    )
    return
  }

  const cleanRef = ref.split('#')[0].split('?')[0]
  if (!cleanRef) return

  let decodedRef = cleanRef
  try {
    decodedRef = decodeURIComponent(cleanRef)
  } catch {
    errors.push(`${relSource}: ${attrName}="${ref}" contains invalid percent-encoding`)
    return
  }

  const target = resolve(dirname(sourceFile), decodedRef)
  if (!isWithinRoot(siteDir, target)) {
    errors.push(`${relSource}: ${attrName}="${ref}" escapes site directory`)
    return
  }

  let stat = statSync(target, { throwIfNoEntry: false })
  if (stat?.isDirectory()) {
    stat = statSync(join(target, 'index.html'), { throwIfNoEntry: false })
  }

  if (!stat?.isFile() || stat.size === 0) {
    errors.push(`${relSource}: broken local reference ${attrName}="${ref}"`)
  }
}

function extractHtmlReferences(html) {
  const cleaned = stripHtmlComments(html)
  const refs = []
  const attrPattern = /\b(href|src|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi
  for (const match of cleaned.matchAll(attrPattern)) {
    const attr = match[1].toLowerCase()
    const value = (match[2] ?? match[3] ?? '').trim()
    if (!value) continue
    if (attr === 'srcset') {
      for (const candidate of value.split(',')) {
        const url = candidate.trim().split(/\s+/)[0]
        if (url) refs.push({ attr, value: url })
      }
    } else {
      refs.push({ attr, value })
    }
  }
  return refs
}

function extractCssUrls(css) {
  const cleaned = stripCssComments(css)
  const urls = []
  const urlPattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)/gi
  for (const match of cleaned.matchAll(urlPattern)) {
    const value = (match[1] ?? match[2] ?? match[3] ?? '').trim()
    if (value) urls.push(value)
  }
  return urls
}

const STALE_COPY_PATTERNS = [
  { pattern: /\bSchema\s+v13\b/i, label: 'stale "Schema v13" (current schema is v14)' },
  { pattern: /user_version\s*=\s*13\b/i, label: 'stale "user_version = 13" (current schema is 14)' },
  { pattern: /\b256-step\s+SSE\b/i, label: 'stale "256-step SSE" (current SSE ring buffer is 4096)' },
  { pattern: /256\s*步\s*SSE/, label: 'stale "256 步 SSE" (current SSE ring buffer is 4096)' },
  { pattern: /\bMCP\s+v2\b/i, label: 'stale "MCP v2" (current standard is Weave Agent Standard v1.0.0)' },
  { pattern: /\b(?:9|10)\s+core\b/i, label: 'stale core tool count (current standard has 15 core weave_* tools)' },
  { pattern: /(?:9|10)\s*(?:个)?核心/, label: 'stale Chinese core tool count (current standard has 15 core weave_* tools)' },
]

function checkStaleContractCopy(relPath, content, errors) {
  for (const rule of STALE_COPY_PATTERNS) {
    if (rule.pattern.test(content)) {
      errors.push(`${relPath}: contains ${rule.label}`)
    }
  }
}

function verifyContractManifest(errors) {
  const contractPath = join(ROOT, 'contracts', 'agent-contract.json')
  if (!existsSync(contractPath)) {
    errors.push('Missing contracts/agent-contract.json (regenerate with: go run . mcp schema > contracts/agent-contract.json)')
    return
  }
  let manifest
  try {
    manifest = JSON.parse(readFileSync(contractPath, 'utf8'))
  } catch (error) {
    errors.push(`Invalid JSON in contracts/agent-contract.json: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  if (!manifest || typeof manifest !== 'object') {
    errors.push('contracts/agent-contract.json must be a JSON object')
    return
  }
  if (manifest.standardVersion !== '1.0.0') {
    errors.push(`contracts/agent-contract.json standardVersion=${JSON.stringify(manifest.standardVersion)}, expected "1.0.0"`)
  }
  if (manifest.schemaVersion !== 14) {
    errors.push(`contracts/agent-contract.json schemaVersion=${JSON.stringify(manifest.schemaVersion)}, expected 14`)
  }
  if (manifest.serverName !== 'weave') {
    errors.push(`contracts/agent-contract.json serverName=${JSON.stringify(manifest.serverName)}, expected "weave"`)
  }
  if (manifest.limits?.sseRingSize !== 4096) {
    errors.push(`contracts/agent-contract.json limits.sseRingSize=${JSON.stringify(manifest.limits?.sseRingSize)}, expected 4096`)
  }
  const counts = [
    ['tools', 22],
    ['resources', 6],
    ['prompts', 4],
    ['clients', 6],
    ['errors', 14],
  ]
  for (const [key, want] of counts) {
    const got = Array.isArray(manifest[key]) ? manifest[key].length : -1
    if (got !== want) {
      errors.push(`contracts/agent-contract.json ${key}.length=${got}, expected ${want}`)
    }
  }
}

export function validateCname(domain) {
  const trimmed = domain.trim()
  if (!DOMAIN_PATTERN.test(trimmed)) {
    throw new Error(
      `Invalid CNAME domain "${domain}". Provide a bare hostname such as "weave.example.com" (no protocol, path, or spaces).`,
    )
  }
  return trimmed
}

export function verifySite(siteDir, options = {}) {
  const errors = []
  const warnings = []

  const dirStat = statSync(siteDir, { throwIfNoEntry: false })
  if (!dirStat?.isDirectory()) {
    throw new Error(`Site directory not found: ${siteDir}`)
  }

  // 1. Required core files
  for (const rel of REQUIRED_FILES) {
    const full = join(siteDir, rel)
    const stat = statSync(full, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size === 0) {
      errors.push(`Missing or empty required file: ${rel}`)
    }
  }

  // 2. Byte-identical asset sync checks
  if (!options.skipTokenSync) {
    for (const pair of SYNC_PAIRS) {
      const sitePath = join(siteDir, pair.site)
      if (!existsSync(sitePath)) continue
      if (!existsSync(pair.source)) {
        errors.push(`Source asset missing for sync check: ${relative(ROOT, pair.source)}`)
        continue
      }
      const siteBytes = readFileSync(sitePath)
      const sourceBytes = readFileSync(pair.source)
      if (!siteBytes.equals(sourceBytes)) {
        errors.push(
          `Asset drift: site/dist/${pair.site} is not byte-identical to ${relative(ROOT, pair.source)}`,
        )
      }
    }
  }

  // 3. Release download marker contract in index.html (used by tools/stage-site-release.py)
  const indexPath = join(siteDir, 'index.html')
  if (existsSync(indexPath)) {
    const indexHtml = readFileSync(indexPath, 'utf8')
    const startCount = indexHtml.split(RELEASE_START).length - 1
    const endCount = indexHtml.split(RELEASE_END).length - 1
    if (startCount !== 1 || endCount !== 1) {
      errors.push(
        `index.html must contain "${RELEASE_START}" and "${RELEASE_END}" exactly once (found start=${startCount}, end=${endCount})`,
      )
    } else if (indexHtml.indexOf(RELEASE_START) > indexHtml.indexOf(RELEASE_END)) {
      errors.push(`index.html has "${RELEASE_END}" before "${RELEASE_START}"`)
    }
  }

  // 4. Optional Pages files (.nojekyll, 404.html)
  const hasNojekyll = existsSync(join(siteDir, '.nojekyll'))
  const has404 = existsSync(join(siteDir, '404.html'))
  if (!hasNojekyll) {
    const msg = 'site/dist/.nojekyll is missing (staging will auto-create it, committing it is recommended)'
    if (options.requirePagesFiles) errors.push(msg)
    else warnings.push(msg)
  }
  if (!has404) {
    const msg = 'site/dist/404.html is missing (recommended for clean GitHub Pages 404 handling)'
    if (options.requirePagesFiles) errors.push(msg)
    else warnings.push(msg)
  }

  // 5. Walk all files: check HTML references, CSS url(), and JS syntax
  const files = walkFiles(siteDir)
  let totalBytes = 0
  let htmlFiles = 0
  let cssFiles = 0
  let jsFiles = 0
  let checkedRefs = 0

  for (const file of files) {
    const stat = statSync(file)
    totalBytes += stat.size
    const ext = extname(file).toLowerCase()
    const rel = relative(siteDir, file)

    if (ext === '.html') {
      htmlFiles += 1
      const html = readFileSync(file, 'utf8')
      for (const ref of extractHtmlReferences(html)) {
        checkedRefs += 1
        checkLocalRef(siteDir, file, ref.value, ref.attr, errors)
      }
      checkStaleContractCopy(rel, html, errors)
    } else if (ext === '.css') {
      cssFiles += 1
      const css = readFileSync(file, 'utf8')
      for (const url of extractCssUrls(css)) {
        checkedRefs += 1
        checkLocalRef(siteDir, file, url, 'url', errors)
      }
    } else if (ext === '.js' || ext === '.mjs') {
      jsFiles += 1
      try {
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })
      } catch (error) {
        const stderr = error.stderr?.toString('utf8').trim() || error.message
        errors.push(`JavaScript syntax error in ${rel}: ${stderr}`)
      }
      const source = readFileSync(file, 'utf8')
      checkStaleContractCopy(rel, source, errors)
    }
  }

  // 6. Contract manifest integrity check (single source of truth in contracts/agent-contract.json)
  if (!options.skipTokenSync) {
    verifyContractManifest(errors)
  }

  const report = {
    siteDir: relative(ROOT, siteDir) || '.',
    ok: errors.length === 0,
    files: files.length,
    htmlFiles,
    cssFiles,
    jsFiles,
    checkedRefs,
    totalBytes,
    hasNojekyll,
    has404,
    warnings,
    errors,
  }

  return report
}

export function stageSite(siteDir, destDir, cname = '') {
  const resolvedSite = resolve(siteDir)
  const resolvedDest = resolve(destDir)
  if (resolvedDest === ROOT || resolvedDest === resolvedSite || isWithinRoot(resolvedDest, resolvedSite)) {
    throw new Error(`Unsafe staging destination: ${resolvedDest}`)
  }

  const validatedCname = cname ? validateCname(cname) : ''

  rmSync(resolvedDest, { recursive: true, force: true })
  mkdirSync(resolvedDest, { recursive: true })

  cpSync(resolvedSite, resolvedDest, {
    recursive: true,
    filter: (src) => {
      const rel = relative(resolvedSite, src)
      if (!rel) return true
      const parts = rel.split(sep)
      for (const part of parts) {
        if (IGNORED_STAGE_NAMES.has(part)) return false
        if (part.startsWith('.release-')) return false
        if (part.endsWith('.tmp')) return false
      }
      return true
    },
  })

  const nojekyllPath = join(resolvedDest, '.nojekyll')
  if (!existsSync(nojekyllPath)) {
    writeFileSync(nojekyllPath, '', 'utf8')
  }

  if (validatedCname) {
    writeFileSync(join(resolvedDest, 'CNAME'), `${validatedCname}\n`, 'utf8')
  }

  const stagedFiles = walkFiles(resolvedDest)
  return {
    destDir: resolvedDest,
    fileCount: stagedFiles.length,
    nojekyll: existsSync(nojekyllPath),
    cname: validatedCname || null,
  }
}

function normalizeBasePrefix(base) {
  const trimmed = base.trim()
  if (!trimmed || trimmed === '/') return ''
  const withLead = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
  return withLead.replace(/\/+$/, '')
}

function serveSite(siteDir, port, base) {
  const prefix = normalizeBasePrefix(base)
  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
    let pathname = reqUrl.pathname

    if (prefix) {
      if (pathname === prefix) {
        res.writeHead(302, { Location: `${prefix}/${reqUrl.search}` }).end()
        return
      }
      if (!pathname.startsWith(`${prefix}/`)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(`Not found (preview mounted at ${prefix}/)\n`)
        return
      }
      pathname = pathname.slice(prefix.length)
    }

    let decoded
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      res.writeHead(400).end('Bad Request')
      return
    }

    const relPath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
    let target = resolve(siteDir, relPath)
    if (!isWithinRoot(siteDir, target)) {
      res.writeHead(403).end('Forbidden')
      return
    }

    let stat = statSync(target, { throwIfNoEntry: false })
    if (stat?.isDirectory()) {
      target = join(target, 'index.html')
      stat = statSync(target, { throwIfNoEntry: false })
    }

    if (!stat?.isFile()) {
      const notFound = join(siteDir, '404.html')
      if (existsSync(notFound)) {
        res.writeHead(404, { 'Content-Type': MIME_TYPES['.html'] }).end(readFileSync(notFound))
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 Not Found\n')
      }
      return
    }

    const mime = MIME_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': mime }).end(readFileSync(target))
  })

  server.listen(port, '127.0.0.1', () => {
    const addr = server.address()
    const actualPort = typeof addr === 'object' && addr ? addr.port : port
    const url = `http://127.0.0.1:${actualPort}${prefix}/`
    console.log(`Weave site preview serving ${siteDir}`)
    console.log(`  Landing: ${url}`)
    console.log(`  Docs:    ${url}docs.html`)
    console.log('Press Ctrl+C to stop.')
  })

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => {
      server.close(() => process.exit(0))
      server.closeAllConnections()
    })
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2))

  if (!options.noCheck) {
    const report = verifySite(options.dir, {
      skipTokenSync: options.skipTokenSync,
      requirePagesFiles: options.requirePagesFiles,
    })

    if (options.json) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      const kib = (report.totalBytes / 1024).toFixed(1)
      console.log(
        `Site check (${report.siteDir}): ${report.files} files (${kib} KiB), ` +
          `${report.htmlFiles} HTML, ${report.cssFiles} CSS, ${report.jsFiles} JS, ${report.checkedRefs} refs verified.`,
      )
      for (const warning of report.warnings) {
        console.warn(`WARN: ${warning}`)
      }
      for (const error of report.errors) {
        console.error(`ERROR: ${error}`)
      }
    }

    if (!report.ok) {
      process.exitCode = 1
      return
    }
  }

  if (options.stage) {
    const staged = stageSite(options.dir, options.stage, options.cname)
    const stageReport = verifySite(staged.destDir, {
      skipTokenSync: true,
      requirePagesFiles: false,
    })
    if (!stageReport.ok || !staged.nojekyll) {
      for (const error of stageReport.errors) {
        console.error(`STAGE ERROR: ${error}`)
      }
      process.exitCode = 1
      return
    }
    console.log(
      `Staged GitHub Pages artifact at ${staged.destDir} ` +
        `(${staged.fileCount} files, .nojekyll=${staged.nojekyll}, CNAME=${staged.cname ?? 'none'}).`,
    )
  }

  if (options.serve) {
    serveSite(options.stage ?? options.dir, options.port, options.base)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
