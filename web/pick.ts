// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors
// What the window is given by the page that opened it, and how it asks the module for a folder.
import type { Listing, Place } from './FileBrowser'

/** What the page that opened the window may give it (`witty.params`); anything else is ignored. */
export type Options = {
  multiple: boolean
  title: string
  where: string
  /** Titles for groups of extra places, by group: `{ libraries: 'In your libraries' }`. */
  groupNames: Record<string, string>
  /** Extra places to start from, such as the folders of the libraries, each in a group. */
  places: Place[]
}

const text = (v: unknown, fallback: string, max = 200) => (typeof v === 'string' && v.trim() && v.length <= max ? v : fallback)

export function optionsFrom(params: unknown): Options {
  const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
  const groupNames: Record<string, string> = { libraries: 'In your libraries' }
  if (p.groupNames && typeof p.groupNames === 'object') {
    for (const [k, v] of Object.entries(p.groupNames as Record<string, unknown>).slice(0, 16)) if (typeof v === 'string' && v.length <= 100) groupNames[k] = v
  }
  const places = (Array.isArray(p.places) ? p.places : []).slice(0, 200).flatMap((x): Place[] => {
    const o = x as Record<string, unknown> | null
    return o && typeof o.name === 'string' && typeof o.path === 'string' && typeof o.group === 'string' ? [{ name: o.name, path: o.path, group: o.group }] : []
  })
  return { multiple: p.multiple !== false, title: text(p.title, 'Browse folders'), where: typeof p.where === 'string' && p.where.length <= 100 ? p.where : 'on the server', groupNames, places }
}

type Ask = (operation: 'browsePlaces' | 'browseFolder', query?: Record<string, string | number | boolean>) => Promise<unknown>

/**
 * The window's `list(path, hidden)`: '' is where to start (the drives and usual folders, then the places
 * the page gave), anything else a folder. A folder the host can't open is an error whose data holds what
 * to say about it; one that looks empty is listed with the note.
 */
export function open(ask: Ask, extra: Place[]): (path: string, hidden: boolean) => Promise<Listing> {
  return async (path, hidden) => {
    if (!path) {
      const got = (await ask('browsePlaces')) as { places: Place[] }
      return { path: '', parent: null, sep: '/', places: [...got.places, ...extra] }
    }
    const l = (await ask('browseFolder', { path, showHidden: hidden })) as Listing & { note?: string }
    if (l.note === 'denied') {
      throw Object.assign(new Error(`The server can't open this folder: not allowed to open it.`), { data: { access: l.access } })
    }
    return l
  }
}
