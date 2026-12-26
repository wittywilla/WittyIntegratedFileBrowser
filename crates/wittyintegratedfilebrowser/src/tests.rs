// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! Every test of the Go version, with the same inputs, and what the Rust version added. The server's
//! host does the listing now, so the folders here are read by a stand-in that answers as the host does
//! (folders first, each by name without regard to case, hidden names left out, pages, a note for a folder
//! that can't be read); the host's own tests are in WittyModule's `witty-host`.

use crate::{
    discs, help,
    host::Browse,
    kinds::{disc_by_name, file_icon, file_kind},
    listing::{self, DEFAULT_MAX},
    model::{DiscAsk, DiscsAsk, Entry, Listing},
    paths, routes,
    size::size,
    sources::{self, SOURCE_FOLDER, SOURCE_PLACES},
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path, sync::Mutex};
use witty::{
    Problem,
    host::{Drive, Folder, FolderAccess, FolderEntry, ListFolderParams, Place as HostPlace, Places as HostPlaces},
    module::SourceRequest,
};

/// The server's computer, read from a real folder with the host's rules.
#[derive(Default)]
struct Fs {
    places: HostPlaces,
    /// What the host says about a folder that can't be read, by path.
    unreadable: BTreeMap<String, (String, Option<FolderAccess>)>,
    /// Every path the module asked about.
    asked: Mutex<Vec<String>>,
    /// Every path the module asked the host whether it is there.
    existed: Mutex<Vec<String>>,
}

fn hidden(name: &str) -> bool {
    name.starts_with('.') || name.starts_with('$')
}

impl Browse for Fs {
    async fn places(&self) -> Result<HostPlaces, Problem> {
        Ok(self.places.clone())
    }

    async fn folder(&self, q: ListFolderParams) -> Result<Folder, Problem> {
        self.asked.lock().unwrap().push(q.path.clone());
        let given = q.path.trim().to_owned();
        if given.starts_with(['/', '\\']) && given[1..].starts_with(['/', '\\']) {
            return Err(Problem::new(400, "WM4005", "A network path", given));
        }
        let path = Path::new(&given);
        if !path.is_absolute() {
            return Err(Problem::mismatch("path must be a whole path on this computer"));
        }
        if let Some((note, access)) = self.unreadable.get(&given) {
            return Ok(Folder { path: given, note: Some(note.clone()), access: access.clone(), ..Default::default() });
        }
        let meta = std::fs::metadata(path).map_err(|_| Problem::new(404, "WM4001", "It isn't there", given.clone()))?;
        if !meta.is_dir() {
            return Err(Problem::new(400, "WM4006", "Not a folder", given));
        }
        let mut all = vec![];
        for e in std::fs::read_dir(path).unwrap().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if hidden(&name) && !q.show_hidden.unwrap_or(false) {
                continue;
            }
            // A link is what it points to; one that points nowhere is a file.
            let target = e.path().metadata().or_else(|_| e.path().symlink_metadata()).unwrap();
            all.push(FolderEntry {
                path: e.path().to_string_lossy().into_owned(),
                dir: target.is_dir(),
                size: (!target.is_dir()).then_some(target.len() as i64),
                modified: None,
                hidden: hidden(&name),
                link: None,
                name,
            });
        }
        all.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
        let total = all.len();
        let (limit, offset) = (q.limit.unwrap_or(100).clamp(1, 500) as usize, q.offset.unwrap_or(0).max(0) as usize);
        let entries: Vec<_> = all.into_iter().skip(offset).take(limit).collect();
        Ok(Folder { path: given, more: offset + entries.len() < total, total: total as i64, entries, ..Default::default() })
    }

    async fn exist(&self, paths: Vec<String>) -> Vec<bool> {
        self.existed.lock().unwrap().extend(paths.iter().cloned());
        paths.iter().map(|p| Path::new(p).exists()).collect()
    }
}

fn make(root: &Path, p: &str, dir: bool) {
    let full = root.join(p);
    if dir {
        std::fs::create_dir_all(&full).unwrap();
    } else {
        std::fs::write(full, "x").unwrap();
    }
}

/// The temporary folder as a person would type it. On Windows, canonicalize gives the verbatim form
/// (`\\?\C:\...`), which starts with two slashes and is refused like a network path, as in 0.9.
fn root(t: &tempfile::TempDir) -> String {
    let p = t.path().canonicalize().unwrap().to_string_lossy().into_owned();
    match p.strip_prefix(r"\\?\") {
        Some(local) if !local.starts_with("UNC") => local.to_owned(),
        _ => p,
    }
}

async fn list(fs: &Fs, path: &str, hidden: bool, max: usize) -> Result<Listing, Problem> {
    listing::list(fs, path, hidden, max, help::FIX_GUIDE).await
}

fn names(l: &Listing) -> Vec<&str> {
    l.entries.iter().map(|e| e.name.as_str()).collect()
}

// ---- browse_test.go

/// Go `TestList`.
#[tokio::test]
async fn list_folders_first_with_kinds_and_discs() {
    let t = tempfile::tempdir().unwrap();
    for (p, dir) in [
        ("Swamptale/VIDEO_TS", true),
        ("Treeline/BDMV", true),
        ("alpha", true),
        (".hidden", true),
        ("film.mkv", false),
        ("Film.srt", false),
        ("disc.iso", false),
        ("notes.txt", false),
    ] {
        make(t.path(), p, dir);
    }
    let (fs, at) = (Fs::default(), root(&t));
    let mut l = list(&fs, &at, false, 0).await.unwrap();
    // A listing marks by name only; the rows in view are looked inside afterwards.
    discs::mark(&fs, &discs::Cache::default(), &mut l.entries).await;
    assert_eq!(names(&l), ["alpha", "Swamptale", "Treeline", "disc.iso", "film.mkv", "Film.srt", "notes.txt"], "folders first, by name");
    let by: BTreeMap<_, _> = l.entries.iter().map(|e| (e.name.as_str(), e)).collect();
    assert_eq!(
        (by["Swamptale"].disc.as_deref(), by["Treeline"].disc.as_deref(), by["alpha"].disc.as_deref()),
        (Some("dvd"), Some("bluray"), None)
    );
    assert_eq!(
        (by["film.mkv"].kind.as_deref(), by["disc.iso"].kind.as_deref(), by["Film.srt"].kind.as_deref(), by["notes.txt"].kind.as_deref()),
        (Some("video"), Some("disc"), Some("subtitle"), Some("book"))
    );
    assert_eq!((l.counts["folder"], l.counts["video"], l.counts["disc"]), (3, 1, 1));
    assert!(l.parent.is_some(), "a temp folder has a parent");
    assert_eq!(l.sep, std::path::MAIN_SEPARATOR.to_string());

    let h = list(&fs, &at, true, 0).await.unwrap();
    assert_eq!(h.entries.len(), 8, "ShowHidden");
    assert!(h.entries.iter().any(|e| e.name == ".hidden" && e.hidden));
    let small = list(&fs, &at, false, 2).await.unwrap();
    assert_eq!((small.entries.len(), small.truncated), (2, true), "MaxEntries");
    let via_file = list(&fs, &format!("{at}/film.mkv"), false, 0).await.unwrap();
    assert_eq!(via_file.path, l.path, "a file's path lists its folder");
    let missing = list(&fs, &format!("{at}/missing"), false, 0).await.unwrap_err();
    assert_eq!((missing.status, missing.code.as_str()), (404, "WM4001"), "a missing folder is not found");
}

