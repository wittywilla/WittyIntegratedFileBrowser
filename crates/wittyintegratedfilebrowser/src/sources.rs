// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! The data sources of the Server folders page, which every app draws, a TV's included (a TV has no web
//! view, so the folder window never reaches one): the server's drives and usual folders, and one folder.
//! Where the folders are on the server is for its administrators only, so anyone else is answered with nothing.

use crate::{
    discs::{self, Cache},
    help,
    host::Browse,
    kinds::file_icon,
    listing::{self, NETWORK, NOT_THERE},
    model::{Listing, Place},
    paths::query_escape,
    size::size,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use witty::{
    Problem,
    module::{SourceAnswer, SourceRequest},
};

/// The server's drives and usual folders, each opening its folder.
pub const SOURCE_PLACES: &str = "wittyintegratedfilebrowser.places";

/// One folder's folders and files (`path`: the folder; empty: the places).
pub const SOURCE_FOLDER: &str = "wittyintegratedfilebrowser.folder";

/// The page of the server's folders: its drives and usual folders, and, opened with `?name=<a folder's
/// path>`, what that folder holds.
pub const PAGE: &str = "wittyintegratedfilebrowser";

/// As many rows as a folder's page shows: enough to choose by, never a page a TV can't scroll.
pub const MAX_FOLDER_ITEMS: usize = 500;

type Row = BTreeMap<String, Value>;

fn row(pairs: Vec<(&str, Value)>) -> Row {
    pairs.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()
}

/// A short stable name for a row, made from a path.
fn id(prefix: &str, path: &str) -> String {
    // FNV-1a: the same for the same path, on every system and in every version.
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in path.bytes() {
        h = (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
    }
    format!("{prefix}{h:016x}")
}

/// The route that opens a folder's page.
pub fn folder_route(path: &str) -> String {
    format!("/page/{PAGE}?name={}", query_escape(path))
}

/// A page of rows, from where the request's cursor says. A limit near the largest number is safe: it is
/// compared with what's left, never added to where the page starts.
pub fn page(req: &SourceRequest, all: Vec<Row>) -> SourceAnswer {
    let total = all.len();
    let (start, end) = window(req, total);
    let items: Vec<Row> = all.into_iter().skip(start).take(end - start).collect();
    SourceAnswer { next: (end < total).then(|| end.to_string()), items, total: Some(total as i64), ..SourceAnswer::default() }
}

/// Where a page of `total` rows starts and ends.
fn window(req: &SourceRequest, total: usize) -> (usize, usize) {
    let start = req.cursor.as_deref().and_then(|c| c.parse::<usize>().ok()).unwrap_or(0).min(total);
    let left = total - start;
    let take = match req.limit {
        Some(l) if l > 0 => usize::try_from(l).map_or(left, |l| l.min(left)),
        _ => left,
    };
    (start, start + take)
}

/// Looks inside the folders of the rows this page shows for a disc, and only those: a page is a screenful,
/// the folder may hold hundreds.
async fn mark_shown<B: Browse>(b: &B, req: &SourceRequest, l: &mut Listing) {
    let before = 2 + usize::from(l.access.is_some());
    let (start, end) = window(req, before + l.entries.len());
    let (from, to) = (start.saturating_sub(before), end.saturating_sub(before));
    discs::mark(b, Cache::shared(), &mut l.entries[from..to]).await;
}

fn note(text: &str) -> Row {
    row(vec![("id", json!("note")), ("kind", json!("view")), ("title", json!(text)), ("icon", json!("info"))])
}

/// The row that says what to do about a folder a container can't read, in plain words.
fn help_row(l: &Listing) -> Option<Row> {
    let a = l.access.as_ref()?;
    Some(row(vec![
        ("id", json!("help")),
        ("kind", json!("view")),
        ("title", json!(a.help.title)),
        ("subtitle", json!(help::plain(&a.help.text))),
        ("icon", json!("info")),
    ]))
}

/// The drives and usual folders as rows.
pub fn place_rows(places: &[Place]) -> Vec<Row> {
    places
        .iter()
        .map(|p| {
            let subtitle = match (p.total, &p.label) {
                (Some(total), _) if total > 0 => format!("{} free of {}", size(p.free.unwrap_or(0)), size(total)),
                (_, Some(label)) if !label.is_empty() => label.clone(),
                _ => p.path.clone(),
            };
            row(vec![
                ("id", json!(id("place-", &p.path))),
                ("kind", json!("library")),
                ("title", json!(p.name)),
                ("subtitle", json!(subtitle)),
                ("icon", json!(if p.group == "drives" { "devices" } else { "folder" })),
                ("route", json!(folder_route(&p.path))),
            ])
        })
        .collect()
}

/// One folder as rows: where it is, the way up, its folders, then its files.
fn folder_rows(l: &Listing) -> Vec<Row> {
    let folders = l.counts.get("folder").copied().unwrap_or(0) as usize;
    let mut subtitle = format!("{folders} folders, {} files", l.entries.len() - folders);
    if l.truncated {
        subtitle += &format!(", the first {MAX_FOLDER_ITEMS} shown");
    }
    let mut out = vec![row(vec![
        ("id", json!("here")),
        ("kind", json!("view")),
        ("title", json!(l.path)),
        ("subtitle", json!(subtitle)),
        ("icon", json!("folder")),
    ])];
    out.push(match &l.parent {
        Some(up) => row(vec![
            ("id", json!("up")),
            ("kind", json!("view")),
            ("title", json!("Up")),
            ("subtitle", json!(up)),
            ("icon", json!("folder")),
            ("route", json!(folder_route(up))),
        ]),
        None => row(vec![
            ("id", json!("up")),
            ("kind", json!("view")),
            ("title", json!("All drives and folders")),
            ("icon", json!("home")),
            ("route", json!(format!("/page/{PAGE}"))),
        ]),
    });
    out.extend(help_row(l));
    for e in &l.entries {
        let mut r = row(vec![("id", json!(id("entry-", &e.path))), ("kind", json!("view")), ("title", json!(e.name))]);
        if e.dir {
            r.insert("icon".into(), json!("folder"));
            r.insert("route".into(), json!(folder_route(&e.path)));
            match e.disc.as_deref() {
                Some("dvd") => r.insert("subtitle".into(), json!("A DVD")),
                Some("bluray") => r.insert("subtitle".into(), json!("A Blu-ray")),
                _ => None,
            };
        } else {
            r.insert("icon".into(), json!(file_icon(e.kind.as_deref().unwrap_or("other"))));
            r.insert("trailing".into(), json!(size(u64::try_from(e.size.unwrap_or(0)).unwrap_or(0))));
        }
        out.push(r);
    }
    out
}

/// What a folder that can't be listed says, from what the host said. A page that is only a message is
/// better than one that fails.
fn why_not(p: &Problem) -> String {
    if p.code == NETWORK {
        "A folder on another machine can't be opened here. Use a drive or a folder mounted on the server.".into()
    } else if p.code == NOT_THERE {
        "The server can't open this folder: folder not found.".into()
    } else if p.status == 403 {
        "Only an administrator can look through the server's folders.".into()
    } else if p.status == 400 {
        "That isn't a folder's full path.".into()
    } else {
        format!("The server can't open this folder: {}.", if p.detail.is_empty() { &p.title } else { &p.detail })
    }
}

/// Answers one of the module's sources for the person who asked.
pub async fn answer<B: Browse>(b: &B, admin: bool, source: &str, req: &SourceRequest) -> Result<SourceAnswer, Problem> {
    if source != SOURCE_PLACES && source != SOURCE_FOLDER {
        return Err(Problem::new(404, "IFB404", "No such source", format!("this module has no source {source:?}")));
    }
    if !admin {
        return Ok(SourceAnswer { items: vec![], next: None, total: Some(0), ..SourceAnswer::default() });
    }
    let path = req.params.get("path").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
    if source == SOURCE_PLACES || path.is_empty() || path.starts_with('$') {
        let mut rows = place_rows(&listing::all_places(b, &listing::MOUNTS).await?.places);
        // The folder source yields views: a server keeps only items of the kinds a source says it yields,
        // so its places are views too.
        if source == SOURCE_FOLDER {
            rows.iter_mut().for_each(|r| {
                r.insert("kind".into(), json!("view"));
            });
        }
        return Ok(page(req, rows));
    }
    let rows = match listing::list(b, &path, false, MAX_FOLDER_ITEMS, help::FIX_GUIDE).await {
        Ok(l) if l.note.as_deref() == Some("denied") => {
            let mut rows = vec![note("The server can't open this folder: not allowed to open this folder.")];
            rows.extend(help_row(&l));
            rows
        }
        Ok(mut l) => {
            mark_shown(b, req, &mut l).await;
            folder_rows(&l)
        }
        Err(p) => vec![note(&why_not(&p))],
    };
    Ok(page(req, rows))
}
