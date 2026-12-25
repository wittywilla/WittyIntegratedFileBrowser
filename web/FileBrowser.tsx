// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconAudio, IconBook, IconCheck, IconClose, IconDisc, IconDrive, IconFile, IconFilm, IconFolder, IconHome, IconImage, IconLeft, IconLibrary, IconRefresh, IconRight, IconSearch, IconSubs, IconUp } from './icons'
import './filebrowser.css'

export type Entry = { name: string; path: string; dir: boolean; kind?: string; disc?: 'dvd' | 'bluray'; size?: number; modified?: number; hidden?: boolean }
export type Place = { name: string; path: string; group: string; label?: string; free?: number; total?: number }
// Why a folder can't be read when the server runs in a container: the user and group it runs as, the
// owner of the folder in the way, and what to say about it, which the module writes (help). It comes
// only from a container.
export type Help = { title: string; text: string; links: { label: string; aria: string; href: string }[] }
export type Note = { why: 'denied' | 'empty-mount'; folder: string; uid: number; gid: number; groups?: number[]; ownerUid: number; ownerGid: number; help: Help }
export type Listing = { path: string; parent: string | null; sep: string; entries?: Entry[]; places?: Place[]; counts?: Record<string, number>; truncated?: boolean; access?: Note }

const KIND_ICON: Record<string, React.ReactNode> = {
  video: <IconFilm />, audio: <IconAudio />, book: <IconBook />, disc: <IconDisc />, subtitle: <IconSubs />, image: <IconImage />, playlist: <IconAudio />,
}
const KIND_NAME: Record<string, string> = { video: 'Video', audio: 'Audio', book: 'Book', disc: 'Disc image', subtitle: 'Subtitles', image: 'Picture', playlist: 'Playlist', other: 'File' }
const COUNT_NAMES: [string, string, string][] = [
  ['video', 'video', 'videos'], ['disc', 'disc image', 'disc images'], ['audio', 'audio file', 'audio files'],
  ['book', 'book', 'books'], ['folder', 'folder', 'folders'],
]

