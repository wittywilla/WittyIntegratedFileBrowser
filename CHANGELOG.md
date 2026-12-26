# Changelog

What changed in WittyIntegratedFileBrowser, newest first. What changed before it had a repository of its own is in the
[WittyMediaServer changelog](https://github.com/wittywilla/WittyMediaServer/blob/master/CHANGELOG.md).

## Unreleased

- **The drives are the server's own list**, the same as in its folder chooser, each once. The module no longer looks for more by itself.
- **The store text says what the module brings now:** choosing folders by clicking, and the web app's file manager.
- **Server folders is no longer in any menu.** Settings, Files does the same and more. The "Server drives and space" row still opens the drives' folders.
- **The folder window works with a remote on a TV**, larger and with a clear focus: OK opens a folder, Right ticks it. On a phone, everything in it is large enough for a finger.
- **The folder window follows the look**: its colors, corners and font are the look's, where it was always dark.
- **Escape and Back leave the folder window.** In the path box, Escape only stops typing.
- Built with WittyModule 0e5b989; the folder window uses that SDK's view bridge.
- **Disc folders are found in any folder.** The window asks for the folders in view, after the list stops moving, and the module remembers each answer by the folder and the time it changed. The old limit of 100 folders in a listing is gone. New admin route `browseDiscs`.
- **Big folders scroll lightly.** Only the rows in view are drawn, so a folder of thousands is as quick as one of ten. Home, End, PageUp and PageDown move through the list.
- **Recently chosen folders are kept by the server for each person** (a person setting), so they follow you to every device. The browser's own storage is no longer used; the old list there is not carried over.

## 0.6.0

**Rewritten for module API 7, with no Go left.** The server's host now lists the folders (the `files.browse` capability); the module keeps a small Rust program for file kinds, disc folders, sizes and what to say about a container. The folder window is the module's view `pick`, a dialog that gives folders, which the server's Browse folders button opens. For WittyMediaServer 0.10.0-alpha and later; servers 0.9.x keep the 0.5.x line. The Server folders page is a screens file.

## 0.5.0

### What's new

- **Made for WittyMediaServer 0.9.** Module API 6, built with WittyModule 0.6.0, for servers 0.9.0-alpha to 0.9.x. Servers 0.8.x keep the 0.4.x line.

## 0.4.4

- **Security: Server folders refuses another machine's folder however the path is written.** Some ways of writing such a path weren't recognised, so the server could be asked to open a share on another machine with its own account. Every form is refused now.
- **Folder window:** Use this folder and Enter wait for the next folder to finish loading, instead of acting on the one before. A remote's Back closes the window as Esc does, and Backspace closes it where there's nothing above. The note for a long folder says how many are shown.

## 0.4.3

- **Updated dependencies:** github.com/wittywilla/wittymodule from 0.5.4 to 0.5.5; actions/setup-go from 7.0.0 to 7.1.0; vite from 8.3.5 to 8.3.8; golang.org/x/sys from 0.49.0 to 0.50.0.

## 0.4.2

- **Drive sizes match the rest of the server.** Server folders counted 1000 bytes to a KB while the file browser's own window, Statistics and the server count 1024, as your computer does, so the same disk read 511 GB in one place and 476 GB in another. It now reads the same everywhere.
- **Fixed:** asking for a page of server folders with an enormous size could stop the file browser's helper.

## Developer notes for 0.4.2

- `page` compares the limit with what's left instead of adding it to the offset: `start+limit` wrapped round for a limit near the largest int and sliced with a negative end (a panic, found by the new `FuzzItemsPaging`).
- `size` uses 1024, as `fmtSize` in `web/FileBrowser.tsx` and the server's `fmtBytes` do; `TestSizeCountsLikeTheServer`.

## 0.4.1

- The README's picture is retaken from WittyMediaServer 0.8.0-alpha, on a test server with open media only.

## 0.4.0

- **Module API 5 (0.4.0):** carries `integration.json`, built on WittyModule 0.5.4 (its workflows use it too). It claims no routes, data or lifecycle: the server keeps `GET /api/fs`, calls the helper's `places` and `list` as before and checks what they answer. The web part exports `register(host)`, which claims nothing yet; the folder window stays its default export.
- **Server folders on every app, a TV's included:** an SDUI page (`wittyintegratedfilebrowser`, under More, for administrators only) with the server's drives and usual folders, and each folder's folders and files, opened with `?name=<path>`, with Up. A new source answers it, `wittyintegratedfilebrowser.folder`; places now open their folder. A folder on another machine, or a path that isn't a full one, is never opened. `sdui.json` is written from Go (`ui/ui.go`).
- Built with WittyModule's web builder; the module's own copy of `build-bundle.mjs` and its copy of the old SDUI kit (`sdui/kit/`) are gone.

- **A data source of its own** (`sdui.json`, answered by the helper's `sdui.items`): the server's drives and usual folders with the space left on each, for administrators only, and a row for the page editor's gallery. Choosing folders still happens in the folder window, from Settings.
- **Module API 4**, for WittyMediaServer 0.8.0-alpha and later: the module carries its own server-driven UI in `sdui.json`, which `wittymodule pack` puts in every archive.
- Carries `sdui.json` with its theme scope. It adds no pages: its folder window opens from Settings.
- **WittyIntegratedFileBrowser 0.3.0:** Fits WittyMediaServer 0.8.x.

- After a folder can't be opened, the path bar shows where it tried, the folder before it is gone, and Use this folder can't choose it; Up and Backspace go to the folder above the one tried (#5).
- The web bundle is built with Vite 8, as WittyMediaServer and the other modules are (#25).
- A folder reached through a link (or a Windows junction) is a folder that opens, and a link to a file has the file's size (#10).
- The folder window takes keyboard focus when it opens, keeps Tab inside it, and gives focus back when it closes (#8).
- On a long path, the path bar shows its end, the folder you're in, and scrolls back to the start (#6).
- Screen readers say which row is highlighted as the arrows move through the folder list, and what it is: a folder, a DVD or Blu-ray folder, or a file with its kind and size (#7).
- In a folder with more than 3,000 things, folders are no longer left out: they come first, and files fill what's left (#9).
- A folder that is slow to list no longer replaces the one opened after it (#4).
- In a container (Docker and the like), a folder the server can't open, or a mount point that looks empty, says which user and group the server runs as, who owns the folder, and links to the fix for each kind of NAS. The helper answers a new `access` call for hosts to ask (#2).
- In a container, an empty tmpfs (/tmp, /run) no longer gets the user and group note, a trailing slash no longer reads as "a folder above", the note says when the folder's group permissions are what's missing, and it reports the effective user and group (#23).
- Enter and Space press the folder window's buttons and links, and the sort menu works with the keyboard; the arrows, Enter and Space work the list only while it has focus (#3).

## 0.2.0

- Module API 3 and WittyMediaServer 0.6.0-alpha: this is how a server gets it now, with no copy compiled in.
- Knows many more file types when it runs on its own, and playlists have a name and an icon.
- WittyIntegratedFileBrowser is now a project of its own, developed and released from this repository.
