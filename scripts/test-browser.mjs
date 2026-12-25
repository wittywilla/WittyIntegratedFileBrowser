// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors
// The folder window in a real browser (headless Chromium through playwright-core), against a fake host.
//
// The built view (views.pick) is served from a temporary folder and given a small host script. The
// script does what the app does around a view: it hands the view a message port
// (`{ witty: 7 }`), answers `hello` with the params the test gives, forwards `call` to a fake
// filesystem in this process and records `close`. So the window runs as it does in the app: the same
// bundle, the same bridge (web/witty.js), the same routes (browsePlaces, browseFolder).
//
//   npm run test:browser        (needs a browser once: npx playwright-core install chromium)
//
// Every test starts a fresh browser context, so no test sees another's storage. Nothing makes a sound
// (the window has no media, and the browser runs muted) and nothing here waits for a set time: each
// step waits for what it expects to appear.
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { buildViews } from './build.mjs'

// ---------------------------------------------------------------- the fake host

// The host's side, put into the view's own page (the page is the top window, so its parent is itself,
// which is what the bridge accepts). It does what the app does around a view: it hands the view a
// message port (`{ witty: 7 }`), answers `hello` with the params the test gives, forwards `call` to the
// fake filesystem in this process and records `close`.
const HOST_SCRIPT = `<script>
addEventListener('DOMContentLoaded', () => {
  const params = JSON.parse(new URLSearchParams(location.search).get('p') || '{}')
  const ch = new MessageChannel()
  ch.port1.onmessage = async ({ data: m }) => {
    const reply = (x) => ch.port1.postMessage({ jsonrpc: '2.0', id: m.id, ...x })
    if (m.method === 'hello') return reply({ result: { params } })
    if (m.method === 'call') {
      const r = await window.__call(m.params.operation, m.params.query || null, m.params.body ?? null)
      return reply(r.error ? { error: r.error } : { result: r.result })
    }
    // The person's own settings, which the server keeps: what the window gets and saves is the fake's.
    if (m.method === 'settings.get' || m.method === 'settings.save') {
      const r = await window.__settings(m.method === 'settings.get' ? 'get' : 'save', m.params ? m.params.values : null)
      return reply(r.error ? { error: r.error } : { result: r.result })
    }
    if (m.method === 'close') { await window.__close(m.params ? m.params.result ?? null : undefined); return reply({ result: null }) }
    reply({ result: null })
  }
  window.postMessage({ witty: 7 }, '*', [ch.port2])
})
</script>`

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }

/** A tiny filesystem: path -> { entries, parent?, sep?, ... }. Everything the host answers comes from it. */
const e = {
  dir: (name, path, extra = {}) => ({ name, path, dir: true, modified: 1700000000, ...extra }),
  file: (name, path, kind, size, extra = {}) => ({ name, path, dir: false, kind, size, modified: 1700000000, ...extra }),
}
const listing = (path, entries, extra = {}) => {
  const counts = {}
  for (const x of entries) { const k = x.dir ? 'folder' : x.kind; if (k && k !== 'other' && k !== 'subtitle' && k !== 'image') counts[k] = (counts[k] || 0) + 1 }
  const sep = extra.sep || '/'
  const trimmed = path.replace(/[\\/]+$/, '')
  const parent = 'parent' in extra ? extra.parent : trimmed.includes(sep) && trimmed ? trimmed.slice(0, trimmed.lastIndexOf(sep)) || '/' : null
  return { path, parent, sep, entries, counts, ...extra }
}

const PLACES = [
  { name: 'Root', path: '/', group: 'drives', label: 'System', free: 250 * 1024 ** 3, total: 1000 * 1024 ** 3 },
  { name: 'Home', path: '/home/me', group: 'folders' },
  { name: 'Movies', path: '/media/movies', group: 'folders' },
]

const MEDIA = [
  e.dir('Zeta', '/media/zeta'),
  e.dir('alpha 10', '/media/alpha 10', { modified: 1600000000 }),
  e.dir('alpha 2', '/media/alpha 2', { modified: 1800000000 }),
  e.dir('.cache', '/media/.cache', { hidden: true }),
  e.dir('Disc', '/media/Disc', { disc: 'dvd' }),
  e.file('b.mkv', '/media/b.mkv', 'video', 1.5 * 1024 ** 3, { modified: 1750000000 }),
  e.file('a.mp3', '/media/a.mp3', 'audio', 4096, { modified: 1650000000 }),
  e.file('notes.txt', '/media/notes.txt', 'other', 12, { modified: 1700000001 }),
  e.file('.secret.mkv', '/media/.secret.mkv', 'video', 10, { hidden: true }),
]

/** The default fake: a few folders. A test passes its own `fs` to change or add answers. */
const baseFs = () => ({
  '/': listing('/', [e.dir('media', '/media'), e.dir('home', '/home')], { parent: null }),
  '/media': listing('/media', MEDIA.filter((x) => !x.hidden)),
  '/media/movies': listing('/media/movies', [e.file('one.mkv', '/media/movies/one.mkv', 'video', 100), e.file('two.mkv', '/media/movies/two.mkv', 'video', 200), e.dir('extras', '/media/movies/extras')]),
  '/media/zeta': listing('/media/zeta', []),
  '/media/alpha 2': listing('/media/alpha 2', [e.dir('deep', '/media/alpha 2/deep')]),
  '/media/alpha 2/deep': listing('/media/alpha 2/deep', []),
  '/media/alpha 10': listing('/media/alpha 10', []),
  '/media/Disc': listing('/media/Disc', []),
  '/home/me': listing('/home/me', [e.dir('docs', '/home/me/docs')]),
  '/home': listing('/home', [e.dir('me', '/home/me')]),
})

/** Refuses a call as the host does: an error with a message and data. */
class Refused extends Error {
  constructor(message, data) { super(message); this.data = data }
}

// A headless browser on a machine with no graphics card (a server, a container, WSL) waits for a GPU
// process that never draws, and then runs no animation frames at all: requestAnimationFrame never
// fires, and a click, which waits for its target to hold still for two frames, stalls for ever.
// Drawing in software, with no GPU process, makes the frames come at once. Each test has a browser of
// its own: a second page of one browser did not get its frames either.
const launch = () => chromium.launch({ headless: true, args: ['--mute-audio', '--disable-gpu', '--disable-gpu-compositing', '--disable-software-rasterizer'] })
let server
let dist
let base

before(async () => {
  dist = mkdtempSync(join(tmpdir(), 'wittyifb-browser-'))
  await buildViews(dist)
  server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    if (url.pathname === '/host.html') { res.setHeader('content-type', 'text/html'); return void res.end(readFileSync(join(dist, 'pick/index.html'), 'utf8').replace('<head>', `<head>${HOST_SCRIPT}`).replace('./app.', '/pick/app.').replace('./app.', '/pick/app.')) }
    const file = join(dist, url.pathname.replace(/\.\.+/g, ''))
    if (!existsSync(file) || !extname(file)) { res.statusCode = 404; return void res.end() }
    res.setHeader('content-type', TYPES[extname(file)] || 'application/octet-stream')
    res.end(readFileSync(file))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  await new Promise((r) => (server ? server.close(r) : r()))
  if (dist) rmSync(dist, { recursive: true, force: true })
})

/**
 * Opens the window. `fs` maps a path to its listing (or to a function, which may be async or throw a
 * Refused), `places` is what browsePlaces answers, `params` what the opening page gave.
 * Returns the frame to look at and what the host saw.
 */
