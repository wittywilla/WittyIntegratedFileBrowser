// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! What to say when the server, running in a container, can't read a folder: the user and group it runs
//! as, who owns the folder in the way, and where to read how to fix it. The numbers come from the host.
//! Nothing here names a person or reads a file.

use crate::model::{Help, Link, Note};
use witty::host::FolderAccess;

/// The guide to fixing a container's user and group. Plain links: nothing about the folder or the numbers
/// goes in them.
pub const FIX_GUIDE: &str = "https://github.com/wittywilla/WittyMediaServer/blob/master/docs/DOCKER.md";

/// Where the guide has a part of its own, by the system the server runs on: the name people see, and the
/// part of the guide.
pub const FIX_PLACES: [(&str, &str); 7] = [
    ("UGREEN", "ugreen"),
    ("Synology", "synology"),
    ("QNAP", "qnap"),
    ("Unraid", "unraid"),
    ("TrueNAS SCALE", "truenas-scale"),
    ("Asustor", "asustor"),
    ("Linux", "linux"),
];

/// The guide to use: the one a page asks for if it is a web address, else this module's own.
pub fn guide(asked: Option<&str>) -> String {
    asked
        .map(str::trim)
        .filter(|g| {
            (g.starts_with("https://") || g.starts_with("http://")) && !g.contains(['"', '\'', '<', '>', ' ', '\\']) && g.len() <= 400
        })
        .map_or_else(|| FIX_GUIDE.to_owned(), |g| g.trim_end_matches('#').to_owned())
}

/// The same folder however it's spelled at its end: `/media/nas/` is `/media/nas`.
pub fn same_path(a: &str, b: &str) -> bool {
    fn trimmed(s: &str) -> &str {
        let t = s.trim_end_matches(['/', '\\']);
        if t.is_empty() { &s[..s.len().min(1)] } else { t }
    }
    trimmed(a) == trimmed(b)
}

fn name_of(folder: &str) -> String {
    folder.split(['/', '\\']).rfind(|p| !p.is_empty()).unwrap_or(folder).to_owned()
}

/// What to say about a folder that couldn't be read. `current` is the folder asked for, to tell whether
/// the one in the way is above it.
pub fn explain(why: &str, a: &FolderAccess, current: &str, guide: &str) -> Help {
    let runs = format!("`{}:{}`", a.uid, a.gid);
    let owner = format!("`{}:{}`", a.owner_uid, a.owner_gid);
    let name = name_of(&a.folder);
    let above = !current.is_empty() && !same_path(&a.folder, current);
    let same_user = a.uid == a.owner_uid;
    // In the folder's group already: then the group's permissions are what's missing.
    let same_group = a.gid == a.owner_gid || a.groups.contains(&a.owner_gid);
    let what = if above { format!("**{name}**, a folder above this one,") } else { "this folder".to_owned() };
    let (title, text) = if why == "empty-mount" {
        (
            "This folder may only look empty",
            format!(
                "The server runs in a container as user and group {runs}, and sees nothing in this folder, which belongs to {owner}. If it has files on the NAS, the container may not be allowed to see them, or the drive was mounted after the container started (restarting the container picks it up)."
            ),
        )
    } else if same_user {
        let it = if above { format!("**{name}**, a folder above this one") } else { "this folder".to_owned() };
        (
            "The container's user and group may be wrong",
            format!(
                "The server runs in a container as user and group {runs}, and owns {it}, but the folder's permissions don't let it in."
            ),
        )
    } else if same_group {
        (
            "The container's user and group may be wrong",
            format!(
                "The server runs in a container as user and group {runs}, and is in the group of {what}{} which belongs to {owner}, but the folder doesn't let its group in. Let the group read it on the NAS, or run the container as its owner.",
                if above { "" } else { "," }
            ),
        )
    } else {
        (
            "The container's user and group may be wrong",
            format!("The server runs in a container as user and group {runs}, but {what} belongs to {owner}, so it isn't allowed in."),
        )
    };
    let mut links = vec![Link { label: "How to fix it".into(), aria: "How to fix it".into(), href: format!("{guide}#user-and-group-ids") }];
    links.extend(FIX_PLACES.iter().map(|(label, id)| Link {
        label: (*label).into(),
        aria: format!("How to fix it on {label}"),
        href: format!("{guide}#{id}-user-and-group-ids"),
    }));
    Help { title: title.into(), text, links }
}

/// The note a folder carries: the numbers the host gave, and what to say about them.
pub fn note(why: &str, a: &FolderAccess, current: &str, guide: &str) -> Note {
    Note {
        why: why.to_owned(),
        folder: a.folder.clone(),
        uid: a.uid,
        gid: a.gid,
        groups: a.groups.clone(),
        owner_uid: a.owner_uid,
        owner_gid: a.owner_gid,
        help: explain(why, a, current, guide),
    }
}

/// A text without its marks, for a row of a screen, which has no bold or code: `**x**` and `` `x` `` are `x`.
pub fn plain(text: &str) -> String {
    text.replace("**", "").replace('`', "")
}
