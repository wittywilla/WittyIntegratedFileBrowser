# The Rust port

WittyIntegratedFileBrowser was a Go program (module API 6). It is now a Rust module on module API 7 (`witty.json`, `api.json`, `screens.json`) with no Go left. This file says what became what, which tests prove which behaviour, and what could not be carried over.

One crate: `crates/wittyintegratedfilebrowser` (the module). The server's host now lists the folders (the `files.browse` capability: `listPlaces`, `listFolder`), so the Go `browse.go`, `container.go` and `note_unix.go` are not in the module any more: their behaviour moved to `witty-host` in WittyModule (`crates/witty-host/src/browse.rs`), which is the dev host and the reference for every host. The folder window is the module's view `pick`, a dialog that gives folders.

## Files

- Deleted: every `.go` file, `go.mod`, `go.sum`, `module.json`, `integration.json`, `sdui.json`, the Go kit's workflows (replaced by `witty workflows --force`), `web/index.ts` (the API 5 `register` hook, which claimed nothing) and `web/package.json`.
- `screens.json` is the old `sdui.json` in the screens format 9, minus the `since` keys and the source `category`. `witty check --strict` (run by every CI) checks it against the SDK's schema; `tests::screens_file_names_what_the_module_answers` checks the file against the module.
- Kept: `web/FileBrowser.tsx`, `web/filebrowser.css`, `web/icons.tsx`, changed as below. `web/witty.js` is the SDK's `sdk/ts/bridge.js`, copied.

## Names: Go to Rust

| Go | Rust |
|---|---|
| `browse.go` `List`, `Options`, `Listing`, `Entry` | `listing.rs` `list`; `model.rs`. Folders, sorting, hidden names, links, the limit and a file's path come from the host's `listFolder`; the module reads its pages (500 at a time, up to 3000 entries unless `maxEntries`), counts, sets `kind`, `disc` and `parent`, and keeps the same JSON |
| `browse.go` `Places`, `PlacesFor` | `listing.rs` `places` over the host's `listPlaces` (drives, label, free, total; usual folders) |
| `browse.go` `IsHidden` | host: `browse.rs` `hidden_name` |
| `browse.go` file kinds | `kinds.rs` `file_kind`, `file_icon` |
| `browse.go` `DiscFolder` | `kinds.rs` `disc_by_name`, `DISC_PARTS`; `listing.rs` `mark_discs` |
| `networkpath.go` | host: `browse.rs` `is_network` (WM4005) |
| `container.go` `InContainer` | host: `browse.rs` `Env::in_container` |
| `note_unix.go` `explain`, mount table, `unescapeMount` | host: `browse.rs` `folder_in`, `in_mount_table`, `unescape_mount`, `is_mount`, `access` (note and `access` of `listFolder`); the words are `help.rs` `explain`, `note` |
| `note_other.go` | host: the note is only given on Linux |
| `sdui.go` `Items`, `placeItems`, `folderItems`, `page`, `size` | `sources.rs` `answer`, `place_rows`, `folder_rows`, `page`; `size.rs` |
| `ui/ui.go` | `screens.json` (static) |
| `integration.json`, `module.json` | `witty.json` |
| `cmd/.../main.go` (helper methods `places`, `list`, `access`) | `main.rs`, `routes.rs`: routes `browsePlaces`, `browseFolder`; sources `wittyintegratedfilebrowser.places` and `.folder` |
| `web/index.ts` `register` | nothing: the window is a view (`views.pick` with `gives: "folders"`) |
| `web/FileBrowser.tsx` props `list`, `onPick`, `onClose` | `web/main.tsx`, `web/pick.ts`: `list` asks the module's routes through `witty.call`; `onPick` is `witty.close({ folders })`; `onClose` is `witty.close()` |

## Tests: Go to Rust (17 Go, 25 in the module, 9 new in `witty-host`, 10 in `npm test`, 70 in `npm run test:browser`)

