// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! Which folders hold a disc's structure (`VIDEO_TS` or `BDMV` inside). Looking inside costs the server two
//! questions for each folder, so it is done only for the folders someone is looking at, and what was found is
//! kept by the folder's path and the time it changed: asked again, a folder that hasn't changed is answered
//! from memory, and one that has is looked at again.

use crate::{host::Browse, kinds::DISC_PARTS, model::Entry, paths};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
};

/// The most folders one question may be about: a window's worth and some to scroll into, not a whole listing.
pub const MOST_ASKED: usize = 200;

/// The most answers kept: past this the memory is emptied and fills again from what is looked at next.
const MOST_KEPT: usize = 50_000;

/// What was found, by folder and the time it changed.
#[derive(Default)]
pub struct Cache {
    kept: Mutex<HashMap<(String, i64), Option<&'static str>>>,
}

impl Cache {
    /// The module's own memory, which lasts as long as the module runs.
    pub fn shared() -> &'static Cache {
        static SHARED: LazyLock<Cache> = LazyLock::new(Cache::default);
        &SHARED
    }

    fn get(&self, path: &str, modified: i64) -> Option<Option<&'static str>> {
        self.kept.lock().unwrap_or_else(|e| e.into_inner()).get(&(path.to_owned(), modified)).copied()
    }

    fn put(&self, path: &str, modified: i64, disc: Option<&'static str>) {
        let mut kept = self.kept.lock().unwrap_or_else(|e| e.into_inner());
        if kept.len() >= MOST_KEPT {
            kept.clear();
        }
        kept.insert((path.to_owned(), modified), disc);
    }

    /// How many answers are kept.
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.kept.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// For each folder (its path and when it changed, in Unix seconds, if the host said), `dvd`, `bluray` or
/// nothing. A folder that is in the memory with the same time costs the host nothing; a folder with no time
/// is looked at every time, as nothing says whether it changed.
pub async fn find<B: Browse>(b: &B, cache: &Cache, folders: &[(String, Option<i64>)]) -> Vec<Option<&'static str>> {
    let mut found: Vec<Option<&'static str>> = vec![None; folders.len()];
    let mut unknown: Vec<usize> = vec![];
    for (i, (path, modified)) in folders.iter().enumerate() {
        match modified.and_then(|m| cache.get(path, m)) {
            Some(disc) => found[i] = disc,
            None => unknown.push(i),
        }
    }
    if unknown.is_empty() {
        return found;
    }
    let asked: Vec<String> = unknown.iter().flat_map(|&i| DISC_PARTS.map(|(part, _)| paths::join(&folders[i].0, part))).collect();
    let there = b.exist(asked).await;
    for (n, &i) in unknown.iter().enumerate() {
        let here = &there[n * DISC_PARTS.len()..(n + 1) * DISC_PARTS.len()];
        found[i] = DISC_PARTS.iter().zip(here).find(|(_, yes)| **yes).map(|((_, disc), _)| *disc);
        if let Some(m) = folders[i].1 {
            cache.put(&folders[i].0, m, found[i]);
        }
    }
    found
}

/// Marks the folders among `entries` that hold a disc's structure and aren't named for one.
pub async fn mark<B: Browse>(b: &B, cache: &Cache, entries: &mut [Entry]) {
    let todo: Vec<usize> = (0..entries.len()).filter(|&i| entries[i].dir && entries[i].disc.is_none()).collect();
    if todo.is_empty() {
        return;
    }
    let asked: Vec<(String, Option<i64>)> = todo.iter().map(|&i| (entries[i].path.clone(), entries[i].modified)).collect();
    for (&i, disc) in todo.iter().zip(find(b, cache, &asked).await) {
        entries[i].disc = disc.map(Into::into);
    }
}