const fmtSize = (b?: number) => {
  if (b == null) return ''
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0, n = b
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return `${n >= 10 || i === 0 ? Math.round(n) : n.toFixed(1)} ${u[i]}`
}
// What a screen reader says for a row: its name and what it is.
const rowLabel = (e: Entry) => `${e.name}, ${e.dir ? (e.disc ? `${e.disc === 'dvd' ? 'DVD' : 'Blu-ray'} folder` : 'folder') : (KIND_NAME[e.kind || 'other'] || 'File').toLowerCase()}${!e.dir && e.size != null ? `, ${fmtSize(e.size)}` : ''}`
const fmtDate = (t?: number) => (t ? new Date(t * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '')

// asNote keeps a note only if it is one, as it comes from the module.
const asNote = (n: unknown): Note | null => {
  const v = n as Note | null | undefined
  return v && (v.why === 'denied' || v.why === 'empty-mount') && typeof v.help?.title === 'string' && typeof v.help.text === 'string' && Array.isArray(v.help.links) ? v : null
}

// The module's words have **bold** and `code` in them, and nothing else: they are drawn as elements,
// never as markup.
function Marked({ text }: { text: string }) {
  return <>{text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((t, i) => t.startsWith('**') ? <b key={i}>{t.slice(2, -2)}</b> : t.startsWith('`') ? <code key={i}>{t.slice(1, -1)}</code> : t)}</>
}

// DockerNote says the container's user and group may not match the folder's owner, with the numbers to
// compare and where to read how to fix it. What it says is the module's.
function DockerNote({ note }: { note: Note }) {
  const [first, ...places] = note.help.links
  return (
    <section className="fx-note" aria-labelledby="fx-note-title">
      <b id="fx-note-title">{note.help.title}</b>
      <p><Marked text={note.help.text} /></p>
      {first && (
        <p className="fx-note-links">
          <a href={first.href} target="_blank" rel="noreferrer">{first.label}</a>
          <span className="muted" aria-hidden="true">On</span>
          {places.map((l) => <a key={l.href} href={l.href} target="_blank" rel="noreferrer" aria-label={l.aria}>{l.label}</a>)}
        </p>
      )}
    </section>
  )
}

/** On a television, driven by a remote (tv.ts sets the class). */
const tv = () => document.documentElement.classList.contains('tv-mode')

// Every row is this tall, so the list can draw only the rows in view and still scroll as if all were there.
export const ROW_H = 44
// Rows drawn above and below what is in view, so a fast scroll doesn't show a gap.
const OVERSCAN = 8
// What the heading and the list's top padding take above the first row.
const HEAD_H = 34
// The most folders asked about at once.
const DISC_BATCH = 100
// How long the window waits, after the rows in view stop changing, before it asks which hold a disc.
const DISC_WAIT = 150
export type DiscAsk = { path: string; modified?: number }

export type FileBrowserProps = {
  // list asks the host for a folder's contents ('' = the places to start
  // from); with hidden, dot-files and system folders too.
  list: (path: string, hidden: boolean) => Promise<Listing>
  // discs says which of the folders in view hold a DVD or a Blu-ray, by path. Asked only for the rows in
  // view; left out, no folder is looked inside.
  discs?: (folders: DiscAsk[]) => Promise<Record<string, 'dvd' | 'bluray'>>
  // The folders this person chose before, newest first, kept by the server.
  recent?: string[]
  onPick: (paths: string[]) => void
  onClose: () => void
  multiple?: boolean // tick several folders (default true)
  title?: string // default "Browse folders"
  where?: string // after the title, default "on the server"
  groupNames?: Record<string, string> // titles for the host's own place groups
  // When a folder can't be read in a container, the module says why as the listing's access, or as
  // access in the data of the error list rejects with (err.data.access).
}

// FileBrowser: a folder browser in a window. Read-only; it shows the
// drives, folders and files the host lists. Pick the folder you are in, or
// tick several folders and use them all.
export default function FileBrowser({ list: listFolder, discs, recent = [], onPick, onClose, multiple = true, title = 'Browse folders', where = 'on the server', groupNames = { libraries: 'In your libraries' } }: FileBrowserProps) {
  const [hist, setHist] = useState<{ list: string[]; at: number }>({ list: [''], at: 0 })
  const cur = hist.list[hist.at]
  const [data, setData] = useState<Listing | null>(null)
  const [places, setPlaces] = useState<Place[]>([])
  const [err, setErr] = useState('')
  const [note, setNote] = useState<Note | null>(null)
  const [loading, setLoading] = useState(false)
  const [filter, setFilter] = useState('')
  const [showFiles, setShowFiles] = useState(true)
  const [showHidden, setShowHidden] = useState(false)
  const [sort, setSort] = useState<'name' | 'modified' | 'size'>('name')
  const [picked, setPicked] = useState<string[]>([])
  const [focus, setFocus] = useState(0)
  const [editing, setEditing] = useState(false)
  const [typed, setTyped] = useState('')
  const [reload, setReload] = useState(0)
  // What the list shows: how far it is scrolled and how tall it is, so only the rows in view are drawn.
  const [view, setView] = useState({ top: 0, height: 480 })
  // Which folders hold a disc, by path and time changed, as the module found out for the rows that were in
  // view ('' for none). A folder is asked about once while the window is open.
  const [marks, setMarks] = useState<Record<string, string>>({})
  const asked = useRef(new Set<string>())
  const list = useRef<HTMLDivElement | null>(null)
  const rowsBox = useRef<HTMLDivElement | null>(null)
  const dialog = useRef<HTMLDivElement | null>(null)
  // Like any dialog: focus goes in when it opens, and back where it was when it closes.
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    return () => { if (back?.isConnected) back.focus() }
  }, [])
  const search = useRef<HTMLInputElement | null>(null)
  const uid = useId()
  const pathBar = useRef<HTMLDivElement | null>(null)

  const go = useCallback((p: string) => {
    setHist((h) => (h.list[h.at] === p ? h : { list: [...h.list.slice(0, h.at + 1), p], at: h.at + 1 }))
    setFilter(''); setFocus(0); setEditing(false)
  }, [])
  // A slow folder (a network share, a disk waking up) can answer after someone
  // has moved on; only the answer for the folder being looked at is used.
  useEffect(() => {
    let current = true
    setLoading(true); setErr(''); setNote(null)
    listFolder(cur, showHidden)
      .then((d) => { if (current) { setData(d); setNote(asNote(d.access)); if (!cur) setPlaces(d.places || []) } })
      .catch((e) => { if (current) { setErr(e.message); setNote(asNote(e?.data?.access)); setData(null) } }) // nothing of the folder before stays to be chosen
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [cur, showHidden, reload, listFolder])
  useEffect(() => {
    // A remote's Back closes it as Esc does, so it never reaches the page behind the window.
    const esc = (e: KeyboardEvent) => {
      if (editing) return
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') { e.preventDefault(); onClose() }
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose, editing])

  const rows = useMemo(() => {
    let es = (data?.entries || []).filter((e) => e.dir || showFiles)
    const f = filter.trim().toLowerCase()
    if (f) es = es.filter((e) => e.name.toLowerCase().includes(f))
    const by = (a: Entry, b: Entry) => sort === 'modified' ? (b.modified || 0) - (a.modified || 0) : sort === 'size' ? (b.size || 0) - (a.size || 0) : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    return [...es].sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : by(a, b)))
  }, [data, filter, showFiles, sort])

  // The path as clickable pieces: "D:\ › Media › Movies".
  const crumbs = useMemo(() => {
    // After an error, the path tried, so it's clear where that was.
    const path = data?.path || (err ? cur : '')
    if (!path) return []
    const sep = data?.sep || (path.includes('\\') && !path.includes('/') ? '\\' : '/')
    const out: { name: string; path: string }[] = []
    let p = path
    while (p) {
      const parentIdx = p.replace(/[\\/]+$/, '').lastIndexOf(sep)
      const isRoot = parentIdx < 0 || p.length <= 3 && /^[A-Za-z]:/.test(p) || p === '/' || /^\\\\[^\\]+\\[^\\]+\\?$/.test(p)
      out.unshift({ name: isRoot ? p.replace(/[\\]+$/, '') || '/' : p.slice(parentIdx + 1).replace(/[\\/]+$/, ''), path: p })
      if (isRoot) break
      const up = p.slice(0, parentIdx) || '/'
      p = /^[A-Za-z]:$/.test(up) ? up + '\\' : up
    }
    return out
  }, [data, err, cur])
  // Where Up goes: the listing's parent, or after an error the folder above the one tried.
  const upTo = data ? data.parent : crumbs.length > 1 ? crumbs[crumbs.length - 2].path : null
  // A long path shows its end, the folder you're in; it scrolls back to the start.
  useEffect(() => { const b = pathBar.current; if (b) b.scrollLeft = b.scrollWidth }, [crumbs, editing])

  const toggle = (p: string) => setPicked((x) => (x.includes(p) ? x.filter((y) => y !== p) : multiple ? [...x, p] : [p]))
  const finish = (ps: string[]) => { if (ps.length) onPick(ps) }
  const open = (e: Entry) => { if (e.dir) go(e.path) }
  // The window's keys. Text boxes and the sort menu keep theirs, and the arrows,
  // Enter and Space work the list only while it has focus, so buttons and links
  // still press with them.
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab' && dialog.current) {
      // Tab and Shift+Tab go round the window, not out to the page behind it.
      const all = [...dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex="0"]')].filter((el) => el.getClientRects().length)
      const at = document.activeElement
      if (!all.length) return
      if (e.shiftKey && (at === all[0] || at === dialog.current)) { e.preventDefault(); all[all.length - 1].focus() }
      else if (!e.shiftKey && at === all[all.length - 1]) { e.preventDefault(); all[0].focus() }
      return
    }
    const t = e.target as HTMLElement
    if (editing || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA') return
    const inList = t === list.current
    const n = rows.length
    // A remote has no Space and no Tab: Right ticks a folder, and past the list's ends the arrows leave it (tv.ts).
    if (tv() && inList) {
      if (e.key === 'ArrowRight') { e.preventDefault(); if (rows[focus]?.dir) toggle(rows[focus].path); return }
      if (n === 0 || (e.key === 'ArrowUp' && focus === 0) || (e.key === 'ArrowDown' && focus === n - 1)) return
    }
    if (inList && e.key === 'ArrowDown') { e.preventDefault(); setFocus((i) => Math.max(0, Math.min(n - 1, i + 1))) }
    else if (inList && e.key === 'ArrowUp') { e.preventDefault(); setFocus((i) => Math.max(0, i - 1)) }
    else if (inList && e.key === 'PageDown') { e.preventDefault(); setFocus((i) => Math.max(0, Math.min(n - 1, i + page()))) }
    else if (inList && e.key === 'PageUp') { e.preventDefault(); setFocus((i) => Math.max(0, i - page())) }
    else if (inList && e.key === 'Home') { e.preventDefault(); setFocus(0) }
    else if (inList && e.key === 'End') { e.preventDefault(); setFocus(Math.max(0, n - 1)) }
    else if (inList && e.key === 'Enter' && rows[focus] && !loading) { e.preventDefault(); open(rows[focus]) }
    else if (inList && e.key === ' ' && rows[focus]?.dir) { e.preventDefault(); toggle(rows[focus].path) }
    else if ((e.key === 'Backspace' || (e.altKey && e.key === 'ArrowLeft')) && upTo != null) { e.preventDefault(); go(upTo) }
    else if (e.key === 'Backspace' && upTo == null) { e.preventDefault(); onClose() } // nothing above: Back leaves
    else if (e.key === '/' || (e.ctrlKey && e.key === 'f')) { e.preventDefault(); search.current?.focus() }
    else if (e.ctrlKey && e.key === 'l') { e.preventDefault(); setTyped(data?.path || ''); setEditing(true) }
  }
  // A remote starts on the first drive or folder, and in the list of each folder it opens.
  useEffect(() => {
    if (tv() && data) (cur ? list.current : dialog.current?.querySelector<HTMLElement>('.fx-tile, .fx-place'))?.focus({ preventScroll: true })
  }, [data]) // eslint-disable-line react-hooks/exhaustive-deps
  // The rows that fit, for PageUp and PageDown.
  const page = () => Math.max(1, Math.floor(view.height / ROW_H) - 1)
  // Keeps the focused row in view as the arrows move it: the row may not be drawn, so it is placed by its number.
  useLayoutEffect(() => {
    const l = list.current, box = rowsBox.current
    if (!l || !box) return
    const head = box.offsetTop - 4 // the sticky heading covers this much of the top
    const top = box.offsetTop + focus * ROW_H
    if (top - head < l.scrollTop) l.scrollTop = top - head
    else if (top + ROW_H > l.scrollTop + l.clientHeight) l.scrollTop = top + ROW_H - l.clientHeight
  }, [focus])
  // The list's height and scroll place, for choosing the rows to draw.
  useLayoutEffect(() => {
    const l = list.current
    if (!l) return
    const read = () => setView((v) => (v.top === l.scrollTop && v.height === l.clientHeight ? v : { top: l.scrollTop, height: l.clientHeight }))
    read()
    l.addEventListener('scroll', read, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read)
    ro?.observe(l)
    return () => { l.removeEventListener('scroll', read); ro?.disconnect() }
  }, [cur])
  // A different folder, filter or order is a different list: it starts at the top.
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0 }, [data, filter, sort, showFiles])

  // Busy from the moment a folder is asked for until its answer is drawn (also the first frame, before the effect has started the request).
  const busy = loading || (!!cur && !data && !err)
  // Only the rows in view (and a few either side) are drawn, wherever the list is scrolled to, so a folder of
  // thousands is as light as one of ten. The row with focus is always drawn: the list names it as the active one.
  const first = Math.max(0, Math.floor((view.top - HEAD_H) / ROW_H) - OVERSCAN)
  const last = Math.min(rows.length, Math.ceil((view.top + view.height - HEAD_H) / ROW_H) + OVERSCAN)
  const drawn: number[] = []
  for (let i = first; i < last; i++) drawn.push(i)
  if (focus >= 0 && focus < rows.length && (focus < first || focus >= last)) drawn.push(focus)
  const markOf = (e: Entry) => `${e.path}\u0000${e.modified ?? ''}`
  // The folders in view that may hold a disc and haven't been looked inside yet.
  const unasked = drawn.map((i) => rows[i]).filter((e) => e.dir && !e.disc && !asked.current.has(markOf(e)))
  const unaskedKey = unasked.map(markOf).join('\n')
  useEffect(() => {
    if (!discs || !unasked.length) return
    // Wait until the list stops moving, so a fast scroll asks about where it stops, not where it passed.
    const t = setTimeout(() => {
      const batch = unasked.slice(0, DISC_BATCH)
      for (const e of batch) asked.current.add(markOf(e))
      const record = (found: Record<string, 'dvd' | 'bluray'>) => setMarks((m) => ({ ...m, ...Object.fromEntries(batch.map((e) => [markOf(e), found[e.path] || ''])) }))
      discs(batch.map((e) => ({ path: e.path, modified: e.modified }))).then(record, () => record({})) // a badge is only a hint: no badge if it can't be had
    }, DISC_WAIT)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unaskedKey, discs])
  const counts = data?.counts || {}
  const summary = COUNT_NAMES.filter(([k]) => counts[k]).map(([k, one, many]) => `${counts[k]} ${counts[k] === 1 ? one : many}`)
  const groups: [string, string][] = [['drives', 'Drives'], ['folders', 'Your folders'], ...Object.entries(groupNames)]
  const placeIcon = (g: string) => (g === 'drives' ? <IconDrive /> : g === 'folders' ? <IconFolder /> : <IconLibrary />)

  return createPortal(
    <div className="modal-backdrop fx-backdrop" onClick={onClose}>
      <div className="fx" ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="fx-title" onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <header className="fx-head">
          <div className="fx-title"><b id="fx-title">{title}</b>{where && <span className="muted">{where}</span>}</div>
          <button type="button" className="btn sm ghost square" onClick={onClose} aria-label="Close"><IconClose /></button>
        </header>

        <div className="fx-bar">
          <div className="fx-nav">
            <button type="button" className="btn sm ghost square" disabled={hist.at === 0} onClick={() => setHist((h) => ({ ...h, at: h.at - 1 }))} aria-label="Back" title="Back"><IconLeft /></button>
            <button type="button" className="btn sm ghost square" disabled={hist.at >= hist.list.length - 1} onClick={() => setHist((h) => ({ ...h, at: h.at + 1 }))} aria-label="Forward" title="Forward"><IconRight /></button>
            <button type="button" className="btn sm ghost square" disabled={data?.parent == null && !cur} onClick={() => go(upTo ?? '')} aria-label="Up one folder" title="Up one folder (Backspace)"><IconUp /></button>
            <button type="button" className="btn sm ghost square" onClick={() => setReload((n) => n + 1)} aria-label="Refresh" title="Refresh"><IconRefresh /></button>
          </div>
          {editing ? (
            <form className="fx-path editing" onSubmit={(e) => { e.preventDefault(); go(typed.trim()) }}>
              <input className="input" autoFocus onFocus={(e) => e.target.select()} value={typed} onChange={(e) => setTyped(e.target.value)} onBlur={() => setEditing(false)}
                onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(false) } }}
                placeholder="Type a folder, e.g. D:\Movies or /mnt/media" aria-label="Folder path" spellCheck={false} />
            </form>
          ) : (
            <div className="fx-path" ref={pathBar} onClick={(e) => { if (e.target === e.currentTarget) { setTyped(data?.path || ''); setEditing(true) } }} title="Click to type a path (Ctrl+L)">
              <button type="button" className="fx-crumb" onClick={() => go('')}><IconHome /> <span>This server</span></button>
              {crumbs.map((c) => <span key={c.path} className="fx-crumb-wrap"><span className="fx-sep">›</span><button type="button" className="fx-crumb" onClick={() => go(c.path)}>{c.name}</button></span>)}
            </div>
          )}
          <label className="fx-search"><IconSearch /><input ref={search} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter this folder" aria-label="Filter this folder" /></label>
        </div>

        <div className="fx-body">
          <nav className="fx-places" aria-label="Places">
            {groups.map(([g, title]) => {
              const ps = places.filter((p) => p.group === g)
              if (!ps.length) return null
              return (
                <div key={g} className="fx-group">
                  <div className="fx-group-title">{title}</div>
                  {ps.map((p) => (
                    <button type="button" key={p.path} className={'fx-place' + (data?.path === p.path ? ' on' : '')} onClick={() => go(p.path)} title={p.path}>
                      {placeIcon(g)}
                      <span className="fx-place-txt">
                        <span>{p.label ? `${p.label} (${p.name})` : p.name}</span>
                        {p.total ? <span className="fx-usage" title={`${fmtSize(p.free)} free of ${fmtSize(p.total)}`}><i style={{ width: `${Math.round(100 - ((p.free || 0) / p.total) * 100)}%` }} /></span> : null}
                        {p.total ? <span className="muted">{fmtSize(p.free)} free</span> : null}
                      </span>
                    </button>
                  ))}
                </div>
              )
            })}
            {recent.length > 0 && (
              <div className="fx-group">
                <div className="fx-group-title">Recently chosen</div>
                {recent.slice(0, 8).map((p) => <button type="button" key={p} className="fx-place" onClick={() => go(p)} title={p}><IconFolder /><span className="fx-place-txt"><span>{p.split(/[\\/]/).filter(Boolean).pop() || p}</span></span></button>)}
              </div>
            )}
          </nav>

          <div className="fx-main">
            {cur && (
              <div className="fx-tools">
                <span className="muted fx-summary" aria-live="polite">{busy ? 'Loading…' : err ? '' : summary.length ? summary.join(' · ') : data?.entries?.length ? '' : 'Empty folder'}{data?.truncated ? ` · showing the first ${(data.entries ?? []).length.toLocaleString()}` : ''}</span>
                <label className="fx-check"><input type="checkbox" checked={showFiles} onChange={(e) => setShowFiles(e.target.checked)} /> Files</label>
                <label className="fx-check"><input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> Hidden</label>
                <select className="select sm" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort by">
                  <option value="name">Name</option><option value="modified">Date modified</option><option value="size">Size</option>
                </select>
              </div>
            )}
            {err && <div className="error" role="alert">{err}</div>}
            <div className="fx-notes" aria-live="polite">{note && <DockerNote note={note} />}</div>
            {!cur ? (
              <div className="fx-start">
                <p className="muted">Pick a drive or folder{tv() ? '' : ', or type its path in the bar above'}. A folder on another computer has to be connected to the server first (for example at <code>/mnt/nas</code>).</p>
                <div className="fx-tiles">
                  {places.filter((p) => p.group === 'drives').map((p) => (
                    <button type="button" key={p.path} className="fx-tile" onClick={() => go(p.path)}>
                      <IconDrive /><b>{p.label ? `${p.label} (${p.name})` : p.name}</b>
                      {p.total ? <><span className="fx-usage"><i style={{ width: `${Math.round(100 - ((p.free || 0) / p.total) * 100)}%` }} /></span><span className="muted">{fmtSize(p.free)} free of {fmtSize(p.total)}</span></> : null}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="fx-list" ref={list} role="listbox" aria-multiselectable={multiple} aria-busy={busy} tabIndex={0} aria-label="Folders and files"
                aria-activedescendant={rows[focus] ? `${uid}-row-${focus}` : undefined}>
                <div className="fx-row fx-row-head" aria-hidden="true"><span /><span>Name</span><span>Modified</span><span>Size</span></div>
                <div className="fx-rows" ref={rowsBox} style={{ height: rows.length * ROW_H }}>
                  {drawn.map((i) => {
                    const row = rows[i]
                    const e = row.dir && !row.disc && marks[markOf(row)] ? { ...row, disc: marks[markOf(row)] as 'dvd' | 'bluray' } : row
                    const on = picked.includes(e.path)
                    return (
                      <div key={e.path} id={`${uid}-row-${i}`} data-i={i} role="option" aria-selected={on} aria-posinset={i + 1} aria-setsize={rows.length} aria-label={rowLabel(e)} style={{ top: i * ROW_H }}
                        className={'fx-row' + (e.dir ? ' dir' : ' file') + (i === focus ? ' focus' : '') + (on ? ' picked' : '') + (e.hidden ? ' hidden' : '')}
                        onClick={() => { setFocus(i); if (e.dir) toggle(e.path) }} onDoubleClick={() => open(e)}>
                        <span className="fx-ic">
                          {e.dir
                            ? <span className={'fx-tick' + (on ? ' on' : '')} aria-hidden="true">{on ? <IconCheck /> : <IconFolder />}</span>
                            : (KIND_ICON[e.kind || ''] || <IconFile />)}
                        </span>
                        <span className="fx-name">
                          {e.dir ? <button type="button" className="fx-open" tabIndex={tv() ? -1 : undefined} onClick={(ev) => { ev.stopPropagation(); open(e) }} title="Open this folder">{e.name}</button> : <span>{e.name}</span>}
                          {e.disc && <span className="fx-badge">{e.disc === 'dvd' ? 'DVD' : 'Blu-ray'}</span>}
                          {!e.dir && e.kind && e.kind !== 'other' && <span className="fx-kind">{KIND_NAME[e.kind]}</span>}
                        </span>
                        <span className="fx-date muted">{fmtDate(e.modified)}</span>
                        <span className="fx-size muted">{e.dir ? '' : fmtSize(e.size)}</span>
                      </div>
                    )
                  })}
                </div>
                {!loading && !err && !note && rows.length === 0 && <div className="fx-empty muted">{filter ? `Nothing here matches “${filter}”.` : 'No folders here. You can still use this folder.'}</div>}
              </div>
            )}
          </div>
        </div>

        <footer className="fx-foot">
          <span className="muted fx-hint">{picked.length
            ? `${picked.length} folder${picked.length === 1 ? '' : 's'} ticked`
            : !cur ? '' : tv() ? 'OK opens a folder. Right ticks it.' : 'Click a folder to tick it, or open it to look inside.'}</span>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          {picked.length > 0
            ? <button type="button" className="btn primary" onClick={() => finish(picked)}>{picked.length === 1 ? 'Use ticked folder' : `Use ${picked.length} ticked folders`}</button>
            : <button type="button" className="btn primary" disabled={!data?.path || loading} onClick={() => finish([data!.path])}>Use this folder</button>}
        </footer>
      </div>
    </div>,
    document.body,
  )
}