/// Go `TestList`'s last case, `Options.Kind`: the Rust module has one classifier, `file_kind`, for the
/// whole listing, so what Go let a server pass in is gone; this checks the classifier counts every file once.
#[tokio::test]
async fn every_file_is_counted_once_by_its_kind() {
    let t = tempfile::tempdir().unwrap();
    for f in ["a.mkv", "b.mp3", "c.pdf", "d.iso", "e.srt", "f.jpg", "g.m3u", "h.unknown", "noending"] {
        make(t.path(), f, false);
    }
    let l = list(&Fs::default(), &root(&t), false, 0).await.unwrap();
    let want = [("video", 1), ("audio", 1), ("book", 1), ("disc", 1), ("subtitle", 1), ("image", 1), ("playlist", 1), ("other", 2)];
    for (kind, n) in want {
        assert_eq!(l.counts[kind], n, "{kind}");
    }
    assert_eq!(l.counts.values().sum::<u32>(), 9);
}

/// Go `TestPlaces`: a drive is a drive, the usual folders are folders, the host's drive path gives its name.
#[test]
fn places_are_drives_then_usual_folders() {
    let from = HostPlaces {
        drives: vec![
            Drive { path: "C:\\".into(), label: "System".into(), free: 100, total: 400 },
            Drive { path: "/".into(), label: "".into(), free: 1, total: 2 },
            Drive { path: "/Volumes/Media".into(), label: "Media".into(), free: 0, total: 0 },
        ],
        folders: vec![HostPlace { kind: "home".into(), name: "Home".into(), path: "/home/me".into() }],
    };
    let p = listing::places(&from).places;
    let got: Vec<_> = p.iter().map(|p| (p.name.as_str(), p.group.as_str(), p.label.as_deref())).collect();
    assert_eq!(
        got,
        [("C:", "drives", Some("System")), ("/", "drives", None), ("Media", "drives", None), ("Home", "folders", None)],
        "a label that only repeats the name is dropped"
    );
    assert_eq!((p[0].free, p[0].total, p[2].free, p[2].total), (Some(100), Some(400), None, None), "unknown space is left out");
}

/// Folders under the mount folders are places too, where the computer has a `/`.
#[cfg(unix)]
#[tokio::test]
async fn folders_under_the_mount_folders_are_drives() {
    let t = tempfile::tempdir().unwrap();
    for (p, dir) in [("mnt/nas", true), ("mnt/readme.txt", false), ("run/me/stick", true)] {
        make(t.path(), p, dir);
    }
    let at = root(&t);
    let (mnt, run, gone) = (format!("{at}/mnt"), format!("{at}/run"), format!("{at}/gone"));
    let mounts = [(mnt.as_str(), 1), (run.as_str(), 2), (gone.as_str(), 1)];
    let mut fs = Fs {
        places: HostPlaces {
            drives: vec![Drive { path: "/".into(), label: "".into(), free: 1, total: 2 }],
            folders: vec![HostPlace { kind: "home".into(), name: "Home".into(), path: "/home/me".into() }],
        },
        ..Default::default()
    };
    let got = listing::all_places(&fs, &mounts).await.unwrap().places;
    let got: Vec<_> = got.iter().map(|p| (p.name.as_str(), p.group.as_str())).collect();
    assert_eq!(got, [("/", "drives"), ("nas", "drives"), ("stick", "drives"), ("Home", "folders")]);
    fs.places.drives[0].path = "C:\\".into();
    assert_eq!(listing::all_places(&fs, &mounts).await.unwrap().places.len(), 2, "no `/`, no mount folders");
}

/// Go `TestListKeepsFoldersPastTheLimit`: folders are kept and files fill what's left.
#[tokio::test]
async fn list_keeps_folders_past_the_limit() {
    let t = tempfile::tempdir().unwrap();
    for i in 0..30 {
        make(t.path(), &format!("A{i:04}.jpg"), false);
    }
    for d in ["extras", "zz", "Behind"] {
        make(t.path(), d, true);
    }
    let (fs, at) = (Fs::default(), root(&t));
    let l = list(&fs, &at, false, 10).await.unwrap();
    assert!(l.truncated);
    assert_eq!(
        names(&l),
        ["Behind", "extras", "zz", "A0000.jpg", "A0001.jpg", "A0002.jpg", "A0003.jpg", "A0004.jpg", "A0005.jpg", "A0006.jpg"]
    );
    assert_eq!(l.counts["folder"], 3);
    let few = list(&fs, &at, false, 2).await.unwrap();
    assert_eq!((names(&few), few.truncated), (vec!["Behind", "extras"], true), "more folders than the limit");
}

/// New: a folder of more entries than the host gives in a page is read page by page, up to the limit.
#[tokio::test]
async fn list_reads_every_page_the_host_gives() {
    let t = tempfile::tempdir().unwrap();
    for i in 0..1200 {
        make(t.path(), &format!("f{i:05}.txt"), false);
    }
    let (fs, at) = (Fs::default(), root(&t));
    let l = list(&fs, &at, false, 0).await.unwrap();
    assert_eq!((l.entries.len(), l.truncated, l.counts["book"]), (1200, false, 1200), "three pages");
    assert_eq!(fs.asked.lock().unwrap().len(), 3);
    let cut = list(&fs, &at, false, 700).await.unwrap();
    assert_eq!((cut.entries.len(), cut.truncated), (700, true));
    assert_eq!(DEFAULT_MAX, 3000);
}

/// New: a path is tidied, and one of another machine reaches the host as it was written.
#[tokio::test]
async fn a_path_is_tidied_and_a_network_path_is_left_to_the_host() {
    let t = tempfile::tempdir().unwrap();
    make(t.path(), "a/b", true);
    let (fs, at) = (Fs::default(), root(&t));
    let l = list(&fs, &format!("  {at}/a/./b/../b/  "), false, 0).await.unwrap();
    assert_eq!(l.path, format!("{at}/a/b").replace('/', std::path::MAIN_SEPARATOR_STR));
    assert_eq!(l.parent.as_deref(), Some(format!("{at}/a").replace('/', std::path::MAIN_SEPARATOR_STR).as_str()));
    for p in ["//nas/share", " //nas/share", "\\\\nas\\share", "\\/nas/share", "/\\nas\\share"] {
        let seen = Fs::default();
        let e = list(&seen, p, false, 0).await.unwrap_err();
        assert_eq!(e.code, "WM4005", "{p:?}");
        assert_eq!(seen.asked.lock().unwrap()[0], p.trim(), "the host saw it as written");
    }
    assert_eq!(list(&fs, "relative/path", false, 0).await.unwrap_err().status, 400);
}

