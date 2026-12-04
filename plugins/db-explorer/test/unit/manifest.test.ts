import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const manifestPath = new URL('../../orca-plugin.json', import.meta.url)

test('manifest contributes the open-last button, command, shortcut, workspace event, and capabilities', async () => {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.deepEqual(manifest.contributes.statusBarItems, [{
    id: 'open-last',
    icon: 'database',
    text: 'DB',
    tooltip: 'Open last database workspace',
    command: 'open-last'
  }])
  assert.deepEqual(manifest.contributes.commands, [{
    id: 'open-last',
    title: 'Open last database workspace',
    when: 'global'
  }])
  assert.deepEqual(manifest.contributes.keybindings, [{
    command: 'open-last',
    key: 'Mod+Shift+D',
    when: 'global'
  }])
  assert.ok(manifest.contributes.events.some((event: { on: string }) => event.on === 'workspace.changed'))
  const capabilities = manifest.capabilities.map((capability: { kind: string }) => capability.kind)
  assert.ok(capabilities.includes('workspace:read'))
  assert.ok(capabilities.includes('workspace:write'))
  assert.equal(manifest.engines.orca, '>=1.4.248')
})

test('manifest preserves the existing new database workspace contribution', async () => {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.deepEqual(manifest.contributes.newFiles, [{
    id: 'workspace',
    title: 'New database workspace',
    extension: '.orcadb',
    template: 'templates/new.orcadb',
    icon: 'assets/icon.png'
  }])
})

test('manifest contributes the DB Explorer HTML sidebar panel', async () => {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.deepEqual(manifest.contributes.panels, [{
    id: 'db',
    title: 'DB Explorer',
    icon: 'database',
    entry: 'panel/index.html',
    ui: 'html'
  }])
})
