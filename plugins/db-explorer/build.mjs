import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginRoot = fileURLToPath(new URL('.', import.meta.url))
const workerBanner = "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);"

/** @param {string} root @returns {import('esbuild').BuildOptions} */
export function workerOptions(root = pluginRoot) {
  return {
    absWorkingDir: root,
    entryPoints: ['src/worker/index.ts'],
    outdir: 'dist',
    platform: 'node',
    target: 'node20',
    format: 'esm',
    bundle: true,
    splitting: true,
    outExtension: { '.js': '.mjs' },
    entryNames: 'worker',
    chunkNames: 'chunks/[name]-[hash]',
    external: ['pg-native', 'cpu-features', '*.node'],
    banner: { js: workerBanner },
    preserveSymlinks: true,
    metafile: true
  }
}

/** @param {string} root @returns {import('esbuild').BuildOptions} */
export function editorOptions(root = pluginRoot) {
  return {
    absWorkingDir: root,
    entryPoints: ['src/editor/main.tsx'],
    outdir: 'editor',
    platform: 'browser',
    target: 'es2022',
    format: 'esm',
    bundle: true,
    jsx: 'automatic',
    jsxImportSource: 'preact',
    minify: false,
    legalComments: 'eof',
    entryNames: 'assets/editor-[hash]',
    assetNames: 'assets/[name]-[hash]',
    preserveSymlinks: true,
    metafile: true
  }
}

/** @param {import('esbuild').BuildResult} result @param {string} entry */
function editorScript(result, entry) {
  const output = Object.entries(result.metafile?.outputs ?? {}).find(([path, info]) =>
    info.entryPoint === entry && path.endsWith('.js')
  )
  if (!output) throw new Error(`No JavaScript bundle emitted for ${entry}`)
  return relative(join(pluginRoot, 'editor'), resolve(pluginRoot, output[0])).split(sep).join('/')
}

/** @param {string[]} scripts @param {string} styles */
function editorHtml(scripts, styles) {
  const style = styles ? `<style>${styles}</style>\n` : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
<title>DB Explorer</title>
${style}</head>
<body>
<div id="root"></div>
${scripts.map((script) => `<script type="module" src="${script}"></script>`).join('\n')}
</body>
</html>
`
}

/** @param {string} directory @returns {string[]} */
function filesIn(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? filesIn(path) : [path]
  })
}

/** @param {string} root */
export function checkOutputs(root = pluginRoot) {
  const editorRoot = join(root, 'editor')
  const distFiles = filesIn(join(root, 'dist'))
  const editorFiles = filesIn(editorRoot)
  for (const file of [...distFiles, ...editorFiles]) {
    if (extname(file).toLowerCase() === '.node') {
      throw new Error(`Native binary is not allowed: ${relative(root, file)}`)
    }
  }

  for (const file of editorFiles) {
    if (['.js', '.mjs', '.cjs', '.html'].includes(extname(file)) &&
        /\b(?:eval|Function)\s*\(/.test(readFileSync(file, 'utf8'))) {
      throw new Error(`Forbidden string-code call in editor output: ${relative(root, file)}`)
    }
  }

  const productionFiles = editorFiles.filter((file) =>
    file !== join(editorRoot, 'dev.html') && !file.startsWith(join(editorRoot, 'dev-assets') + sep)
  )
  const variants = [productionFiles]
  if (existsSync(join(editorRoot, 'dev.html'))) {
    variants.push(editorFiles.filter((file) => file !== join(editorRoot, 'index.html')))
  }
  for (const files of variants) {
    const bytes = files.reduce((total, file) => total + statSync(file).size, 0)
    if (bytes >= 10 * 1024 * 1024) {
      throw new Error(`Editor output must be smaller than 10 MiB (got ${bytes} bytes)`)
    }
  }
}

/** @param {string} input */
function npmPackageDirectory(input) {
  const parts = resolve(pluginRoot, input).split(sep)
  const index = parts.lastIndexOf('node_modules')
  if (index < 0) return null
  const end = index + (parts[index + 1]?.startsWith('@') ? 3 : 2)
  return parts.slice(0, end).join(sep)
}

/** @param {import('esbuild').BuildResult[]} results */
function writeNotices(results) {
  /** @type {Set<string>} */
  const directories = new Set()
  for (const result of results) {
    for (const input of Object.keys(result.metafile?.inputs ?? {})) {
      const directory = npmPackageDirectory(input)
      if (directory) directories.add(directory)
    }
  }

  /** @type {Map<string, string>} */
  const licenses = new Map()
  for (const directory of Array.from(directories).sort()) {
    /** @type {{ name: string, version: string, license?: unknown }} */
    const metadata = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
    const name = `${metadata.name}@${metadata.version}`
    if (licenses.has(name)) continue

    const files = readdirSync(directory, { withFileTypes: true })
      .filter((file) => file.isFile() && /^(?:licen[cs]e|copying)(?:[._-].*)?$/i.test(file.name))
      .map((file) => file.name)
      .sort()
    const text = files.length > 0
      ? files.map((file) => `${file}\n${readFileSync(join(directory, file), 'utf8').trimEnd()}`).join('\n\n')
      : `License: ${typeof metadata.license === 'string' ? metadata.license : JSON.stringify(metadata.license) ?? 'Not declared'}`
    licenses.set(name, text)
  }

  const header = 'DB Explorer third-party notices (generated by build.mjs).'
  const entries = Array.from(licenses.keys()).sort().map((name) =>
    `================================================================================\n${name}\n\n${licenses.get(name)}`
  )
  writeFileSync(join(pluginRoot, 'THIRD_PARTY_NOTICES.txt'), [header, ...entries].join('\n\n') + '\n')
}

async function buildPlugin() {
  const { build } = await import('esbuild')
  rmSync(join(pluginRoot, 'dist'), { recursive: true, force: true })
  rmSync(join(pluginRoot, 'editor'), { recursive: true, force: true })
  const worker = await build(workerOptions())
  const editor = await build(editorOptions())
  const styles = await build({
    absWorkingDir: pluginRoot,
    entryPoints: ['src/editor/styles.css'],
    bundle: true,
    write: false,
    outfile: 'editor/styles.css',
    metafile: true
  })
  const bundledCss = styles.outputFiles?.find((file) => file.path.endsWith('.css'))?.text
  if (bundledCss === undefined) throw new Error('No bundled CSS emitted for src/editor/styles.css')
  const results = [worker, editor, styles]
  const editorEntry = editorScript(editor, 'src/editor/main.tsx')
  writeFileSync(join(pluginRoot, 'editor/index.html'), editorHtml([editorEntry], bundledCss))

  const mockEntry = 'src/editor/dev/mock-orca.ts'
  if (process.argv.includes('--dev') && existsSync(join(pluginRoot, mockEntry))) {
    const mock = await build({
      ...editorOptions(),
      entryPoints: [mockEntry],
      entryNames: 'dev-assets/mock-orca-[hash]',
      assetNames: 'dev-assets/[name]-[hash]'
    })
    results.push(mock)
    writeFileSync(join(pluginRoot, 'editor/dev.html'), editorHtml([editorScript(mock, mockEntry), editorEntry], bundledCss))
  }
  checkOutputs()
  writeNotices(results)
}

if (process.argv[1] && existsSync(process.argv[1]) &&
    realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    await buildPlugin()
  } catch (error) {
    console.error('Build failed:', error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