// ---- browse_link_test.go

/// Go `TestListFollowsLinks`: a link is what it points to; one that points nowhere stays a file.
#[cfg(unix)]
#[tokio::test]
async fn list_follows_links() {
    let t = tempfile::tempdir().unwrap();
    let r = t.path().canonicalize().unwrap();
    std::fs::create_dir_all(r.join("films/VIDEO_TS")).unwrap();
    std::fs::write(r.join("film.mkv"), vec![0u8; 1234]).unwrap();
    for (link, to) in [("Films-link", r.join("films")), ("film-link.mkv", r.join("film.mkv")), ("gone", r.join("nowhere"))] {
        std::os::unix::fs::symlink(to, r.join(link)).unwrap();
    }
    let fs = Fs::default();
    let mut l = list(&fs, r.to_str().unwrap(), false, 0).await.unwrap();
    discs::mark(&fs, &discs::Cache::default(), &mut l.entries).await;
    let by: BTreeMap<_, _> = l.entries.iter().map(|e| (e.name.as_str(), e)).collect();
    let e = by["Films-link"];
    assert!(e.dir && e.disc.as_deref() == Some("dvd"), "a link to a folder: {e:?}, want a folder holding a DVD");
    let e = by["film-link.mkv"];
    assert!(!e.dir && e.size == Some(1234) && e.kind.as_deref() == Some("video"), "a link to a file: {e:?}");
    assert!(!by["gone"].dir, "a link to nothing is a file");
    assert_eq!(l.counts["folder"], 2);
    assert_eq!((l.entries[0].name.as_str(), l.entries[1].name.as_str()), ("films", "Films-link"), "folders first");
}

/// New: a listing marks a folder named for a disc's structure by its name and asks the host nothing more; the
/// folders that hold one are found by `discs`, for the folders in view, with no limit on the folder's size.
#[tokio::test]
async fn a_listing_marks_by_name_and_asks_the_host_nothing_more() {
    let t = tempfile::tempdir().unwrap();
    make(t.path(), "BDMV", true);
    make(t.path(), "VIDEO_TS", true);
    for i in 0..300 {
        make(t.path(), &format!("d{i:03}"), true);
    }
    make(t.path(), "d000/VIDEO_TS", true);
    let fs = Fs::default();
    let l = list(&fs, &root(&t), false, 0).await.unwrap();
    let marked: Vec<_> = l.entries.iter().filter_map(|e| e.disc.as_deref().map(|d| (e.name.as_str(), d))).collect();
    assert_eq!(marked, [("BDMV", "bluray"), ("VIDEO_TS", "dvd")], "folders named for a disc, and no others");
    assert!(fs.existed.lock().unwrap().is_empty(), "a listing of 300 folders asked the host whether anything was inside");
    assert_eq!((disc_by_name("video_ts"), disc_by_name("Bdmv"), disc_by_name("Movies")), (Some("dvd"), Some("bluray"), None));
}

/// New: the folders in view are looked inside, 2 questions each; the answer is kept by folder and time it
/// changed, so asking again costs the host nothing and a folder that changed is looked at again. There is no
/// cap on how many folders a listing may have: only on how many one question is about.
#[tokio::test]
async fn disc_folders_are_found_for_the_rows_in_view_and_remembered() {
    let t = tempfile::tempdir().unwrap();
    for i in 0..150 {
        make(t.path(), &format!("d{i:03}"), true);
    }
    make(t.path(), "d000/VIDEO_TS", true);
    make(t.path(), "d149/BDMV", true);
    let (fs, cache, dir) = (Fs::default(), discs::Cache::default(), root(&t));
    let all: Vec<(String, Option<i64>)> = (0..150).map(|i| (paths::join(&dir, &format!("d{i:03}")), Some(1000 + i))).collect();

    let found = discs::find(&fs, &cache, &all).await;
    assert_eq!((found[0], found[1], found[149]), (Some("dvd"), None, Some("bluray")), "all 150 are looked at, none skipped");
    assert_eq!(found.iter().flatten().count(), 2);
    assert_eq!(fs.existed.lock().unwrap().len(), 300, "two questions for each folder");
    assert_eq!(cache.kept(), 150);

    let again = discs::find(&fs, &cache, &all).await;
    assert_eq!(again, found, "the same answers");
    assert_eq!(fs.existed.lock().unwrap().len(), 300, "asked again, the host was asked nothing");

    // One folder changed (a new time): only it is looked at again, and a disc added to it is found.
    make(t.path(), "d001/BDMV", true);
    let mut changed = all.clone();
    changed[1].1 = Some(5000);
    let found = discs::find(&fs, &cache, &changed).await;
    assert_eq!(found[1], Some("bluray"));
    assert_eq!(fs.existed.lock().unwrap().len(), 302, "two more questions, for the one folder that changed");

    // With no time to go by nothing is kept, so the folder is looked at every time.
    let unknown = vec![(paths::join(&dir, "d002"), None)];
    discs::find(&fs, &cache, &unknown).await;
    discs::find(&fs, &cache, &unknown).await;
    assert_eq!(fs.existed.lock().unwrap().len(), 306);
    assert_eq!(cache.kept(), 151, "the folder with no time was not kept (the changed one was kept again, under its new time)");

    // The shared memory is the module's, and entries are marked in place.
    let mut entries: Vec<_> = (0..3)
        .map(|i| Entry { name: format!("d{i:03}"), path: paths::join(&dir, &format!("d{i:03}")), dir: true, ..Entry::default() })
        .collect();
    entries.push(Entry { name: "x.mkv".into(), path: paths::join(&dir, "x.mkv"), ..Entry::default() });
    entries.push(Entry {
        name: "VIDEO_TS".into(),
        path: paths::join(&dir, "VIDEO_TS"),
        dir: true,
        disc: Some("dvd".into()),
        ..Entry::default()
    });
    let before = fs.existed.lock().unwrap().len();
    discs::mark(&fs, &cache, &mut entries).await;
    let marks: Vec<_> = entries.iter().map(|e| e.disc.as_deref()).collect();
    assert_eq!(marks, [Some("dvd"), Some("bluray"), None, None, Some("dvd")], "files and already marked folders are left alone");
    assert_eq!(fs.existed.lock().unwrap().len() - before, 6, "three folders, two questions each (no time, so asked)");
}

