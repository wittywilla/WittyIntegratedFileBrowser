// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! A folder's contents as the folder window and the Server folders page read them: what the server's host
//! lists, with each file's kind, the disc folders marked, the folders and files counted, and a note when
//! the folder couldn't be read. It only reads: nothing is created, renamed or deleted.

use crate::{
    help,
    host::Browse,
    kinds::{DISC_PARTS, disc_by_name, file_kind},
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

/// Folders are looked inside for a disc's structure only while a listing has this many or fewer: more
/// would be that many questions about a folder nobody is choosing a disc from.
pub const MOST_PROBED: usize = 100;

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
    let mut entries: Vec<Entry> = all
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
    mark_discs(b, &mut entries).await;
    Ok(Listing { path: at, parent, sep, entries, counts, truncated, note: None, access: None })
}

/// Marks the folders that hold a disc's structure: a folder named for one, or holding one.
async fn mark_discs<B: Browse>(b: &B, entries: &mut [Entry]) {
    let unmarked: Vec<usize> = (0..entries.len()).filter(|&i| entries[i].dir && entries[i].disc.is_none()).collect();
    if unmarked.is_empty() || unmarked.len() > MOST_PROBED {
        return;
    }
    let asked: Vec<String> = unmarked.iter().flat_map(|&i| DISC_PARTS.map(|(part, _)| paths::join(&entries[i].path, part))).collect();
    let found = b.exist(asked).await;
    for (n, &i) in unmarked.iter().enumerate() {
        let here = &found[n * DISC_PARTS.len()..(n + 1) * DISC_PARTS.len()];
        entries[i].disc = DISC_PARTS.iter().zip(here).find(|(_, yes)| **yes).map(|((_, disc), _)| (*disc).into());
    }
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
            free: Some(u64::try_from(d.free).unwrap_or(0)).filter(|_| d.total > 0),
            total: Some(u64::try_from(d.total).unwrap_or(0)).filter(|t| *t > 0),
        }
    });
    let folders =
        from.folders.iter().map(|f| Place { name: f.name.clone(), path: f.path.clone(), group: "folders".into(), ..Place::default() });
    Places { places: drives.chain(folders).collect() }
}
