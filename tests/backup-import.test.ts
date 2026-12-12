import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRenderer, defineComponent } from 'vue'
import { createBackupImporter } from '../web/src/backupImport.ts'
import { createWorkspaceBackup, useWorkspaceBackup } from '../web/src/useWorkspaceBackup.ts'

const receipt = { revision: 8, projects: 3, tasks: 12, images: 1 }
const file = () => new File(['test backup bytes'], '验收.parallel', { lastModified: 100 })

function checkpoints() {
  const saved = new Map<string, string>()
  return {
    get length() { return saved.size },
    key(index: number) { return [...saved.keys()][index] ?? null },
    getItem(key: string) { return saved.get(key) ?? null },
    setItem(key: string, value: string) { saved.set(key, value) },
    removeItem(key: string) { saved.delete(key) },
  }
}

test('retries an uncommitted backup with the same operation ID after checking for a receipt', async context => {
  const observed: { path: string; method?: string; body?: BodyInit | null }[] = []
  context.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    observed.push({ path, method: options.method, body: options.body })
    if (options.method === 'GET') return new Response(null, { status: 204 })
    if (observed.length === 1) throw new TypeError('Connection closed before upload')
    return Response.json(receipt, { status: 201 })
  })
  const storage = checkpoints()
  const importer = createBackupImporter(storage)
  const input = file()
  const signal = new AbortController().signal
  assert.equal('retry' in await importer.importFile(input, signal), true)
  assert.equal(storage.length, 1)
  assert.deepEqual(await importer.importFile(input, signal), { receipt })
  assert.deepEqual(observed.map(operation => operation.method), ['POST', 'GET', 'GET', 'POST'])
  assert.equal(new Set(observed.map(operation => operation.path)).size, 1)
  assert.equal(observed[3].body, input)
  assert.equal(storage.length, 0)
})

test('reuses the saved operation after reopening and reading the same source file', async context => {
  const storage = checkpoints()
  const requests: string[] = []
  const signal = new AbortController().signal
  let unavailable = true
  context.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (options.method === 'GET') return new Response(null, { status: 204 })
    requests.push(path)
    if (unavailable) throw new TypeError('Upload interrupted')
    return Response.json(receipt, { status: 201 })
  })
  await createBackupImporter(storage).importFile(file(), signal)
  const reopened = createBackupImporter(storage)
  assert.deepEqual(await reopened.recover(signal), { receipt: undefined, unresolved: true })
  unavailable = false
  assert.deepEqual(await reopened.importFile(file(), signal), { receipt })
  assert.equal(requests.length, 2)
  assert.equal(requests[0], requests[1])
})

test('resolves an incomplete success response without uploading a second copy', async context => {
  const paths: string[] = []
  const storage = checkpoints()
  context.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    paths.push(path)
    return Response.json(options.method === 'GET' ? receipt : { revision: 8 })
  })
  assert.deepEqual(await createBackupImporter(storage).importFile(file(), new AbortController().signal), { receipt })
  assert.equal(paths.length, 2)
  assert.equal(paths[0], paths[1])
  assert.equal(storage.length, 0)
})

test('keeps the in-window import identity when storage and the workspace notification are unavailable', async context => {
  const signal = new AbortController().signal
  const unavailable = () => { throw new Error('Unavailable') }
  const storage = {
    get length(): number { return unavailable() },
    key: unavailable, getItem: unavailable, setItem: unavailable, removeItem: unavailable,
  }
  const requests: string[] = []
  context.mock.method(globalThis, 'fetch', async (path: string) => {
    requests.push(path)
    return requests.length < 3 ? Response.json({ error: 'Offline' }, { status: 503 }) : Response.json(receipt)
  })
  const importer = createBackupImporter(storage, unavailable)
  const input = file()
  assert.equal('retry' in await importer.importFile(input, signal), true)
  assert.deepEqual(await importer.importFile(input, signal), { receipt })
  assert.equal(requests.length, 3)
  assert.equal(new Set(requests).size, 1)
})

test('a committed operation bound to different bytes requires a new choice', async context => {
  const signal = new AbortController().signal
  const storage = checkpoints()
  const requests: string[] = []
  let conflict = false
  context.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (options.method === 'GET') return new Response(null, { status: 204 })
    requests.push(path)
    if (requests.length === 1) throw new TypeError('Offline')
    if (conflict) return Response.json({ error: '重新选择备份', code: 'backup_import_conflict' }, { status: 409 })
    return Response.json(receipt)
  })
  await createBackupImporter(storage).importFile(file(), signal)
  conflict = true
  const importer = createBackupImporter(storage)
  assert.deepEqual(await importer.importFile(file(), signal), { retry: false, error: '重新选择备份' })
  assert.equal(requests[0], requests[1])
  assert.equal(storage.length, 0)
  conflict = false
  assert.deepEqual(await importer.importFile(file(), signal), { receipt })
  assert.notEqual(requests[2], requests[1])
})

