// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! The module's own routes, which the folder window calls through the view bridge as the person looking
//! at it. Only an administrator is answered: the host refuses anyone else.

use crate::{
    discs::{self, Cache},
    help,
    host::{Browse, CxBrowse},
    listing,
    model::{Discs, DiscsAsk, Listing, Places},
};
use serde::Deserialize;
use witty::{
    Cx, Problem,
    web::{Json, Query, Router, get, post},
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
    Ok(Json(listing::all_places(b, &listing::MOUNTS).await?))
}

/// GET /folder
pub async fn do_folder<B: Browse>(b: &B, q: &FolderQuery) -> Result<Json<Listing>, Problem> {
    if q.path.trim().is_empty() {
        return Err(Problem::missing("path"));
    }
    let guide = help::guide(q.guide.as_deref());
    Ok(Json(listing::list(b, &q.path, q.show_hidden.unwrap_or(false), q.max_entries.unwrap_or(0), &guide).await?))
}

/// POST /discs: which of these folders hold a DVD or a Blu-ray, found by looking inside and remembered by
/// the folder and the time it changed. The window asks for the rows it shows.
pub async fn do_discs<B: Browse>(b: &B, cache: &Cache, ask: &DiscsAsk) -> Result<Json<Discs>, Problem> {
    if ask.folders.len() > discs::MOST_ASKED {
        return Err(Problem::mismatch(format!("ask about at most {} folders at once", discs::MOST_ASKED)));
    }
    let folders: Vec<(String, Option<i64>)> =
        ask.folders.iter().filter(|f| !f.path.trim().is_empty()).map(|f| (f.path.clone(), f.modified)).collect();
    let found = discs::find(b, cache, &folders).await;
    let discs = folders.into_iter().zip(found).filter_map(|((path, _), d)| d.map(|d| (path, d.to_owned()))).collect();
    Ok(Json(Discs { discs }))
}

async fn places(cx: Cx) -> Result<Json<Places>, Problem> {
    do_places(&CxBrowse(&cx)).await
}

async fn folder(cx: Cx, Query(q): Query<FolderQuery>) -> Result<Json<Listing>, Problem> {
    do_folder(&CxBrowse(&cx), &q).await
}

async fn discs_of(cx: Cx, Json(ask): Json<DiscsAsk>) -> Result<Json<Discs>, Problem> {
    do_discs(&CxBrowse(&cx), Cache::shared(), &ask).await
}

/// The routes of `api.json`.
pub fn router() -> Router {
    Router::new().route("/places", get(places)).route("/folder", get(folder)).route("/discs", post(discs_of))
}
