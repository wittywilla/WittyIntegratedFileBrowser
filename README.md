# WittyIntegratedFileBrowser

Lets you choose a server's folders from any device. A browser's own folder window only sees the device it runs on, so without this a phone or a TV can't pick folders on the server, and you type the path instead.

It's a module of [WittyMediaServer](https://github.com/wittywilla/WittyMediaServer) ([wittymediaserver.com](https://wittymediaserver.com)), written in Rust for module API 7: a small program for the module's data, the folder window as one of its views, and a screens file for the Server folders page. This version is for WittyMediaServer 0.10.0-alpha and later; servers 0.9.x keep the 0.5.x line.

<!-- pictures -->

![Choosing a folder on the server, in the page](docs/images/folder-browser.webp)

<sub>Browsing the server's folders from the browser.</sub>

<!-- /pictures -->

## What it does

- **Places:** drives with their label and free space, Home, Videos, Music and the rest, plus places an app adds, such as folders already in use.
- **Getting around:** back, forward, up, a clickable path that turns into a text box (network paths too), and recently chosen folders.
- **Seeing what's there:** files with their kind, DVD and Blu-ray folders marked, sizes, dates, a count of what's inside, and hidden items on request. A very large folder stops at 3,000 entries unless the app sets another limit.
- **Choosing:** the folder you're in, or tick several and use them all.
- **Every way of using it:** keyboard (arrows, Enter, Space, Backspace, `/` to filter, Ctrl+L for the path), touch, mouse and screen readers, with a full-screen layout on phones.
- **In Docker and other containers:** when a folder can't be opened, or a mount point looks empty, it says which user and group the server runs as and who owns the folder, with a link to fixing it on UGREEN, Synology, QNAP, Unraid, TrueNAS SCALE, Asustor or plain Linux. Outside a container it says nothing of the kind.
- **It only reads.** Nothing is created, renamed or deleted.

The server's host does the listing (the capability `files.browse`, which lists folders and never opens a file). The module adds what a person needs to choose by: each file's kind, DVD and Blu-ray folders marked, sizes, counts, and what to do when a container can't read a folder. How to use it is in **Help** inside WittyMediaServer: see Getting started.

## How to get it

An admin adds it from the module store inside WittyMediaServer: **Settings, Module store**, then **Browse**, then **Install** beside WittyIntegratedFileBrowser. The server's **Browse folders** button opens the folder window of the module whose view says it `gives: "folders"`; without this module, a folder's path is typed instead.

## What it asks for

One capability, `files.browse`: "Lists the server's folders so an administrator can pick library folders. It never opens files." Only administrators are answered. A folder on another machine (`\\nas\share`) is never opened: mount it on the server first.

## What is in it

| Part | Where |
|---|---|
| The program: sources of the Server folders page, the two routes the window calls, file kinds, size text, container help | `crates/wittyintegratedfilebrowser` |
| The folder window, a view named `pick` (a dialog that gives folders), React, built with esbuild | `web/`, `scripts/build.mjs` |
| The Server folders page (under More in the menu, for administrators, in every app) and its "Server drives and space" preset | `screens.json` |
| The routes the window calls | `api.json` |
| What became what, and which tests prove which behaviour | [docs/RUST-PORT.md](docs/RUST-PORT.md) |

The window talks only to this module's own two routes, through the view bridge (`web/witty.js`, a copy of the SDK's `sdk/ts/bridge.js`). The page that opens it may give it `witty.params`: `multiple`, `title`, `where`, `groupNames`, and extra `places` (such as the folders of libraries). It closes with `witty.close({ folders: [paths] })`, or with nothing when it is cancelled.

## Platforms

The program is built for each system the server runs on. Its checks run on macOS and are compiled for Windows and Linux; the host's tests of folders, hidden names, network paths and containers are in WittyModule's `witty-host`.

## Building and testing

You need Rust 1.95 or newer, Node.js, and the `witty` program from [WittyModule](https://github.com/wittywilla/WittyModule).

```bash
npm install
npm test                                  # builds the window, then checks it
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
witty check --strict
witty test                                # starts the real program and checks every route
```

The checks that need a container and another user are in [docs/TESTING.md](docs/TESTING.md).

## Licence

GNU Affero General Public License v3.0 (or later): see [LICENSE](LICENSE) and [NOTICE](NOTICE). If you redistribute it or build on it, please keep the NOTICE attribution. Each release archive carries a `THIRD-PARTY-NOTICES.txt` for what its programs link.


## Releasing

`witty bump` raises the version everywhere it is written. The Release workflow (`.github/workflows/release.yml`, written by `witty workflows`) builds the program for every system, signs the checksum list and publishes a release. Nothing is tagged or published without an explicit go-ahead.

## Legal

WittyIntegratedFileBrowser is an independent open-source project. It isn't associated with,
sponsored by or endorsed by any publisher, rights holder, service or other media software project.
It lists folders on the machine it runs on, and doesn't provide or check what's in them. Any
third-party names here only describe what it works with, and belong to their owners. It's provided
“as is”, with no warranty; see [LICENSE](LICENSE). Local law applies to how you use it. This isn't
legal advice.
