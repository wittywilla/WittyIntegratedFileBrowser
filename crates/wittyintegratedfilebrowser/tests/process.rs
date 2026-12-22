// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! The program itself, started as a host starts it: its first line, its socket and the host's secret.
//! Nothing here reaches the Host API, so no host is stood in for.

#![cfg(unix)]

use std::{
    io::{Read, Write},
    os::unix::net::UnixStream,
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

/// Stops the program if a check fails before it has been told to.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn connect(socket: &Path) -> UnixStream {
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        match UnixStream::connect(socket) {
            Ok(s) => return s,
            Err(e) => assert!(Instant::now() < until, "the program never listened: {e}"),
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// One request, answered with its status and everything that came back.
fn ask(socket: &Path, line: &str, secret: &str, body: &str) -> (u16, String) {
    let mut s = connect(socket);
    s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    write!(
        s,
        "{line} HTTP/1.1\r\nHost: module\r\nConnection: close\r\nAuthorization: Bearer {secret}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut got = String::new();
    s.read_to_string(&mut got).unwrap();
    let status = got.split(' ').nth(1).and_then(|n| n.parse().ok()).unwrap_or(0);
    (status, got)
}

#[test]
fn the_program_answers_the_host_and_stops_when_it_goes() {
    let t = tempfile::tempdir().unwrap();
    let socket = t.path().join("m.sock");
    let child = Command::new(env!("CARGO_BIN_EXE_wittyintegratedfilebrowser"))
        .env("WITTY_MODULE", "wittyintegratedfilebrowser")
        .env("WITTY_HOST_SOCKET", t.path().join("h.sock"))
        .env("WITTY_MODULE_SOCKET", &socket)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut running = Running(child);
    let mut stdin = running.0.stdin.take().unwrap();
    writeln!(stdin, r#"{{"token":"t","expires":"2099-01-01T00:00:00Z","secret":"s"}}"#).unwrap();

    let places = "POST /v1/ui/sources/wittyintegratedfilebrowser.places";
    assert_eq!(ask(&socket, places, "wrong", "{}").0, 401, "only the host may call");
    // Nobody is asking, so nobody is an administrator: answered, with nothing of the server's.
    let (status, got) = ask(&socket, places, "s", "{}");
    assert_eq!(status, 200, "{got}");
    assert!(!got.contains("route"), "{got}");
    assert_eq!(ask(&socket, "POST /v1/ui/sources/nothing", "s", "{}").0, 404, "an unknown source");
    let (status, got) = ask(&socket, "GET /http/folder", "s", "");
    assert_eq!(status, 400, "a folder needs its path: {got}");

    drop(stdin);
    let until = Instant::now() + Duration::from_secs(10);
    while running.0.try_wait().unwrap().is_none() {
        assert!(Instant::now() < until, "the program didn't stop when the host went");
        std::thread::sleep(Duration::from_millis(20));
    }
}
