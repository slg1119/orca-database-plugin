import { build } from 'esbuild'
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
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
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await buildPlugin()
}
