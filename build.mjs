import { existsSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginRoot = fileURLToPath(new URL('.', import.meta.url))
const workerBanner = "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);"

/** @param {string} what */
const unsupported = (what) => `throw new Error(${JSON.stringify(`${what} is not supported by DB Explorer`)})`
/**
 * Driver features DB Explorer never uses, replaced at build time so their code is not shipped:
 * Azure AD sign-in for SQL Server (and the browser launcher it pulls in), the Amazon RDS CA bundle
 * behind mysql2's deprecated `ssl: 'Amazon RDS'` profile, Pageant and Cygwin subprocess helpers
 * in ssh2 (DB Explorer uses the OpenSSH endpoint from `SSH_AUTH_SOCK`), and MongoDB's mongocryptd
 * manager. The MongoDB caller and state machine remain because explicit ClientEncryption also uses it.
 * `whatwg-url` (with its Unicode tables) becomes Node's own WHATWG `URL`, which is all
 * mongodb-connection-string-url uses.
 */
/** @type {Record<string, string>} */
export const workerStubs = {
  '@azure/identity': ['UsernamePasswordCredential', 'ManagedIdentityCredential', 'DefaultAzureCredential', 'ClientSecretCredential']
    .map(name => `export class ${name} { constructor() { ${unsupported('Azure Active Directory authentication')} } }`).join('\n'),
  '@azure/core-auth': 'export function isTokenCredential() { return false }',
  'aws-ssl-profiles': 'module.exports = { ca: [] }',
  'whatwg-url': 'module.exports = { URL: globalThis.URL, URLSearchParams: globalThis.URLSearchParams }',
  'ssh2-agent-process-stub': `const fail = () => { throw new Error(${JSON.stringify('Pageant is not supported by DB Explorer; use an OpenSSH agent (SSH_AUTH_SOCK)')}) }
const childProcess = { spawn: fail }
module.exports = new Proxy(childProcess, { get(target, key, receiver) {
  return key in target ? Reflect.get(target, key, receiver) : fail
} })`,
  'mongocryptd_manager': `export class MongocryptdManager { constructor() { ${unsupported('MongoDB automatic encryption')} } }`
}

/** @param {string} file @param {string} packageName */
function isFromPackage(file, packageName) {
  const parts = file.split(sep)
  const nodeModules = parts.lastIndexOf('node_modules')
  return nodeModules >= 0 && parts[nodeModules + 1] === packageName
}

/** @type {import('esbuild').Plugin} */
const stubUnusedDriverFeatures = {
  name: 'stub-unused-driver-features',
  setup(build) {
    let ssh2EntryRequested = false
    let ssh2AgentPatched = false
    let ssh2CompatProbePatched = false

    build.onResolve({ filter: /^(@azure\/identity|@azure\/core-auth|aws-ssl-profiles|whatwg-url)$/ }, args => ({ path: args.path, namespace: 'dbx-stub' }))
    build.onResolve({ filter: /^ssh2$/ }, () => {
      ssh2EntryRequested = true
      return undefined
    })
    build.onResolve({ filter: /^child_process$/ }, args =>
      isFromPackage(args.importer, 'ssh2') ? { path: 'ssh2-agent-process-stub', namespace: 'dbx-stub' } : undefined)
    build.onResolve({ filter: /\/mongocryptd_manager(\.js)?$/ }, args =>
      isFromPackage(args.importer, 'mongodb') ? { path: 'mongocryptd_manager', namespace: 'dbx-stub' } : undefined)
    build.onLoad({ filter: /.*/, namespace: 'dbx-stub' }, args => ({ contents: workerStubs[args.path], loader: 'js' }))

    build.onLoad({ filter: /agent\.js$/ }, args => {
      if (!isFromPackage(args.path, 'ssh2')) return undefined
      const childProcessImport = "const { execFile, spawn } = require('child_process');"
      const cygwinStart = 'const CygwinAgent = (() => {'
      const cygwinEnd = '\n})();'
      let contents = readFileSync(args.path, 'utf8')
      if (!contents.includes(childProcessImport) || !contents.includes(cygwinStart)) {
        throw new Error(`Expected ssh2 agent Pageant/Cygwin helpers in ${args.path}`)
      }
      contents = contents.replace(childProcessImport, "const { spawn } = require('child_process');")
      const start = contents.indexOf(cygwinStart)
      const end = start < 0 ? -1 : contents.indexOf(cygwinEnd, start)
      if (start < 0 || end < 0) throw new Error(`Expected ssh2 Cygwin agent block in ${args.path}`)
      const replacementEnd = end + cygwinEnd.length
      contents = `${contents.slice(0, start)}const CygwinAgent = OpenSSHAgent;${contents.slice(replacementEnd)}`
      ssh2AgentPatched = true
      return { contents, loader: 'js' }
    })

    build.onLoad({ filter: /node-fs-compat\.js$/ }, args => {
      if (!isFromPackage(args.path, 'ssh2')) return undefined
      const contents = readFileSync(args.path, 'utf8')
      const probes = [...contents.matchAll(/new Function\((['"])return 2n \*\* 32n\1\)\(\)/g)]
      if (probes.length !== 1) {
        throw new Error(`Expected exactly one ssh2 BigInt feature probe in ${args.path}; found ${probes.length}`)
      }
      ssh2CompatProbePatched = true
      return { contents: contents.replace(probes[0][0], '2n ** 32n'), loader: 'js' }
    })

    build.onEnd(() => {
      if (!ssh2EntryRequested) return undefined
      const errors = []
      if (!ssh2AgentPatched) errors.push({ text: 'Expected ssh2/lib/agent.js subprocess helpers to be patched' })
      if (!ssh2CompatProbePatched) errors.push({ text: 'Expected ssh2/lib/protocol/node-fs-compat.js BigInt feature probe to be patched' })
      return errors.length > 0 ? { errors } : undefined
    })
  }
}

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
    external: ['pg-native', 'cpu-features', '*.node', '@aws-sdk/credential-providers', '@mongodb-js/zstd', 'gcp-metadata', 'kerberos', 'mongodb-client-encryption', 'snappy', 'socks'],
    banner: { js: workerBanner },
    plugins: [stubUnusedDriverFeatures],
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

/** @param {string} root @returns {import('esbuild').BuildOptions} */
export function panelOptions(root = pluginRoot) {
  return {
    absWorkingDir: root,
    entryPoints: ['src/panel/main.tsx'],
    outdir: 'panel',
    platform: 'browser',
    target: 'es2022',
    format: 'esm',
    bundle: true,
    jsx: 'automatic',
    jsxImportSource: 'preact',
    minify: false,
    legalComments: 'eof',
    entryNames: 'assets/panel-[hash]',
    assetNames: 'assets/[name]-[hash]',
    preserveSymlinks: true,
    metafile: true
  }
}

/** @param {import('esbuild').BuildResult} result @param {string} entry @param {string} outputDirectory */
function editorScript(result, entry, outputDirectory = 'editor') {
  const output = Object.entries(result.metafile?.outputs ?? {}).find(([path, info]) =>
    info.entryPoint === entry && path.endsWith('.js')
  )
  if (!output) throw new Error(`No JavaScript bundle emitted for ${entry}`)
  return relative(join(pluginRoot, outputDirectory), resolve(pluginRoot, output[0])).split(sep).join('/')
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
  const uiOutputs = [
    { name: 'Editor', directory: editorRoot },
    { name: 'Panel', directory: join(root, 'panel') }
  ].map(output => ({
    ...output,
    files: existsSync(output.directory) ? filesIn(output.directory) : []
  }))
  for (const file of [...distFiles, ...uiOutputs.flatMap(output => output.files)]) {
    if (extname(file).toLowerCase() === '.node') {
      throw new Error(`Native binary is not allowed: ${relative(root, file)}`)
    }
  }

  for (const output of uiOutputs) {
    for (const file of output.files) {
      if (['.js', '.mjs', '.cjs', '.html'].includes(extname(file)) &&
          /\b(?:eval|Function)\s*\(/.test(readFileSync(file, 'utf8'))) {
        throw new Error(`Forbidden string-code call in ${output.name.toLowerCase()} output: ${relative(root, file)}`)
      }
    }
  }

  for (const output of uiOutputs) {
    const productionFiles = output.files.filter(file =>
      file !== join(output.directory, 'dev.html') && !file.startsWith(join(output.directory, 'dev-assets') + sep)
    )
    const variants = [productionFiles]
    if (existsSync(join(output.directory, 'dev.html'))) {
      variants.push(output.files.filter(file => file !== join(output.directory, 'index.html')))
    }
    for (const files of variants) {
      const bytes = files.reduce((total, file) => total + statSync(file).size, 0)
      if (bytes >= 10 * 1024 * 1024) {
        throw new Error(`${output.name} output must be smaller than 10 MiB (got ${bytes} bytes)`)
      }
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
  rmSync(join(pluginRoot, 'panel'), { recursive: true, force: true })
  const worker = await build(workerOptions())
  const editor = await build(editorOptions())
  const panel = await build(panelOptions())
  const styles = await build({
    absWorkingDir: pluginRoot,
    entryPoints: ['src/editor/styles.css'],
    bundle: true,
    write: false,
    outfile: 'editor/styles.css',
    metafile: true
  })
  const panelStyles = await build({
    absWorkingDir: pluginRoot,
    entryPoints: ['src/panel/styles.css'],
    bundle: true,
    write: false,
    outfile: 'panel/styles.css',
    metafile: true
  })
  const bundledCss = styles.outputFiles?.find((file) => file.path.endsWith('.css'))?.text
  if (bundledCss === undefined) throw new Error('No bundled CSS emitted for src/editor/styles.css')
  const bundledPanelCss = panelStyles.outputFiles?.find((file) => file.path.endsWith('.css'))?.text
  if (bundledPanelCss === undefined) throw new Error('No bundled CSS emitted for src/panel/styles.css')
  const results = [worker, editor, panel, styles, panelStyles]
  const editorEntry = editorScript(editor, 'src/editor/main.tsx')
  const panelEntry = editorScript(panel, 'src/panel/main.tsx', 'panel')
  writeFileSync(join(pluginRoot, 'editor/index.html'), editorHtml([editorEntry], bundledCss))
  writeFileSync(join(pluginRoot, 'panel/index.html'), editorHtml([panelEntry], bundledPanelCss))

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
    const panelMock = await build({
      ...panelOptions(),
      entryPoints: [mockEntry],
      entryNames: 'dev-assets/mock-orca-[hash]',
      assetNames: 'dev-assets/[name]-[hash]'
    })
    results.push(panelMock)
    writeFileSync(join(pluginRoot, 'panel/dev.html'), editorHtml([
      editorScript(panelMock, mockEntry, 'panel'),
      panelEntry
    ], bundledPanelCss))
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