const preparedURL = '/api/backup/' + 'a'.repeat(32)

function chooseBackup(view: ReturnType<typeof createWorkspaceBackup>, source: File) {
  const field = { files: [source], value: source.name }
  view.chooseFile({ target: field } as unknown as Event)
  assert.equal(field.value, '')
}

test('starts only one save and keeps the selected import while saving', async context => {
  const prepared = Promise.withResolvers<Response>()
  const fetch = context.mock.method(globalThis, 'fetch', () => prepared.promise)
  const downloaded: string[] = []
  const view = createWorkspaceBackup(undefined, url => downloaded.push(url))
  const selected = file()
  chooseBackup(view, selected)
  const pending = view.transferBackup('save')
  assert.equal(view.pending.value, 'save')
  chooseBackup(view, new File(['another backup'], '另一份.parallel'))
  await view.transferBackup('save')
  await view.transferBackup('import')
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(view.selectedFile.value, selected)
  prepared.resolve(Response.json({ url: preparedURL }))
  await pending
  assert.deepEqual(downloaded, [preparedURL])
  assert.equal(view.notice.value, '备份已生成。')
  assert.equal(view.pending.value, undefined)
})

test('rejects a download address outside the prepared backup route', async context => {
  context.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json({ url: 'https://example.invalid/backup' })))
  const download = context.mock.fn()
  const view = createWorkspaceBackup(undefined, download)
  await view.transferBackup('save')
  assert.equal(download.mock.callCount(), 0)
  assert.match(view.error.value, /备份下载地址无效/)
  assert.equal(view.notice.value, '')
  assert.equal(view.pending.value, undefined)
})

test('closing settings suppresses a late backup download and its feedback', async context => {
  const prepared = Promise.withResolvers<Response>()
  let signal: AbortSignal | null | undefined
  const fetch = context.mock.method(globalThis, 'fetch', (_path: string, options: RequestInit) => {
    signal = options.signal
    return prepared.promise
  })
  const download = context.mock.fn()
  const view = createWorkspaceBackup(undefined, download)
  const saving = view.transferBackup('save')
  view.dispose()
  assert.equal(signal?.aborted, true)
  prepared.resolve(Response.json({ url: preparedURL }))
  await saving
  assert.equal(download.mock.callCount(), 0)
  assert.equal(view.error.value, '')
  assert.equal(view.notice.value, '')
  await view.transferBackup('save')
  await view.recoverImport()
  assert.equal(fetch.mock.callCount(), 1)
})

test('a late import recovery cannot replace a file chosen while settings checks the receipt', async context => {
  const storage = checkpoints()
  const id = '20000000-0000-0000-0000-000000000001'
  storage.setItem('parallel.backupImport.' + id, JSON.stringify({ name: '上一次.parallel', size: 40, modified: 100 }))
  const lookup = Promise.withResolvers<Response>()
  let signal: AbortSignal | null | undefined
  const fetch = context.mock.method(globalThis, 'fetch', (_path: string, options: RequestInit) => {
    signal = options.signal
    return lookup.promise
  })
  const view = createWorkspaceBackup(storage)
  const pending = view.recoverImport()
  await view.recoverImport()
  assert.equal(fetch.mock.callCount(), 1)
  const next = file()
  chooseBackup(view, next)
  assert.equal(signal?.aborted, true)
  lookup.resolve(Response.json(receipt))
  await pending
  assert.equal(view.selectedFile.value, next)
  assert.equal(view.notice.value, '')
  assert.equal(view.error.value, '')
})

test('reports a retry and checks the same operation before considering another upload', async context => {
  const requests: string[] = []
  context.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    requests.push(options.method + ' ' + path)
    if (requests.length < 3) return Response.json({ error: '回执暂不可读' }, { status: 503 })
    return Response.json(receipt)
  })
  const view = createWorkspaceBackup(checkpoints())
  const source = file()
  chooseBackup(view, source)
  await view.transferBackup('import')
  assert.equal(view.retry.value, true)
  assert.match(view.error.value, /导入结果尚未确认/)
  assert.equal(view.selectedFile.value, source)
  await view.transferBackup('import')
  assert.deepEqual(requests.map(request => request.split(' ')[0]), ['POST', 'GET', 'GET'])
  assert.equal(new Set(requests.map(request => request.split(' ')[1])).size, 1)
  assert.equal(view.selectedFile.value, undefined)
  assert.equal(view.retry.value, false)
  assert.equal(view.error.value, '')
  assert.equal(view.notice.value, '已导入 3 个项目、12 项任务和 1 张图片。')
})

