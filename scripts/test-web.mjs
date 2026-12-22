// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors
// The folder window, checked without a browser:
//  - witty.json's view is the one the build makes, in the folder it names, and that folder holds a page
//    that runs under a view's strict content rules: one module script, one stylesheet, no inline
//    script or style, and nothing loaded from outside;
//  - the view is a dialog that gives folders, which is what the server's Browse folders button looks for;
//  - every route the window calls is one api.json documents, as the module's admin-only routes;
//  - web/witty.js is the SDK's bridge, and the window reads and gives only what the bridge carries.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildViews, views } from './build.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const read = (f) => readFileSync(join(root, f), 'utf8')
const manifest = JSON.parse(read('witty.json'))
const api = JSON.parse(read('api.json'))

test('witty.json declares the view the build makes, and the page holds nothing a view may not load', async () => {
  assert.deepEqual(Object.keys(manifest.views), Object.keys(views))
  const out = mkdtempSync(join(tmpdir(), 'wittyifb-'))
  try {
    await buildViews(out)
    const v = manifest.views.pick
    assert.equal(v.root, 'web/dist/pick')
    assert.equal(v.title, views.pick.title)
    assert.deepEqual(readdirSync(join(out, 'pick')).sort(), ['app.css', 'app.js', 'index.html'])
    const html = readFileSync(join(out, 'pick/index.html'), 'utf8')
    assert.deepEqual([...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]), ['<script type="module" src="./app.js">'], 'one module script')
    assert.ok(!/<script[^>]*>\s*[^<\s]/.test(html), 'no inline script')
    assert.ok(!/<style|\sstyle=|\son\w+=/i.test(html), 'no inline style or handler')
    assert.ok(!/(?:src|href)=["']?(?:https?:)?\/\//.test(html), 'nothing from outside')
    assert.ok(!/url\(\s*["']?(?:https?:)?\/\//.test(readFileSync(join(out, 'pick/app.css'), 'utf8')), 'the stylesheet loads nothing from outside')
    assert.equal(v.images, undefined, 'the window loads no pictures from outside')
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('the view is a dialog that gives folders, and asks for nothing the manifest does not say', () => {
  const v = manifest.views.pick
  assert.deepEqual([v.display, v.gives, v.fallback], ['dialog', 'folders', false])
  assert.deepEqual(manifest.permissions.map((p) => p.capability), ['files.browse'])
})

test('every route the window calls is one api.json documents, for administrators, with the parameters it sends', () => {
  const documented = new Map()
  for (const [path, item] of Object.entries(api.paths)) for (const op of Object.values(item)) documented.set(op.operationId, { path, op })
  const src = read('web/pick.ts')
  const used = [...src.matchAll(/ask\('(\w+)'/g)].map((m) => m[1])
  assert.deepEqual([...new Set(used)].sort(), ['browseDiscs', 'browseFolder', 'browsePlaces'])
  for (const name of used) assert.equal(documented.get(name)?.op['x-witty-auth'], 'admin', name)
  // The window asks about the folders in view, a window's worth at a time: the route takes as many as the window sends.
  const discs = documented.get('browseDiscs')
  assert.equal(discs.path, '/discs')
  assert.ok(discs.op.requestBody.required, 'a question about discs has a body')
  assert.equal(api.components.schemas.DiscsAsk.properties.folders.maxItems, Number(/MOST_DISCS = (\d+)/.exec(src)[1]))
  const params = documented.get('browseFolder').op.parameters.map((p) => p.name)
  for (const sent of ['path', 'showHidden']) assert.ok(params.includes(sent), sent)
  // Nothing in the window reaches out by itself: no fetch, and nothing kept in the browser. What a person
  // chose before is the server's, in their settings.
  for (const f of ['web/main.tsx', 'web/pick.ts', 'web/FileBrowser.tsx']) {
    assert.ok(!/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon/.test(read(f)), `${f} makes no request of its own`)
    assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie/.test(read(f)), `${f} keeps nothing in the browser`)
  }
})

test('web/witty.js is the SDK bridge, which carries params and close', () => {
  const bridge = read('web/witty.js')
  assert.ok(/params:\s*hello\.params/.test(bridge) && /ask\('close'/.test(bridge), 'a bridge with witty.params and witty.close(result)')
})

test('what a person chose before is a setting each person has, kept by the server', () => {
  const settings = JSON.parse(read('settings.json'))
  const recent = settings.properties.recent
  assert.deepEqual(Object.keys(settings.properties), ['recent'])
  assert.equal(recent['x-witty-scope'], 'person')
  assert.equal(recent.maxItems, Number(/MOST_RECENT = (\d+)/.exec(read('web/pick.ts'))[1]), 'the setting holds as many as the window keeps')
  assert.deepEqual(recent.default, [])
  assert.equal(manifest.settings, 'settings.json')
  assert.ok(/witty\.settings\.get\(\)/.test(read('web/main.tsx')) && /witty\.settings\.save\(/.test(read('web/main.tsx')))
  assert.ok(/ask\('settings\.get'\)/.test(read('web/witty.js')) && /ask\('settings\.save'/.test(read('web/witty.js')), 'the bridge carries settings')
})
