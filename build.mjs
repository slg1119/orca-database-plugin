import { build } from 'esbuild'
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

/** @param {string[]} scripts */
function editorHtml(scripts) {
  const cssFile = join(pluginRoot, 'src/editor/styles.css')
  const style = existsSync(cssFile) ? `<style>${readFileSync(cssFile, 'utf8')}</style>\n` : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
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

async function buildPlugin() {
  rmSync(join(pluginRoot, 'dist'), { recursive: true, force: true })
  rmSync(join(pluginRoot, 'editor'), { recursive: true, force: true })
  await build(workerOptions())
  const editor = await build(editorOptions())
  const editorEntry = editorScript(editor, 'src/editor/main.tsx')
  writeFileSync(join(pluginRoot, 'editor/index.html'), editorHtml([editorEntry]))

  const mockEntry = 'src/editor/dev/mock-orca.ts'
  if (process.argv.includes('--dev') && existsSync(join(pluginRoot, mockEntry))) {
    const mock = await build({
      ...editorOptions(),
      entryPoints: [mockEntry],
      entryNames: 'dev-assets/mock-orca-[hash]',
      assetNames: 'dev-assets/[name]-[hash]'
    })
    writeFileSync(join(pluginRoot, 'editor/dev.html'), editorHtml([editorScript(mock, mockEntry), editorEntry]))
  }
  checkOutputs()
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
