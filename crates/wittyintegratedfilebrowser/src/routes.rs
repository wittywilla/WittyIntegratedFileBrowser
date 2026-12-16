// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! The module's own routes, which the folder window calls through the view bridge as the person looking
//! at it. Only an administrator is answered: the host refuses anyone else.

use crate::{
    help,
    host::{Browse, CxBrowse},
    listing,
    model::{Listing, Places},
};
use serde::Deserialize;
use witty::{
    Cx, Problem,
    web::{Json, Query, Router, get},
};

/// What `browseFolder` is asked.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderQuery {
    /// The folder's whole path, or a file's, for the folder that holds it.
    #[serde(default)]
    pub path: String,
    /// Also list hidden entries.
    #[serde(default)]
    pub show_hidden: Option<bool>,
    /// The most entries to list; 3000 when left out.
    #[serde(default)]
    pub max_entries: Option<usize>,
    /// Where the guide to a container's user and group is, when it isn't the module's own.
    #[serde(default)]
    pub guide: Option<String>,
}

/// GET /places
pub async fn do_places<B: Browse>(b: &B) -> Result<Json<Places>, Problem> {
    Ok(Json(listing::places(&b.places().await?)))
}

/// GET /folder
pub async fn do_folder<B: Browse>(b: &B, q: &FolderQuery) -> Result<Json<Listing>, Problem> {
    if q.path.trim().is_empty() {
        return Err(Problem::missing("path"));
    }
    let guide = help::guide(q.guide.as_deref());
    Ok(Json(listing::list(b, &q.path, q.show_hidden.unwrap_or(false), q.max_entries.unwrap_or(0), &guide).await?))
}

async fn places(cx: Cx) -> Result<Json<Places>, Problem> {
    do_places(&CxBrowse(&cx)).await
}

async fn folder(cx: Cx, Query(q): Query<FolderQuery>) -> Result<Json<Listing>, Problem> {
    do_folder(&CxBrowse(&cx), &q).await
}

/// The routes of `api.json`.
pub fn router() -> Router {
    Router::new().route("/places", get(places)).route("/folder", get(folder))
}
