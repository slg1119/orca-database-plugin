import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

const pluginRoot = fileURLToPath(new URL('../../../', import.meta.url))

function temporaryDirectory(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), 'dbx-build-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function copyProject(t: TestContext): string {
  const root = temporaryDirectory(t)
  for (const path of ['src', 'build.mjs', 'tsconfig.json', '.orca']) {
    cpSync(join(pluginRoot, path), join(root, path), { recursive: true })
  }
  symlinkSync(join(pluginRoot, 'node_modules'), join(root, 'node_modules'), 'dir')
  return root
}

function runBuild(root: string, ...args: string[]): void {
  execFileSync(process.execPath, ['build.mjs', ...args], { cwd: root, encoding: 'utf8', timeout: 60_000 })
}

test('worker registers app.ping and responds without installed dependencies', (t) => {
  const root = copyProject(t)
  runBuild(root)
  const standalone = temporaryDirectory(t)
  cpSync(join(root, 'dist'), join(standalone, 'dist'), { recursive: true })
  assert.equal(existsSync(join(standalone, 'node_modules')), false)

  const answer = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import activate from './dist/worker.mjs'
    const handlers = new Map()
    await activate({ panels: { handle(name, fn) { handlers.set(name, fn) } } })
    const handler = handlers.get('app.ping')
    if (!handler) throw new Error('app.ping is not registered')
    console.log(JSON.stringify(await handler()))
  `], {
    cwd: standalone,
    encoding: 'utf8',
    env: { ...process.env, NODE_PATH: '' },
    timeout: 10_000
  })
  assert.deepEqual(JSON.parse(answer), { ok: true, version: '0.1.0' })
})