test('an empty backup receipt leaves the workspace revision notification alone', async context => {
  const empty = { revision: 8, projects: 0, tasks: 0, images: 0 }
  context.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json(empty)))
  const storage = checkpoints()
  const notice = context.mock.fn()
  const importer = createBackupImporter(storage, notice)
  assert.deepEqual(await importer.importFile(file(), new AbortController().signal), { receipt: empty })
  assert.equal(storage.length, 0)
  assert.equal(notice.mock.callCount(), 0)
  const view = createWorkspaceBackup(storage)
  chooseBackup(view, file())
  await view.transferBackup('import')
  assert.equal(view.notice.value, '这份备份中没有可导入的项目。')
})

test('handles same-file receipt check errors, abort signals, default download, recovery feedback, and composable mounting', async context => {
  const storage = checkpoints()
  const input = file()
  let attempt = 0
  context.mock.method(globalThis, 'fetch', async (_path: string, options: RequestInit) => {
    attempt++
    if (options.signal?.aborted) throw options.signal.reason
    if (attempt === 1) throw new TypeError('offline')
    if (attempt === 2) return new Response(null, { status: 204 })
    if (attempt === 3) throw new TypeError('still offline')
    throw new DOMException('Aborted', 'AbortError')
  })
  const importer = createBackupImporter(storage)
  assert.equal('retry' in await importer.importFile(input, new AbortController().signal), true)
  const retryAgain = await importer.importFile(input, new AbortController().signal)
  assert.equal('retry' in retryAgain && retryAgain.retry, true)
  const aborted = new AbortController()
  const failingAbort = createBackupImporter(storage)
  const firstRun = new AbortController()
  attempt = 0
  await failingAbort.importFile(input, firstRun.signal)
  context.mock.method(globalThis, 'fetch', async () => {
    aborted.abort(new DOMException('Cancelled', 'AbortError'))
    throw aborted.signal.reason
  })
  await assert.rejects(failingAbort.importFile(input, aborted.signal), { name: 'AbortError' })

  // Exercise default downloadBackup, recoverImport receipt/unresolved notices, and save failure.
  const clicks: { href: string; download: string; appended: boolean; removed: boolean }[] = []
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const record = { href: '', download: 'x', appended: false, removed: false }
        return {
          get href() { return record.href }, set href(value: string) { record.href = value },
          get download() { return record.download }, set download(value: string) { record.download = value },
          click() { clicks.push(record) },
          remove() { record.removed = true },
        }
      },
      body: {
        append(node: { href: string }) {
          if (node) (clicks as unknown as { last?: unknown }).last = node
        },
      },
    },
  })
  context.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  let saveCalls = 0
  context.mock.method(globalThis, 'fetch', async () => {
    saveCalls++
    if (saveCalls === 1) return Response.json({ url: preparedURL })
    throw new TypeError('network down')
  })
  const defaultView = createWorkspaceBackup(undefined)
  await defaultView.transferBackup('save')
  assert.equal(clicks.length, 1)
  assert.equal(clicks[0].href, preparedURL)
  assert.equal(clicks[0].download, '')
  assert.equal(clicks[0].removed, true)
  await defaultView.transferBackup('save')
  assert.match(defaultView.error.value, /暂时无法连接/)

  const recoverStorage = checkpoints()
  recoverStorage.setItem('parallel.backupImport.20000000-0000-0000-0000-000000000002',
    JSON.stringify({ name: 'a.parallel', size: 12, modified: 1 }))
  let recoverReply: 'receipt' | 'unresolved' = 'unresolved'
  context.mock.method(globalThis, 'fetch', async () =>
    recoverReply === 'unresolved' ? new Response(null, { status: 204 }) : Response.json(receipt))
  const recovering = createWorkspaceBackup(recoverStorage)
  await recovering.recoverImport()
  assert.match(recovering.notice.value, /尚未确认/)
  recoverReply = 'receipt'
  await recovering.recoverImport()
  assert.equal(recovering.notice.value, '已导入 3 个项目、12 项任务和 1 张图片。')

  // Mount useWorkspaceBackup inside a lightweight custom Vue renderer (with and without localStorage).
  const noop = () => {}
  const renderer = createRenderer({
    patchProp: noop, insert: noop, remove: noop, createElement: () => ({}), createText: () => ({}),
    createComment: () => ({}), setText: noop, setElementText: noop, parentNode: () => null, nextSibling: () => null,
  })
  const previousLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  context.after(() => {
    if (previousLocalStorage) Object.defineProperty(globalThis, 'localStorage', previousLocalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  for (const mode of ['ok', 'throw'] as const) {
    Object.defineProperty(globalThis, 'localStorage', mode === 'ok'
      ? { configurable: true, value: checkpoints() }
      : { configurable: true, get() { throw new Error('blocked') } })
    let instance: ReturnType<typeof useWorkspaceBackup> | undefined
    const Host = defineComponent({
      setup() {
        instance = useWorkspaceBackup()
        return () => null
      },
    })
    const app = renderer.createApp(Host)
    app.mount({})
    assert.ok(instance)
    app.unmount()
  }
})
