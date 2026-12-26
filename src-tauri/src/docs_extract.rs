use base64::Engine;
use flate2::read::{DeflateDecoder, ZlibDecoder};
use serde::Serialize;
use std::fs;
use std::io::Read;
use std::path::Path;

use crate::fs_tools::resolve_path;

const MAX_BINARY_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Serialize)]
pub struct UniversalFileResult {
    pub ok: bool,
    pub chemin: String,
    pub nom: String,
    pub ext: String,
    pub mime: String,
    pub categorie: String,
    pub octets: u64,
    pub data_url: Option<String>,
    pub texte: Option<String>,
    pub hex_apercu: Option<String>,
}

fn classify_file(ext: &str) -> (&'static str, &'static str) {
    match ext {
        "png" => ("image/png", "image"),
        "jpg" | "jpeg" => ("image/jpeg", "image"),
        "gif" => ("image/gif", "image"),
        "webp" => ("image/webp", "image"),
        "bmp" => ("image/bmp", "image"),
        "ico" => ("image/x-icon", "image"),
        "avif" => ("image/avif", "image"),
        "svg" => ("image/svg+xml", "svg"),
        "pdf" => ("application/pdf", "pdf"),
        "mp3" => ("audio/mpeg", "audio"),
        "wav" => ("audio/wav", "audio"),
        "ogg" | "oga" => ("audio/ogg", "audio"),
        "flac" => ("audio/flac", "audio"),
        "m4a" => ("audio/mp4", "audio"),
        "aac" => ("audio/aac", "audio"),
        "mp4" => ("video/mp4", "video"),
        "webm" => ("video/webm", "video"),
        "mov" => ("video/quicktime", "video"),
        "mkv" => ("video/x-matroska", "video"),
        "docx" => (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "docx",
        ),
        "xlsx" => (
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "xlsx",
        ),
        "odt" => ("application/vnd.oasis.opendocument.text", "odt"),
        "csv" => ("text/csv", "csv"),
        "tsv" => ("text/tab-separated-values", "csv"),
        "md" | "mdx" | "markdown" => ("text/markdown", "markdown"),
        "html" | "htm" => ("text/html", "html"),
        "json" | "jsonc" => ("application/json", "json"),
        "zip" | "gz" | "tar" | "7z" | "rar" => ("application/zip", "binary"),
        "exe" | "dll" | "so" | "dylib" | "wasm" | "bin" | "sqlite" | "db" | "class" | "pyc" => {
            ("application/octet-stream", "binary")
        }
        _ => ("text/plain", "code"),
    }
}

fn format_hex_preview(bytes: &[u8]) -> String {
    let limit = bytes.len().min(4096);
    let mut out = String::with_capacity(limit * 5);
    for (row_idx, chunk) in bytes[..limit].chunks(16).enumerate() {
        let offset = row_idx * 16;
        out.push_str(&format!("{offset:08x}  "));
        for i in 0..16 {
            if i < chunk.len() {
                out.push_str(&format!("{:02x} ", chunk[i]));
            } else {
                out.push_str("   ");
            }
            if i == 7 {
                out.push(' ');
            }
        }
        out.push_str(" |");
        for &b in chunk {
            if (0x20..=0x7E).contains(&b) {
                out.push(b as char);
            } else {
                out.push('.');
            }
        }
        out.push_str("|\n");
    }
    if bytes.len() > limit {
        out.push_str(&format!(
            "\n… ({} octets au total, aperçu limité aux 4 096 premiers octets)",
            bytes.len()
        ));
    }
    out
}