async function openWindow({ fs = baseFs(), places = PLACES, params, context, handler, settings = {}, discs } = {}) {
  const browser = await launch()
  const ctx = context || (await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' }))
  ctx.setDefaultTimeout(8000)
  const page = await ctx.newPage()
  const calls = []
  const discCalls = []
  let answered = 0
  const closes = []
  const saved = [] // every save of the person's settings, in order
  // The person's settings as the server keeps them: only `recent`, a list of at most 8 texts. A save of
  // anything else is refused as the host refuses it (WM3002), and nothing is kept.
  await page.exposeFunction('__settings', (method, values) => {
    if (settings.__fail) return { error: { message: 'The settings are not there', data: { code: 'WM3002', status: 400 } } }
    if (method === 'get') return { result: { values: { recent: [], ...settings } } }
    const bad = Object.keys(values || {}).some((k) => k !== 'recent') || !Array.isArray(values.recent) || values.recent.length > 8 || values.recent.some((x) => typeof x !== 'string')
    if (bad) return { error: { message: 'That setting does not fit', data: { code: 'WM3002', status: 400 } } }
    saved.push(values)
    Object.assign(settings, values)
    return { result: { values: { recent: [], ...settings } } }
  })
  await page.exposeFunction('__call', async (op, query, body) => {
    // Which folders hold a disc isn't a folder asked for: it is kept apart, so that what the window asked
    // the host for is only places and folders.
    if (op === 'browseDiscs') {
      discCalls.push(body.folders)
      try {
        if (discs) return { result: await discs(body.folders) }
        return { result: { discs: {} } }
      } catch (x) { return { error: { message: x.message, data: x.data } } }
    }
    calls.push({ op, query })
    try {
      if (handler) { const h = await handler(op, query); if (h !== undefined) return { result: h } }
      if (op === 'browsePlaces') return { result: { places } }
      const at = fs[query.path]
      if (at === undefined) throw new Refused(`There is no folder ${query.path}`)
      const out = typeof at === 'function' ? await at(query) : at
      return { result: out }
    } catch (x) { return { error: { message: x.message, data: x.data } } } finally { answered++ }
  })
  await page.exposeFunction('__close', (result) => { closes.push(result) })
  await page.goto(`${base}/host.html${params ? `?p=${encodeURIComponent(JSON.stringify(params))}` : ''}`)
  const v = page
  const win = v.getByRole('dialog', { name: 'Browse folders' })
  return { browser, ctx, page, v, win, calls, discCalls, settings, saved, answered: () => answered, closes, folderCalls: () => calls.filter((c) => c.op === 'browseFolder').map((c) => c.query) }
}

const done = (w) => w.browser.close()
const list = (w) => w.v.getByRole('listbox', { name: 'Folders and files' })
const rowNames = async (w) => {
  await arrived(w)
  return list(w).getByRole('option').evaluateAll((os) => os.map((o) => o.querySelector('.fx-name > :first-child').textContent))
}
// Opens a place from the list and waits until its folder has been asked for and has arrived.
const open = async (w, place, { wait = true } = {}) => {
  const before = w.calls.length
  await w.v.getByRole('navigation', { name: 'Places' }).getByRole('button', { name: new RegExp(`^${place.replace(/[()]/g, '\\$&')}`) }).first().click()
  await waitUntil(() => w.calls.length > before, 'the folder to be asked for')
  if (wait) await arrived(w)
}
// Waits until every call the window made has been answered and the answer has been drawn.
const arrived = async (w) => {
  await waitUntil(() => w.answered() === w.calls.length, 'the host to answer')
  await w.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await w.v.locator('[aria-busy="true"]').waitFor({ state: 'detached' })
}
const summary = (w) => w.v.locator('.fx-summary')

// ---------------------------------------------------------------- IFB-019: the window

describe('IFB-019 the window opens as a dialog the page configures', () => {
  test('it is a modal dialog named by its title, takes focus, and the page names it', async () => {
    const w = await openWindow({ params: { title: 'Pick a library folder', where: 'on the NAS box' } })
    try {
      const dlg = w.v.getByRole('dialog', { name: 'Pick a library folder' })
      await dlg.waitFor()
      assert.equal(await dlg.getAttribute('aria-modal'), 'true')
      assert.match(await w.v.locator('.fx-title').innerText(), /Pick a library folder\s+on the NAS box/)
      assert.equal(await dlg.evaluate((d) => d === document.activeElement), true, 'focus is in the dialog')
      assert.deepEqual(w.calls.map((c) => c.op), ['browsePlaces'], 'the first thing it asks for is the places')
      assert.deepEqual(w.discCalls, [], 'and it looks inside no folder')
    } finally { await done(w) }
  })

  test('its defaults are Browse folders on the server, and it ignores what a page may not set', async () => {
    const w = await openWindow({ params: { title: 42, places: 'x', groupNames: null } })
    try {
      await w.win.waitFor()
      assert.match(await w.v.locator('.fx-title').innerText(), /Browse folders\s+on the server/)
    } finally { await done(w) }
  })

  test('Escape, the remote Back keys, the Close button and Cancel all close it with no folders', async () => {
    for (const how of [(w) => w.page.keyboard.press('Escape'), (w) => w.win.dispatchEvent('keydown', { key: 'BrowserBack' }), (w) => w.win.dispatchEvent('keydown', { key: 'GoBack' }), (w) => w.v.getByRole('button', { name: 'Close' }).click(), (w) => w.v.getByRole('button', { name: 'Cancel' }).click()]) {
      const w = await openWindow()
      try {
        await w.win.waitFor()
        await how(w)
        await waitUntil(() => w.closes.length === 1)
        assert.deepEqual(w.closes, [undefined], 'closed with nothing chosen')
      } finally { await done(w) }
    }
  })

  test('the keyboard stays in the window: Tab and Shift+Tab go round it', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies')
      await waitUntil(() => w.v.getByRole('button', { name: 'Use this folder' }).isEnabled())
      await w.v.getByRole('button', { name: 'Use this folder' }).focus()
      await w.page.keyboard.press('Tab')
      const first = await w.v.locator(':focus').evaluate((el) => el.getAttribute('aria-label') || el.textContent)
      assert.equal(first, 'Close', 'Tab from the last control goes to the first, the Close button')
      await w.page.keyboard.press('Shift+Tab')
      assert.equal(await w.v.getByRole('button', { name: 'Use this folder' }).evaluate((b) => b === document.activeElement), true, 'Shift+Tab from the first goes to the last')
    } finally { await done(w) }
  })

  test('a page that is not in a host says so instead of staying blank', async () => {
    const browser = await launch()
    const ctx = await browser.newContext()
    const page = await ctx.newPage()
    try {
      await page.addInitScript(() => { const t = window.setTimeout; window.setTimeout = (f, ms, ...a) => t(f, ms === 10000 ? 50 : ms, ...a) })
      await page.goto(`${base}/pick/index.html`)
      const alert = page.getByRole('alert')
      await alert.waitFor()
      assert.match(await alert.innerText(), /No host answered/)
    } finally { await browser.close() }
  })
})

// ---------------------------------------------------------------- IFB-020: places

