// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! What the module asks of the server: always as the person asking, and only an administrator is answered.

use std::future::Future;
use witty::{
    Cx, Problem,
    host::{Folder, ListFolderParams, Places},
};

/// The server's folders, as the person who is asking.
pub trait Browse: Send + Sync {
    /// The drives and the usual folders.
    fn places(&self) -> impl Future<Output = Result<Places, Problem>> + Send;

    /// A page of a folder.
    fn folder(&self, q: ListFolderParams) -> impl Future<Output = Result<Folder, Problem>> + Send;

    /// Which of these paths are there, folders or not: a few at a time, an answer for each in order.
    fn exist(&self, paths: Vec<String>) -> impl Future<Output = Vec<bool>> + Send;
}

/// How many questions about one path go at once.
const AT_ONCE: usize = 8;

/// The server, from inside a route or a source.
pub struct CxBrowse<'a>(pub &'a Cx);

impl Browse for CxBrowse<'_> {
    async fn places(&self) -> Result<Places, Problem> {
        self.0.host().list_places().await
    }

    async fn folder(&self, q: ListFolderParams) -> Result<Folder, Problem> {
        self.0.host().list_folder(&q).await
    }

    async fn exist(&self, paths: Vec<String>) -> Vec<bool> {
        let mut found = vec![false; paths.len()];
        let mut running = tokio::task::JoinSet::new();
        let mut next = paths.into_iter().enumerate();
        loop {
            while running.len() < AT_ONCE {
                let Some((i, path)) = next.next() else { break };
                let host = self.0.host().clone();
                running.spawn(async move {
                    // A single entry is enough to know it is there; a folder that can't be read is there too.
                    let q = ListFolderParams { path, limit: Some(1), show_hidden: Some(true), ..Default::default() };
                    (i, host.list_folder(&q).await.is_ok())
                });
            }
            let Some(done) = running.join_next().await else { break };
            if let Ok((i, yes)) = done {
                found[i] = yes;
            }
        }
        found
    }
}