/// Parseur ZIP minimal (en-têtes locaux PK\x03\x04 + décompression Deflate)
/// pour lire le XML interne des fichiers DOCX, XLSX et ODT sans dépendance lourde.
fn read_zip_entries(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut entries = Vec::new();
    let mut i = 0usize;
    while i + 30 <= bytes.len() {
        if &bytes[i..i + 4] != b"PK\x03\x04" {
            if let Some(pos) = bytes[i + 1..].windows(4).position(|w| w == b"PK\x03\x04") {
                i += 1 + pos;
                continue;
            }
            break;
        }
        let flags = u16::from_le_bytes([bytes[i + 6], bytes[i + 7]]);
        let method = u16::from_le_bytes([bytes[i + 8], bytes[i + 9]]);
        let comp_size = u32::from_le_bytes([bytes[i + 18], bytes[i + 19], bytes[i + 20], bytes[i + 21]]) as usize;
        let name_len = u16::from_le_bytes([bytes[i + 26], bytes[i + 27]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[i + 28], bytes[i + 29]]) as usize;
        let name_start = i + 30;
        let data_start = name_start + name_len + extra_len;
        if data_start > bytes.len() {
            break;
        }
        let name = String::from_utf8_lossy(&bytes[name_start..name_start + name_len]).into_owned();
        let slice_end = if (flags & 0x08) != 0 && comp_size == 0 {
            bytes[data_start..]
                .windows(4)
                .position(|w| w == b"PK\x03\x04" || w == b"PK\x01\x02" || w == b"PK\x07\x08")
                .map(|p| data_start + p)
                .unwrap_or(bytes.len())
        } else {
            (data_start + comp_size).min(bytes.len())
        };
        let raw = &bytes[data_start..slice_end];
        if method == 0 {
            entries.push((name, raw.to_vec()));
        } else if method == 8 {
            let mut dec = DeflateDecoder::new(raw);
            let mut buf = Vec::new();
            if dec.read_to_end(&mut buf).is_ok() {
                entries.push((name, buf));
            }
        }
        i = slice_end.max(data_start);
        if entries.len() >= 120 {
            break;
        }
    }
    entries
}

fn strip_xml_tags(xml: &str) -> String {
    let mut out = String::with_capacity(xml.len() / 2);
    let mut in_tag = false;
    let mut tag_buf = String::new();
    for ch in xml.chars() {
        match ch {
            '<' => {
                in_tag = true;
                tag_buf.clear();
            }
            '>' => {
                in_tag = false;
                let t = tag_buf.trim();
                if t == "/w:p" || t == "/text:p" || t == "/row" || t == "w:br/" || t == "w:br" {
                    out.push('\n');
                } else if t == "/w:tc" || t == "/c" {
                    out.push('\t');
                }
            }
            _ => {
                if in_tag {
                    if tag_buf.len() < 32 {
                        tag_buf.push(ch);
                    }
                } else {
                    out.push(ch);
                }
            }
        }
    }
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .trim()
        .to_string()
}

