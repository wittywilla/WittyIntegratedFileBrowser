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

type Ask = (operation: 'browsePlaces' | 'browseFolder' | 'browseDiscs', query?: Record<string, string | number | boolean>, body?: unknown) => Promise<unknown>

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

/** The most folders one question about discs is about (the module refuses more). */
export const MOST_DISCS = 200

/**
 * The window's `discs(folders)`: which of the folders in view hold a DVD or a Blu-ray, by path. The module
 * looks inside them, and remembers what it found by the folder and the time it changed.
 */
export function openDiscs(ask: Ask): (folders: { path: string; modified?: number }[]) => Promise<Record<string, 'dvd' | 'bluray'>> {
  return async (folders) => {
    const found: Record<string, 'dvd' | 'bluray'> = {}
    for (let i = 0; i < folders.length; i += MOST_DISCS) {
      const got = (await ask('browseDiscs', undefined, { folders: folders.slice(i, i + MOST_DISCS) })) as { discs?: Record<string, string> }
      for (const [path, disc] of Object.entries(got?.discs || {})) if (disc === 'dvd' || disc === 'bluray') found[path] = disc
    }
    return found
  }
}

/** How many recently chosen folders are kept. */
export const MOST_RECENT = 8

/** The person's recently chosen folders, from their settings (`values.recent`); anything else is none. */
export function recentFrom(values: unknown): string[] {
  const r = (values as { recent?: unknown } | null | undefined)?.recent
  return Array.isArray(r) ? [...new Set(r.filter((p): p is string => typeof p === 'string' && p !== ''))].slice(0, MOST_RECENT) : []
}

/** What to keep after folders are chosen: those, newest first, then what was kept, each once. */
export function rememberRecent(kept: string[], chosen: string[]): string[] {
  return [...new Set([...chosen, ...kept])].slice(0, MOST_RECENT)
}