| Go test | Rust test |
|---|---|
| `TestList` | `tests::list_folders_first_with_kinds_and_discs`, `tests::every_file_is_counted_once_by_its_kind` (`Options.Kind` has no twin: the module has one classifier) |
| `TestPlaces` | `tests::places_are_drives_then_usual_folders` |
| `TestListKeepsFoldersPastTheLimit` | `tests::list_keeps_folders_past_the_limit`, `tests::list_reads_every_page_the_host_gives` |
| `TestListFollowsLinks` | `tests::list_follows_links` (unix; the stand-in host follows links as `witty-host` does); `witty-host` `hidden_entries_are_left_out_unless_asked_for` |
| `TestNetworkPathsAreRefusedHoweverWritten` | host: `browse::tests::network_paths_are_refused_however_written`; module: `tests::a_path_is_tidied_and_a_network_path_is_left_to_the_host`, `tests::folder_items` |
| `TestExplainDenied` | host: `a_folder_that_cannot_be_opened_names_the_user_and_group_in_a_container`; module: `tests::a_folder_the_host_cannot_read_gets_a_note_in_a_container`, `tests::help_says_which_of_five_things_is_wrong` |
| `TestExplainEmptyMount` | host: `an_empty_mount_point_in_a_container`, `a_folder_of_hidden_entries_is_not_an_empty_mount`; module: the same two module tests |
| `TestExplainInDocker` | host: `a_container_is_found_by_what_the_host_says`; module: `tests::the_note_has_the_shape_the_window_reads`. The Go test skipped outside a container; these run everywhere (the container and the mount table are given by hand) |
| `TestUnescapeMount` | host: `the_mount_table_escapes_are_undone` |
| `TestPlaceItems` | `tests::place_items` |
| `TestFolderItems` | `tests::folder_items`, `tests::folder_rows_say_what_they_are` |
| `TestItemsAreWhatEachSourceYields` | `tests::items_are_what_each_source_yields` (reads `screens.json`) |
| `TestSizeCountsLikeTheServer` | `tests::size_counts_like_the_server` |
| `FuzzItemsPaging` | `tests::paging_survives_any_limit_and_cursor` (every awkward limit and cursor in a list, no fuzzing engine) |
| `TestIntegrationFile` | `tests::manifest_matches_the_program` |
| `TestSDUIFile`, `TestServerReadsIt` (`ui/ui_test.go`) | `tests::screens_file_names_what_the_module_answers` (the Go kit's golden check and validator have no Rust equivalent; see Files) |

New tests with no Go twin:

- module: `files_are_classified_by_their_ending` (IFB-012 had none), `disc_folders_are_found_inside_a_short_listing_only`, `help_links_go_to_the_guide_and_name_no_folder`, `paths_are_tidied_and_parted`.
- host (`witty-host`): `hidden_names_on_every_system`, `a_file_is_not_a_folder_and_leading_spaces_are_ignored`.
- SDK: `only_a_dialog_gives_something`, `bridge_messages`, `the_hello_answer_carries_what_opened_the_view`, `a_view_that_gives_folders_closes_with_paths`, and Studio's page test (`close` result and params).
- web (`npm test`): `scripts/test-web.mjs` (4: the view builds into the folder `witty.json` names, the page holds nothing a view may not load, the view is a dialog that gives folders, every route called is documented as admin only, the bridge is the SDK's) and `web/pick.test.mjs` (3: what the window is given, the start, a folder that can't be opened).

The Go repo had no web tests. The folder window (IFB-019 to 032) is the same React component, now tested in headless Chromium by `scripts/test-browser.mjs` (`npm run test:browser`; CI job `browser` in `.github/workflows/browser.yml`). The test serves the built view with a small host script (the message port, `hello`, `call` to a fake filesystem, `close`), one browser per test. The browser runs with `--disable-gpu --disable-gpu-compositing --disable-software-rasterizer`: without a graphics card it ran no animation frames, so every click waited for ever.

## Parity rows

"Full" means a Rust test checks the behaviour the row names. "Partly" says what is not proven.

| Row | State | Rust tests |
|---|---|---|
| IFB-001 | partly: the page's file, its sources and (in CI) `witty check --strict` are checked; the drawing is the apps' | `screens_file_names_what_the_module_answers`, `witty check --strict` |
| IFB-002 | full | `place_items`, `paging_survives_any_limit_and_cursor` |
| IFB-003 | full for the preset's file; the gallery is the server's | `screens_file_names_what_the_module_answers` |
| IFB-004 | full | `folder_items`, `a_folder_the_host_cannot_read_gets_a_note_in_a_container` |
| IFB-005 | full | `folder_items`, `folder_rows_say_what_they_are` |
| IFB-006 | full (host, module and window) | host `network_paths_are_refused_however_written`; `a_path_is_tidied_and_a_network_path_is_left_to_the_host`, `folder_items`; `test-browser.mjs` IFB-022 |
| IFB-007 | partly: no helper call; `home` is the host's, which knows the usual folders itself | `places_are_drives_then_usual_folders`, `place_items` |
| IFB-008 | partly: discovery is `witty-host`'s `places()`, which has no test of its own (it reads the real machine) | `places_are_drives_then_usual_folders` (the mapping) |
| IFB-009 | full for the sorting, limit, paging and file paths as far as the host's page of 500 goes | `list_folders_first_with_kinds_and_discs`, `list_keeps_folders_past_the_limit`, `list_reads_every_page_the_host_gives`, host `a_file_is_not_a_folder_and_leading_spaces_are_ignored` |
| IFB-010 | full, and past Go: a folder holding a disc is found by name, and by looking for `VIDEO_TS` or `BDMV` inside it for the rows in view, with no limit on the folder's size (see Beyond Go) | `list_follows_links`, `a_listing_marks_by_name_and_asks_the_host_nothing_more`, `disc_folders_are_found_for_the_rows_in_view_and_remembered`, `the_discs_route_answers_for_the_folders_asked`, `a_page_of_folder_rows_looks_inside_only_the_folders_it_shows`; `test-browser.mjs` IFB-041 (5) |
| IFB-011 | full | host `hidden_names_on_every_system`, `hidden_entries_are_left_out_unless_asked_for`; `list_folders_first_with_kinds_and_discs` |
| IFB-012 | full | `files_are_classified_by_their_ending` |
| IFB-013 | full | `size_counts_like_the_server` |
| IFB-014 | full | `paging_survives_any_limit_and_cursor` |
| IFB-015 | full | `items_are_what_each_source_yields` |
| IFB-016 | full | host `a_folder_that_cannot_be_opened_names_the_user_and_group_in_a_container`, `an_empty_mount_point_in_a_container`; `a_folder_the_host_cannot_read_gets_a_note_in_a_container`, `help_says_which_of_five_things_is_wrong` |
| IFB-017 | full | host `a_container_is_found_by_what_the_host_says` |
| IFB-018 | full | host `an_empty_mount_point_in_a_container`, `the_mount_table_escapes_are_undone`, `a_folder_of_hidden_entries_is_not_an_empty_mount` |
| IFB-019 | full: a modal dialog named by its title, focus in it, Tab kept inside, the page's title and where, defaults, Escape / remote Back / Close / Cancel close it with nothing, no host says so; checked in a real browser | `test-browser.mjs` IFB-019 (5 tests, plus the 3,000-folder list, now drawn by row in view: IFB-040, 5), `pick.test.mjs`, Studio's page test for `close` |
| IFB-020 | full: groups and titles, drives with label, free space and usage bar, tiles, the page's own places, Recently chosen, a host that gives no places | `test-browser.mjs` IFB-020 (6), IFB-042 (5: kept by the server per person, never in the browser) |
| IFB-021 | full: names, disabled states, history, a new move drops what was ahead, Up, Refresh, Backspace and Alt+Left | `test-browser.mjs` IFB-021 (7) |
| IFB-022 | full: clickable pieces (Unix and Windows paths), Ctrl+L and click to type with the path selected, Enter, Escape, errors and the tried path, network paths sent as typed and the refusal shown | `test-browser.mjs` IFB-022 (6, one is IFB-006's window half) |
| IFB-023 | full: filter by name, case-blind, `/` and Ctrl+F, no match message, cleared on a move, kept on refresh | `test-browser.mjs` IFB-023 (3) |
| IFB-024 | full | `test-browser.mjs` IFB-024 (2) |
| IFB-025 | full: asks again with `showHidden`, hidden rows marked, kept across folders | `test-browser.mjs` IFB-025 (2); `test-web.mjs` |
| IFB-026 | full: natural name order, newest first, largest first, folders always first | `test-browser.mjs` IFB-026 (2) |
| IFB-027 | full: tick, untick, count, one or many, `multiple: false`, files not tickable, Use this folder, Cancel, `witty.close({ folders })` as the page receives it | `test-browser.mjs` IFB-027 (7); `a_view_that_gives_folders_closes_with_paths` (SDK) |
| IFB-028 | full: arrows, Enter, Space, `aria-activedescendant`, buttons keep their keys, folder chosen with the keyboard alone | `test-browser.mjs` IFB-028 (3) |
| IFB-029 | full: row labels (kind, size, DVD and Blu-ray), named controls | `test-browser.mjs` IFB-029 (3) |
| IFB-030 | full: the words are the module's, and the drawing (title, bold, code, three links) is tested | `help_says_which_of_five_things_is_wrong`; `test-browser.mjs` IFB-030 and IFB-035 (4) |
| IFB-031 | full | `help_links_go_to_the_guide_and_name_no_folder` |
| IFB-032 | full: counts and plurals, Empty folder, polite live region, cut-short, Loading, a late answer ignored, errors, empty and no-match lines | `test-browser.mjs` IFB-032 (6) |
| IFB-033 | full | `manifest_matches_the_program`, `witty check --strict` |
| IFB-034 | partly: now two routes and two sources; `witty test` starts the real process; no cargo test does | `witty test`, `manifest_matches_the_program` |
| IFB-035 | full: the note is in the listing and is shown, as text and never as markup | `a_folder_the_host_cannot_read_gets_a_note_in_a_container`; `test-browser.mjs` IFB-030 and IFB-035 |
| IFB-036 | full by removal: there is no `register`; the Browse folders button finds the view | `manifest_matches_the_program` |
| IFB-037 | partly: the module builds for host, `x86_64-pc-windows-msvc` and `x86_64-unknown-linux-gnu` under clippy; arm and BSD targets and an actual run elsewhere are not tried | clippy on three targets |
| IFB-038 | full: the one capability lists folders and never opens a file; the module calls only `listPlaces` and `listFolder` | `manifest_matches_the_program` |

## Beyond Go

- **Disc folders in any folder, looked for lazily.** Go looked inside every folder of a listing; the first Rust port gave that up above 100 folders. Now the listing marks only by name and asks the host nothing more. The window asks the new admin route `POST /discs` (`browseDiscs`) for the folders it shows, at most 200 a call, after the list stops moving. The module remembers what it found by the folder's path and the time it changed (up to 50,000 folders, then starts over), so scrolling back or opening it again costs the host nothing, and a folder that changed is looked at again. A source page (the Server folders screen) marks only the rows of the page it returns. A big folder costs two host calls only for the folders someone looks at.
- **A big folder is drawn by its rows in view.** The list keeps every row at a fixed height, draws the rows in view and a few either side (plus the active one), and is as tall as all of them; a screen reader is told the position and the size of the set. 5,000 folders are a few dozen elements. Go drew every row, so a folder of thousands was slow. Home, End, PageUp and PageDown work.
- **Recently chosen is the person's, kept by the server.** `settings.json` has one person-scoped setting, `recent` (at most 8 folders); the view reads it with `witty.settings.get` and keeps it with `witty.settings.save`, so it follows the person to every device. Nothing is kept in the browser (`test-web.mjs` checks no storage API is used). Go kept six in the browser's storage; there is no migration, as the owner's rule for 0.10 says.
- **`web/witty.js` is the SDK's bridge at the pinned rev** (it had no `settings` before).

## Gaps

- **Entry order and `hidden` flag** are the host's. The module trusts the host's sorting (folders first, case-insensitive).
- **A file's path** lists the folder holding it. The host answers WM4006 (a new code) and the module asks for the parent; that is one more call than Go.
- **`access`** is given by the host only inside a container on Linux, as before.
- **Network folders.** The old window hint said they work if the server can reach them; the host refuses them (Go already did, in the Server folders page). The hint now says to mount them.
- **The folder window as an SDUI 9 screen** is not possible with the catalogue at `sdk/witty-0.10` 32e077c: it has no `path` control with a server picker screen, no ticking list, no `SearchBox.target`, no check or sort controls, no history. Design step 3 has the picker.
- **No container run.** The Docker check in `docs/TESTING.md` was not run.
- **SDK pin** is `sdk/witty-0.10` 0e5b989 (`Cargo.lock` and `web/witty.js` are from it). Its `witty check --strict` accepts the array person setting `recent`.
