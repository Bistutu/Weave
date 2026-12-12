import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { buildFrontend, measureStartupScripts, startupScriptBudget } from '../tools/build-frontend.mjs'

function fixture(t: { after: (cleanup: () => void) => void }) {
  const directory = mkdtempSync(join(tmpdir(), 'parallel-frontend-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const destination = join(directory, 'dist')
  const script = () => readFileSync(join(destination, 'assets', 'main.js'), 'utf8')
  return { directory, destination, script }
}

function writeBuild(output: string, script: string) {
  mkdirSync(join(output, 'assets'), { recursive: true })
  writeFileSync(join(output, 'index.html'), '<script type="module" src="/assets/main.js"></script>')
  writeFileSync(join(output, 'assets', 'main.js'), script)
}

test('measures the entry and module preloads once, excluding styles and lazy scripts', t => {
  const { destination } = fixture(t)
  const entry = 'import { runtime } from "./runtime.js"; console.log(runtime)'
  const runtime = 'export const runtime = 42'
  writeBuild(destination, entry)
  writeFileSync(join(destination, 'index.html'), `
    <script type="module" src="/assets/main.js"></script>
    <link rel="modulepreload" href="/assets/runtime.js">
    <link rel="modulepreload" href="/assets/runtime.js">
    <link rel="stylesheet" href="/assets/main.css">
  `)
  writeFileSync(join(destination, 'assets', 'runtime.js'), runtime)
  writeFileSync(join(destination, 'assets', 'main.css'), 'body { color: #333 }')
  writeFileSync(join(destination, 'assets', 'editor.js'), 'export const editor = true')

  const entryBytes = gzipSync(entry).length
  const runtimeBytes = gzipSync(runtime).length
  assert.deepEqual(measureStartupScripts(destination), {
    scripts: [
      { path: '/assets/main.js', gzipBytes: entryBytes },
      { path: '/assets/runtime.js', gzipBytes: runtimeBytes },
    ],
    gzipBytes: entryBytes + runtimeBytes,
    budgetBytes: startupScriptBudget,
  })
})

test('publishes a complete frontend directory and removes the working copy', async t => {
  const { directory, destination, script } = fixture(t)
  writeBuild(destination, 'export const release = 1')
  writeFileSync(join(destination, 'old.js'), 'old asset')
  await buildFrontend(destination, async (output: string) => {
    assert.equal(script(), 'export const release = 1')
    writeBuild(output, 'export const release = 2')
  })
  assert.equal(script(), 'export const release = 2')
  assert.deepEqual(readdirSync(destination).sort(), ['assets', 'index.html'])
  assert.deepEqual(readdirSync(directory), ['dist'])
})

test('keeps the previous frontend when the compiler stops or publishes incomplete files', async t => {
  const { directory, destination, script } = fixture(t)
  writeBuild(destination, 'export const release = 1')
  await assert.rejects(buildFrontend(destination, async (output: string) => {
    mkdirSync(output)
    writeFileSync(join(output, 'index.html'), '')
    throw new Error('interrupted build')
  }), /interrupted build/)
  for (const entry of ['', '<link rel="modulepreload" href="/assets/main.js">',
    '<script type="module" src="/assets/main.js"></script>']) {
    await assert.rejects(buildFrontend(destination, async (output: string) => {
      mkdirSync(output)
      writeFileSync(join(output, 'index.html'), entry)
    }), /前端产物缺少/)
    assert.equal(script(), 'export const release = 1')
  }
  assert.deepEqual(readdirSync(directory), ['dist'])
})

test('keeps the previous frontend when staged startup scripts exceed the budget', async t => {
  const { directory, destination, script } = fixture(t)
  writeBuild(destination, 'export const release = 1')
  const payload = randomBytes(startupScriptBudget + 2048).toString('base64')
  await assert.rejects(buildFrontend(destination, async (output: string) => {
    writeBuild(output, `export const payload = "${payload}"`)
    assert.ok(measureStartupScripts(output).gzipBytes > startupScriptBudget)
  }), /首屏入口脚本.*66560/)
  assert.equal(script(), 'export const release = 1')
  assert.deepEqual(readdirSync(directory), ['dist'])
})

test('recovers a complete output left in a terminated publication', async t => {
  const { directory, destination, script } = fixture(t)
  const interrupted = join(directory, '.parallel-frontend-dist-2147483000-AAAAAA')
  writeBuild(join(interrupted, 'previous'), 'export const release = 3')
  const unrelated = join(directory, '.parallel-frontend-another-2147483000-BBBBBB')
  mkdirSync(unrelated)
  await assert.rejects(buildFrontend(destination, async () => {
    assert.equal(script(), 'export const release = 3')
    throw new Error('retry stopped')
  }), /retry stopped/)
  assert.equal(script(), 'export const release = 3')
  assert.deepEqual(readdirSync(directory).sort(), ['.parallel-frontend-another-2147483000-BBBBBB', 'dist'])
})

test('isolates a concurrent build until its own output is complete', async t => {
  const { directory, destination, script } = fixture(t)
  writeBuild(destination, 'export const release = 1')
  let releaseSlow!: () => void
  const ready = new Promise<void>(resolve => { releaseSlow = resolve })
  const slow = buildFrontend(destination, async (output: string) => {
    await ready
    writeBuild(output, 'export const release = 3')
  })
  try {
    await buildFrontend(destination, async (output: string) => {
      writeBuild(output, 'export const release = 2')
    })
    assert.equal(script(), 'export const release = 2')
  } finally {
    releaseSlow()
    await slow
  }
  assert.equal(script(), 'export const release = 3')
  assert.deepEqual(readdirSync(directory), ['dist'])
})

test('a termination during Vite output preserves the complete build and clears staging', { timeout: 5000 }, async t => {
  const { directory, destination, script } = fixture(t)
  writeBuild(destination, 'export const release = 1')
  const source = `
    import { mkdirSync, writeFileSync } from 'node:fs'
    import { join } from 'node:path'
    import { buildFrontend } from ${JSON.stringify(new URL('../tools/build-frontend.mjs', import.meta.url).href)}

    await buildFrontend(process.argv[1], async output => {
      mkdirSync(output)
      writeFileSync(join(output, 'index.html'), '')
      console.log('writing')
      await new Promise(resolve => setTimeout(resolve, 10_000))
    })
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', source, destination],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = once(child, 'close')
  try {
    const [message] = await Promise.race([
      once(child.stdout, 'data'),
      closed.then(() => { throw new Error('The build exited before it wrote the staged entry') }),
    ])
    assert.match(message.toString(), /writing/)
    assert.equal(script(), 'export const release = 1')
    child.kill('SIGTERM')
    assert.deepEqual(await closed, [null, 'SIGTERM'])
    assert.deepEqual(readdirSync(directory), ['dist'])
    assert.equal(script(), 'export const release = 1')
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }
})
