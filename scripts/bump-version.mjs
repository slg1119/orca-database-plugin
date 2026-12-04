// Usage: node scripts/bump-version.mjs 1.2.5
// Rewrites the plugin version in exactly the places that carry it, and fails if any is missing.
import { readFileSync, writeFileSync } from 'node:fs'

const next = process.argv[2]
if (!/^\d+\.\d+\.\d+$/.test(next ?? '')) {
  console.error('Usage: node scripts/bump-version.mjs <major.minor.patch>')
  process.exit(2)
}
const current = JSON.parse(readFileSync('orca-plugin.json', 'utf8')).version
const edits = [
  ['orca-plugin.json', `"version": "${current}"`, `"version": "${next}"`],
  ['src/worker/index.ts', `VERSION = '${current}'`, `VERSION = '${next}'`],
  ['src/editor/dev/fake-worker.ts', `version: '${current}-dev'`, `version: '${next}-dev'`],
  ['test/unit/build/build.test.ts', `{ ok: true, version: '${current}' }`, `{ ok: true, version: '${next}' }`],
  ['test/unit/worker/handlers.test.ts', `{ ok: true, version: '${current}' }`, `{ ok: true, version: '${next}' }`]
]
for (const [file, from, to] of edits) {
  const text = readFileSync(file, 'utf8')
  const count = text.split(from).length - 1
  if (count !== 1) {
    console.error(`${file}: expected one "${from}", found ${count}`)
    process.exit(1)
  }
  writeFileSync(file, text.replace(from, to))
}
console.log(`${current} -> ${next}`)
