// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! What the module's routes answer: the shapes the folder window reads.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// One folder or file in a listing.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    /// Its name.
    pub name: String,
    /// Its whole path.
    pub path: String,
    /// A folder, or a link to one.
    pub dir: bool,
    /// For a file: video, audio, book, disc, subtitle, image, playlist or other.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// For a folder that holds a DVD (`VIDEO_TS`) or a Blu-ray (`BDMV`): `dvd` or `bluray`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disc: Option<String>,
    /// Bytes, for a file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<i64>,
    /// When it changed, in Unix seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified: Option<i64>,
    /// Hidden by the system or by its name.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
}

/// Somewhere to start browsing: a drive, a usual folder, or a place the page that opened the window adds.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Place {
    /// What it is called.
    pub name: String,
    /// Where it is.
    pub path: String,
    /// `drives` or `folders`.
    pub group: String,
    /// A drive's label, when it has one that differs from its name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Bytes free on a drive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub free: Option<u64>,
    /// Bytes on a drive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
}

/// The answer to `browsePlaces`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Places {
    /// Where to start.
    pub places: Vec<Place>,
}

/// A link to the guide for fixing a container's user and group.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Link {
    /// What the link says.
    pub label: String,
    /// What a screen reader says, when the label alone isn't clear.
    pub aria: String,
    /// Where it goes.
    pub href: String,
}

/// What the window says when a folder can't be read in a container.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Help {
    /// Its heading.
    pub title: String,
    /// Its text. `**x**` is bold and `` `x` `` is code, and nothing else is marked.
    pub text: String,
    /// Where to read how to fix it.
    pub links: Vec<Link>,
}

/// Why a folder may not be readable when the server runs in a container: the numbers to compare, and
/// what to say about them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    /// `denied` when the folder can't be opened, `empty-mount` when it is a mount point that looks empty.
    pub why: String,
    /// The folder in the way: the one asked for, or one above it.
    pub folder: String,
    /// The user the server runs as.
    pub uid: i64,
    /// The group the server runs as.
    pub gid: i64,
    /// The server's other groups.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub groups: Vec<i64>,
    /// Who the folder in the way belongs to.
    pub owner_uid: i64,
    /// The group the folder in the way belongs to.
    pub owner_gid: i64,
    /// What to say, in words.
    pub help: Help,
}

/// A folder's contents, as the window reads them.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Listing {
    /// The folder.
    pub path: String,
    /// The folder above it, or nothing at a drive's root.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// The separator of the server's computer.
    pub sep: String,
    /// Its folders, then its files, each by name.
    pub entries: Vec<Entry>,
    /// How many of each: `folder` and every kind of file.
    pub counts: BTreeMap<String, u32>,
    /// There were more than were listed.
    pub truncated: bool,
    /// Why there are no entries, when the folder couldn't be read: `denied` or `empty-mount`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// In a container, the numbers to compare and what to say.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access: Option<Note>,
}

/// One folder the window asks whether it holds a disc.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct DiscAsk {
    /// Its whole path.
    pub path: String,
    /// When it changed, in Unix seconds, as the listing said: an answer is kept for it.
    #[serde(default)]
    pub modified: Option<i64>,
}

/// What `browseDiscs` is asked: the folders in view.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
pub struct DiscsAsk {
    /// At most 200.
    pub folders: Vec<DiscAsk>,
}

/// The answer to `browseDiscs`: for each folder that holds a disc, which kind (`dvd` or `bluray`), by path.
/// A folder that holds none is left out.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Discs {
    pub discs: BTreeMap<String, String>,
}
