import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { checkOutputs } from '../../../build.mjs'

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

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? filesUnder(path) : [path]
  })
}

function runBuild(root: string, ...args: string[]): void {
  execFileSync(process.execPath, ['build.mjs', ...args], { cwd: root, encoding: 'utf8', timeout: 60_000 })
}

test('worker strips unused driver code, keeps ssh2 loadable and responds without installed dependencies', (t) => {
  const root = copyProject(t)
  runBuild(root)

  const distFiles = filesUnder(join(root, 'dist'))
  for (const file of distFiles) {
    const output = readFileSync(file, 'utf8')
    assert.ok(!output.includes('child_process'), `${file} must not contain child_process`)
    assert.ok(!/new Function\s*\(/.test(output), `${file} must not contain new Function(`)
    assert.ok(!output.includes('execFile'), `${file} must not contain execFile`)
  }
  writeFileSync(join(root, 'ssh-agent-entry.ts'), "export { Client } from 'ssh2'\n")
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { build } from 'esbuild'
    import { workerOptions } from './build.mjs'
    await build({ ...workerOptions(${JSON.stringify(root)}), entryPoints: ['ssh-agent-entry.ts'], outdir: 'agent-dist' })
  `], { cwd: pluginRoot, encoding: 'utf8', timeout: 60_000 })
  const agentBundle = readFileSync(join(root, 'agent-dist/worker.mjs'), 'utf8')
  assert.match(agentBundle, /Missing getIdentities\(\) implementation/, 'ssh2 agent module should be bundled')
  const agentLoad = execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { Client } from './agent-dist/worker.mjs'
    const client = new Client()
    if (!(client instanceof Client)) throw new Error('ssh2 Client did not load')
    console.log('loaded')
  `], { cwd: root, encoding: 'utf8', timeout: 10_000 })
  assert.equal(agentLoad.trim(), 'loaded')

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
  assert.deepEqual(JSON.parse(answer), { ok: true, version: '1.5.4' })
})

