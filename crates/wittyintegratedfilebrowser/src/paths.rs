// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! Paths of the server's computer, read as that computer reads them.

use std::path::{Component, Path, PathBuf};

/// A path without its spaces at either end, `.` parts, `..` parts and repeated or trailing separators.
pub fn clean(path: &str) -> String {
    let mut out = PathBuf::new();
    for c in Path::new(path.trim()).components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                // Above the top there is nothing: `/..` is `/`.
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                } else if !matches!(out.components().next_back(), Some(Component::RootDir | Component::Prefix(_))) {
                    out.push("..");
                }
            }
            c => out.push(c.as_os_str()),
        }
    }
    if out.as_os_str().is_empty() { ".".into() } else { out.to_string_lossy().into_owned() }
}

/// The folder above one, or nothing at a drive's root.
pub fn parent(path: &str) -> Option<String> {
    Path::new(path).parent().filter(|p| !p.as_os_str().is_empty()).map(|p| p.to_string_lossy().into_owned())
}

/// A path with one more name on its end.
pub fn join(path: &str, name: &str) -> String {
    Path::new(path).join(name).to_string_lossy().into_owned()
}

/// The last name of a path, or the whole path of a root.
pub fn last_name(path: &str) -> String {
    Path::new(path).file_name().map_or_else(|| path.to_owned(), |n| n.to_string_lossy().into_owned())
}

/// The name of a drive as people write it: `C:` for `C:\`, `/` for the root, else the volume's folder.
pub fn drive_name(path: &str) -> String {
    let trimmed = path.trim_end_matches(['\\', '/']);
    if trimmed.is_empty() {
        return path.to_owned();
    }
    if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
        return trimmed.to_owned();
    }
    last_name(path)
}

/// Writes text for a query: spaces are pluses, and anything but letters, digits and `-_.~` is a percent
/// and its two digits.
pub fn query_escape(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}
