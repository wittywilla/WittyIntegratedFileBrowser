// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! A folder's contents as the folder window and the Server folders page read them: what the server's host
//! lists, with each file's kind, the folders named for a disc marked, the folders and files counted, and a note
//! when the folder couldn't be read. Folders that hold a disc are marked by `discs`, for the rows in view.
//! It only reads: nothing is created, renamed or deleted.

use crate::{
    help,
    host::Browse,
    kinds::{disc_by_name, file_kind},
    model::{Entry, Listing, Place, Places},
    paths,
};
use std::collections::BTreeMap;
use witty::{
    Problem,
    host::{Folder, ListFolderParams},
};

/// As many entries as a listing holds unless it asks for another number: a very large folder stops here.
pub const DEFAULT_MAX: usize = 3000;

/// The most a listing may be asked to hold.
pub const MOST_MAX: usize = 20_000;

/// How many entries the host gives in one page.
const PAGE: i64 = 500;

/// The host's code for "that isn't a folder".
const NOT_A_FOLDER: &str = "WM4006";

/// The host's code for a network path.
pub const NETWORK: &str = "WM4005";

/// The host's code for a folder that isn't there.
pub const NOT_THERE: &str = "WM4001";

fn page(path: &str, hidden: bool, offset: usize, limit: usize) -> ListFolderParams {
    ListFolderParams {
        path: path.into(),
        show_hidden: Some(hidden),
        limit: Some(limit.min(PAGE as usize) as i64),
        offset: Some(offset as i64),
    }
}

/// Lists a folder: its folders first, then its files, each by name, up to `max` entries (0 is
/// [`DEFAULT_MAX`]). A path to a file lists the folder holding it. Where the host says the folder can't be
/// read, there are no entries and a note says why. `guide` is where the fix for a container is explained.
pub async fn list<B: Browse>(b: &B, path: &str, hidden: bool, max: usize, guide: &str) -> Result<Listing, Problem> {
    let max = if max == 0 { DEFAULT_MAX } else { max.min(MOST_MAX) };
    // A path of another machine goes to the host as it was written: tidying it first could make it look like
    // one of this machine's, and the host is the one that refuses it.
    let raw = path.trim();
    let mut at = if raw.starts_with(['/', '\\']) && raw[1..].starts_with(['/', '\\']) { raw.to_owned() } else { paths::clean(raw) };
    let mut first = match b.folder(page(&at, hidden, 0, max)).await {
        Err(p) if p.code == NOT_A_FOLDER => {
            at = paths::parent(&at).ok_or(p)?;
            b.folder(page(&at, hidden, 0, max)).await?
        }
        got => got?,
    };
    let sep = std::path::MAIN_SEPARATOR.to_string();
    let parent = paths::parent(&at);
    if let Some(why) = first.note.take() {
        let access = first.access.as_ref().map(|a| help::note(&why, a, &at, guide));
        return Ok(Listing { path: at, parent, sep, entries: vec![], counts: BTreeMap::new(), truncated: false, note: Some(why), access });
    }
    let total = usize::try_from(first.total).unwrap_or(0);
    let mut all: Vec<witty::host::FolderEntry> = std::mem::take(&mut first.entries);
    let mut more = first.more;
    while more && all.len() < max {
        let Folder { entries, more: again, .. } = b.folder(page(&at, hidden, all.len(), max - all.len())).await?;
        more = again && !entries.is_empty();
        all.extend(entries);
    }
    all.truncate(max);
    let truncated = total > all.len();
    let mut counts = BTreeMap::new();
    let entries: Vec<Entry> = all
        .into_iter()
        .map(|e| {
            let mut out = Entry { modified: e.modified.map(|t| t.as_second()), hidden: e.hidden, dir: e.dir, ..Entry::default() };
            if e.dir {
                *counts.entry("folder".to_owned()).or_insert(0) += 1;
                out.disc = disc_by_name(&e.name).map(Into::into);
            } else {
                let kind = file_kind(&e.name);
                *counts.entry(kind.to_owned()).or_insert(0) += 1;
                out.kind = Some(kind.into());
                out.size = Some(e.size.unwrap_or(0));
            }
            out.name = e.name;
            out.path = e.path;
            out
        })
        .collect();
    Ok(Listing { path: at, parent, sep, entries, counts, truncated, note: None, access: None })
}

/// Where other volumes are mounted on Linux and macOS, and how many folders down they are: under
/// `/run/media` there is a folder for each user first.
pub const MOUNTS: [(&str, usize); 4] = [("/media", 1), ("/mnt", 1), ("/Volumes", 1), ("/run/media", 2)];

/// The folders `deep` levels under `base`; one that isn't there or can't be read holds none.
async fn folders_under<B: Browse>(b: &B, base: &str, deep: usize) -> Vec<String> {
    let mut at = vec![base.to_owned()];
    for _ in 0..deep {
        let mut below = Vec::new();
        for path in at {
            let q = ListFolderParams { path, limit: Some(i64::from(PAGE)), ..Default::default() };
            if let Ok(f) = b.folder(q).await {
                below.extend(f.entries.into_iter().filter(|e| e.dir).map(|e| e.path));
            }
        }
        at = below;
    }
    at
}

/// The places of the window: what the host says, and, on a computer with a `/` (Linux and macOS), the
/// folders under `mounts` it doesn't count as drives, as a folder mounted into a container often is.
pub async fn all_places<B: Browse>(b: &B, mounts: &[(&str, usize)]) -> Result<Places, Problem> {
    let mut all = places(&b.places().await?);
    if !all.places.iter().any(|p| p.path == "/") {
        return Ok(all);
    }
    let mut at = all.places.iter().take_while(|p| p.group == "drives").count();
    for &(base, deep) in mounts {
        for path in folders_under(b, base, deep).await {
            if !all.places.iter().any(|p| p.path == path) {
                let place = Place { name: paths::drive_name(&path), path, group: "drives".into(), ..Place::default() };
                all.places.insert(at, place);
                at += 1;
            }
        }
    }
    Ok(all)
}

/// The drives and the usual folders, in the shape of the window's places: the drives first, then the
/// folders, each with a name. A drive's label is kept when it says more than the name.
pub fn places(from: &witty::host::Places) -> Places {
    let drives = from.drives.iter().map(|d| {
        let name = paths::drive_name(&d.path);
        let label = Some(d.label.trim().to_owned()).filter(|l| !l.is_empty() && *l != name);
        Place {
            name,
            path: d.path.clone(),
            group: "drives".into(),
            label,
            free: (d.total > 0).then(|| u64::try_from(d.free).unwrap_or(0)),
            total: Some(u64::try_from(d.total).unwrap_or(0)).filter(|t| *t > 0),
        }
    });
    let folders =
        from.folders.iter().map(|f| Place { name: f.name.clone(), path: f.path.clone(), group: "folders".into(), ..Place::default() });
    Places { places: drives.chain(folders).collect() }
}