/// The route: only what is found comes back, by path, and a question is about at most 200 folders.
#[tokio::test]
async fn the_discs_route_answers_for_the_folders_asked() {
    let t = tempfile::tempdir().unwrap();
    make(t.path(), "a/VIDEO_TS", true);
    make(t.path(), "b", true);
    let (fs, cache, dir) = (Fs::default(), discs::Cache::default(), root(&t));
    let ask = |folders: Vec<(String, Option<i64>)>| DiscsAsk {
        folders: folders.into_iter().map(|(path, modified)| DiscAsk { path, modified }).collect(),
    };
    let got = routes::do_discs(
        &fs,
        &cache,
        &ask(vec![(paths::join(&dir, "a"), Some(1)), (paths::join(&dir, "b"), Some(1)), (String::new(), None)]),
    )
    .await
    .unwrap();
    assert_eq!(
        got.0.discs,
        BTreeMap::from([(paths::join(&dir, "a"), "dvd".to_owned())]),
        "a folder with no disc is left out, and an empty path is ignored"
    );
    let many = ask((0..=discs::MOST_ASKED).map(|i| (format!("/x/{i}"), None)).collect());
    let e = routes::do_discs(&fs, &cache, &many).await.unwrap_err();
    assert_eq!((e.status, e.code.as_str()), (400, "WM3002"), "more than 200 at once");
    assert!(routes::do_discs(&fs, &cache, &ask((0..discs::MOST_ASKED).map(|i| (format!("/x/{i}"), None)).collect())).await.is_ok());
}

/// A page of the Server folders page looks inside only the folders it shows.
#[tokio::test]
async fn a_page_of_folder_rows_looks_inside_only_the_folders_it_shows() {
    let t = tempfile::tempdir().unwrap();
    for i in 0..60 {
        make(t.path(), &format!("d{i:02}"), true);
    }
    make(t.path(), "d01/VIDEO_TS", true);
    make(t.path(), "d59/BDMV", true);
    let (fs, dir) = (Fs::default(), root(&t));
    // here, up, then the folders: rows 2 to 6 are d00 to d03 (a page of five rows starting at 2).
    let a = sources::answer(&fs, true, SOURCE_FOLDER, &ask_at(&dir, Some(5), Some("2"))).await.unwrap();
    assert_eq!(a.items.len(), 5);
    assert_eq!(fs.existed.lock().unwrap().len(), 10, "five folders shown, two questions each, not 120");
    let subs: Vec<_> = a.items.iter().map(|i| i.get("subtitle").and_then(Value::as_str)).collect();
    assert_eq!(subs, [None, Some("A DVD"), None, None, None], "d01 holds a DVD");
    // The last page has the last folder.
    let a = sources::answer(&fs, true, SOURCE_FOLDER, &ask_at(&dir, Some(5), Some("57"))).await.unwrap();
    assert_eq!(a.items.last().unwrap()["subtitle"], "A Blu-ray");
}

// ---- file kinds (IFB-012: Go had no test)

#[test]
fn files_are_classified_by_their_ending() {
    for (name, kind) in [
        ("film.mkv", "video"),
        ("FILM.MP4", "video"),
        ("a.dvr-ms", "video"),
        ("clip.m2ts", "video"),
        ("song.flac", "audio"),
        ("song.OPUS", "audio"),
        ("mod.xm", "audio"),
        ("book.epub", "book"),
        ("a.cbz", "book"),
        ("notes.txt", "book"),
        ("page.html", "book"),
        ("disc.iso", "disc"),
        ("a.nrg", "disc"),
        ("Film.srt", "subtitle"),
        ("a.ass", "subtitle"),
        ("a.mks", "subtitle"),
        ("p.jpg", "image"),
        ("p.HEIC", "image"),
        ("p.cr3", "image"),
        ("a.m3u8", "playlist"),
        ("a.xspf", "playlist"),
        ("a.exe", "other"),
        ("noending", "other"),
        ("trailing.", "other"),
        ("dir.mkv.bak", "other"),
        (".srt", "subtitle"),
        ("", "other"),
    ] {
        assert_eq!(file_kind(name), kind, "{name:?}");
    }
    for (kind, icon) in [
        ("video", "video"),
        ("audio", "music"),
        ("book", "book"),
        ("disc", "disc"),
        ("image", "photo"),
        ("subtitle", "list"),
        ("other", "list"),
        ("playlist", "list"),
    ] {
        assert_eq!(file_icon(kind), icon, "{kind}");
    }
}

// ---- sdui_test.go

fn ask_at(path: &str, limit: Option<i64>, cursor: Option<&str>) -> SourceRequest {
    ask(Some(path), limit, cursor)
}

fn ask(path: Option<&str>, limit: Option<i64>, cursor: Option<&str>) -> SourceRequest {
    let mut r = SourceRequest { limit, cursor: cursor.map(Into::into), ..Default::default() };
    if let Some(p) = path {
        r.params.insert("path".into(), json!(p));
    }
    r
}

fn three_places() -> Fs {
    Fs {
        places: HostPlaces {
            drives: vec![
                Drive { path: "/mnt/media".into(), label: "".into(), free: 1_649_267_441_664, total: 4_398_046_511_104 },
                Drive { path: "/mnt/nas".into(), label: "Network".into(), free: 0, total: 0 },
            ],
            folders: vec![HostPlace { kind: "media".into(), name: "Movies".into(), path: "/home/me/Movies".into() }],
        },
        ..Default::default()
    }
}

/// Go `TestPlaceItems`.
#[tokio::test]
async fn place_items() {
    let fs = three_places();
    let a = sources::answer(&fs, true, SOURCE_PLACES, &ask(None, Some(2), None)).await.unwrap();
    assert_eq!((a.items.len(), a.next.as_deref(), a.total), (2, Some("2"), Some(3)));
    let first = &a.items[0];
    assert_eq!(first["title"], "media");
    assert_eq!(first["subtitle"], "1.5 TB free of 4.0 TB");
    assert_eq!((first["icon"].as_str(), first["kind"].as_str()), (Some("devices"), Some("library")));
    // A folder place shows its path, and a drive without known space shows its label.
    let second = &a.items[1];
    assert_eq!((second["subtitle"].as_str(), second["icon"].as_str()), (Some("Network"), Some("devices")));
    let b = sources::answer(&fs, true, SOURCE_PLACES, &ask(None, Some(2), a.next.as_deref())).await.unwrap();
    assert_eq!((b.items.len(), b.next, b.total), (1, None, Some(3)));
    assert_eq!((b.items[0]["subtitle"].as_str(), b.items[0]["icon"].as_str()), (Some("/home/me/Movies"), Some("folder")));
    assert_eq!(b.items[0]["route"], "/page/wittyintegratedfilebrowser?name=%2Fhome%2Fme%2FMovies", "a place opens its folder's page");
    assert_ne!(a.items[0]["id"], b.items[0]["id"], "ids must be unique and short");
    assert!(b.items[0]["id"].as_str().unwrap().len() <= 200);
    let n = sources::answer(&fs, false, SOURCE_PLACES, &ask(None, Some(10), None)).await.unwrap();
    assert!(n.items.is_empty(), "someone who isn't an administrator sees folders: {n:?}");
    let e = sources::answer(&fs, true, "other", &ask(None, None, None)).await.unwrap_err();
    assert_eq!(e.status, 404, "an unknown source was answered");
}

