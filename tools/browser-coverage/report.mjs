import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join, resolve, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { appSource, checkedBuild, readJSON, root } from './build.mjs'

const [mapped, indexPath, output, dependencies, binary] = process.argv.slice(2).map(path => resolve(path))
const index = await readJSON(indexPath)
const cases = index.cases
const evidenceRoot = dirname(indexPath)
if (!cases?.length || index.passed !== cases.length || new Set(cases.map(test => test.id)).size !== cases.length) {
  throw new Error('Browser coverage requires a complete, passing test run.')
}

const { bundles, mappedSources, unmappedCompilerChunks, serviceSha256 } = await checkedBuild(mapped, binary)

const { CoverageReport } = createRequire(join(dependencies, 'package.json'))('monocart-coverage-reports')
const coverage = new CoverageReport({
  name: 'Parallel desktop frontend · Chromium JavaScript coverage',
  outputDir: output, baseDir: root, reports: ['v8', 'lcovonly'], sourceFilter: appSource,
  clean: false, logging: 'error', v8Ignore: false,
})
const captured = new Set()
const observed = new Set()
const verified = new Set()
const attempts = new Map()
let documents = 0
for (const { id, capture } of cases) {
  attempts.set(capture.attempt, (attempts.get(capture.attempt) ?? 0) + 1)
  for (const file of capture.files) {
    const path = resolve(evidenceRoot, file.path)
    if (!path.startsWith(evidenceRoot + sep)) throw new Error('Coverage file is outside the evidence directory.')
    const contents = await readFile(path)
    if (createHash('sha256').update(contents).digest('hex') !== file.sha256) {
      throw new Error('Coverage file differs from its checkpoint: ' + file.path)
    }
    const datum = JSON.parse(gunzipSync(contents).toString('utf8'))
    if (datum.id !== id || datum.retry !== capture.retry || datum.segment !== file.segment) {
      throw new Error('Coverage file does not match the completed browser case: ' + file.path)
    }
    if (datum.documents && !datum.scripts.length) throw new Error('No matching JavaScript captured for ' + file.path)
    if (datum.scripts.length) captured.add(id)
    documents += datum.documents
    const entries = []
    for (const { asset, functions, sha256 } of datum.scripts) {
      const bundle = bundles.get(asset)
      if (bundle?.sha256 !== sha256) throw new Error('Browser script and source map build differ for ' + asset)
      verified.add(asset)
      if (!bundle.includesAppSource) continue
      observed.add(asset)
      entries.push({ url: bundle.url, source: bundle.source, sourceMap: bundle.sourceMap, functions })
    }
    if (entries.length) await coverage.add(entries)
  }
}
if (!observed.size) throw new Error('No Parallel frontend JavaScript was captured.')

// Retain lazy App chunks in the denominator even when the run never fetched them.
const unobserved = []
for (const [asset, bundle] of bundles) {
  if (!bundle.includesAppSource || observed.has(asset)) continue
  unobserved.push(asset)
  await coverage.add([{
    url: bundle.url, source: bundle.source, sourceMap: bundle.sourceMap,
    functions: [{ functionName: '', isBlockCoverage: false,
      ranges: [{ startOffset: 0, endOffset: bundle.source.length, count: 0 }] }],
  }])
}
const result = await coverage.generate()
const files = result.files.map(file => ({ path: file.sourcePath, summary: file.summary })).sort((a, b) => a.path.localeCompare(b.path))
if (!files.length || files.some(file => !appSource(file.path))) throw new Error('Coverage output could not be attributed to application source.')
const vue = files.filter(file => file.path.endsWith('.vue'))
const names = new Set(files.map(file => file.path))
const outsideMaps = (await readdir(join(root, 'web/src'))).map(name => 'web/src/' + name)
  .filter(path => appSource(path) && !mappedSources.has(path)).sort()
const evidence = {
  platform: process.platform, engine: 'Chromium V8', scope: 'production JavaScript mapped to web/src TypeScript and Vue',
  serviceSha256,
  plannedCases: cases.length, casesWithAppJavaScript: captured.size, documents,
  reusedBrowserCases: index.reused, browserAttempts: [...attempts].map(([attempt, count]) => ({ attempt, cases: count })),
  casesWithoutAppJavaScript: cases.filter(test => !captured.has(test.id)).map(({ id, file, titles }) => ({ id, file, titles })),
  verifiedBundles: [...verified].sort(), unmappedCompilerChunks, unobservedAppBundles: unobserved, outsideMaps,
  mappedButNotReported: [...mappedSources].filter(path => !names.has(path)).sort(),
  summary: result.summary, vueComponents: vue.length, files,
}
await writeFile(join(output, 'scope.json'), JSON.stringify(evidence, null, 2) + '\n')
console.log(JSON.stringify({ browserCases: cases.length, appCases: captured.size, documents, vueComponents: vue.length,
  measuredFiles: files.length, summary: result.summary, report: join(output, 'index.html') }, null, 2))
