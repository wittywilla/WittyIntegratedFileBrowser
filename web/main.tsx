// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors
// The view "pick" (views.pick in witty.json): a window for choosing folders on the server. It
// holds no token and asks only this module's own routes through the view bridge. It closes with
// the folders chosen, `witty.close({ folders: [paths] })`, or with nothing when it is cancelled.
import { createRoot } from 'react-dom/client'
import FileBrowser from './FileBrowser'
import type { Listing } from './FileBrowser'
import { connect } from './witty.js'
import { open, optionsFrom } from './pick'

const root = createRoot(document.getElementById('root') as HTMLElement)

async function main() {
  const witty = await connect()
  const o = optionsFrom(witty.params)
  const list = open((operation, query) => witty.call(operation, { query }) as Promise<never>, o.places)
  root.render(
    <FileBrowser
      list={list as (path: string, hidden: boolean) => Promise<Listing>}
      multiple={o.multiple}
      title={o.title}
      where={o.where}
      groupNames={o.groupNames}
      onClose={() => void witty.close()}
      onPick={(folders) => void witty.close({ folders })}
    />,
  )
}

main().catch((e) => {
  root.render(<p role="alert" style={{ padding: 16 }}>{e instanceof Error ? e.message : 'Something went wrong.'}</p>)
})