/// Go `TestFolderItems`.
#[tokio::test]
async fn folder_items() {
    let t = tempfile::tempdir().unwrap();
    make(t.path(), "Albums", true);
    for f in ["song.flac", ".hidden"] {
        std::fs::write(t.path().join(f), "12345").unwrap();
    }
    let (fs, dir) = (Fs::default(), root(&t));
    let a = sources::answer(&fs, true, SOURCE_FOLDER, &ask(Some(&dir), None, None)).await.unwrap();
    let titles: Vec<_> = a.items.iter().map(|i| i["title"].as_str().unwrap().to_owned()).collect();
    assert_eq!(
        (a.items[0]["id"].as_str(), a.items[1]["title"].as_str(), a.items[2]["title"].as_str(), a.items[3]["title"].as_str()),
        (Some("here"), Some("Up"), Some("Albums"), Some("song.flac")),
        "where it is, up, folders, then files, nothing hidden: {titles:?}"
    );
    assert_eq!(a.items.len(), 4);
    assert_eq!(a.items[0]["subtitle"], "1 folders, 1 files");
    let albums = paths::join(&dir, "Albums");
    assert_eq!(a.items[2]["route"], sources::folder_route(&albums), "a folder opens its own page");
    assert_eq!(a.items[1]["route"], sources::folder_route(&paths::parent(&dir).unwrap()), "up opens the folder above");
    let f = &a.items[3];
    assert!(f.get("route").is_none() && f["trailing"] == "5 bytes" && f["icon"] == "music", "a file is only named: {f:?}");
    let n = sources::answer(&fs, false, SOURCE_FOLDER, &ask(Some(&dir), None, None)).await.unwrap();
    assert!(n.items.is_empty(), "someone who isn't an administrator sees a folder");
    for p in ["\\\\nas\\share", "//nas/share", "relative/path"] {
        let n = sources::answer(&fs, true, SOURCE_FOLDER, &ask(Some(p), None, None)).await.unwrap();
        assert!(n.items.len() == 1 && n.items[0]["id"] == "note" && !n.items[0].contains_key("route"), "{p} was opened: {n:?}");
    }
    let net = sources::answer(&fs, true, SOURCE_FOLDER, &ask(Some("//nas/share"), None, None)).await.unwrap();
    assert!(net.items[0]["title"].as_str().unwrap().contains("another machine"));
    let rel = sources::answer(&fs, true, SOURCE_FOLDER, &ask(Some("relative/path"), None, None)).await.unwrap();
    assert_eq!(rel.items[0]["title"], "That isn't a folder's full path.");
    let missing = sources::answer(&fs, true, SOURCE_FOLDER, &ask(Some(&format!("{dir}/missing")), None, None)).await.unwrap();
    assert!(
        missing.items.len() == 1 && missing.items[0]["title"].as_str().unwrap().contains("can't open"),
        "a missing folder: {missing:?}"
    );
    // With no path, the folder page shows where to start.
    let here = Fs {
        places: HostPlaces { drives: vec![], folders: vec![HostPlace { kind: "folder".into(), name: "Here".into(), path: dir.clone() }] },
        ..Default::default()
    };
    for p in [Some(""), None, Some("$name")] {
        let n = sources::answer(&here, true, SOURCE_FOLDER, &ask(p, None, None)).await.unwrap();
        assert!(n.items.len() == 1 && n.items[0]["title"] == "Here", "no path: {n:?}");
    }
}

/// New: a drive's root says "All drives and folders" for Up, a disc folder is subtitled, and a long folder
/// says how many are shown.
#[tokio::test]
async fn folder_rows_say_what_they_are() {
    let t = tempfile::tempdir().unwrap();
    make(t.path(), "Swamptale/VIDEO_TS", true);
    make(t.path(), "Treeline/BDMV", true);
    for i in 0..(sources::MAX_FOLDER_ITEMS + 5) {
        make(t.path(), &format!("f{i:04}.mkv"), false);
    }
    let fs = Fs::default();
    let a = sources::answer(&fs, true, SOURCE_FOLDER, &ask(Some(&root(&t)), Some(200), None)).await.unwrap();
    assert_eq!(a.items.len(), 200);
    assert_eq!(a.total, Some(2 + sources::MAX_FOLDER_ITEMS as i64), "here, up, and 500 rows");
    assert_eq!(a.items[0]["subtitle"], format!("2 folders, {} files, the first 500 shown", sources::MAX_FOLDER_ITEMS - 2));
    let sub: Vec<_> = a.items.iter().filter_map(|i| i.get("subtitle").and_then(Value::as_str)).collect();
    assert!(sub.contains(&"A DVD") && sub.contains(&"A Blu-ray"));
    // The way up from a root.
    let rows = sources::answer(&Rooted, true, SOURCE_FOLDER, &ask(Some("/"), None, None)).await.unwrap();
    assert_eq!(
        (rows.items[1]["title"].as_str(), rows.items[1]["route"].as_str()),
        (Some("All drives and folders"), Some("/page/wittyintegratedfilebrowser"))
    );
}

/// A host whose only folder is its root.
struct Rooted;

impl Browse for Rooted {
    async fn places(&self) -> Result<HostPlaces, Problem> {
        Ok(HostPlaces::default())
    }

    async fn folder(&self, q: ListFolderParams) -> Result<Folder, Problem> {
        Ok(Folder { path: q.path, ..Default::default() })
    }

    async fn exist(&self, p: Vec<String>) -> Vec<bool> {
        vec![false; p.len()]
    }
}

/// Go `TestItemsAreWhatEachSourceYields`: a server keeps only the items of the kinds a source's spec yields.
#[tokio::test]
async fn items_are_what_each_source_yields() {
    let t = tempfile::tempdir().unwrap();
    make(t.path(), "Albums", true);
    make(t.path(), "song.mp3", false);
    let dir = root(&t);
    let mut fs = three_places();
    fs.places.drives = vec![Drive { path: dir.clone(), label: "".into(), free: 0, total: 0 }];
    let screens: Value = serde_json::from_str(include_str!("../../../screens.json")).unwrap();
    let yields: BTreeMap<String, Vec<String>> = screens["sources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["type"].as_str().unwrap().to_owned(),
                s["yields"].as_array().unwrap().iter().map(|y| y.as_str().unwrap().to_owned()).collect(),
            )
        })
        .collect();
    for (source, path) in [(SOURCE_PLACES, None), (SOURCE_FOLDER, None), (SOURCE_FOLDER, Some(dir.as_str()))] {
        let a = sources::answer(&fs, true, source, &ask(path, Some(50), None)).await.unwrap();
        assert!(!a.items.is_empty(), "{source} {path:?}");
        for it in &a.items {
            let kind = it["kind"].as_str().unwrap().to_owned();
            assert!(
                yields[&named(source)].contains(&kind),
                "{source} {path:?}: {:?} is a {kind:?}, and the source yields {:?}",
                it["title"],
                yields[&named(source)]
            );
        }
    }
}

