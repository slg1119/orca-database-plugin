import { build } from 'esbuild'
import { realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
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

async function buildPlugin() {
  rmSync(join(pluginRoot, 'dist'), { recursive: true, force: true })
  await build(workerOptions())
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await buildPlugin()
}
