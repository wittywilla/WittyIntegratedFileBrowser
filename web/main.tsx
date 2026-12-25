// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors
// The view "pick" (views.pick in witty.json): a window for choosing folders on the server. It
// holds no token and asks only this module's own routes through the view bridge. It closes with
// the folders chosen, `witty.close({ folders: [paths] })`, or with nothing when it is cancelled.
import { createRoot } from 'react-dom/client'
import FileBrowser from './FileBrowser'
import type { Listing } from './FileBrowser'
import { tvMode } from './tv'
import { connect } from './witty.js'
import { open, openDiscs, optionsFrom, recentFrom, rememberRecent } from './pick'

const root = createRoot(document.getElementById('root') as HTMLElement)

async function main() {
  const witty = await connect()
  // The look's mode, for `color-scheme`; the bridge sets its tokens itself.
  const mode = (theme: unknown) => {
    const m = (theme as { mode?: string } | null)?.mode
    if (m === 'light' || m === 'dark') document.documentElement.dataset.mode = m
  }
  mode(witty.hello.theme)
  witty.on('theme.changed', mode)
  tvMode(witty.hello.device)
  const o = optionsFrom(witty.params)
  const ask = (operation: string, query?: Record<string, string | number | boolean>, body?: unknown) => witty.call(operation, { query, body }) as Promise<never>
  const list = open(ask, o.places)
  const discs = openDiscs(ask)
  // What this person chose before is kept by the server, with their other settings, so it follows them to
  // every device. A server that can't say has none to show.
  const kept = recentFrom(await witty.settings.get().catch(() => null).then((r) => r?.values))
  root.render(
    <FileBrowser
      list={list as (path: string, hidden: boolean) => Promise<Listing>}
      multiple={o.multiple}
      title={o.title}
      where={o.where}
      groupNames={o.groupNames}
      discs={discs}
      recent={kept}
      onClose={() => void witty.close()}
      onPick={async (folders) => {
        await witty.settings.save({ recent: rememberRecent(kept, folders) }).catch(() => null) // the choice is made; a list that can't be kept isn't a reason to lose it
        void witty.close({ folders })
      }}
    />,
  )
}

main().catch((e) => {
  root.render(<p role="alert" style={{ padding: 16 }}>{e instanceof Error ? e.message : 'Something went wrong.'}</p>)
})
