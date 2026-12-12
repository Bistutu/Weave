import { resolve } from 'node:path'
import { RUNTIME_MODULE_ID } from 'rolldown'
import { compileBrowserPages } from '../build-frontend.mjs'

const compilerModules = new Set([RUNTIME_MODULE_ID, '\0vite/preload-helper.js'])

export function compilerChunks(bundle) {
  return Object.values(bundle)
    .filter(chunk => chunk.type === 'chunk' && chunk.moduleIds.length === 1 && compilerModules.has(chunk.moduleIds[0]))
    .map(chunk => chunk.fileName)
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const outDir = process.argv[2]
  const compilerFiles = new Set()
  await compileBrowserPages(resolve(outDir), {
    build: { sourcemap: 'hidden' },
    plugins: [{
      name: 'parallel-coverage-compiler-chunks',
      generateBundle(_options, bundle) {
        for (const file of compilerChunks(bundle)) compilerFiles.add(file)
        this.emitFile({
          type: 'asset',
          fileName: 'coverage-compiler-chunks.json',
          source: JSON.stringify([...compilerFiles]),
        })
      },
    }],
  })
}
