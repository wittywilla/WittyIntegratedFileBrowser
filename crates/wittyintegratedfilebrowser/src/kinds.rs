// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 WittyWilla and contributors

//! What kind of file a name is, by its ending, and which folders hold a disc.

use std::{collections::HashMap, sync::LazyLock};

/// The kinds of file and the endings of each. A file that is none of them is `other`.
const KINDS: &[(&str, &str)] = &[
    (
        "video",
        ".mkv .mp4 .m4v .avi .mov .qt .wmv .asf .webm .ts .m2ts .mts .tp .trp .mpg .mpeg .mpe .m2v .vob .flv .f4v .ogv .ogm .3gp .3g2 .rm .rmvb .divx .xvid .mxf .dv .nut .y4m .gxf .wtv .dvr-ms .amv .mjpeg .ivf",
    ),
    (
        "audio",
        ".mp3 .flac .m4a .m4b .aac .ogg .oga .opus .wav .wma .alac .aiff .aif .ape .wv .tta .mpc .dsf .dff .ac3 .eac3 .dts .truehd .mka .mid .midi .mod .xm .s3m .it",
    ),
    ("book", ".epub .pdf .cbz .cbr .cb7 .cbt .mobi .azw .azw3 .kf8 .fb2 .djvu .txt .rtf .md .html .doc .docx .odt"),
    ("disc", ".iso .img .bin .cue .nrg .mdf"),
    ("subtitle", ".srt .ass .ssa .vtt .sub .idx .sup .sbv .ttml .dfxp .smi .lrc .mks"),
    ("image", ".jpg .jpeg .png .webp .gif .avif .heic .heif .jxl .tif .tiff .bmp .ico .svg .cr2 .cr3 .nef .arw .dng .raf .orf .rw2"),
    ("playlist", ".m3u .m3u8 .pls .xspf .asx"),
];

fn table() -> &'static HashMap<&'static str, &'static str> {
    static T: LazyLock<HashMap<&str, &str>> =
        LazyLock::new(|| KINDS.iter().flat_map(|(kind, exts)| exts.split_whitespace().map(move |e| (e, *kind))).collect());
    &T
}

/// Classifies a file by its ending: video, audio, book, disc, subtitle, image, playlist or other.
/// The ending is what follows the last dot of the name, as a path library reads it.
pub fn file_kind(name: &str) -> &'static str {
    let Some(dot) = name.rfind('.') else { return "other" };
    table().get(name[dot..].to_lowercase().as_str()).copied().unwrap_or("other")
}

/// Says whether a folder holds a disc's structure, by its own name: `dvd` for `VIDEO_TS`, `bluray` for
/// `BDMV`, else nothing. A folder that holds one of them is found by looking inside it ([`DISC_PARTS`]).
pub fn disc_by_name(name: &str) -> Option<&'static str> {
    DISC_PARTS.iter().find(|(part, _)| name.eq_ignore_ascii_case(part)).map(|(_, disc)| *disc)
}

/// The folders a disc's structure is made of, and what each says it is. A DVD is checked first.
pub const DISC_PARTS: [(&str, &str); 2] = [("VIDEO_TS", "dvd"), ("BDMV", "bluray")];

/// The catalogue's icon for each kind of file; anything else is a plain list icon.
pub fn file_icon(kind: &str) -> &'static str {
    match kind {
        "video" => "video",
        "audio" => "music",
        "book" => "book",
        "disc" => "disc",
        "image" => "photo",
        _ => "list",
    }
}