/// Go `TestSizeCountsLikeTheServer`.
#[test]
fn size_counts_like_the_server() {
    for (b, want) in [(512, "512 bytes"), (2048, "2 KB"), (5 << 20, "5 MB"), (548_682_072_064, "511 GB"), (2_000_398_934_016, "1.8 TB")] {
        assert_eq!(size(b), want, "size({b})");
    }
    for (b, want) in
        [(0, "0 bytes"), (1023, "1023 bytes"), (1024, "1 KB"), (1 << 30, "1 GB"), (1 << 40, "1.0 TB"), (u64::MAX, "16777216.0 TB")]
    {
        assert_eq!(size(b), want, "size({b})");
    }
}

// ---- fuzz_test.go

/// Go `FuzzItemsPaging`: a page is asked for with any cursor and limit a caller sends; none may crash the
/// module, and a page never holds more than was asked for or than there is. The Go corpus, and what a
/// fuzzer would find nearby: every limit and cursor of a list of the awkward ones, against places of every size.
#[tokio::test]
async fn paging_survives_any_limit_and_cursor() {
    let fs = three_places();
    let limits = [
        None,
        Some(i64::MAX),
        Some(i64::MAX - 1),
        Some(i64::MIN),
        Some(-5),
        Some(-1),
        Some(0),
        Some(1),
        Some(2),
        Some(3),
        Some(4),
        Some(200),
        Some(i64::from(i32::MAX)),
        Some(1 << 40),
    ];
    let cursors = [
        None,
        Some("0"),
        Some("1"),
        Some("2"),
        Some("3"),
        Some("4"),
        Some("-5"),
        Some("-1"),
        Some("abc"),
        Some(""),
        Some("9223372036854775807"),
        Some("18446744073709551615"),
        Some("18446744073709551616"),
        Some("1e3"),
        Some(" 1"),
        Some("+1"),
    ];
    for source in [SOURCE_PLACES, SOURCE_FOLDER] {
        for limit in limits {
            for cursor in cursors {
                let a = sources::answer(&fs, true, source, &ask(Some("../.."), limit, cursor)).await;
                let Ok(a) = a else { continue };
                let total = a.total.unwrap_or(0) as usize;
                assert!(a.items.len() <= total, "{limit:?} {cursor:?}: {} of {total}", a.items.len());
                if let Some(l) = limit.filter(|l| *l > 0) {
                    assert!(a.items.len() as i64 <= l, "{limit:?} {cursor:?}: {} items", a.items.len());
                }
            }
        }
    }
    // The pages follow each other with nothing lost or repeated.
    let mut seen = vec![];
    let mut cursor: Option<String> = None;
    loop {
        let a = sources::answer(&fs, true, SOURCE_PLACES, &ask(None, Some(1), cursor.as_deref())).await.unwrap();
        seen.extend(a.items.iter().map(|i| i["title"].as_str().unwrap().to_owned()));
        match a.next {
            Some(n) => cursor = Some(n),
            None => break,
        }
    }
    assert_eq!(seen, ["media", "nas", "Movies"]);
}

// ---- note_unix_test.go and the help texts (IFB-016, 030, 031)

fn access(uid: i64, gid: i64, groups: &[i64], owner: (i64, i64), folder: &str) -> FolderAccess {
    FolderAccess { folder: folder.into(), uid, gid, groups: groups.to_vec(), owner_uid: owner.0, owner_gid: owner.1 }
}

/// The four explanations of a folder the container can't open, and the one of an empty mount.
#[test]
fn help_says_which_of_five_things_is_wrong() {
    let g = help::FIX_GUIDE;
    let h = |why: &str, a: &FolderAccess, current: &str| help::explain(why, a, current, g);
    // Another owner.
    let other = h("denied", &access(999, 10, &[], (1000, 100), "/media/foreign"), "/media/foreign");
    assert_eq!(other.title, "The container's user and group may be wrong");
    assert_eq!(
        other.text,
        "The server runs in a container as user and group `999:10`, but this folder belongs to `1000:100`, so it isn't allowed in."
    );
    // The same user: the folder's permissions are what's wrong.
    let same_user = h("denied", &access(1000, 10, &[], (1000, 100), "/media/foreign"), "/media/foreign");
    assert_eq!(
        same_user.text,
        "The server runs in a container as user and group `1000:10`, and owns this folder, but the folder's permissions don't let it in."
    );
    // In the folder's group already, by its own group or by another.
    let own_group = h("denied", &access(999, 100, &[], (1000, 100), "/media/foreign"), "/media/foreign");
    assert!(own_group.text.contains("and is in the group of this folder, which belongs to `1000:100`, but the folder doesn't let its group in. Let the group read it on the NAS, or run the container as its owner."), "{}", own_group.text);
    let other_group = h("denied", &access(999, 10, &[7, 100], (1000, 100), "/media/foreign"), "/media/foreign");
    assert_eq!(other_group.text, own_group.text.replace("`999:100`", "`999:10`"));
    // A folder above the one asked for.
    let above = h("denied", &access(999, 10, &[], (1000, 100), "/media/foreign"), "/media/foreign/inner");
    assert_eq!(
        above.text,
        "The server runs in a container as user and group `999:10`, but **foreign**, a folder above this one, belongs to `1000:100`, so it isn't allowed in."
    );
    let above_user = h("denied", &access(1000, 10, &[], (1000, 100), "/media/foreign/"), "/media/foreign/inner");
    assert!(above_user.text.contains("and owns **foreign**, a folder above this one, but"), "{}", above_user.text);
    let above_group = h("denied", &access(999, 100, &[], (1000, 100), "/media/foreign"), "/media/foreign/inner");
    assert!(above_group.text.contains("is in the group of **foreign**, a folder above this one, which belongs to"), "{}", above_group.text);
    // An empty mount point.
    let empty = h("empty-mount", &access(999, 10, &[], (1000, 100), "/media/empty"), "/media/empty");
    assert_eq!(empty.title, "This folder may only look empty");
    assert!(empty.text.starts_with(
        "The server runs in a container as user and group `999:10`, and sees nothing in this folder, which belongs to `1000:100`."
    ));
    assert!(empty.text.contains("restarting the container picks it up"));
    // The same folder however it's spelled at the end.
    assert!(help::same_path("/media/nas/", "/media/nas") && help::same_path("C:\\Media\\", "C:\\Media") && help::same_path("/", "/"));
    assert!(!help::same_path("/media", "/media/nas"));
    assert_eq!(help::plain(&above.text), above.text.replace("**", "").replace('`', ""));
}

