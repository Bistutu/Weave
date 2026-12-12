import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const root = resolve(import.meta.dirname, '../..')
export const appSource = path => /^web\/src\/.*\.(ts|vue)$/.test(path)
export const readJSON = async file => JSON.parse(await readFile(file, 'utf8'))
const hash = source => createHash('sha256').update(source).digest('hex')

export async function checkedBuild(mapped, binary) {
  const assets = join(mapped, 'assets')
  const executable = await readFile(binary)
  const bundles = new Map()
  const mappedSources = new Set()
  const unmappedCompilerChunks = []
  const compilerChunks = new Set(await readJSON(join(mapped, 'coverage-compiler-chunks.json')).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  }))
  for (const asset of (await readdir(assets)).filter(name => name.endsWith('.js'))) {
    const absolute = join(assets, asset)
    const source = await readFile(absolute, 'utf8')
    if (!executable.includes(Buffer.from(source))) throw new Error('Generated script is missing from the tested service ' + asset)
    const sourceMap = await readJSON(absolute + '.map').catch(error => {
      if (error.code === 'ENOENT' && compilerChunks.has('assets/' + asset)) return undefined
      throw error
    })
    const entry = { url: pathToFileURL(absolute).href, source, sourceMap, sha256: hash(source), includesAppSource: false }
    bundles.set(asset, entry)
    if (sourceMap === undefined) {
      unmappedCompilerChunks.push(asset)
      continue
    }
    for (const [index, name] of sourceMap.sources.entries()) {
      const file = resolve(assets, sourceMap.sourceRoot ?? '', name)
      const path = relative(root, file)
      if (appSource(path)) {
        if (sourceMap.sourcesContent[index] !== await readFile(file, 'utf8')) {
          throw new Error('Source map content differs from the current file ' + path)
        }
        entry.includesAppSource = true
        mappedSources.add(path)
      }
      sourceMap.sources[index] = pathToFileURL(file).href
    }
    delete sourceMap.sourceRoot
  }
  if (!mappedSources.size) throw new Error('No application sources found in the generated maps.')
  return { bundles, mappedSources, unmappedCompilerChunks, serviceSha256: hash(executable) }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [mapped, binary] = process.argv.slice(2)
  const { bundles, mappedSources, serviceSha256 } = await checkedBuild(mapped, binary)
  console.log(JSON.stringify({ serviceSha256, bundleCount: bundles.size, sourceCount: mappedSources.size }, null, 2))
}