test('worker options emit an independently loadable dynamic-import chunk', (t) => {
  const root = temporaryDirectory(t)
  writeFileSync(join(root, 'entry.ts'), "export async function load() { return (await import('./lazy.ts')).value }")
  writeFileSync(join(root, 'lazy.ts'), "export const value = 'lazy chunk'")
  // Orca's test loader only resolves bare npm imports in the standalone build process.
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { build } from 'esbuild'
    import { workerOptions } from './build.mjs'
    await build({ ...workerOptions(${JSON.stringify(root)}), entryPoints: ['entry.ts'] })
  `], { cwd: pluginRoot, encoding: 'utf8', timeout: 60_000 })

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
  const css = "@import './console/console.css';\n@import './grid/grid.css';\nbody { color: red; }"
  writeFileSync(join(root, 'src/editor/styles.css'), css)
  mkdirSync(join(root, 'editor/assets'), { recursive: true })
  writeFileSync(join(root, 'editor/assets/stale.js'), 'old bundle')
  runBuild(root)

  const html = readFileSync(join(root, 'editor/index.html'), 'utf8')
  assert.match(html, /^<!doctype html>/)
  assert.match(html, /<link rel="icon" href="data:,">/)
  assert.match(html, /<style>[\s\S]*\.dbx-console[\s\S]*\.dbx-grid[\s\S]*body\s*\{\s*color:\s*red/)
  assert.doesNotMatch(html, /@import|<link[^>]+stylesheet/)
  assert.ok(html.includes('<div id="root"></div>'))
  assert.doesNotMatch(html, /\beval\s*\(/)
  const script = /<script type="module" src="(assets\/editor-[A-Z0-9]+\.js)"><\/script>/.exec(html)
  assert.ok(script, 'index should reference a hashed module')
  assert.ok(existsSync(join(root, 'editor', script[1]!)))
  assert.equal(existsSync(join(root, 'editor/assets/stale.js')), false)
})

test('panel index references a hashed asset and inlines the Orca-themed styles', (t) => {
  const root = copyProject(t)
  runBuild(root)

  const html = readFileSync(join(root, 'panel/index.html'), 'utf8')
  assert.match(html, /^<!doctype html>/)
  assert.match(html, /<style>[\s\S]*--dbx-bg[\s\S]*\.dbx-panel[\s\S]*\.dbx-grid/)
  const script = /<script type="module" src="(assets\/panel-[A-Z0-9]+\.js)"><\/script>/.exec(html)
  assert.ok(script, 'panel index should reference a hashed module')
  assert.ok(existsSync(join(root, 'panel', script[1]!)))
  assert.doesNotMatch(html, /\beval\s*\(/)
})

test('editor styles map the measured Orca theme contract and keep colors in theme tokens', () => {
  const stylesheetPaths = [
    'src/editor/styles.css',
    'src/editor/console/console.css',
    'src/editor/grid/grid.css',
    'src/panel/panel.css',
  ]
  const stylesheets = stylesheetPaths.map(path => readFileSync(join(pluginRoot, path), 'utf8'))
  const themeVariables = new Set([
    '--orca-background',
    '--orca-foreground',
    '--orca-card',
    '--orca-popover',
    '--orca-primary',
    '--orca-primary-foreground',
    '--orca-secondary',
    '--orca-muted',
    '--orca-muted-foreground',
    '--orca-accent',
    '--orca-accent-foreground',
    '--orca-destructive',
    '--orca-border',
    '--orca-input',
    '--orca-ring',
    '--orca-radius',
    '--orca-font-sans',
    '--orca-font-mono',
  ])

  for (const [index, stylesheet] of stylesheets.entries()) {
    const variables = [...stylesheet.matchAll(/var\(\s*(--orca-[\w-]+)/g)].map(match => match[1]!)
    assert.deepEqual([...new Set(variables.filter(variable => !themeVariables.has(variable)))], [], stylesheetPaths[index])
    const outsideThemeBlocks = stylesheet.replace(/(?:^|\n)\s*(?::root|html\.dark)\s*\{[^}]*\}/g, '')
    assert.doesNotMatch(outsideThemeBlocks, /#[\da-f]{3,8}\b/i, stylesheetPaths[index])
  }

  const baseStyles = stylesheets[0]!
  const expectedMappings = [
    ['--dbx-bg', '--orca-background'],
    ['--dbx-fg', '--orca-foreground'],
    ['--dbx-surface', '--orca-card'],
    ['--dbx-surface-fg', '--orca-foreground'],
    ['--dbx-popover', '--orca-popover'],
    ['--dbx-popover-fg', '--orca-foreground'],
    ['--dbx-secondary', '--orca-secondary'],
    ['--dbx-secondary-fg', '--orca-foreground'],
    ['--dbx-muted-bg', '--orca-muted'],
    ['--dbx-muted', '--orca-muted-foreground'],
    ['--dbx-surface-soft', '--orca-accent'],
    ['--dbx-surface-soft-fg', '--orca-accent-foreground'],
    ['--dbx-accent', '--orca-primary'],
    ['--dbx-accent-fg', '--orca-primary-foreground'],
    ['--dbx-danger', '--orca-destructive'],
    ['--dbx-danger-fg', '--orca-primary-foreground'],
    ['--dbx-line', '--orca-border'],
    ['--dbx-input', '--orca-input'],
    ['--dbx-ring', '--orca-ring'],
    ['--dbx-radius', '--orca-radius'],
    ['--dbx-font-sans', '--orca-font-sans'],
    ['--dbx-mono', '--orca-font-mono'],
  ] as const

  for (const [token, variable] of expectedMappings) {
    assert.match(baseStyles, new RegExp(`${token}:\\s*var\\(${variable}\\s*,`), `${token} should map to ${variable}`)
  }
  assert.match(baseStyles, /\.context-menu\s*\{[^}]*background:\s*var\(--dbx-popover\)/s)
  assert.match(baseStyles, /\.modal\s*\{[^}]*background:\s*var\(--dbx-surface\)/s)
  assert.match(baseStyles, /button\.menu-dismiss:hover:not\(:disabled\)[^{}]*\{[^}]*background:\s*transparent[^}]*border:\s*0[^}]*box-shadow:\s*none/s)
  assert.match(baseStyles, /\.modal-backdrop\s*\{[^}]*background:\s*rgb\(0 0 0 \/ 38%\)/s)
  assert.match(baseStyles, /input,\s*select\s*\{[^}]*border:\s*1px solid var\(--dbx-input\)/s)
  assert.match(baseStyles, /:focus-visible[^{}]*\{[^}]*outline:\s*2px solid var\(--dbx-ring\)/s)
  assert.match(baseStyles, /font-family:\s*var\(--dbx-font-sans\)/)
  assert.match(baseStyles, /border-radius:\s*var\(--dbx-radius\)/)
  assert.match(stylesheets[2]!, /\.dbx-export-options\s*\{[^}]*background:\s*var\(--dbx-popover\)/s)
  assert.match(stylesheets[2]!, /\.dbx-grid-context-menu\s*\{[^}]*background:\s*var\(--dbx-popover\)/s)
  assert.match(stylesheets[2]!, /\.dbx-grid-table tbody tr:nth-child\(even\) td[^{}]*\{[^}]*background:\s*var\(--dbx-zebra\)/s)
  const sqlEditorSource = readFileSync(join(pluginRoot, 'src/editor/console/SqlEditor.tsx'), 'utf8')
  assert.match(sqlEditorSource, /'\.cm-tooltip':\s*\{[^}]*color:\s*'var\(--dbx-popover-fg\)'[^}]*backgroundColor:\s*'var\(--dbx-popover\)'/s)

  const mockSource = readFileSync(join(pluginRoot, 'src/editor/dev/mock-orca.ts'), 'utf8')
  const mockVariableNames = [...mockSource.matchAll(/'(--orca-[\w-]+)'/g)].map(match => match[1]!)
  assert.deepEqual([...new Set(mockVariableNames.filter(variable => !themeVariables.has(variable)))], [])
  for (const variable of themeVariables) {
    assert.equal(mockVariableNames.filter(name => name === variable).length, 2, `development Orca mock should define ${variable} in both themes`)
  }
})

test('SQL syntax highlighting uses light and dark contrast tokens', () => {
  const styles = readFileSync(join(pluginRoot, 'src/editor/styles.css'), 'utf8')
  const editor = readFileSync(join(pluginRoot, 'src/editor/console/SqlEditor.tsx'), 'utf8')
  for (const token of ['keyword', 'number', 'string', 'comment']) {
    assert.match(styles, new RegExp(`--dbx-syntax-${token}:`), `${token} color token should exist`)
  }
  assert.match(styles, /html\.dark\s*\{[^}]*--dbx-syntax-keyword:/s)
  assert.match(editor, /HighlightStyle\.define\(/)
  assert.match(editor, /syntaxHighlighting\(sqlHighlightStyle\)/)
  assert.doesNotMatch(editor, /defaultHighlightStyle/)
})

test('table tabs show their row count only in the grid status line', () => {
  const tableTab = readFileSync(join(pluginRoot, 'src/editor/table/TableTab.tsx'), 'utf8')
  const grid = readFileSync(join(pluginRoot, 'src/editor/grid/Grid.tsx'), 'utf8')
  assert.doesNotMatch(tableTab, /dbx-table-count/)
  assert.match(grid, /dbx-grid-row-count/)
})

test('grid drag selection suppresses native cell text selection', () => {
  const gridCss = readFileSync(join(pluginRoot, 'src/editor/grid/grid.css'), 'utf8')
  const grid = readFileSync(join(pluginRoot, 'src/editor/grid/Grid.tsx'), 'utf8')
  assert.match(gridCss, /\.dbx-grid-table tbody \.dbx-grid-cell\s*\{[^}]*user-select:\s*none/s)
  assert.match(grid, /onPointerDown=\{event => \{[^}]*event\.preventDefault\(\)[^}]*dragSelection\.current = true/s)
})

test('grid numeric alignment uses column types for every database dialect', () => {
  const grid = readFileSync(join(pluginRoot, 'src/editor/grid/Grid.tsx'), 'utf8')
  assert.match(grid, /cellClass\(cell,\s*isNumericColumnType\(column\.type\)\)/)
  assert.doesNotMatch(grid, /const numericColumn =/)
})

test('result grids show one count with an explicit truncation label', () => {
  const grid = readFileSync(join(pluginRoot, 'src/editor/grid/Grid.tsx'), 'utf8')
  const resultGrid = readFileSync(join(pluginRoot, 'src/editor/grid/ResultGrid.tsx'), 'utf8')
  assert.match(grid, /rowCountLabel\?:\s*\(count: number\)\s*=>\s*string/)
  assert.match(resultGrid, /rowCountLabel=/)
  assert.match(resultGrid, /\+ rows \(truncated\)/)
  assert.doesNotMatch(resultGrid, /dbx-result-row-count|buffered/)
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

  const panelHtml = readFileSync(join(root, 'panel/dev.html'), 'utf8')
  const panelScripts = Array.from(panelHtml.matchAll(/<script type="module" src="([^"]+)"><\/script>/g), (m) => m[1]!)
  assert.equal(panelScripts.length, 2)
  assert.match(panelScripts[0]!, /^dev-assets\/mock-orca-[A-Z0-9]+\.js$/)
  assert.match(panelScripts[1]!, /^assets\/panel-[A-Z0-9]+\.js$/)
  for (const script of panelScripts) assert.ok(existsSync(join(root, 'panel', script)))

  runBuild(root)
  assert.equal(existsSync(join(root, 'editor/dev.html')), false)
  assert.equal(existsSync(join(root, 'editor/dev-assets')), false)
  assert.equal(existsSync(join(root, 'panel/dev.html')), false)
  assert.equal(existsSync(join(root, 'panel/dev-assets')), false)

  rmSync(mock)
  runBuild(root, '--dev')
  assert.equal(existsSync(join(root, 'editor/dev.html')), false)
  assert.equal(existsSync(join(root, 'editor/dev-assets')), false)
  assert.equal(existsSync(join(root, 'panel/dev.html')), false)
  assert.equal(existsSync(join(root, 'panel/dev-assets')), false)
})

test('build rejects string-code calls in editor bundles', (t) => {
  const root = copyProject(t)
  for (const expression of ["eval('1')", "new Function('return 1')()", "Function('return 1')()"]) {
    writeFileSync(join(root, 'src/editor/main.tsx'), `document.title = String(${expression})`)
    const result = spawnSync(process.execPath, ['build.mjs'], { cwd: root, encoding: 'utf8', timeout: 60_000 })
    assert.equal(result.status, 1, expression)
    assert.match(result.stderr, /Forbidden string-code call in editor output/)
  }
})

test('build rejects editor output at or above 10 MiB', (t) => {
  const root = copyProject(t)
  writeFileSync(join(root, 'src/editor/styles.css'), `:root { --large: "${'x'.repeat(10 * 1024 * 1024)}"; }`)
  const result = spawnSync(process.execPath, ['build.mjs'], { cwd: root, encoding: 'utf8', timeout: 60_000 })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Editor output must be smaller than 10 MiB/)
})

test('output checks reject native binaries in either bundle directory', (t) => {
  const root = temporaryDirectory(t)
  const directories = ['dist/chunks', 'editor/assets', 'panel/assets']
  for (const directory of directories) mkdirSync(join(root, directory), { recursive: true })
  for (const directory of directories) {
    const path = join(root, directory)
    const binary = join(path, 'module.node')
    writeFileSync(binary, Buffer.from([0]))
    assert.throws(() => checkOutputs(root), /Native binary is not allowed/)
    rmSync(binary)
  }
})

test('notices include bundled scoped and transitive packages with license text or field', (t) => {
  const root = copyProject(t)
  const alpha = join(root, 'src/worker/node_modules/@fixture/alpha')
  const zeta = join(alpha, 'node_modules/zeta')
  mkdirSync(zeta, { recursive: true })
  writeFileSync(join(alpha, 'package.json'), JSON.stringify({
    name: '@fixture/alpha', version: '1.2.3', type: 'module', main: 'index.js'
  }))
  writeFileSync(join(alpha, 'index.js'), "import 'zeta'; console.log('alpha')")
  writeFileSync(join(alpha, 'LICENCE.md'), 'Fixture alpha license\n')
  writeFileSync(join(zeta, 'package.json'), JSON.stringify({
    name: 'zeta', version: '2.0.0', type: 'module', main: 'index.js', license: 'MIT'
  }))
  writeFileSync(join(zeta, 'index.js'), "console.log('zeta')")
  const worker = join(root, 'src/worker/index.ts')
  writeFileSync(worker, readFileSync(worker, 'utf8') + "\nimport '@fixture/alpha'\n")
  runBuild(root)

  const notices = readFileSync(join(root, 'THIRD_PARTY_NOTICES.txt'), 'utf8')
  assert.match(notices, /@fixture\/alpha@1\.2\.3/)
  assert.match(notices, /Fixture alpha license/)
  assert.match(notices, /zeta@2\.0\.0[\s\S]*MIT/)
  assert.ok(notices.indexOf('@fixture/alpha@1.2.3') < notices.indexOf('zeta@2.0.0'))
})

function snapshot(root: string): Record<string, Buffer> {
  const files: Record<string, Buffer> = {}
  function collect(path: string): void {
    for (const entry of readdirSync(join(root, path), { withFileTypes: true })) {
      const child = join(path, entry.name)
      if (entry.isDirectory()) collect(child)
      else files[child] = readFileSync(join(root, child))
    }
  }
  collect('dist')
  collect('editor')
  collect('panel')
  files['THIRD_PARTY_NOTICES.txt'] = readFileSync(join(root, 'THIRD_PARTY_NOTICES.txt'))
  return files
}

test('rebuilding produces byte-identical artifacts and removes stale worker files', (t) => {
  const root = copyProject(t)
  runBuild(root)
  const first = snapshot(root)
  writeFileSync(join(root, 'dist/stale.mjs'), 'old chunk')
  writeFileSync(join(root, 'panel/assets/stale.js'), 'old panel bundle')
  runBuild(root)
  assert.deepEqual(snapshot(root), first)

  const otherRoot = copyProject(t)
  runBuild(otherRoot)
  assert.deepEqual(snapshot(otherRoot), first)
})