fn extract_office_text(ext: &str, bytes: &[u8]) -> String {
    let entries = read_zip_entries(bytes);
    if entries.is_empty() {
        return "(Archive Office vide ou non décompressable)".into();
    }
    if ext == "docx" {
        if let Some((_, doc)) = entries.iter().find(|(n, _)| n == "word/document.xml") {
            return strip_xml_tags(&String::from_utf8_lossy(doc));
        }
    }
    if ext == "odt" {
        if let Some((_, doc)) = entries.iter().find(|(n, _)| n == "content.xml") {
            return strip_xml_tags(&String::from_utf8_lossy(doc));
        }
    }
    if ext == "xlsx" {
        let mut shared = Vec::new();
        if let Some((_, ss)) = entries.iter().find(|(n, _)| n == "xl/sharedStrings.xml") {
            let s = String::from_utf8_lossy(ss);
            for part in s.split("<si").skip(1) {
                if let Some(end) = part.find("</si>") {
                    shared.push(strip_xml_tags(&part[..end]));
                }
            }
        }
        let mut out = String::new();
        for (name, data) in &entries {
            if name.starts_with("xl/worksheets/sheet") && name.ends_with(".xml") {
                out.push_str(&format!("=== {name} ===\n"));
                let xml = String::from_utf8_lossy(data);
                for row in xml.split("<row").skip(1) {
                    let row_end = row.find("</row>").unwrap_or(row.len());
                    let r_xml = &row[..row_end];
                    let mut cells = Vec::new();
                    for cell in r_xml.split("<c ").skip(1) {
                        let c_end = cell.find("</c>").unwrap_or(cell.len());
                        let c_xml = &cell[..c_end];
                        let is_shared = c_xml.contains("t=\"s\"");
                        if let Some(vs) = c_xml.find("<v>") {
                            if let Some(ve) = c_xml[vs + 3..].find("</v>") {
                                let raw_v = &c_xml[vs + 3..vs + 3 + ve];
                                if is_shared {
                                    if let Ok(idx) = raw_v.trim().parse::<usize>() {
                                        cells.push(shared.get(idx).cloned().unwrap_or_default());
                                        continue;
                                    }
                                }
                                cells.push(raw_v.to_string());
                            }
                        }
                    }
                    if !cells.is_empty() {
                        out.push_str(&cells.join("\t"));
                        out.push('\n');
                    }
                }
                out.push('\n');
            }
        }
        if !out.trim().is_empty() {
            return out.trim().to_string();
        }
    }
    let list: Vec<&str> = entries.iter().map(|(n, _)| n.as_str()).take(40).collect();
    format!("Contenu de l'archive ({} entrées) :\n{}", entries.len(), list.join("\n"))
}

fn extract_pdf_strings(chunk: &[u8], out: &mut Vec<String>) {
    let s = String::from_utf8_lossy(chunk);
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '(' {
            i += 1;
            let mut cur = String::new();
            let mut depth = 1usize;
            while i < chars.len() && depth > 0 {
                let c = chars[i];
                if c == '\\' && i + 1 < chars.len() {
                    i += 1;
                    match chars[i] {
                        'n' => cur.push('\n'),
                        'r' => {}
                        't' => cur.push('\t'),
                        other => cur.push(other),
                    }
                } else if c == '(' {
                    depth += 1;
                    cur.push(c);
                } else if c == ')' {
                    depth -= 1;
                    if depth > 0 {
                        cur.push(c);
                    }
                } else if c >= ' ' || c == '\n' || c == '\t' {
                    cur.push(c);
                }
                i += 1;
            }
            let t = cur.trim();
            if t.len() >= 2 && t.chars().any(|c| c.is_alphanumeric()) {
                out.push(t.to_string());
            }
        } else {
            i += 1;
        }
    }
}

/// Extraction de texte PDF native : gère les chaînes directes ET les flux
/// compressés `FlateDecode` (zlib).
pub fn extract_pdf_text(bytes: &[u8]) -> String {
    let mut parts = Vec::new();
    let mut i = 0usize;
    while i + 6 < bytes.len() && parts.len() < 4000 {
        if &bytes[i..i + 6] == b"stream" {
            let mut start = i + 6;
            if start < bytes.len() && bytes[start] == b'\r' {
                start += 1;
            }
            if start < bytes.len() && bytes[start] == b'\n' {
                start += 1;
            }
            if let Some(rel_end) = bytes[start..].windows(9).position(|w| w == b"endstream") {
                let stream_data = &bytes[start..start + rel_end];
                let mut dec = ZlibDecoder::new(stream_data);
                let mut buf = Vec::new();
                if dec.read_to_end(&mut buf).is_ok() && !buf.is_empty() {
                    extract_pdf_strings(&buf, &mut parts);
                } else {
                    extract_pdf_strings(stream_data, &mut parts);
                }
                i = start + rel_end + 9;
                continue;
            }
        }
        i += 1;
    }
    if parts.is_empty() {
        extract_pdf_strings(bytes, &mut parts);
    }
    parts.join(" ").chars().take(120_000).collect()
}