/// IFB-031: a link to the guide, and one for each system it explains, with nothing about the folder in them.
#[test]
fn help_links_go_to_the_guide_and_name_no_folder() {
    let a = access(999, 10, &[], (1000, 100), "/media/secret films");
    let guide = "https://example.org/docker.md";
    let h = help::explain("denied", &a, "/media/secret films", guide);
    let hrefs: Vec<_> = h.links.iter().map(|l| (l.label.as_str(), l.href.as_str())).collect();
    assert_eq!(hrefs[0], ("How to fix it", "https://example.org/docker.md#user-and-group-ids"));
    assert_eq!(
        h.links[1..].iter().map(|l| l.label.as_str()).collect::<Vec<_>>(),
        ["UGREEN", "Synology", "QNAP", "Unraid", "TrueNAS SCALE", "Asustor", "Linux"]
    );
    assert_eq!(hrefs[5], ("TrueNAS SCALE", "https://example.org/docker.md#truenas-scale-user-and-group-ids"));
    assert_eq!(h.links[2].aria, "How to fix it on Synology");
    assert!(h.links.iter().all(|l| !l.href.contains("secret") && !l.href.contains("999") && !l.href.contains("1000")));
    // A page may name another guide, only a web address.
    assert_eq!(help::guide(None), help::FIX_GUIDE);
    assert_eq!(help::guide(Some("https://example.org/d.md#")), "https://example.org/d.md");
    for bad in ["javascript:alert(1)", "//example.org", "https://a b", "https://x\"onclick=", "ftp://example.org", ""] {
        assert_eq!(help::guide(Some(bad)), help::FIX_GUIDE, "{bad:?}");
    }
}

/// Go `TestExplainDenied` and `TestExplainEmptyMount`, as far as the module goes: what the host says about a
/// folder it can't read becomes a note with the numbers and the words; outside a container there are no
/// numbers and so no note. (What decides it is the host's: `witty-host`'s `browse` tests have the folders.)
#[tokio::test]
async fn a_folder_the_host_cannot_read_gets_a_note_in_a_container() {
    let mut fs = Fs::default();
    fs.unreadable.insert("/media/foreign".into(), ("denied".into(), Some(access(999, 10, &[], (1000, 100), "/media/foreign"))));
    fs.unreadable.insert("/media/foreign/inner".into(), ("denied".into(), Some(access(999, 10, &[], (1000, 100), "/media/foreign"))));
    fs.unreadable.insert("/media/empty".into(), ("empty-mount".into(), Some(access(999, 10, &[], (1000, 100), "/media/empty"))));
    fs.unreadable.insert("/media/outside".into(), ("denied".into(), None));
    let l = list(&fs, "/media/foreign", false, 0).await;
    if !cfg!(unix) {
        return; // the paths of the stand-in are Unix's
    }
    let l = l.unwrap();
    let n = l.access.as_ref().unwrap();
    assert_eq!(
        (l.note.as_deref(), n.why.as_str(), n.folder.as_str(), n.uid, n.gid, n.owner_uid, n.owner_gid),
        (Some("denied"), "denied", "/media/foreign", 999, 10, 1000, 100)
    );
    assert!(l.entries.is_empty() && !l.truncated);
    let under = list(&fs, "/media/foreign/inner", false, 0).await.unwrap();
    assert_eq!(under.access.as_ref().unwrap().folder, "/media/foreign", "the folder in the way is the one above");
    assert!(under.access.unwrap().help.text.contains("**foreign**, a folder above this one"));
    let e = list(&fs, "/media/empty", false, 0).await.unwrap();
    assert_eq!((e.note.as_deref(), e.access.unwrap().why.as_str()), (Some("empty-mount"), "empty-mount"));
    let o = list(&fs, "/media/outside", false, 0).await.unwrap();
    assert_eq!((o.note.as_deref(), o.access), (Some("denied"), None), "outside a container: it can't be opened, and nothing more");
    // The screens say it in words, on a TV too.
    let rows = sources::answer(&fs, true, SOURCE_FOLDER, &ask(Some("/media/foreign"), None, None)).await.unwrap();
    assert_eq!(rows.items[0]["title"], "The server can't open this folder: not allowed to open this folder.");
    assert_eq!(rows.items[1]["title"], "The container's user and group may be wrong");
    assert!(rows.items[1]["subtitle"].as_str().unwrap().starts_with("The server runs in a container as user and group 999:10"));
    let rows = sources::answer(&fs, true, SOURCE_FOLDER, &ask(Some("/media/empty"), None, None)).await.unwrap();
    assert_eq!(rows.items[2]["title"], "This folder may only look empty", "here, up, and what to do");
}

/// Go `TestExplainInDocker`, which needs a container: its check, run by hand in a container, runs `witty-host`'s tests
/// and then the module as `witty dev` serves it; here the wire shape the window reads is checked.
#[test]
fn the_note_has_the_shape_the_window_reads() {
    let a = access(999, 10, &[4, 5], (1000, 100), "/media/foreign");
    let l = Listing {
        path: "/media/foreign".into(),
        note: Some("denied".into()),
        access: Some(help::note("denied", &a, "/media/foreign", help::FIX_GUIDE)),
        ..Default::default()
    };
    let v = serde_json::to_value(&l).unwrap();
    let n = &v["access"];
    assert_eq!(
        (n["why"].as_str(), n["folder"].as_str(), n["uid"].as_i64(), n["gid"].as_i64(), n["ownerUid"].as_i64(), n["ownerGid"].as_i64()),
        (Some("denied"), Some("/media/foreign"), Some(999), Some(10), Some(1000), Some(100))
    );
    assert_eq!(n["groups"], json!([4, 5]));
    assert!(n["help"]["title"].is_string() && n["help"]["text"].is_string() && n["help"]["links"].as_array().unwrap().len() == 8);
    // Nothing optional is written when it isn't there.
    let plain = serde_json::to_value(Listing::default()).unwrap();
    assert!(plain.get("note").is_none() && plain.get("access").is_none());
}

// ---- paths

#[test]
fn paths_are_tidied_and_parted() {
    if cfg!(unix) {
        for (from, want) in [
            ("/a/b/", "/a/b"),
            ("/a/./b", "/a/b"),
            ("/a/b/..", "/a"),
            ("/..", "/"),
            ("/a//b", "/a/b"),
            ("  /a  ", "/a"),
            ("/", "/"),
            ("", "."),
            ("a/../..", ".."),
        ] {
            assert_eq!(paths::clean(from), want, "{from:?}");
        }
        assert_eq!((paths::parent("/a/b").as_deref(), paths::parent("/a").as_deref(), paths::parent("/")), (Some("/a"), Some("/"), None));
        assert_eq!(
            (paths::drive_name("/"), paths::drive_name("/Volumes/Media"), paths::drive_name("/mnt/nas/")),
            ("/".to_owned(), "Media".to_owned(), "nas".to_owned())
        );
    }
    assert_eq!(paths::drive_name("C:\\"), "C:");
    assert_eq!(paths::drive_name("D:"), "D:");
    assert_eq!(paths::query_escape("/a b/ü"), "%2Fa+b%2F%C3%BC");
}