describe('IFB-020 the places list', () => {
  test('drives, your folders, and the page\'s own groups are listed under their titles, in a labelled nav', async () => {
    const w = await openWindow({ params: { places: [{ name: 'Films', path: '/media/movies', group: 'libraries' }, { name: 'Odd', path: '/odd', group: 'mine' }], groupNames: { mine: 'Mine' } } })
    try {
      const nav = w.v.getByRole('navigation', { name: 'Places' })
      await nav.getByRole('button', { name: /Root/ }).waitFor()
      assert.deepEqual(await nav.locator('.fx-group-title').allTextContents(), ['Drives', 'Your folders', 'In your libraries', 'Mine'])
      assert.deepEqual(await nav.locator('.fx-place').evaluateAll((b) => b.map((x) => x.querySelector('.fx-place-txt > span').textContent)), ['System (Root)', 'Home', 'Movies', 'Films', 'Odd'])
    } finally { await done(w) }
  })

  test('a drive shows how full it is and how much is free; the start page has a tile for it', async () => {
    const w = await openWindow()
    try {
      const drive = w.v.getByRole('navigation', { name: 'Places' }).getByRole('button', { name: /System \(Root\)/ })
      await drive.waitFor()
      assert.match(await drive.innerText(), /250 GB free/)
      assert.equal(await drive.locator('.fx-usage').getAttribute('title'), '250 GB free of 1000 GB')
      assert.equal(await drive.locator('.fx-usage i').evaluate((i) => i.style.width), '75%')
      const tile = w.v.locator('.fx-tile')
      assert.match(await tile.innerText(), /System \(Root\)[\s\S]*250 GB free of 1000 GB/)
      assert.match(await w.v.locator('.fx-start').innerText(), /has to be connected to the server first/)
    } finally { await done(w) }
  })

  test('choosing a place opens it and marks it; its path is its tooltip', async () => {
    const w = await openWindow()
    try {
      const movies = w.v.getByRole('button', { name: 'Movies', exact: true })
      await movies.waitFor()
      assert.equal(await movies.getAttribute('title'), '/media/movies')
      await movies.click()
      await list(w).waitFor()
      assert.deepEqual(await rowNames(w), ['extras', 'one.mkv', 'two.mkv'])
      assert.match((await movies.getAttribute('class')) || '', /\bon\b/)
      assert.deepEqual(w.folderCalls().at(-1), { path: '/media/movies', showHidden: false })
    } finally { await done(w) }
  })

  test('a tile on the start page opens its drive', async () => {
    const w = await openWindow()
    try {
      await w.v.locator('.fx-tile').click()
      await list(w).waitFor()
      assert.deepEqual(await rowNames(w), ['home', 'media'])
    } finally { await done(w) }
  })

  test('folders chosen before come back under Recently chosen, newest first, and open', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies')
      await w.v.getByRole('button', { name: 'Use this folder' }).click()
      await waitUntil(() => w.closes.length === 1)
      assert.deepEqual(w.closes, [{ folders: ['/media/movies'] }])
      assert.deepEqual(w.settings.recent, ['/media/movies'], 'the server has them, in the person\'s settings')
      await w.page.reload()
      const recent = w.v.locator('.fx-group', { has: w.v.locator('.fx-group-title', { hasText: 'Recently chosen' }) })
      await recent.waitFor()
      assert.deepEqual(await recent.locator('.fx-place-txt').allInnerTexts(), ['movies'])
      await recent.getByRole('button').click()
      await list(w).waitFor()
      assert.equal(w.folderCalls().at(-1).path, '/media/movies')
    } finally { await done(w) }
  })

  test('places the host cannot give leave the window usable: the start page is empty, not broken', async () => {
    const w = await openWindow({ handler: (op) => { if (op === 'browsePlaces') throw new Refused('no places') } })
    try {
      await w.win.waitFor()
      await w.v.locator('.fx-start').waitFor()
      assert.equal(await w.v.locator('.fx-place').count(), 0)
      assert.equal(await w.v.getByRole('button', { name: 'Use this folder' }).isDisabled(), true)
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- IFB-021: Back, Forward, Up, Refresh

describe('IFB-021 Back, Forward, Up, Refresh and the history', () => {
  test('buttons are named, start disabled where there is nowhere to go, and walk the history', async () => {
    const w = await openWindow()
    try {
      const back = w.v.getByRole('button', { name: 'Back' }), fwd = w.v.getByRole('button', { name: 'Forward' }), up = w.v.getByRole('button', { name: 'Up one folder' }), refresh = w.v.getByRole('button', { name: 'Refresh' })
      await w.win.waitFor()
      assert.deepEqual(await Promise.all([back.isDisabled(), fwd.isDisabled(), up.isDisabled(), refresh.isDisabled()]), [true, true, true, false])
      await open(w, 'Movies')
      await list(w).waitFor()
      assert.deepEqual(await Promise.all([back.isDisabled(), fwd.isDisabled(), up.isDisabled()]), [false, true, false])
      await up.click()
      await waitUntil(async () => w.folderCalls().at(-1)?.path === '/media')
      await w.v.getByRole('option', { name: /^movies, folder/i }).waitFor().catch(() => {})
      await back.click()
      await waitUntil(async () => (await rowNames(w)).join() === 'extras,one.mkv,two.mkv')
      await fwd.click()
      await waitUntil(async () => (await rowNames(w)).includes('Zeta'))
      assert.equal(await fwd.isDisabled(), true)
      await back.click(); await back.click()
      await w.v.locator('.fx-start').waitFor()
      assert.equal(await back.isDisabled(), true, 'back at the start')
      assert.equal(await fwd.isDisabled(), false)
    } finally { await done(w) }
  })

  test('going somewhere new after going back drops what was ahead', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await w.v.getByRole('button', { name: 'Back' }).click()
      await w.v.locator('.fx-start').waitFor()
      await open(w, 'Home'); await list(w).waitFor()
      assert.equal(await w.v.getByRole('button', { name: 'Forward' }).isDisabled(), true)
    } finally { await done(w) }
  })

  test('Up goes to the folder\'s parent and is off at the top of a drive', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      const up = w.v.getByRole('button', { name: 'Up one folder' })
      await up.click()
      await waitUntil(() => w.folderCalls().at(-1)?.path === '/media')
      await list(w).getByRole('option').first().waitFor()
      await open(w, 'System (Root)')
      await waitUntil(() => w.folderCalls().at(-1)?.path === '/')
      await w.v.getByRole('option', { name: /^home/ }).waitFor()
      assert.equal(await up.isEnabled(), true, 'a drive root with no parent sends Up to the start page')
      await up.click()
      await w.v.locator('.fx-start').waitFor()
      assert.equal(await up.isDisabled(), true)
    } finally { await done(w) }
  })

  test('Refresh asks the host for the same folder again and shows what changed', async () => {
    let n = 0
    const fs = baseFs()
    fs['/media/movies'] = () => listing('/media/movies', n++ ? [e.dir('new', '/media/movies/new')] : [e.dir('old', '/media/movies/old')])
    const w = await openWindow({ fs })
    try {
      await open(w, 'Movies')
      await w.v.getByRole('option', { name: /^old/ }).waitFor()
      await w.v.getByRole('button', { name: 'Refresh' }).click()
      await w.v.getByRole('option', { name: /^new/ }).waitFor()
      assert.equal(w.folderCalls().filter((q) => q.path === '/media/movies').length, 2)
    } finally { await done(w) }
  })

  test('Backspace and Alt+Left go up; Backspace at the top of a drive (nothing above) closes the window', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await list(w).focus()
      await w.page.keyboard.press('Backspace')
      await waitUntil(() => w.folderCalls().at(-1)?.path === '/media')
      await list(w).getByRole('option').first().waitFor()
      await w.page.keyboard.press('Alt+ArrowLeft')
      await waitUntil(() => w.folderCalls().at(-1)?.path === '/')
      await w.v.getByRole('option', { name: /^home/ }).waitFor()
      assert.equal(w.closes.length, 0)
      await w.page.keyboard.press('Backspace')
      await waitUntil(() => w.closes.length === 1)
    } finally { await done(w) }
  })

  test('the history is by folder, not by place on the screen: filter and checkboxes are reset on a move', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await w.v.getByRole('textbox', { name: 'Filter this folder' }).fill('one')
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      await w.v.getByRole('option', { name: /^Zeta/ }).waitFor()
      assert.equal(await w.v.getByRole('textbox', { name: 'Filter this folder' }).inputValue(), '', 'the filter is cleared on a move')
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- IFB-022: the path bar

describe('IFB-022 the path bar', () => {
  test('the path is pieces you can click, from "This server" to the folder you are in', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      const bar = w.v.locator('.fx-path')
      assert.deepEqual(await bar.locator('.fx-crumb').allInnerTexts(), ['This server', '/', 'media', 'movies'])
      await bar.getByRole('button', { name: 'media' }).click()
      await waitUntil(() => w.folderCalls().at(-1)?.path === '/media')
      await w.v.getByRole('option', { name: /^Zeta/ }).waitFor()
      await bar.getByRole('button', { name: 'This server' }).click()
      await w.v.locator('.fx-start').waitFor()
      await waitUntil(async () => (await bar.locator('.fx-crumb').allInnerTexts()).length === 1)
      assert.deepEqual(await bar.locator('.fx-crumb').allInnerTexts(), ['This server'])
    } finally { await done(w) }
  })

  test('a Windows path is split at its backslashes, with the drive first', async () => {
    const sep = '\\'
    const fs = {
      'D:\\Media\\Movies': listing('D:\\Media\\Movies', [e.dir('Old', 'D:\\Media\\Movies\\Old')], { sep, parent: 'D:\\Media' }),
      'D:\\Media': listing('D:\\Media', [], { sep, parent: 'D:\\' }),
      'D:\\': listing('D:\\', [], { sep, parent: null }),
    }
    const w = await openWindow({ fs, places: [{ name: 'D:', path: 'D:\\Media\\Movies', group: 'drives' }] })
    try {
      await w.v.getByRole('navigation', { name: 'Places' }).getByRole('button', { name: 'D:' }).click()
      await list(w).waitFor()
      await waitUntil(async () => (await w.v.locator('.fx-path .fx-crumb').count()) === 4)
      assert.deepEqual(await w.v.locator('.fx-path .fx-crumb').allInnerTexts(), ['This server', 'D:', 'Media', 'Movies'])
      await w.v.locator('.fx-path').getByRole('button', { name: 'D:' }).click()
      await waitUntil(() => w.folderCalls().at(-1)?.path === 'D:\\')
    } finally { await done(w) }
  })

  test('Ctrl+L, or a click on the bar, turns it into a text box named Folder path holding the path, selected so typing replaces it; Enter goes there', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await list(w).focus()
      await w.page.keyboard.press('Control+l')
      const box = w.v.getByRole('textbox', { name: 'Folder path' })
      await box.waitFor()
      assert.equal(await box.inputValue(), '/media/movies')
      assert.equal(await box.evaluate((b) => b === document.activeElement), true, 'typing starts at once')
      assert.equal(await box.evaluate((b) => b.selectionStart === 0 && b.selectionEnd === b.value.length), true, 'the path is selected, so typing replaces it')
      await box.fill('/home/me')
      await box.press('Enter')
      await w.v.getByRole('option', { name: /^docs/ }).waitFor()
      assert.equal(await box.count(), 0, 'the box is gone once you are there')
      assert.equal(w.folderCalls().at(-1).path, '/home/me')
      // a click on the empty part of the bar does the same
      const bar = await w.v.locator('.fx-path').boundingBox()
      await w.v.locator('.fx-path').click({ position: { x: bar.width - 6, y: 5 } })
      await box.waitFor()
      assert.equal(await box.inputValue(), '/home/me')
    } finally { await done(w) }
  })

  test('Escape in the path box only stops typing; it does not close the window; leaving the box also stops it', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await list(w).focus()
      await w.page.keyboard.press('Control+l')
      const box = w.v.getByRole('textbox', { name: 'Folder path' })
      await box.waitFor()
      await w.page.keyboard.press('Escape')
      await box.waitFor({ state: 'detached' })
      assert.equal(w.closes.length, 0)
      await list(w).focus()
      await w.page.keyboard.press('Control+l')
      await box.waitFor()
      await w.v.getByRole('textbox', { name: 'Filter this folder' }).focus()
      await box.waitFor({ state: 'detached' })
    } finally { await done(w) }
  })

  test('a path that does not exist shows the host\'s words as an alert, and the bar still shows where that was', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await list(w).focus()
      await w.page.keyboard.press('Control+l')
      await w.v.getByRole('textbox', { name: 'Folder path' }).fill('/media/missing/deeper')
      await w.page.keyboard.press('Enter')
      const alert = w.v.getByRole('alert')
      await alert.waitFor()
      assert.equal(await alert.innerText(), 'There is no folder /media/missing/deeper')
      assert.deepEqual(await w.v.locator('.fx-path .fx-crumb').allInnerTexts(), ['This server', '/', 'media', 'missing', 'deeper'])
      assert.equal(await w.v.getByRole('button', { name: 'Use this folder' }).isDisabled(), true, 'nothing of the folder before stays to be chosen')
      assert.equal(await list(w).getByRole('option').count(), 0)
      // and Up works from the folder that was tried
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      await waitUntil(() => w.folderCalls().at(-1)?.path === '/media/missing')
    } finally { await done(w) }
  })

  test('IFB-006: a network path typed in is sent as typed and what the host says about it is shown; nothing is listed', async () => {
    const refusal = 'A folder on another machine can\'t be opened here. Mount it on the server first.'
    const w = await openWindow({ handler: (op, q) => { if (op === 'browseFolder' && /^(\\\\|\/\/|smb:)/.test(q.path)) throw new Refused(refusal) } })
    try {
      await w.win.waitFor()
      for (const path of ['\\\\nas\\media', '//nas/media', 'smb://nas/media']) {
        await w.win.focus()
        await w.page.keyboard.press('Control+l')
        await w.v.getByRole('textbox', { name: 'Folder path' }).fill(path)
        await w.page.keyboard.press('Enter')
        await waitUntil(() => w.folderCalls().at(-1)?.path === path)
        const alert = w.v.getByRole('alert')
        await alert.waitFor()
        assert.equal(await alert.innerText(), refusal)
        assert.equal(await list(w).getByRole('option').count(), 0)
        assert.equal(await w.v.getByRole('button', { name: 'Use this folder' }).isDisabled(), true)
      }
      assert.deepEqual(w.closes, [], 'no network folder is ever given back')
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- IFB-023..026: filter, Files, Hidden, sort

describe('IFB-023 the filter', () => {
  test('narrows the folder as you type, ignoring case, and says so when nothing matches', async () => {
    const w = await openWindow()
    try {
      await open(w, 'System (Root)'); await list(w).getByRole('option').first().waitFor()
      await w.v.getByRole('navigation', { name: 'Places' }).getByRole('button', { name: 'Home' }).click()
      await w.v.getByRole('option', { name: /^docs/ }).waitFor()
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      await w.v.getByRole('option', { name: /^me/ }).waitFor()
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      await w.v.getByRole('option', { name: /^home/ }).waitFor()
      const box = w.v.getByRole('textbox', { name: 'Filter this folder' })
      await box.fill('HO')
      assert.deepEqual(await rowNames(w), ['home'])
      await box.fill('zzz')
      assert.equal(await w.v.locator('.fx-empty').innerText(), 'Nothing here matches “zzz”.')
      await box.fill('')
      assert.deepEqual(await rowNames(w), ['home', 'media'])
    } finally { await done(w) }
  })

  test('/ and Ctrl+F jump to it, and typing there does not trigger the window\'s other keys', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      const box = w.v.getByRole('textbox', { name: 'Filter this folder' })
      await list(w).focus()
      await w.page.keyboard.press('/')
      assert.equal(await box.evaluate((b) => b === document.activeElement), true)
      assert.equal(await box.inputValue(), '', 'the slash is not typed')
      await w.page.keyboard.type('one')
      await w.page.keyboard.press('Backspace')
      assert.equal(await box.inputValue(), 'on', 'Backspace edits the text and does not go up')
      assert.equal(w.folderCalls().at(-1).path, '/media/movies')
      await list(w).focus()
      await w.page.keyboard.press('Control+f')
      assert.equal(await box.evaluate((b) => b === document.activeElement), true)
    } finally { await done(w) }
  })

  test('the filter is shown only inside a folder\'s listing and is emptied when you move', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await w.v.getByRole('textbox', { name: 'Filter this folder' }).fill('two')
      assert.deepEqual(await rowNames(w), ['two.mkv'])
      await w.v.getByRole('button', { name: 'Refresh' }).click()
      await w.v.getByRole('option', { name: /^two/ }).waitFor()
      assert.deepEqual(await rowNames(w), ['two.mkv'], 'a refresh keeps the filter')
    } finally { await done(w) }
  })
})

