import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult, TestRun } from '@playwright/test/reporter'

export default class VerificationJournal implements Reporter {
  private readonly resumable = new Set<string>()

  constructor(private readonly options: { directory: string }) {}

  printsToStdio() { return false }

  async preprocess({ suite, testRun }: { suite: Suite; testRun: TestRun }) {
    const tests = suite.allTests()
    const projects = suite.suites.flatMap(project => project.project() ?? [])
    const prerequisites = new Set(projects.flatMap(project => [...project.dependencies, project.teardown]))
    for (const test of tests) {
      if (testRun.mode(test.parent) !== 'serial' && !prerequisites.has(test.parent.project()?.name ?? '')) {
        this.resumable.add(test.id)
      }
    }
    const path = join(this.options.directory, 'browser-resume.json')
    if (!existsSync(path)) return
    const resume = JSON.parse(readFileSync(path, 'utf8')) as { planned: string[]; completed: string[] }
    const ids = new Set(tests.map(test => test.id))
    const completed = new Set(resume.completed)
    if (ids.size !== resume.planned.length || resume.planned.some(id => !ids.has(id))
        || resume.completed.some(id => !this.resumable.has(id))) {
      throw new Error('The discovered browser tests do not match the verified checkpoint.')
    }
    for (const test of tests) {
      if (completed.has(test.id)) testRun.exclude(test)
    }
  }

  onBegin(config: FullConfig, suite: Suite) {
    this.write('browser-plan.json', suite.allTests().map(test => ({
      id: test.id,
      file: relative(config.rootDir, test.location.file).split(sep).join('/'),
      titles: test.titlePath(),
      resumable: this.resumable.has(test.id),
    })))
  }

  onTestEnd(test: TestCase, result: TestResult) {
    appendFileSync(join(this.options.directory, 'browser-cases.jsonl'), JSON.stringify({
      id: test.id, status: result.status, expected: test.expectedStatus, retry: result.retry,
      coverage: result.annotations.filter(note => note.type === 'parallel-js-coverage').map(note => note.description),
    }) + '\n')
  }

  onEnd(result: FullResult) {
    this.write('browser-end.json', { status: result.status })
  }

  private write(name: string, value: unknown) {
    const path = join(this.options.directory, name)
    writeFileSync(path + '.tmp', JSON.stringify(value, null, 2) + '\n')
    renameSync(path + '.tmp', path)
  }
}