// ---- sdui_test.go and ui_test.go: screens.json

/// A source as the pages name it: the module's name, then the short name it answers to.
fn named(source: &str) -> String {
    format!("wittyintegratedfilebrowser.{source}")
}

fn screens() -> Value {
    serde_json::from_str(include_str!("../../../screens.json")).unwrap()
}

/// Go `TestSDUIFile` and `TestServerReadsIt`, as far as there is a validator here: the file says the page, the
/// menu entry, the preset and the two sources, and what it names is what the module answers. (That the file
/// matches the screens schema is `witty screens check`'s.)
#[test]
fn screens_file_names_what_the_module_answers() {
    let s = screens();
    assert_eq!((s["sdui"].as_i64(), s["module"].as_str()), (Some(9), Some("wittyintegratedfilebrowser")));
    let pages = s["pages"].as_array().unwrap();
    assert_eq!((pages.len(), pages[0]["id"].as_str(), pages[0]["title"].as_str()), (1, Some(sources::PAGE), Some("Server folders")));
    assert_eq!(pages[0]["kind"], "custom");
    assert!(s.get("navigation").is_none(), "the page is in Settings, not in the main menu");
    let manifest: Value = serde_json::from_str(include_str!("../../../witty.json")).unwrap();
    let entry = &manifest["extends"]["menus"][0];
    assert_eq!(
        (entry["menu"].as_str(), entry["admin"].as_bool(), entry["run"]["page"].as_str()),
        (Some("admin"), Some(true), Some(sources::PAGE)),
        "an entry of Settings for administrators"
    );
    let types: Vec<_> = s["sources"].as_array().unwrap().iter().map(|x| x["type"].as_str().unwrap()).collect();
    assert_eq!(types, [named(SOURCE_PLACES), named(SOURCE_FOLDER)]);
    let sections = pages[0]["sections"].as_array().unwrap();
    let ids: Vec<_> = sections.iter().map(|x| x["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["folder", "admins", "readonly"]);
    assert_eq!(sections[0]["source"], json!({"type": named(SOURCE_FOLDER), "path": "$name"}));
    assert_eq!((sections[0]["when"]["admin"].as_bool(), sections[1]["when"]["admin"].as_bool()), (Some(true), Some(false)));
    let preset = &s["presets"][0];
    assert_eq!(
        (preset["id"].as_str(), preset["label"].as_str(), preset["section"]["source"]["type"].as_str()),
        (Some("wittyintegratedfilebrowser-places"), Some("Server drives and space"), Some(named(SOURCE_PLACES).as_str()))
    );
    assert_eq!(
        (preset["section"]["props"]["cardStyle"].as_str(), preset["section"]["props"]["seeAll"].as_str()),
        (Some("tile"), Some("never"))
    );
    // Every source a section or preset uses is declared.
    let mut used = vec![];
    fn walk(v: &Value, used: &mut Vec<String>) {
        match v {
            Value::Object(o) => {
                if let Some(t) = o.get("source").and_then(|s| s["type"].as_str()) {
                    used.push(t.to_owned());
                }
                o.values().for_each(|x| walk(x, used));
            }
            Value::Array(a) => a.iter().for_each(|x| walk(x, used)),
            _ => {}
        }
    }
    walk(&s["pages"], &mut used);
    walk(&s["presets"], &mut used);
    assert!(used.iter().all(|u| types.contains(&u.as_str())), "{used:?}");
    assert_eq!(s["sources"][0]["paged"], true);
    assert_eq!(s["sources"][1]["params"][0]["name"], "path");
}

// ---- the manifest (Go `TestIntegrationFile`)

fn manifest() -> Value {
    serde_json::from_str(include_str!("../../../witty.json")).unwrap()
}

/// Go `TestIntegrationFile`: what the manifest says about the module's parts is true of the files beside it.
#[test]
fn manifest_matches_the_program() {
    let m = manifest();
    assert_eq!(
        (m["id"].as_str(), m["api"].as_str(), m["server"].as_str(), m["status"].as_str()),
        (Some("wittyintegratedfilebrowser"), Some("7"), Some(">=0.10.0-alpha"), Some("stable"))
    );
    assert_eq!(m["categories"], json!(["system"]));
    // Read-only: the one capability it asks for lists the server's folders and never opens a file.
    let caps: Vec<_> = m["permissions"].as_array().unwrap().iter().map(|p| p["capability"].as_str().unwrap()).collect();
    assert_eq!(caps, ["files.browse"]);
    assert_eq!(
        m["permissions"][0]["why"],
        "Lists the server's folders so an administrator can pick library folders. It never opens files."
    );
    assert_eq!(m["ui"]["documents"], json!(["screens.json"]));
    let v = &m["views"]["pick"];
    assert_eq!(
        (v["display"].as_str(), v["gives"].as_str(), v["title"].as_str(), v["fallback"].as_bool()),
        (Some("dialog"), Some("folders"), Some("Browse folders"), Some(false))
    );
    // It claims no data, no jobs and no events of its own; its one setting is each person's recent folders.
    for k in ["data", "events", "provides", "uses"] {
        assert!(m.get(k).is_none(), "{k}");
    }
    assert_eq!(m["settings"], "settings.json");
    let settings: Value = serde_json::from_str(include_str!("../../../settings.json")).unwrap();
    let props = settings["properties"].as_object().unwrap();
    assert_eq!(props.keys().collect::<Vec<_>>(), ["recent"]);
    assert_eq!((props["recent"]["x-witty-scope"].as_str(), props["recent"]["maxItems"].as_i64()), (Some("person"), Some(8)));
    assert_eq!(m["extends"].as_object().map(|e| e.keys().collect::<Vec<_>>()), Some(vec!["menus"]));
    // Its routes document names the routes the window calls, for administrators.
    let api: Value = serde_json::from_str(include_str!("../../../api.json")).unwrap();
    let ops: Vec<(String, String)> = api["paths"]
        .as_object()
        .unwrap()
        .iter()
        .flat_map(|(path, item)| {
            item.as_object()
                .unwrap()
                .values()
                .map(move |op| (path.clone(), format!("{} {}", op["operationId"].as_str().unwrap(), op["x-witty-auth"].as_str().unwrap())))
        })
        .collect();
    assert_eq!(
        ops,
        [
            ("/discs".into(), "browseDiscs admin".into()),
            ("/folder".into(), "browseFolder admin".into()),
            ("/places".into(), "browsePlaces admin".into())
        ]
    );
    // The package's version is the one every file says.
    let cargo = include_str!("../../../Cargo.toml");
    assert!(cargo.contains(&format!("version = \"{}\"", m["version"].as_str().unwrap())));
    let package: Value = serde_json::from_str(include_str!("../../../package.json")).unwrap();
    assert_eq!(package["version"], m["version"]);
}
