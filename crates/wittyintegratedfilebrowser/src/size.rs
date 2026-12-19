// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! A number of bytes as people read it.

/// Bytes as the server and the folder window write them: 1024 to a KB, as the operating systems show a
/// disk, so a drive reads the same everywhere.
pub fn size(b: u64) -> String {
    const K: f64 = 1024.0;
    let f = b as f64;
    match b {
        b if b >= 1 << 40 => format!("{:.1} TB", f / (K * K * K * K)),
        b if b >= 1 << 30 => format!("{:.0} GB", f / (K * K * K)),
        b if b >= 1 << 20 => format!("{:.0} MB", f / (K * K)),
        b if b >= 1 << 10 => format!("{:.0} KB", f / K),
        b => format!("{b} bytes"),
    }
}