describe('IFB-024 the Files checkbox', () => {
  test('on by default; turning it off leaves folders only, and the row count of folders is unchanged', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      const files = w.v.getByRole('checkbox', { name: 'Files' })
      assert.equal(await files.isChecked(), true)
      assert.deepEqual(await rowNames(w), ['extras', 'one.mkv', 'two.mkv'])
      await files.uncheck()
      assert.deepEqual(await rowNames(w), ['extras'])
      await files.check()
      assert.deepEqual(await rowNames(w), ['extras', 'one.mkv', 'two.mkv'])
      assert.equal(w.folderCalls().length, 1, 'it filters what was listed, and does not ask the host again')
    } finally { await done(w) }
  })

  test('with files off, a folder with only files says there are no folders, and you can still use it', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      await w.v.getByRole('option', { name: /^Zeta/ }).waitFor()
      await open(w, 'System (Root)')
      await w.v.getByRole('option', { name: /^media/ }).waitFor()
      await w.v.getByRole('option', { name: /^media/ }).getByRole('button', { name: 'media' }).click()
      await w.v.getByRole('option', { name: /^Zeta/ }).waitFor()
      await w.v.getByRole('option', { name: /^Zeta/ }).getByRole('button', { name: 'Zeta' }).click()
      await w.v.locator('.fx-empty').waitFor()
      assert.equal(await w.v.locator('.fx-empty').innerText(), 'No folders here. You can still use this folder.')
      assert.equal(await w.v.getByRole('button', { name: 'Use this folder' }).isEnabled(), true)
    } finally { await done(w) }
  })
})

describe('IFB-025 the Hidden checkbox', () => {
  test('off by default; turning it on asks the host again with showHidden and shows the hidden entries marked', async () => {
    const fs = baseFs()
    fs['/media'] = (q) => listing('/media', q.showHidden ? MEDIA : MEDIA.filter((x) => !x.hidden))
    const w = await openWindow({ fs })
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      await w.v.getByRole('option', { name: /^Zeta/ }).waitFor()
      const hidden = w.v.getByRole('checkbox', { name: 'Hidden' })
      assert.equal(await hidden.isChecked(), false)
      assert.equal((await rowNames(w)).some((n) => n.startsWith('.')), false)
      await hidden.check()
      await w.v.getByRole('option', { name: /^\.cache/ }).waitFor()
      assert.deepEqual(w.folderCalls().at(-1), { path: '/media', showHidden: true })
      assert.match(await w.v.getByRole('option', { name: /^\.cache/ }).getAttribute('class'), /\bhidden\b/)
      assert.match(await w.v.getByRole('option', { name: /^\.secret\.mkv/ }).getAttribute('class'), /\bhidden\b/)
      await hidden.uncheck()
      await w.v.getByRole('option', { name: /^\.cache/ }).waitFor({ state: 'detached' })
      assert.deepEqual(w.folderCalls().at(-1), { path: '/media', showHidden: false })
    } finally { await done(w) }
  })

  test('the choice stays as you move to another folder', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await w.v.getByRole('checkbox', { name: 'Hidden' }).check()
      await waitUntil(() => w.folderCalls().at(-1)?.showHidden === true)
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      await waitUntil(() => w.folderCalls().at(-1)?.path === '/media')
      assert.equal(w.folderCalls().at(-1).showHidden, true)
    } finally { await done(w) }
  })
})

