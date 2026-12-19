// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors
// What the window is given and how it asks for a folder, checked without a browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MOST_DISCS, MOST_RECENT, open, openDiscs, optionsFrom, recentFrom, rememberRecent } from './pick.ts'

test('what the page gives the window is checked, and what it leaves out has a default', () => {
  const none = optionsFrom(undefined)
  assert.deepEqual(none, { multiple: true, title: 'Browse folders', where: 'on the server', groupNames: { libraries: 'In your libraries' }, places: [] })
  assert.deepEqual(optionsFrom({}), none)
  assert.deepEqual(optionsFrom('x'), none)
  assert.deepEqual(optionsFrom(null), none)
  const given = optionsFrom({
    multiple: false, title: 'Pick one', where: 'here', groupNames: { mine: 'Mine', bad: 3 },
    places: [{ name: 'Films', path: '/m/f', group: 'mine' }, { name: 1 }, null, 'x'],
  })
  assert.equal(given.multiple, false)
  assert.equal(given.title, 'Pick one')
  assert.equal(given.where, 'here')
  assert.deepEqual(given.groupNames, { libraries: 'In your libraries', mine: 'Mine' })
  assert.deepEqual(given.places, [{ name: 'Films', path: '/m/f', group: 'mine' }])
  assert.equal(optionsFrom({ title: 'x'.repeat(500) }).title, 'Browse folders', 'a title that long is not used')
  assert.equal(optionsFrom({ places: Array.from({ length: 900 }, (_, i) => ({ name: 'n', path: `/${i}`, group: 'g' })) }).places.length, 200)
})

test('the start is the host\'s places, then the places the page gave; a folder is asked with its path', async () => {
  const asked = []
  const ask = async (op, q) => {
    asked.push([op, q])
    return op === 'browsePlaces' ? { places: [{ name: 'C:', path: 'C:\\', group: 'drives' }] } : { path: q.path, parent: null, sep: '/', entries: [] }
  }
  const list = open(ask, [{ name: 'Films', path: '/m/f', group: 'libraries' }])
  const start = await list('', false)
  assert.deepEqual(start.places.map((p) => p.name), ['C:', 'Films'])
  assert.equal(start.parent, null)
  await list('/m', true)
  assert.deepEqual(asked, [['browsePlaces', undefined], ['browseFolder', { path: '/m', showHidden: true }]])
})

test('a folder the server may not open is an error carrying what to say; an empty mount is a listing', async () => {
  const access = { why: 'denied', folder: '/m', uid: 1, gid: 2, ownerUid: 3, ownerGid: 4, help: { title: 't', text: 'x', links: [] } }
  const denied = open(async () => ({ path: '/m', parent: null, sep: '/', entries: [], note: 'denied', access }), [])
  await assert.rejects(denied('/m', false), (e) => e instanceof Error && e.data.access === access && /can't open/.test(e.message))
  const empty = open(async () => ({ path: '/m', parent: null, sep: '/', entries: [], note: 'empty-mount', access: { ...access, why: 'empty-mount' } }), [])
  assert.equal((await empty('/m', false)).access.why, 'empty-mount')
})

test('the folders in view are asked about as a body, a few hundred at a time, and only discs are kept', async () => {
  const asked = []
  const ask = async (op, q, body) => {
    asked.push([op, q, body.folders.length])
    return { discs: Object.fromEntries(body.folders.slice(0, 2).map((f, i) => [f.path, i ? 'bluray' : 'dvd']).concat([['/odd', 'floppy']])) }
  }
  const found = await openDiscs(ask)(Array.from({ length: MOST_DISCS + 5 }, (_, i) => ({ path: `/f${i}`, modified: i })))
  assert.deepEqual(asked, [['browseDiscs', undefined, MOST_DISCS], ['browseDiscs', undefined, 5]])
  assert.deepEqual(found, { '/f0': 'dvd', '/f1': 'bluray', [`/f${MOST_DISCS}`]: 'dvd', [`/f${MOST_DISCS + 1}`]: 'bluray' }, 'a kind the module does not know is left out')
  assert.deepEqual(await openDiscs(async () => ({}))([]), {})
  assert.deepEqual(await openDiscs(async () => null)([{ path: '/a' }]), {}, 'an empty answer is no discs')
})

test('recently chosen folders: what the settings hold is checked, and a choice goes first, each folder once', () => {
  assert.deepEqual(recentFrom({ recent: ['/a', '/b'] }), ['/a', '/b'])
  for (const bad of [undefined, null, 'x', {}, { recent: 'x' }, { recent: [1, null] }]) assert.deepEqual(recentFrom(bad), [])
  assert.deepEqual(recentFrom({ recent: ['/a', 3, '', '/a', '/b'] }), ['/a', '/b'])
  assert.equal(recentFrom({ recent: Array.from({ length: 20 }, (_, i) => `/f${i}`) }).length, MOST_RECENT)
  assert.deepEqual(rememberRecent(['/a', '/b', '/c'], ['/c', '/z']), ['/c', '/z', '/a', '/b'])
  assert.equal(rememberRecent(Array.from({ length: 8 }, (_, i) => `/k${i}`), ['/new']).length, MOST_RECENT)
  assert.equal(rememberRecent(Array.from({ length: 8 }, (_, i) => `/k${i}`), ['/new'])[0], '/new')
})