fn is_probably_binary(bytes: &[u8]) -> bool {
    let sample = &bytes[..bytes.len().min(4096)];
    if sample.starts_with(&[0xFF, 0xFE]) || sample.starts_with(&[0xFE, 0xFF]) {
        return false; // UTF-16 BOM
    }
    let bad = sample
        .iter()
        .filter(|&&b| b == 0 || (b < 32 && b != 9 && b != 10 && b != 13))
        .count();
    !sample.is_empty() && (bad * 100 / sample.len()) > 5
}

#[tauri::command]
pub fn athena_read_binary(
    chemin: String,
    cwd: Option<String>,
    max_bytes: Option<u64>,
) -> Result<UniversalFileResult, String> {
    let abs = resolve_path(cwd.as_deref(), &chemin);
    let s_low = abs.to_string_lossy().to_lowercase().replace('\\', "/");
    for b in ["c:/windows", "/etc/shadow", "/.ssh/", "/.aws/", "/.gnupg/"] {
        if s_low == b || s_low.starts_with(&format!("{b}/")) || s_low.contains(b) {
            return Err("Chemin système interdit".into());
        }
    }
    let meta = fs::metadata(&abs).map_err(|e| format!("Fichier introuvable : {e}"))?;
    if !meta.is_file() {
        return Err("La cible n'est pas un fichier".into());
    }
    let limit = max_bytes.unwrap_or(MAX_BINARY_BYTES).min(MAX_BINARY_BYTES);
    if meta.len() > limit {
        return Err(format!(
            "Fichier trop volumineux pour la prévisualisation ({} octets, max {} Mo)",
            meta.len(),
            limit / (1024 * 1024)
        ));
    }
    let bytes = fs::read(&abs).map_err(|e| format!("Lecture impossible : {e}"))?;
    let nom = Path::new(&abs)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| chemin.clone());
    let ext = Path::new(&nom)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    let (mime_guess, mut cat) = classify_file(&ext);
    if cat == "code" && is_probably_binary(&bytes) {
        cat = "binary";
    }

    let b64_engine = base64::engine::general_purpose::STANDARD;
    let mut data_url = None;
    let mut texte = None;
    let mut hex_apercu = None;

    match cat {
        "image" | "audio" | "video" => {
            data_url = Some(format!("data:{mime_guess};base64,{}", b64_engine.encode(&bytes)));
        }
        "svg" => {
            data_url = Some(format!("data:image/svg+xml;base64,{}", b64_engine.encode(&bytes)));
            texte = Some(String::from_utf8_lossy(&bytes).into_owned());
        }
        "pdf" => {
            data_url = Some(format!("data:application/pdf;base64,{}", b64_engine.encode(&bytes)));
            let extracted = extract_pdf_text(&bytes);
            if !extracted.trim().is_empty() {
                texte = Some(extracted);
            }
        }
        "docx" | "xlsx" | "odt" => {
            texte = Some(extract_office_text(&ext, &bytes));
        }
        "binary" => {
            hex_apercu = Some(format_hex_preview(&bytes));
        }
        _ => {
            texte = Some(String::from_utf8_lossy(&bytes).into_owned());
        }
    }

    Ok(UniversalFileResult {
        ok: true,
        chemin: abs.to_string_lossy().into_owned(),
        nom,
        ext,
        mime: mime_guess.to_string(),
        categorie: cat.to_string(),
        octets: meta.len(),
        data_url,
        texte,
        hex_apercu,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_hex_dump_cleanly() {
        let hex = format_hex_preview(b"Athena\x00\xffTest");
        assert!(hex.contains("00000000"));
        assert!(hex.contains("|Athena..Test|"));
    }

    #[test]
    fn strips_office_xml_tags() {
        let txt = strip_xml_tags("<w:p><w:r><w:t>Bonjour &amp; test</w:t></w:r></w:p>");
        assert_eq!(txt, "Bonjour & test");
    }
}
