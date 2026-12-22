// SPDX-License-Identifier: AGPL-3.0-or-later
//
// WittyIntegratedFileBrowser - Choosing a server's folders from any device. Read-only.
// Copyright (C) 2026 WittyWilla and contributors
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published
// by the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program. If not, see <https://www.gnu.org/licenses/>.

//! WittyIntegratedFileBrowser, a module for WittyMediaServer (module API 7): lets an administrator choose
//! the server's folders from any device. The server's host does the listing (the capability
//! `files.browse`); this module names what is in a folder (kinds of file, disc folders, sizes), answers
//! the sources of the Server folders page, serves the folder window's three routes, and says what to do
//! when a container can't read a folder. It only reads: nothing is created, renamed or deleted.

mod discs;
mod help;
mod host;
mod kinds;
mod listing;
mod model;
mod paths;
mod routes;
mod size;
mod sources;
#[cfg(test)]
mod tests;

use host::CxBrowse;
use witty::{
    Cx, Module, Problem,
    module::{SourceAnswer, SourceRequest},
};

/// Answers a source for the person who asked.
async fn source(cx: Cx, name: &'static str, req: SourceRequest) -> Result<SourceAnswer, Problem> {
    let admin = cx.person().is_some_and(|p| p.admin);
    sources::answer(&CxBrowse(&cx), admin, name, &req).await
}

// One thread is enough for work that is mostly waiting, and it keeps the module small.
#[tokio::main(flavor = "current_thread")]
async fn main() -> std::process::ExitCode {
    Module::new()
        .routes(routes::router())
        .source(sources::SOURCE_PLACES, |cx, r| source(cx, sources::SOURCE_PLACES, r))
        .source(sources::SOURCE_FOLDER, |cx, r| source(cx, sources::SOURCE_FOLDER, r))
        .run()
        .await
}
