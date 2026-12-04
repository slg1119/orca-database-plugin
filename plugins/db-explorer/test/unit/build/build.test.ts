import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { build } from 'esbuild'
import { workerOptions } from '../../../build.mjs'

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

test('worker options emit an independently loadable dynamic-import chunk', async (t) => {
  const root = temporaryDirectory(t)
  writeFileSync(join(root, 'entry.ts'), "export async function load() { return (await import('./lazy.ts')).value }")
  writeFileSync(join(root, 'lazy.ts'), "export const value = 'lazy chunk'")
  await build({ ...workerOptions(root), entryPoints: ['entry.ts'] })

  const chunks = readdirSync(join(root, 'dist/chunks'))
  assert.equal(chunks.length, 1)
  assert.match(chunks[0]!, /^lazy-[A-Z0-9]+\.mjs$/)
  const banner = "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);"
  for (const file of ['worker.mjs', `chunks/${chunks[0]}`]) {
    assert.ok(readFileSync(join(root, 'dist', file), 'utf8').startsWith(banner))
  }
  const answer = execFileSync(process.execPath, ['--input-type=module', '-e',
    "import { load } from './dist/worker.mjs'; console.log(await load())"
  ], { cwd: root, encoding: 'utf8', timeout: 10_000 })
  assert.equal(answer.trim(), 'lazy chunk')
})

test('editor index references a hashed asset, inlines styles and removes stale assets', (t) => {
  const root = copyProject(t)
  const css = 'body { color: red; }'
  writeFileSync(join(root, 'src/editor/styles.css'), css)
  mkdirSync(join(root, 'editor/assets'), { recursive: true })
  writeFileSync(join(root, 'editor/assets/stale.js'), 'old bundle')
  runBuild(root)

  const html = readFileSync(join(root, 'editor/index.html'), 'utf8')
  assert.match(html, /^<!doctype html>/)
  assert.ok(html.includes('<style>' + css + '</style>'))
  assert.ok(html.includes('<div id="root"></div>'))
  assert.doesNotMatch(html, /\beval\s*\(/)
  const script = /<script type="module" src="(assets\/editor-[A-Z0-9]+\.js)"><\/script>/.exec(html)
  assert.ok(script, 'index should reference a hashed module')
  assert.ok(existsSync(join(root, 'editor', script[1]!)))
  assert.equal(existsSync(join(root, 'editor/assets/stale.js')), false)
})

test('dev build loads the mock before the editor and production removes dev output', (t) => {
  const root = copyProject(t)
  mkdirSync(join(root, 'src/editor/dev'), { recursive: true })
  const mock = join(root, 'src/editor/dev/mock-orca.ts')
  writeFileSync(mock, "globalThis.document.title = 'Dev mock'")
  runBuild(root, '--dev')

  const html = readFileSync(join(root, 'editor/dev.html'), 'utf8')
  const scripts = Array.from(html.matchAll(/<script type="module" src="([^"]+)"><\/script>/g), (m) => m[1]!)
  assert.equal(scripts.length, 2)
  assert.match(scripts[0]!, /^dev-assets\/mock-orca-[A-Z0-9]+\.js$/)
  assert.match(scripts[1]!, /^assets\/editor-[A-Z0-9]+\.js$/)
  for (const script of scripts) assert.ok(existsSync(join(root, 'editor', script)))

  runBuild(root)
  assert.equal(existsSync(join(root, 'editor/dev.html')), false)
  assert.equal(existsSync(join(root, 'editor/dev-assets')), false)

  rmSync(mock)
  runBuild(root, '--dev')
  assert.equal(existsSync(join(root, 'editor/dev.html')), false)
  assert.equal(existsSync(join(root, 'editor/dev-assets')), false)
})