describe('IFB-026 sorting', () => {
  const order = async (w) => rowNames(w)

  test('by name: folders first, then files, each in natural order that ignores case ("alpha 2" before "alpha 10")', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      await w.v.getByRole('option', { name: /^Zeta/ }).waitFor()
      assert.deepEqual(await order(w), ['alpha 2', 'alpha 10', 'Disc', 'Zeta', 'a.mp3', 'b.mkv', 'notes.txt'])
    } finally { await done(w) }
  })

  test('by date modified: newest first; by size: largest first; folders stay on top', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      await w.v.getByRole('option', { name: /^Zeta/ }).waitFor()
      const sort = w.v.getByRole('combobox', { name: 'Sort by' })
      assert.deepEqual(await sort.locator('option').allInnerTexts(), ['Name', 'Date modified', 'Size'])
      await sort.selectOption('modified')
      const byDate = await order(w)
      assert.deepEqual(byDate.slice(0, 1), ['alpha 2'], 'the newest folder first')
      assert.equal(byDate.at(-1), 'a.mp3', 'the oldest file last')
      assert.deepEqual(byDate.slice(-3), ['b.mkv', 'notes.txt', 'a.mp3'], 'files, the newest first')
      await sort.selectOption('size')
      const bySize = await order(w)
      assert.deepEqual(bySize.slice(-3), ['b.mkv', 'a.mp3', 'notes.txt'], 'files, the largest first, after every folder')
      assert.equal(bySize.slice(0, 4).every((n) => ['alpha 2', 'alpha 10', 'Disc', 'Zeta'].includes(n)), true)
      await sort.selectOption('name')
      assert.deepEqual((await order(w)).slice(0, 2), ['alpha 2', 'alpha 10'])
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- IFB-027: choosing folders

describe('IFB-027 choosing folders', () => {
  const into = async (w) => { await open(w, 'Movies'); await list(w).waitFor() }

  test('Use this folder is off on the start page and gives the folder you are in', async () => {
    const w = await openWindow()
    try {
      const use = w.v.getByRole('button', { name: 'Use this folder' })
      await w.v.locator('.fx-start').waitFor()
      assert.equal(await use.isDisabled(), true)
      await into(w)
      await use.click()
      await waitUntil(() => w.closes.length === 1)
      assert.deepEqual(w.closes, [{ folders: ['/media/movies'] }])
    } finally { await done(w) }
  })

  test('clicking a folder ticks it (and says so to a screen reader); ticks add up and the button counts them', async () => {
    const w = await openWindow()
    try {
      await open(w, 'System (Root)')
      await w.v.getByRole('option', { name: /^media/ }).waitFor()
      await w.v.getByRole('option', { name: /^media/ }).getByRole('button', { name: 'media' }).click()
      await w.v.getByRole('option', { name: /^Zeta/ }).waitFor()
      const zeta = w.v.getByRole('option', { name: /^Zeta/ }), disc = w.v.getByRole('option', { name: /^Disc/ })
      assert.equal(await zeta.getAttribute('aria-selected'), 'false')
      await zeta.click()
      assert.equal(await zeta.getAttribute('aria-selected'), 'true')
      assert.match(await w.v.locator('.fx-hint').innerText(), /^1 folder ticked/)
      await disc.click()
      assert.match(await w.v.locator('.fx-hint').innerText(), /^2 folders ticked/)
      await w.v.getByRole('button', { name: 'Use 2 ticked folders' }).click()
      await waitUntil(() => w.closes.length === 1)
      assert.deepEqual(w.closes, [{ folders: ['/media/zeta', '/media/Disc'] }])
    } finally { await done(w) }
  })

  test('clicking a ticked folder unticks it, and the button goes back to Use this folder', async () => {
    const w = await openWindow()
    try {
      await into(w)
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      await w.v.getByRole('option', { name: /^Zeta/ }).click()
      await w.v.getByRole('button', { name: 'Use ticked folder' }).waitFor()
      await w.v.getByRole('option', { name: /^Zeta/ }).click()
      assert.equal(await w.v.getByRole('option', { name: /^Zeta/ }).getAttribute('aria-selected'), 'false')
      await w.v.getByRole('button', { name: 'Use this folder' }).waitFor()
    } finally { await done(w) }
  })

  test('files cannot be ticked; the folder you are in is not given when others are ticked', async () => {
    const w = await openWindow()
    try {
      await into(w)
      await w.v.getByRole('option', { name: /^one\.mkv/ }).click()
      await w.v.getByRole('button', { name: 'Use this folder' }).waitFor()
      assert.equal(await w.v.getByRole('option', { name: /^one\.mkv/ }).getAttribute('aria-selected'), 'false')
      await w.v.getByRole('option', { name: /^extras/ }).click()
      await w.v.getByRole('button', { name: 'Use ticked folder' }).click()
      await waitUntil(() => w.closes.length === 1)
      assert.deepEqual(w.closes, [{ folders: ['/media/movies/extras'] }])
    } finally { await done(w) }
  })

  test('with multiple off, a second tick replaces the first and the list is not multiselectable', async () => {
    const w = await openWindow({ params: { multiple: false } })
    try {
      await into(w)
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      assert.equal(await list(w).getAttribute('aria-multiselectable'), 'false')
      await w.v.getByRole('option', { name: /^Zeta/ }).click()
      await w.v.getByRole('option', { name: /^Disc/ }).click()
      assert.equal(await w.v.getByRole('option', { name: /^Zeta/ }).getAttribute('aria-selected'), 'false')
      assert.match(await w.v.locator('.fx-hint').innerText(), /^1 folder ticked/)
      await w.v.getByRole('button', { name: 'Use ticked folder' }).click()
      await waitUntil(() => w.closes.length === 1)
      assert.deepEqual(w.closes, [{ folders: ['/media/Disc'] }])
    } finally { await done(w) }
  })

  test('Cancel with folders ticked gives nothing; the hint is the guide for an empty choice', async () => {
    const w = await openWindow()
    try {
      await into(w)
      assert.equal(await w.v.locator('.fx-hint').innerText(), 'Click a folder to tick it, or open it to look inside.')
      await w.v.getByRole('option', { name: /^extras/ }).click()
      await w.v.getByRole('button', { name: 'Cancel' }).click()
      await waitUntil(() => w.closes.length === 1)
      assert.deepEqual(w.closes, [undefined])
    } finally { await done(w) }
  })

  test('opening a folder: its name button or a double click, not a single click on the row', async () => {
    const w = await openWindow()
    try {
      await open(w, 'System (Root)'); await w.v.getByRole('option', { name: /^home/ }).waitFor()
      await w.v.getByRole('option', { name: /^home/ }).click()
      assert.equal(w.folderCalls().at(-1).path, '/', 'one click only ticks')
      await w.v.getByRole('option', { name: /^home/ }).dblclick()
      await waitUntil(() => w.folderCalls().at(-1)?.path === '/home')
      await w.v.getByRole('option', { name: /^me/ }).getByRole('button', { name: 'me' }).click()
      await waitUntil(() => w.folderCalls().at(-1)?.path === '/home/me')
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- IFB-028: keyboard

describe('IFB-028 keyboard use', () => {
  test('the list takes the arrows, Enter opens and Space ticks; the highlighted row is announced by aria-activedescendant', async () => {
    const w = await openWindow()
    try {
      await open(w, 'System (Root)'); await w.v.getByRole('option', { name: /^home/ }).waitFor()
      await list(w).focus()
      const active = async () => list(w).evaluate((l) => document.getElementById(l.getAttribute('aria-activedescendant')).getAttribute('aria-label'))
      assert.equal(await active(), 'home, folder')
      await w.page.keyboard.press('ArrowDown')
      assert.equal(await active(), 'media, folder')
      await w.page.keyboard.press('ArrowDown')
      assert.equal(await active(), 'media, folder', 'stops at the last row')
      await w.page.keyboard.press('ArrowUp'); await w.page.keyboard.press('ArrowUp')
      assert.equal(await active(), 'home, folder', 'stops at the first row')
      await w.page.keyboard.press('ArrowDown')
      await w.page.keyboard.press('Space')
      assert.equal(await w.v.getByRole('option', { name: /^media/ }).getAttribute('aria-selected'), 'true')
      await w.page.keyboard.press('Enter')
      await waitUntil(() => w.folderCalls().at(-1)?.path === '/media')
      await w.v.getByRole('option', { name: /^Zeta/ }).waitFor()
      assert.equal(await active(), 'alpha 2, folder', 'a new folder starts at its first row')
    } finally { await done(w) }
  })

  test('Space and Enter on a button press that button and do nothing to the list', async () => {
    const w = await openWindow()
    try {
      await open(w, 'System (Root)'); await w.v.getByRole('option', { name: /^home/ }).waitFor()
      await w.v.getByRole('button', { name: 'Refresh' }).focus()
      await w.page.keyboard.press('Enter')
      await waitUntil(() => w.folderCalls().filter((q) => q.path === '/').length === 2)
      assert.equal(await w.v.getByRole('option', { name: /^home/ }).getAttribute('aria-selected'), 'false')
      assert.equal(w.folderCalls().at(-1).path, '/')
    } finally { await done(w) }
  })

  test('the whole way to a chosen folder is possible with the keyboard alone', async () => {
    const w = await openWindow()
    try {
      await w.v.getByRole('navigation', { name: 'Places' }).getByRole('button', { name: 'Movies' }).waitFor()
      await w.v.getByRole('navigation', { name: 'Places' }).getByRole('button', { name: 'Movies' }).focus()
      await w.page.keyboard.press('Enter')
      await list(w).waitFor()
      await w.page.keyboard.press('Control+l')
      await w.page.keyboard.type('/home/me') // the path that was there is selected, so this replaces it
      await w.page.keyboard.press('Enter')
      await w.v.getByRole('option', { name: /^docs/ }).waitFor()
      await list(w).focus()
      await w.page.keyboard.press('Space')
      await w.page.keyboard.press('Tab')
      // Tab through to the button that gives the folders
      for (let i = 0; i < 40; i++) {
        const name = await w.v.locator(':focus').evaluate((el) => el.textContent.trim())
        if (name === 'Use ticked folder') break
        await w.page.keyboard.press('Tab')
      }
      await w.page.keyboard.press('Enter')
      await waitUntil(() => w.closes.length === 1)
      assert.deepEqual(w.closes, [{ folders: ['/home/me/docs'] }])
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- IFB-029: rows and labels

describe('IFB-029 rows and screen-reader labels', () => {
  test('each row says its name and what it is; sizes and disc folders are spoken', async () => {
    const w = await openWindow()
    try {
      await open(w, 'System (Root)'); await w.v.getByRole('option', { name: /^media/ }).waitFor()
      await w.v.getByRole('option', { name: /^media/ }).getByRole('button', { name: 'media' }).click()
      await w.v.getByRole('option', { name: /^Zeta/ }).waitFor()
      const labels = await list(w).getByRole('option').evaluateAll((os) => os.map((o) => o.getAttribute('aria-label')))
      assert.deepEqual(labels, ['alpha 2, folder', 'alpha 10, folder', 'Disc, DVD folder', 'Zeta, folder', 'a.mp3, audio, 4.0 KB', 'b.mkv, video, 1.5 GB', 'notes.txt, file, 12 B'])
    } finally { await done(w) }
  })

  test('a Blu-ray folder says so; kinds are named for the eye as well; dates and sizes show', async () => {
    const fs = baseFs()
    fs['/media/movies'] = listing('/media/movies', [e.dir('Disc', '/media/movies/Disc', { disc: 'bluray' }), e.file('book.epub', '/media/movies/book.epub', 'book', 2048, { modified: 1700000000 }), e.file('x.iso', '/media/movies/x.iso', 'disc', 5 * 1024 ** 3)])
    const w = await openWindow({ fs })
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      assert.deepEqual(await list(w).getByRole('option').evaluateAll((os) => os.map((o) => o.getAttribute('aria-label'))), ['Disc, Blu-ray folder', 'book.epub, book, 2.0 KB', 'x.iso, disc image, 5.0 GB'])
      assert.equal(await w.v.getByRole('option', { name: /^Disc/ }).locator('.fx-badge').innerText(), 'Blu-ray')
      assert.equal(await w.v.getByRole('option', { name: /^book/ }).locator('.fx-kind').innerText(), 'Book')
      assert.match(await w.v.getByRole('option', { name: /^book/ }).locator('.fx-date').innerText(), /2023/)
      assert.equal(await w.v.getByRole('option', { name: /^book/ }).locator('.fx-size').innerText(), '2.0 KB')
    } finally { await done(w) }
  })

  test('the controls have names: list, places, header and footer buttons, checkboxes, sort, filter', async () => {
    const w = await openWindow()
    try {
      await open(w, 'Movies'); await list(w).waitFor()
      for (const [role, name] of [['listbox', 'Folders and files'], ['navigation', 'Places'], ['button', 'Close'], ['button', 'Back'], ['button', 'Forward'], ['button', 'Up one folder'], ['button', 'Refresh'], ['checkbox', 'Files'], ['checkbox', 'Hidden'], ['combobox', 'Sort by'], ['textbox', 'Filter this folder'], ['button', 'Cancel'], ['button', 'Use this folder']]) {
        assert.equal(await w.v.getByRole(role, { name, exact: true }).count(), 1, `${role} ${name}`)
      }
      assert.equal(await w.v.locator('.fx-row-head').getAttribute('aria-hidden'), 'true', 'the column header row is decoration')
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- IFB-030 / 035: the container note

describe('IFB-030 and IFB-035 the container note is drawn from what the module sends', () => {
  const help = {
    title: 'The server runs as user 1000 in a container',
    text: 'The folder `/mnt/nas` is owned by **user 33**. Run the container as that user, or change the owner.',
    links: [{ label: 'Read the guide', aria: 'Read the guide', href: 'https://example.test/guide' }, { label: 'Docker', aria: 'Fix this on Docker', href: 'https://example.test/docker' }, { label: 'Kubernetes', aria: 'Fix this on Kubernetes', href: 'https://example.test/k8s' }],
  }
  const access = (why) => ({ why, folder: '/mnt/nas', uid: 1000, gid: 1000, ownerUid: 33, ownerGid: 33, help })
  const fs = () => ({
    '/mnt/nas': () => ({ path: '/mnt/nas', parent: '/mnt', sep: '/', entries: [], note: 'denied', access: access('denied') }),
    '/mnt/empty': () => ({ path: '/mnt/empty', parent: '/mnt', sep: '/', entries: [], counts: {}, note: 'empty-mount', access: access('empty-mount') }),
    '/mnt/script': () => ({ path: '/mnt/script', parent: '/mnt', sep: '/', entries: [], note: 'denied', access: { ...access('denied'), help: { title: '<img src=x onerror=window.__owned=1>', text: '**<b>bold</b>** and `<i>code</i>`', links: [] } } }),
    '/mnt/odd': () => ({ path: '/mnt/odd', parent: '/mnt', sep: '/', entries: [], note: 'denied', access: { why: 'denied', help: { title: 3 } } }),
    '/': listing('/', [e.dir('mnt', '/mnt')], { parent: null }),
  })
  const goto = async (w, path) => {
    await w.win.focus()
    await w.page.keyboard.press('Control+l')
    await w.v.getByRole('textbox', { name: 'Folder path' }).fill(path)
    await w.page.keyboard.press('Enter')
  }

  test('a folder the server may not open: an alert, then the note with the module\'s title, words and links; nothing to choose', async () => {
    const w = await openWindow({ fs: fs() })
    try {
      await w.win.waitFor()
      await goto(w, '/mnt/nas')
      const note = w.v.getByRole('region', { name: help.title })
      await note.waitFor()
      assert.match(await w.v.getByRole('alert').innerText(), /can't open this folder/)
      assert.equal(await note.locator('p').first().innerText(), 'The folder /mnt/nas is owned by user 33. Run the container as that user, or change the owner.')
      assert.equal(await note.locator('b').count(), 2, 'the title and one bold word')
      assert.equal(await note.locator('code').innerText(), '/mnt/nas')
      const links = await note.locator('a').evaluateAll((as) => as.map((a) => [a.textContent, a.getAttribute('aria-label'), a.getAttribute('href'), a.target, a.rel]))
      assert.deepEqual(links, [['Read the guide', null, 'https://example.test/guide', '_blank', 'noreferrer'], ['Docker', 'Fix this on Docker', 'https://example.test/docker', '_blank', 'noreferrer'], ['Kubernetes', 'Fix this on Kubernetes', 'https://example.test/k8s', '_blank', 'noreferrer']])
      assert.equal(await w.v.getByRole('button', { name: 'Use this folder' }).isDisabled(), true)
      assert.equal(await w.v.locator('.fx-empty').count(), 0, 'the note replaces the empty-folder line')
    } finally { await done(w) }
  })

  test('a mount point that looks empty is a listing with the note: the folder can still be used', async () => {
    const w = await openWindow({ fs: fs() })
    try {
      await w.win.waitFor()
      await goto(w, '/mnt/empty')
      await w.v.getByRole('region', { name: help.title }).waitFor()
      assert.equal(await w.v.getByRole('alert').count(), 0, 'no error: the folder was read')
      assert.equal(await w.v.getByRole('button', { name: 'Use this folder' }).isEnabled(), true)
    } finally { await done(w) }
  })

  test('the note goes away when you leave the folder', async () => {
    const w = await openWindow({ fs: fs() })
    try {
      await w.win.waitFor()
      await goto(w, '/mnt/nas')
      await w.v.getByRole('region', { name: help.title }).waitFor()
      await w.v.getByRole('button', { name: 'Back' }).click()
      await w.v.locator('.fx-start').waitFor()
      await waitUntil(async () => (await w.v.getByRole('region').count()) === 0)
    } finally { await done(w) }
  })

  test('the module\'s words are drawn as text, never as markup; a note that is not a note is not drawn', async () => {
    const w = await openWindow({ fs: fs() })
    try {
      await w.win.waitFor()
      await goto(w, '/mnt/script')
      const note = w.v.locator('.fx-note')
      await note.waitFor()
      assert.equal(await note.locator('img, i').count(), 0)
      assert.match(await note.innerText(), /<img src=x onerror=window.__owned=1>/)
      assert.equal(await note.locator('p b').innerText(), '<b>bold</b>')
      assert.equal(await note.locator('p code').innerText(), '<i>code</i>')
      assert.equal(await w.page.evaluate(() => window.__owned), undefined)
      await goto(w, '/mnt/odd')
      await w.v.locator('.fx-note').waitFor({ state: 'detached' })
      await waitUntil(() => w.folderCalls().at(-1)?.path === '/mnt/odd', 'the odd folder to be asked for')
      assert.deepEqual(w.folderCalls().at(-1), { path: '/mnt/odd', showHidden: false })
      assert.match(await w.v.getByRole('alert').innerText(), /can't open this folder/)
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- IFB-032: the summary line and states

describe('IFB-032 the summary line and the list\'s states', () => {
  test('the summary counts videos, disc images, audio, books and folders, with plurals, and says Empty folder', async () => {
    const fs = baseFs()
    fs['/media/movies'] = listing('/media/movies', [e.file('a.mkv', '/a', 'video', 1), e.file('b.mkv', '/b', 'video', 1), e.file('c.iso', '/c', 'disc', 1), e.file('d.mp3', '/d', 'audio', 1), e.file('e.epub', '/e', 'book', 1), e.file('f.epub', '/f', 'book', 1), e.dir('g', '/media/movies/g')])
    const w = await openWindow({ fs })
    try {
      await open(w, 'Movies')
      await summary(w).filter({ hasText: '2 videos' }).waitFor()
      assert.equal(await summary(w).innerText(), '2 videos · 1 disc image · 1 audio file · 2 books · 1 folder')
      await w.v.getByRole('button', { name: 'Up one folder' }).click()
      await w.v.getByRole('option', { name: /^Zeta/ }).click()
      await w.v.getByRole('option', { name: /^Zeta/ }).getByRole('button', { name: 'Zeta' }).click()
      await summary(w).filter({ hasText: 'Empty folder' }).waitFor()
    } finally { await done(w) }
  })

  test('the summary is a polite live region, and says when the listing was cut short', async () => {
    const fs = baseFs()
    fs['/media/movies'] = listing('/media/movies', [e.file('a.mkv', '/a', 'video', 1)], { truncated: true })
    const w = await openWindow({ fs })
    try {
      await open(w, 'Movies')
      await summary(w).filter({ hasText: 'showing the first 1' }).waitFor()
      assert.equal(await summary(w).innerText(), '1 video · showing the first 1')
      assert.equal(await summary(w).getAttribute('aria-live'), 'polite')
    } finally { await done(w) }
  })

  test('a slow folder shows Loading… and cannot be used until it arrives', async () => {
    let release
    const gate = new Promise((r) => { release = r })
    const fs = baseFs()
    fs['/media/movies'] = async () => { await gate; return listing('/media/movies', [e.dir('x', '/media/movies/x')]) }
    const w = await openWindow({ fs })
    try {
      await open(w, 'Movies', { wait: false })
      await summary(w).filter({ hasText: 'Loading…' }).waitFor()
      assert.equal(await w.v.getByRole('button', { name: 'Use this folder' }).isDisabled(), true)
      release()
      await w.v.getByRole('option', { name: /^x/ }).waitFor()
      assert.equal(await summary(w).innerText(), '1 folder')
    } finally { release(); await done(w) }
  })

  test('the answer of a folder you have already left is ignored', async () => {
    let release
    const gate = new Promise((r) => { release = r })
    const fs = baseFs()
    fs['/media/movies'] = async () => { await gate; return listing('/media/movies', [e.dir('late', '/media/movies/late')]) }
    const w = await openWindow({ fs })
    try {
      await open(w, 'Movies', { wait: false })
      await summary(w).filter({ hasText: 'Loading…' }).waitFor()
      await open(w, 'Home', { wait: false })
      await w.v.getByRole('option', { name: /^docs/ }).waitFor()
      release()
      await waitUntil(() => w.calls.length >= 3)
      assert.deepEqual(await rowNames(w), ['docs'])
      assert.equal(await w.v.getByRole('option', { name: /^late/ }).count(), 0)
    } finally { release(); await done(w) }
  })

  test('an error shows its words in an alert, an empty folder says so, and a filter with no match says what it looked for', async () => {
    const fs = baseFs()
    fs['/media/movies'] = () => { throw new Refused('Disk is asleep') }
    const w = await openWindow({ fs })
    try {
      await open(w, 'Movies')
      assert.equal(await w.v.getByRole('alert').innerText(), 'Disk is asleep')
      assert.equal(await summary(w).innerText(), '', 'no counts after an error')
      await open(w, 'Home'); await w.v.getByRole('option', { name: /^docs/ }).waitFor()
      assert.equal(await w.v.getByRole('alert').count(), 0, 'the error is gone with the move')
    } finally { await done(w) }
  })

  test('IFB-019: a list of thousands of folders is drawn and stays usable', async () => {
    const many = Array.from({ length: 3000 }, (_, i) => e.dir(`folder ${String(i).padStart(4, '0')}`, `/media/movies/f${i}`))
    const fs = baseFs()
    fs['/media/movies'] = listing('/media/movies', many, { truncated: true })
    const w = await openWindow({ fs })
    try {
      await open(w, 'Movies')
      await summary(w).filter({ hasText: 'showing the first 3,000' }).waitFor()
      assert.ok(await list(w).getByRole('option').count() < 100, 'only the rows in view are drawn')
      await w.v.getByRole('textbox', { name: 'Filter this folder' }).fill('2999')
      assert.deepEqual(await rowNames(w), ['folder 2999'])
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- IFB-040: rows drawn only in view

const BIG = (n, extra = {}) => {
  const fs = baseFs()
  fs['/media/movies'] = listing('/media/movies', Array.from({ length: n }, (_, i) => e.dir(`folder ${String(i).padStart(5, '0')}`, `/media/movies/f${i}`, { modified: 1700000000 + i, ...extra })), { truncated: false })
  return fs
}
const scrollTo = (w, top) => list(w).evaluate((l, t) => { l.scrollTop = t }, top)
const drawnNames = (w) => list(w).getByRole('option').evaluateAll((os) => os.map((o) => o.querySelector('.fx-name > :first-child').textContent))

describe('IFB-040 a big folder draws only the rows in view', () => {
  test('5000 folders are 5000 rows to a screen reader, and a few dozen in the page', async () => {
    const w = await openWindow({ fs: BIG(5000) })
    try {
      await open(w, 'Movies')
      const options = list(w).getByRole('option')
      await options.first().waitFor()
      const drawn = await options.count()
      assert.ok(drawn > 5 && drawn < 80, `${drawn} rows are in the page`)
      assert.equal(await options.first().getAttribute('aria-setsize'), '5000')
      assert.equal(await options.first().getAttribute('aria-posinset'), '1')
      assert.equal(await summary(w).innerText(), '5000 folders', 'the summary counts them all')
      assert.equal(await list(w).evaluate((l) => l.querySelector('.fx-rows').getBoundingClientRect().height), 5000 * 44, 'the list is as tall as all of them, so it scrolls as if all were there')
    } finally { await done(w) }
  })

  test('scrolling draws the rows that come into view and drops the ones that left; the end of the list is reachable', async () => {
    const w = await openWindow({ fs: BIG(5000) })
    try {
      await open(w, 'Movies')
      await list(w).getByRole('option').first().waitFor()
      await scrollTo(w, 2500 * 44)
      await w.v.getByRole('option', { name: /^folder 02510,/ }).waitFor()
      const names = await drawnNames(w)
      // The row with focus (the first) is always drawn, since the list names it as the active one; the rest left behind are gone.
      assert.ok(names.length < 80 && names.every((n) => n === 'folder 00000' || n >= 'folder 02400'), 'the rows left behind are gone')
      assert.equal(await w.v.getByRole('option', { name: /^folder 02510,/ }).getAttribute('aria-posinset'), '2511')
      await scrollTo(w, 5000 * 44)
      await w.v.getByRole('option', { name: /^folder 04999,/ }).waitFor()
      await scrollTo(w, 0)
      await w.v.getByRole('option', { name: /^folder 00000,/ }).waitFor()
    } finally { await done(w) }
  })

  test('the keyboard walks a big list: End, Home, PageDown and the arrows keep the active row drawn and in view', async () => {
    const w = await openWindow({ fs: BIG(5000) })
    try {
      await open(w, 'Movies')
      await list(w).getByRole('option').first().waitFor()
      await list(w).focus()
      const active = () => list(w).evaluate((l) => document.getElementById(l.getAttribute('aria-activedescendant')).getAttribute('aria-label'))
      const inView = () => list(w).evaluate((l) => {
        const row = document.getElementById(l.getAttribute('aria-activedescendant')).getBoundingClientRect(), box = l.getBoundingClientRect()
        return row.top >= box.top - 1 && row.bottom <= box.bottom + 1
      })
      await w.page.keyboard.press('End')
      await waitUntil(async () => (await active()) === 'folder 04999, folder' && (await inView()))
      await w.page.keyboard.press('Home')
      await waitUntil(async () => (await active()) === 'folder 00000, folder' && (await inView()))
      await w.page.keyboard.press('PageDown')
      const afterPage = await active()
      assert.notEqual(afterPage, 'folder 00000, folder')
      assert.ok(await inView(), 'a page down leaves the row in view')
      for (let i = 0; i < 40; i++) await w.page.keyboard.press('ArrowDown')
      assert.ok(await inView(), 'forty arrows down leave the row in view')
      const n = Number(/folder (\d+),/.exec(await active())[1])
      assert.ok(n > 40, `the active row moved on to ${n}`)
      await w.page.keyboard.press('PageUp')
      assert.ok(await inView())
    } finally { await done(w) }
  })

  test('a folder ticked and then scrolled out of the page stays ticked, and Use gives it', async () => {
    const w = await openWindow({ fs: BIG(3000) })
    try {
      await open(w, 'Movies')
      await w.v.getByRole('option', { name: /^folder 00002,/ }).click()
      await scrollTo(w, 2000 * 44)
      await w.v.getByRole('option', { name: /^folder 02000,/ }).waitFor()
      await w.v.getByRole('option', { name: /^folder 02001,/ }).click() // focus moves here, so the first row is no longer kept drawn
      await waitUntil(async () => (await w.v.getByRole('option', { name: /^folder 00002,/ }).count()) === 0, 'the ticked row to leave the page')
      assert.match(await w.v.locator('.fx-hint').innerText(), /^2 folders ticked/)
      await scrollTo(w, 0)
      assert.equal(await w.v.getByRole('option', { name: /^folder 00002,/ }).getAttribute('aria-selected'), 'true', 'back in view it is still ticked')
      await w.v.getByRole('button', { name: 'Use 2 ticked folders' }).click()
      await waitUntil(() => w.closes.length === 1)
      assert.deepEqual(w.closes, [{ folders: ['/media/movies/f2', '/media/movies/f2001'] }])
    } finally { await done(w) }
  })

  test('a new folder, filter or order starts at the top; a short folder has no gap', async () => {
    const w = await openWindow({ fs: BIG(2000) })
    try {
      await open(w, 'Movies')
      await list(w).getByRole('option').first().waitFor()
      await scrollTo(w, 1500 * 44)
      await w.v.getByRole('option', { name: /^folder 01500,/ }).waitFor()
      await w.v.getByRole('textbox', { name: 'Filter this folder' }).fill('folder 0000')
      await waitUntil(async () => (await rowNames(w)).length === 10)
      assert.equal(await list(w).evaluate((l) => l.scrollTop), 0)
      assert.equal(await list(w).getByRole('option').count(), 10)
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- IFB-041: disc folders, looked for lazily

describe('IFB-041 disc folders are looked for in the rows in view, once', () => {
  // 150 folders: more than the 100 that a listing used to look inside, with discs at both ends.
  const fsOf = () => {
    const fs = baseFs()
    fs['/media/movies'] = listing('/media/movies', Array.from({ length: 150 }, (_, i) => e.dir(`d${String(i).padStart(3, '0')}`, `/media/movies/d${i}`, { modified: 1700000000 + i })))
    return fs
  }
  const holds = { '/media/movies/d1': 'dvd', '/media/movies/d149': 'bluray', '/media/movies/d120': 'dvd' }
  const asked = (w) => w.discCalls.flat().map((f) => f.path)
  const discs = (folders) => ({ discs: Object.fromEntries(folders.filter((f) => holds[f.path]).map((f) => [f.path, holds[f.path]])) })

  test('a listing asks the host for no disc; only the rows in view are asked about, with their times', async () => {
    const w = await openWindow({ fs: fsOf(), discs })
    try {
      await open(w, 'Movies')
      await w.v.getByRole('option', { name: /^d001, DVD folder/ }).waitFor()
      assert.equal(await w.v.getByRole('option', { name: /^d001,/ }).locator('.fx-badge').innerText(), 'DVD')
      const first = asked(w)
      assert.ok(first.length > 5 && first.length < 60, `${first.length} folders were asked about, of 150`)
      assert.ok(!first.includes('/media/movies/d149') && !first.includes('/media/movies/d120'), 'folders far out of view were not')
      assert.deepEqual(w.discCalls[0][0], { path: '/media/movies/d0', modified: 1700000000 }, 'a folder goes with the time its listing gave')
      assert.ok(w.discCalls.every((c) => c.length <= 100), 'a few at a time')
    } finally { await done(w) }
  })

  test('scrolling to the end marks the last folders: there is no 100 folder limit', async () => {
    const w = await openWindow({ fs: fsOf(), discs })
    try {
      await open(w, 'Movies')
      await w.v.getByRole('option', { name: /^d001, DVD folder/ }).waitFor()
      await scrollTo(w, 150 * 44)
      await w.v.getByRole('option', { name: /^d149, Blu-ray folder/ }).waitFor()
      assert.equal(await w.v.getByRole('option', { name: /^d149,/ }).locator('.fx-badge').innerText(), 'Blu-ray')
      await scrollTo(w, 120 * 44 - 200)
      await w.v.getByRole('option', { name: /^d120, DVD folder/ }).waitFor()
    } finally { await done(w) }
  })

  test('a folder is asked about once while the window is open: scrolling back and revisiting ask nothing again', async () => {
    const w = await openWindow({ fs: fsOf(), discs })
    try {
      await open(w, 'Movies')
      await w.v.getByRole('option', { name: /^d001, DVD folder/ }).waitFor()
      await scrollTo(w, 150 * 44)
      await w.v.getByRole('option', { name: /^d149, Blu-ray folder/ }).waitFor()
      await scrollTo(w, 0)
      await w.v.getByRole('option', { name: /^d001, DVD folder/ }).waitFor()
      await open(w, 'Home'); await w.v.getByRole('option', { name: /^docs/ }).waitFor()
      await open(w, 'Movies')
      await w.v.getByRole('option', { name: /^d001, DVD folder/ }).waitFor()
      await w.page.evaluate(() => new Promise((r) => setTimeout(r, 400))) // longer than the window waits to ask
      const all = asked(w)
      assert.equal(new Set(all.filter((p) => p.startsWith('/media/movies/d'))).size, all.filter((p) => p.startsWith('/media/movies/d')).length, 'no folder was asked about twice')
    } finally { await done(w) }
  })

  test('a folder named for a disc, and one the module already marked, are not asked about', async () => {
    const fs = baseFs()
    fs['/media/movies'] = listing('/media/movies', [e.dir('VIDEO_TS', '/media/movies/VIDEO_TS', { disc: 'dvd' }), e.dir('plain', '/media/movies/plain'), e.file('a.mkv', '/media/movies/a.mkv', 'video', 1)])
    const w = await openWindow({ fs, discs })
    try {
      await open(w, 'Movies')
      await waitUntil(() => w.discCalls.length === 1)
      assert.deepEqual(asked(w), ['/media/movies/plain'], 'files and folders already marked are left out')
      assert.equal(await w.v.getByRole('option', { name: /^VIDEO_TS, DVD folder/ }).count(), 1)
    } finally { await done(w) }
  })

  test('a folder whose answer fails has no badge, the window goes on, and nothing is asked again in a loop', async () => {
    let n = 0
    const w = await openWindow({ fs: fsOf(), discs: () => { n++; throw new Refused('the host is busy') } })
    try {
      await open(w, 'Movies')
      await waitUntil(() => n >= 1)
      await w.page.evaluate(() => new Promise((r) => setTimeout(r, 500)))
      assert.equal(n, 1, 'one question, not a retry in a loop')
      assert.equal(await list(w).locator('.fx-badge').count(), 0)
      assert.equal(await w.v.getByRole('alert').count(), 0, 'a badge is a hint: no error is shown')
      assert.ok((await list(w).getByRole('option').count()) > 5)
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- IFB-042: recently chosen, kept by the server

describe('IFB-042 recently chosen is the person\'s, kept by the server', () => {
  test('nothing is kept in the browser: the folders come from the person\'s settings, which another device shares', async () => {
    const w1 = await openWindow()
    let w2
    try {
      await open(w1, 'Movies')
      await w1.v.getByRole('button', { name: 'Use this folder' }).click()
      await waitUntil(() => w1.closes.length === 1)
      assert.equal(await w1.page.evaluate(() => localStorage.length + sessionStorage.length), 0, 'nothing in the browser\'s storage')
      // Another browser, with none of the first one's storage, and the same person's settings.
      w2 = await openWindow({ settings: w1.settings })
      const recent = w2.v.locator('.fx-group', { has: w2.v.locator('.fx-group-title', { hasText: 'Recently chosen' }) })
      await recent.waitFor()
      assert.deepEqual(await recent.locator('.fx-place-txt').allInnerTexts(), ['movies'])
    } finally { await done(w1); if (w2) await done(w2) }
  })

  test('newest first, each once, at most 8; ticking several keeps them in the order they were ticked', async () => {
    const fs = baseFs()
    const names = Array.from({ length: 10 }, (_, i) => `k${i}`)
    fs['/media/movies'] = listing('/media/movies', names.map((n) => e.dir(n, `/media/movies/${n}`)))
    const w = await openWindow({ fs, settings: { recent: ['/old/a', '/old/b'] } })
    try {
      await open(w, 'Movies')
      for (const n of names) await w.v.getByRole('option', { name: new RegExp(`^${n},`) }).click()
      await w.v.getByRole('button', { name: 'Use 10 ticked folders' }).click()
      await waitUntil(() => w.closes.length === 1)
      assert.equal(w.closes[0].folders.length, 10, 'all ten are given')
      assert.deepEqual(w.settings.recent, names.slice(0, 8).map((n) => `/media/movies/${n}`), 'eight are kept, the ones ticked first first')
      assert.equal(w.saved.length, 1, 'one save')
    } finally { await done(w) }
  })

  test('a folder chosen again moves to the top and is not listed twice', async () => {
    const w = await openWindow({ settings: { recent: ['/media/zeta', '/media/movies', '/home/me'] } })
    try {
      await open(w, 'Movies')
      await w.v.getByRole('button', { name: 'Use this folder' }).click()
      await waitUntil(() => w.closes.length === 1)
      assert.deepEqual(w.settings.recent, ['/media/movies', '/media/zeta', '/home/me'])
    } finally { await done(w) }
  })

  test('settings that cannot be read or kept do not stop the window or lose the choice', async () => {
    const w = await openWindow({ settings: { __fail: true } })
    try {
      await open(w, 'Movies')
      assert.equal(await w.v.locator('.fx-group-title', { hasText: 'Recently chosen' }).count(), 0, 'no group where none could be read')
      await w.v.getByRole('button', { name: 'Use this folder' }).click()
      await waitUntil(() => w.closes.length === 1)
      assert.deepEqual(w.closes, [{ folders: ['/media/movies'] }], 'the folder is given all the same')
    } finally { await done(w) }
  })

  test('what the server keeps that is not a folder list is not drawn', async () => {
    const w = await openWindow({ settings: { recent: ['/media/movies', 7, null, '', '/media/movies'] } })
    try {
      const recent = w.v.locator('.fx-group', { has: w.v.locator('.fx-group-title', { hasText: 'Recently chosen' }) })
      await recent.waitFor()
      assert.deepEqual(await recent.locator('.fx-place-txt').allInnerTexts(), ['movies'])
    } finally { await done(w) }
  })
})

// ---------------------------------------------------------------- helpers

/** Waits until `ok()` is true, and fails after a long while, so that a test that never gets there ends. */
async function waitUntil(ok, what = 'the condition') {
  const end = Date.now() + 45000
  for (;;) {
    if (await ok()) return
    if (Date.now() > end) throw new Error(`Gave up waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}
