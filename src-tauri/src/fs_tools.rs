use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;
use walkdir::WalkDir;

const MAX_READ_BYTES: u64 = 4 * 1024 * 1024;
const MAX_WRITE_BYTES: usize = 2 * 1024 * 1024;

fn is_system_blocked(path: &Path) -> bool {
    let s = path.to_string_lossy().to_lowercase().replace('\\', "/");
    let blocked = [
        "c:/windows",
        "c:/program files",
        "c:/program files (x86)",
        "c:/programdata/microsoft",
        "/etc/shadow",
        "/etc/passwd",
        "/boot",
        "/sys",
        "/proc",
        "/.ssh/",
        "/.aws/",
        "/.gnupg/",
    ];
    blocked.iter().any(|b| s == *b || s.starts_with(&format!("{b}/")) || s.contains(b))
}

pub fn resolve_path(base: Option<&str>, target: &str) -> PathBuf {
    let t = target.trim();
    let p = PathBuf::from(t);
    if p.is_absolute() {
        return p;
    }
    let root = base
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    if t.is_empty() || t == "." {
        root
    } else {
        root.join(p)
    }
}

#[derive(Serialize)]
pub struct ReadResult {
    pub ok: bool,
    pub chemin: String,
    pub contenu: String,
    pub texte: String,
    pub octets: u64,
    pub lignes: usize,
    pub lignes_total: usize,
    pub debut: usize,
    pub fin: usize,
    pub total_lignes: usize,
    pub tronque: bool,
}

fn decode_bytes_lossy(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (chunks, _) = bytes[2..].as_chunks::<2>();
        let u16s: Vec<u16> = chunks
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (chunks, _) = bytes[2..].as_chunks::<2>();
        let u16s: Vec<u16> = chunks
            .iter()
            .map(|c| u16::from_be_bytes(*c))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    let slice = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    String::from_utf8_lossy(slice).into_owned()
}

#[tauri::command]
pub fn athena_read(
    chemin: String,
    debut: Option<usize>,
    fin: Option<usize>,
    cwd: Option<String>,
) -> Result<ReadResult, String> {
    let abs = resolve_path(cwd.as_deref(), &chemin);
    if is_system_blocked(&abs) {
        return Err("Chemin système interdit".into());
    }
    let meta = fs::metadata(&abs).map_err(|e| format!("Fichier introuvable : {e}"))?;
    if !meta.is_file() {
        return Err("La cible n'est pas un fichier".into());
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(format!("Fichier trop volumineux ({} octets)", meta.len()));
    }
    let raw_bytes = fs::read(&abs).map_err(|e| format!("Lecture impossible : {e}"))?;
    let text = decode_bytes_lossy(&raw_bytes);
    let all_lines: Vec<&str> = text.lines().collect();
    let total = all_lines.len();
    let start = debut.unwrap_or(1).max(1);
    let end = fin.unwrap_or(total.max(1)).min(total).max(start.saturating_sub(1));
    let slice = if start <= total {
        all_lines[(start - 1)..end].join("\n")
    } else {
        String::new()
    };
    Ok(ReadResult {
        ok: true,
        chemin: abs.to_string_lossy().into_owned(),
        texte: slice.clone(),
        contenu: slice,
        octets: meta.len(),
        lignes: end.saturating_sub(start.saturating_sub(1)),
        lignes_total: total,
        debut: start,
        fin: end,
        total_lignes: total,
        tronque: end < total,
    })
}

#[derive(Serialize)]
pub struct ListEntry {
    pub nom: String,
    pub chemin: String,
    #[serde(rename = "type")]
    pub entry_type: String,
    pub dossier: bool,
    pub taille: u64,
}

#[derive(Serialize)]
pub struct ListResult {
    pub ok: bool,
    pub chemin: String,
    pub entrees: Vec<ListEntry>,
    pub total: usize,
}

#[tauri::command]
pub fn athena_list(chemin: Option<String>, cwd: Option<String>) -> Result<ListResult, String> {
    let target = chemin.unwrap_or_else(|| ".".into());
    let abs = resolve_path(cwd.as_deref(), &target);
    if is_system_blocked(&abs) {
        return Err("Dossier système interdit".into());
    }
    let rd = fs::read_dir(&abs).map_err(|e| format!("Impossible de lister : {e}"))?;
    let skip: HashSet<&str> = ["node_modules", ".git", "target", ".next", "__pycache__"]
        .into_iter()
        .collect();
    let mut entrees = Vec::new();
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if skip.contains(name.as_str()) {
            continue;
        }
        let meta = entry.metadata().ok();
        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let taille = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        entrees.push(ListEntry {
            nom: name,
            chemin: entry.path().to_string_lossy().into_owned(),
            entry_type: if is_dir { "d".into() } else { "f".into() },
            dossier: is_dir,
            taille,
        });
        if entrees.len() >= 500 {
            break;
        }
    }
    entrees.sort_by(|a, b| b.dossier.cmp(&a.dossier).then(a.nom.to_lowercase().cmp(&b.nom.to_lowercase())));
    let total = entrees.len();
    Ok(ListResult {
        ok: true,
        chemin: abs.to_string_lossy().into_owned(),
        entrees,
        total,
    })
}

fn checkpoint_key(abs: &Path) -> String {
    let mut h: u64 = 14695981039346656037;
    for b in abs.to_string_lossy().to_lowercase().as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(1099511628211);
    }
    format!("{h:016x}")
}

fn checkpoints_dir() -> Option<PathBuf> {
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).ok()?;
    let dir = PathBuf::from(home).join(".athena").join("checkpoints");
    let _ = fs::create_dir_all(&dir);
    Some(dir)
}

fn save_checkpoint(abs: &Path) {
    let Some(dir) = checkpoints_dir() else { return };
    let key = checkpoint_key(abs);
    let snap = dir.join(format!("{key}.bak"));
    if abs.is_file() {
        if let Ok(bytes) = fs::read(abs) {
            if bytes.len() <= MAX_WRITE_BYTES {
                let _ = fs::write(&snap, bytes);
            }
        }
    } else {
        let _ = fs::write(&snap, b"__ATHENA_NEW_FILE__");
    }
}

fn run_cmd_with_timeout(mut cmd: std::process::Command, timeout_ms: u64) -> Option<(bool, String)> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = cmd.spawn().ok()?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                let out = child.wait_with_output().ok()?;
                let mut combined = String::from_utf8_lossy(&out.stdout).into_owned();
                let stderr = String::from_utf8_lossy(&out.stderr);
                if !stderr.trim().is_empty() {
                    if !combined.is_empty() {
                        combined.push('\n');
                    }
                    combined.push_str(&stderr);
                }
                return Some((out.status.success(), combined));
            }
            Ok(None) => {
                if start.elapsed().as_millis() as u64 >= timeout_ms {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            Err(_) => return None,
        }
    }
}

fn find_upward(start_dir: &Path, filename: &str, max_depth: usize) -> Option<PathBuf> {
    let mut cur = Some(start_dir);
    for _ in 0..max_depth {
        let dir = cur?;
        if dir.join(filename).is_file() {
            return Some(dir.to_path_buf());
        }
        cur = dir.parent();
    }
    None
}

fn check_css_braces(contenu: &str) -> Result<(), String> {
    let bytes = contenu.as_bytes();
    let mut i = 0usize;
    let mut depth: i32 = 0;
    let mut in_str: Option<u8> = None;
    let mut in_comment = false;
    let mut line = 1usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\n' {
            line += 1;
        }
        if in_comment {
            if b == b'*' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                in_comment = false;
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if let Some(q) = in_str {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == q {
                in_str = None;
            }
            i += 1;
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            in_comment = true;
            i += 2;
            continue;
        }
        if b == b'"' || b == b'\'' {
            in_str = Some(b);
            i += 1;
            continue;
        }
        if b == b'{' {
            depth += 1;
        } else if b == b'}' {
            depth -= 1;
            if depth < 0 {
                return Err(format!("CSS : accolade fermante '}}' en trop ligne {line}"));
            }
        }
        i += 1;
    }
    if in_comment {
        return Err("CSS : commentaire /* non fermé".into());
    }
    if depth != 0 {
        return Err(format!("CSS : {depth} accolade(s) '{{' non fermée(s)"));
    }
    Ok(())
}

/// Vérification syntaxique / compilateur rapide post-édition (Compile-Aware Editing).
fn post_edit_syntax_check(abs: &Path, contenu: &str) -> (Option<bool>, Option<String>) {
    let ext = abs
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    if ext == "json" {
        return match serde_json::from_str::<serde_json::Value>(contenu) {
            Ok(_) => (Some(true), None),
            Err(e) => (Some(false), Some(format!("JSON invalide : {e}"))),
        };
    }
    if ext == "css" {
        return match check_css_braces(contenu) {
            Ok(_) => (Some(true), None),
            Err(e) => (Some(false), Some(e)),
        };
    }
    if matches!(ext.as_str(), "js" | "cjs" | "mjs") {
        let mut cmd = std::process::Command::new("node");
        cmd.arg("--check").arg(abs);
        if let Some((ok, out)) = run_cmd_with_timeout(cmd, 5000) {
            if ok {
                return (Some(true), None);
            }
            return (Some(false), Some(out.trim().chars().take(480).collect()));
        }
    }
    if ext == "py" {
        let mut cmd = std::process::Command::new("python");
        cmd.args(["-m", "py_compile"]).arg(abs);
        if let Some((ok, out)) = run_cmd_with_timeout(cmd, 5000) {
            if ok {
                return (Some(true), None);
            }
            return (Some(false), Some(out.trim().chars().take(480).collect()));
        }
    }
    if matches!(ext.as_str(), "ts" | "tsx") {
        if let Some(parent) = abs.parent() {
            if let Some(proj) = find_upward(parent, "tsconfig.json", 6) {
                let fname = abs
                    .file_name()
                    .map(|f| f.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                let local_tsc = if cfg!(target_os = "windows") {
                    proj.join("node_modules").join(".bin").join("tsc.cmd")
                } else {
                    proj.join("node_modules").join(".bin").join("tsc")
                };
                if local_tsc.is_file() {
                    let mut cmd = std::process::Command::new(&local_tsc);
                    cmd.args(["--noEmit", "--pretty", "false"]).current_dir(&proj);
                    if let Some((ok, out)) = run_cmd_with_timeout(cmd, 8000) {
                        if ok {
                            return (Some(true), None);
                        }
                        let relevant: Vec<&str> = out
                            .lines()
                            .filter(|l| l.to_lowercase().contains(&fname) && l.contains("error TS"))
                            .take(6)
                            .collect();
                        if !relevant.is_empty() {
                            return (Some(false), Some(relevant.join("\n").chars().take(600).collect()));
                        }
                        return (Some(true), None);
                    }
                }
            }
        }
    }
    if ext == "rs" {
        if let Some(parent) = abs.parent() {
            if let Some(proj) = find_upward(parent, "Cargo.toml", 6) {
                let fname = abs
                    .file_name()
                    .map(|f| f.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                let mut cmd = std::process::Command::new("cargo");
                cmd.args(["check", "--message-format=short", "--quiet"])
                    .current_dir(&proj);
                if let Some((ok, out)) = run_cmd_with_timeout(cmd, 12000) {
                    if ok {
                        return (Some(true), None);
                    }
                    let relevant: Vec<&str> = out
                        .lines()
                        .filter(|l| l.to_lowercase().contains(&fname) && l.contains("error"))
                        .take(6)
                        .collect();
                    if !relevant.is_empty() {
                        return (Some(false), Some(relevant.join("\n").chars().take(600).collect()));
                    }
                }
            }
        }
    }
    (None, None)
}

#[derive(Serialize)]
pub struct WriteResult {
    pub ok: bool,
    pub chemin: String,
    pub octets: usize,
    pub lignes: usize,
    pub checkpoint: bool,
    pub preview_url: Option<String>,
    pub syntaxe_ok: Option<bool>,
    pub syntaxe_erreur: Option<String>,
}

#[tauri::command]
pub fn athena_write(
    chemin: String,
    contenu: String,
    dossier: Option<String>,
) -> Result<WriteResult, String> {
    if contenu.len() > MAX_WRITE_BYTES {
        return Err("Contenu trop volumineux (> 2 Mo)".into());
    }
    let abs = resolve_path(dossier.as_deref(), &chemin);
    if is_system_blocked(&abs) {
        return Err("Écriture dans un dossier système interdite".into());
    }
    save_checkpoint(&abs);
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Création dossier impossible : {e}"))?;
    }
    fs::write(&abs, &contenu).map_err(|e| format!("Écriture impossible : {e}"))?;
    let (syntaxe_ok, syntaxe_erreur) = post_edit_syntax_check(&abs, &contenu);
    let ext = abs.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let preview_url = if matches!(ext.as_str(), "html" | "htm") {
        let cwd_p = dossier.as_deref().map(Path::new);
        crate::preview_server::url_for_file(&abs, cwd_p)
    } else {
        None
    };
    Ok(WriteResult {
        ok: true,
        chemin: abs.to_string_lossy().into_owned(),
        octets: contenu.len(),
        lignes: contenu.lines().count(),
        checkpoint: true,
        preview_url,
        syntaxe_ok,
        syntaxe_erreur,
    })
}

#[derive(Deserialize)]
pub struct PatchBlock {
    pub old: String,
    pub new: String,
}

#[derive(Serialize)]
pub struct PatchResult {
    pub ok: bool,
    pub chemin: String,
    pub appliques: usize,
    pub octets: usize,
    pub checkpoint: bool,
    pub mode_match: String,
    pub diff_applique: String,
    pub syntaxe_ok: Option<bool>,
    pub syntaxe_erreur: Option<String>,
}

/// Découpe un texte en lignes avec leurs intervalles d'octets exacts (incluant fin de ligne).
fn line_spans(text: &str) -> Vec<(usize, usize, &str)> {
    let mut spans = Vec::new();
    let mut start = 0usize;
    let bytes = text.as_bytes();
    while start < bytes.len() {
        let mut end = start;
        while end < bytes.len() && bytes[end] != b'\n' {
            end += 1;
        }
        let content_end = if end > start && bytes[end - 1] == b'\r' {
            end - 1
        } else {
            end
        };
        let next_start = if end < bytes.len() && bytes[end] == b'\n' {
            end + 1
        } else {
            end
        };
        spans.push((start, next_start, &text[start..content_end]));
        start = next_start;
    }
    spans
}

fn levenshtein_similarity(a: &str, b: &str) -> f64 {
    if a == b {
        return 1.0;
    }
    let ca: Vec<char> = a.chars().collect();
    let cb: Vec<char> = b.chars().collect();
    let max_len = ca.len().max(cb.len());
    if max_len == 0 {
        return 1.0;
    }
    if ca.len() > 2400 || cb.len() > 2400 {
        // Fallback rapide par trigrammes/lignes pour très gros blocs
        let la: Vec<&str> = a.lines().collect();
        let lb: Vec<&str> = b.lines().collect();
        let denom = la.len().max(lb.len()).max(1) as f64;
        let same = la.iter().zip(lb.iter()).filter(|(x, y)| x.trim() == y.trim()).count() as f64;
        return same / denom;
    }
    let mut prev: Vec<usize> = (0..=cb.len()).collect();
    let mut curr = vec![0usize; cb.len() + 1];
    for (i, ch_a) in ca.iter().enumerate() {
        curr[0] = i + 1;
        for (j, ch_b) in cb.iter().enumerate() {
            let cost = if ch_a == ch_b { 0 } else { 1 };
            curr[j + 1] = (prev[j + 1] + 1)
                .min(curr[j] + 1)
                .min(prev[j] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    1.0 - (prev[cb.len()] as f64 / max_len as f64)
}

fn format_unified_hunk(line_no: usize, old_s: &str, new_s: &str) -> String {
    let old_lines: Vec<&str> = old_s.lines().collect();
    let new_lines: Vec<&str> = new_s.lines().collect();
    let mut out = format!(
        "@@ -{},{} +{},{} @@\n",
        line_no,
        old_lines.len(),
        line_no,
        new_lines.len()
    );
    for l in old_lines.iter().take(24) {
        out.push('-');
        out.push_str(l);
        out.push('\n');
    }
    for l in new_lines.iter().take(24) {
        out.push('+');
        out.push_str(l);
        out.push('\n');
    }
    out
}

/// Patch en 3 niveaux :
/// 1. Exact (`exact`)
/// 2. Normalisé fins de ligne + espaces de fin de ligne (`normalise`)
/// 3. Flou par fenêtre de lignes >= 92 % non ambigu (`flou`)
fn find_patch_span(text: &str, needle: &str) -> Result<(usize, usize, &'static str, usize), String> {
    // Niveau 1 : exact
    if let Some(idx) = text.find(needle) {
        let line_no = text[..idx].bytes().filter(|&b| b == b'\n').count() + 1;
        return Ok((idx, idx + needle.len(), "exact", line_no));
    }

    let spans = line_spans(text);
    let needle_lf = needle.replace("\r\n", "\n");
    let needle_lines: Vec<&str> = needle_lf.lines().collect();
    if needle_lines.is_empty() || spans.len() < needle_lines.len() {
        return Err("Extrait introuvable dans le fichier cible".into());
    }
    let n = needle_lines.len();
    let needle_rtrim: Vec<&str> = needle_lines.iter().map(|l| l.trim_end()).collect();

    // Niveau 2 : match normalisé (CRLF <-> LF + espaces de fin de ligne ignorés)
    for start in 0..=(spans.len() - n) {
        let mut all_eq = true;
        for k in 0..n {
            if spans[start + k].2.trim_end() != needle_rtrim[k] {
                all_eq = false;
                break;
            }
        }
        if all_eq {
            let byte_start = spans[start].0;
            let last = spans[start + n - 1];
            // Exclure le \r?\n final si le needle ne se terminait pas par \n
            let byte_end = if needle.ends_with('\n') {
                last.1
            } else {
                let mut e = last.1;
                if e > byte_start && text.as_bytes()[e - 1] == b'\n' {
                    e -= 1;
                }
                if e > byte_start && text.as_bytes()[e - 1] == b'\r' {
                    e -= 1;
                }
                e
            };
            return Ok((byte_start, byte_end, "normalise", start + 1));
        }
    }

    // Niveau 3 : match flou (indentation & micro-variations, seuil >= 0.92 non ambigu)
    let needle_norm = needle_lines
        .iter()
        .map(|l| l.trim())
        .collect::<Vec<&str>>()
        .join("\n");
    if needle_norm.len() < 8 {
        return Err("Extrait introuvable dans le fichier cible (bloc trop court pour match flou)".into());
    }
    let mut best_score = 0.0f64;
    let mut second_score = 0.0f64;
    let mut best_start = 0usize;
    for start in 0..=(spans.len() - n) {
        let window_norm = spans[start..(start + n)]
            .iter()
            .map(|s| s.2.trim())
            .collect::<Vec<&str>>()
            .join("\n");
        let score = levenshtein_similarity(&needle_norm, &window_norm);
        if score > best_score {
            second_score = best_score;
            best_score = score;
            best_start = start;
        } else if score > second_score {
            second_score = score;
        }
    }
    if best_score >= 0.92 && (best_score - second_score >= 0.03 || second_score < 0.88) {
        let byte_start = spans[best_start].0;
        let last = spans[best_start + n - 1];
        let byte_end = if needle.ends_with('\n') {
            last.1
        } else {
            let mut e = last.1;
            if e > byte_start && text.as_bytes()[e - 1] == b'\n' {
                e -= 1;
            }
            if e > byte_start && text.as_bytes()[e - 1] == b'\r' {
                e -= 1;
            }
            e
        };
        return Ok((byte_start, byte_end, "flou", best_start + 1));
    }

    Err(format!(
        "Extrait introuvable dans le fichier cible (meilleure similarité : {:.0} %)",
        best_score * 100.0
    ))
}

#[tauri::command]
pub fn athena_patch(
    chemin: String,
    blocs: Option<Vec<PatchBlock>>,
    ancien: Option<String>,
    nouveau: Option<String>,
    dossier: Option<String>,
) -> Result<PatchResult, String> {
    let abs = resolve_path(dossier.as_deref(), &chemin);
    if is_system_blocked(&abs) {
        return Err("Patch dans un dossier système interdit".into());
    }
    let mut text = fs::read_to_string(&abs).map_err(|e| format!("Lecture impossible : {e}"))?;
    let uses_crlf = text.contains("\r\n");
    let mut ops = blocs.unwrap_or_default();
    if ops.is_empty() {
        if let (Some(a), Some(n)) = (ancien, nouveau) {
            ops.push(PatchBlock { old: a, new: n });
        }
    }
    if ops.is_empty() {
        return Err("Aucun bloc de remplacement fourni".into());
    }
    save_checkpoint(&abs);
    let mut applied = 0usize;
    let mut modes: Vec<&'static str> = Vec::new();
    let mut diffs: Vec<String> = Vec::new();
    for b in ops {
        if b.old.is_empty() {
            continue;
        }
        let (start, end, mode, line_no) = find_patch_span(&text, &b.old)?;
        let old_actual = text[start..end].to_string();
        let replacement = if uses_crlf && !b.new.contains("\r\n") && b.new.contains('\n') {
            b.new.replace('\n', "\r\n")
        } else {
            b.new.clone()
        };
        diffs.push(format_unified_hunk(line_no, &old_actual, &replacement));
        text.replace_range(start..end, &replacement);
        modes.push(mode);
        applied += 1;
    }
    fs::write(&abs, &text).map_err(|e| format!("Écriture impossible : {e}"))?;
    let (syntaxe_ok, syntaxe_erreur) = post_edit_syntax_check(&abs, &text);
    let mode_final = if modes.contains(&"flou") {
        "flou"
    } else if modes.contains(&"normalise") {
        "normalise"
    } else {
        "exact"
    };
    Ok(PatchResult {
        ok: true,
        chemin: abs.to_string_lossy().into_owned(),
        appliques: applied,
        octets: text.len(),
        checkpoint: true,
        mode_match: mode_final.into(),
        diff_applique: diffs.join("\n"),
        syntaxe_ok,
        syntaxe_erreur,
    })
}

#[derive(Serialize)]
pub struct RevertResult {
    pub ok: bool,
    pub chemin: String,
    pub action: String,
}

/// Restaure un fichier à son état exact d'avant la dernière écriture/patch.
#[tauri::command]
pub fn athena_checkpoint_revert(chemin: String, cwd: Option<String>) -> Result<RevertResult, String> {
    let abs = resolve_path(cwd.as_deref(), &chemin);
    if is_system_blocked(&abs) {
        return Err("Restauration dans un dossier système interdite".into());
    }
    let dir = checkpoints_dir().ok_or_else(|| "Dossier checkpoints introuvable".to_string())?;
    let snap = dir.join(format!("{}.bak", checkpoint_key(&abs)));
    if !snap.is_file() {
        return Err("Aucun checkpoint trouvé pour ce fichier".into());
    }
    let bytes = fs::read(&snap).map_err(|e| format!("Lecture checkpoint impossible : {e}"))?;
    if bytes == b"__ATHENA_NEW_FILE__" {
        if abs.is_file() {
            let _ = fs::remove_file(&abs);
        }
        return Ok(RevertResult {
            ok: true,
            chemin: abs.to_string_lossy().into_owned(),
            action: "supprime_nouveau_fichier".into(),
        });
    }
    fs::write(&abs, bytes).map_err(|e| format!("Restauration impossible : {e}"))?;
    Ok(RevertResult {
        ok: true,
        chemin: abs.to_string_lossy().into_owned(),
        action: "restaure".into(),
    })
}

#[derive(Serialize)]
pub struct GrepHit {
    pub fichier: String,
    pub n: usize,
    pub echantillon: String,
    pub ligne: String,
}

#[derive(Serialize)]
pub struct GrepResult {
    pub ok: bool,
    pub motif: String,
    pub cible: String,
    pub fichiers: usize,
    pub occurrences: Vec<GrepHit>,
    pub tronque: bool,
    pub duree_ms: u128,
}

#[tauri::command]
pub fn athena_grep(
    motif: String,
    chemin: Option<String>,
    cwd: Option<String>,
    max_occurrences: Option<usize>,
) -> Result<GrepResult, String> {
    let t0 = Instant::now();
    let abs = resolve_path(cwd.as_deref(), chemin.as_deref().unwrap_or("."));
    if is_system_blocked(&abs) {
        return Err("Dossier système interdit".into());
    }
    let rx = RegexBuilder::new(&motif)
        .case_insensitive(true)
        .build()
        .map_err(|e| format!("Regex invalide : {e}"))?;
    let max_occ = max_occurrences.unwrap_or(200).clamp(1, 2000);
    let skip: HashSet<&str> = [
        "node_modules", ".git", "target", ".next", "dist", "build", "__pycache__", ".venv",
    ]
    .into_iter()
    .collect();
    let mut hits = Vec::new();
    let mut files = 0usize;
    let mut truncated = false;

    for entry in WalkDir::new(&abs)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let n = e.file_name().to_string_lossy();
            !skip.contains(n.as_ref())
        })
        .flatten()
    {
        if hits.len() >= max_occ || t0.elapsed().as_millis() > 5000 {
            truncated = true;
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        if entry.metadata().map(|m| m.len() > 1_500_000).unwrap_or(true) {
            continue;
        }
        let Ok(content) = fs::read_to_string(entry.path()) else {
            continue;
        };
        if content.contains('\0') {
            continue;
        }
        files += 1;
        let rel = entry
            .path()
            .strip_prefix(&abs)
            .unwrap_or(entry.path())
            .to_string_lossy()
            .into_owned();
        for (idx, line) in content.lines().enumerate() {
            if let Some(m) = rx.find(line) {
                hits.push(GrepHit {
                    fichier: rel.clone(),
                    n: idx + 1,
                    echantillon: m.as_str().chars().take(120).collect(),
                    ligne: line.trim().chars().take(300).collect(),
                });
                if hits.len() >= max_occ {
                    truncated = true;
                    break;
                }
            }
        }
    }

    Ok(GrepResult {
        ok: true,
        motif,
        cible: abs.to_string_lossy().into_owned(),
        fichiers: files,
        occurrences: hits,
        tronque: truncated,
        duree_ms: t0.elapsed().as_millis(),
    })
}

#[derive(Serialize)]
pub struct FolderPickResult {
    pub ok: bool,
    pub dossier: Option<String>,
    pub annule: bool,
}

#[tauri::command]
pub async fn athena_pick_folder(
    action: Option<String>,
    dossier: Option<String>,
) -> Result<FolderPickResult, String> {
    if action.as_deref() == Some("open") {
        let dir = dossier
            .filter(|d| !d.trim().is_empty())
            .unwrap_or_else(|| std::env::current_dir().map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| ".".into()));
        #[cfg(target_os = "windows")]
        {
            let _ = std::process::Command::new("explorer.exe").arg(&dir).spawn();
        }
        #[cfg(target_os = "macos")]
        {
            let _ = std::process::Command::new("open").arg(&dir).spawn();
        }
        #[cfg(target_os = "linux")]
        {
            let _ = std::process::Command::new("xdg-open").arg(&dir).spawn();
        }
        return Ok(FolderPickResult {
            ok: true,
            dossier: Some(dir),
            annule: false,
        });
    }

    let picked = tokio::task::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new().set_title("Choisir un dossier de travail — Athéna");
        if let Some(ref d) = dossier {
            let p = PathBuf::from(d);
            if p.is_dir() {
                dialog = dialog.set_directory(p);
            }
        }
        dialog.pick_folder()
    })
    .await
    .map_err(|e| format!("Erreur sélecteur natif : {e}"))?;

    match picked {
        Some(path) => Ok(FolderPickResult {
            ok: true,
            dossier: Some(path.to_string_lossy().into_owned()),
            annule: false,
        }),
        None => Ok(FolderPickResult {
            ok: false,
            dossier: None,
            annule: true,
        }),
    }
}

#[derive(Serialize)]
pub struct SearchFileHit {
    pub nom: String,
    pub chemin: String,
    pub chemin_rel: String,
    pub taille: u64,
    pub score: i32,
}

fn fuzzy_score(haystack: &str, needle: &str) -> Option<i32> {
    if needle.is_empty() {
        return Some(1);
    }
    let h = haystack.to_lowercase();
    let n = needle.to_lowercase();
    let file_name = h.rsplit('/').next().unwrap_or(&h);
    if file_name == n {
        return Some(1000);
    }
    if file_name.starts_with(&n) {
        return Some(800 - file_name.len() as i32);
    }
    if file_name.contains(&n) {
        return Some(600 - file_name.len() as i32);
    }
    if h.contains(&n) {
        return Some(400 - h.len() as i32);
    }
    // Subsequence fuzzy match
    let mut hi = h.chars();
    let mut matched = 0i32;
    for nc in n.chars() {
        if hi.any(|hc| hc == nc) {
            matched += 1;
        } else {
            return None;
        }
    }
    Some(100 + matched * 5 - h.len() as i32)
}

#[tauri::command]
pub fn athena_search_files(
    query: String,
    cwd: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<SearchFileHit>, String> {
    let abs = resolve_path(cwd.as_deref(), ".");
    if is_system_blocked(&abs) {
        return Err("Dossier système interdit".into());
    }
    let max_hits = limit.unwrap_or(60).clamp(1, 200);
    let q = query.trim().to_string();
    let skip: HashSet<&str> = [
        "node_modules", ".git", "target", ".next", "dist", "build", "__pycache__", ".venv",
    ]
    .into_iter()
    .collect();
    let mut hits = Vec::new();
    let t0 = Instant::now();
    for entry in WalkDir::new(&abs)
        .max_depth(8)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let n = e.file_name().to_string_lossy();
            !skip.contains(n.as_ref())
        })
        .flatten()
    {
        if t0.elapsed().as_millis() > 1500 || hits.len() >= 1500 {
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(&abs)
            .unwrap_or(entry.path())
            .to_string_lossy()
            .replace('\\', "/");
        if let Some(score) = fuzzy_score(&rel, &q) {
            let nom = entry.file_name().to_string_lossy().into_owned();
            let taille = entry.metadata().map(|m| m.len()).unwrap_or(0);
            hits.push(SearchFileHit {
                nom,
                chemin: entry.path().to_string_lossy().into_owned(),
                chemin_rel: rel,
                taille,
                score,
            });
        }
    }
    hits.sort_by(|a, b| b.score.cmp(&a.score).then(a.chemin_rel.cmp(&b.chemin_rel)));
    hits.truncate(max_hits);
    Ok(hits)
}

#[derive(Serialize)]
pub struct OutlineSymbol {
    pub kind: String,
    pub name: String,
    pub line: usize,
    pub signature: String,
}

#[derive(Serialize)]
pub struct OutlineResult {
    pub ok: bool,
    pub chemin: String,
    pub total_lignes: usize,
    pub symboles: Vec<OutlineSymbol>,
}

#[tauri::command]
pub fn athena_outline(chemin: String, cwd: Option<String>) -> Result<OutlineResult, String> {
    let abs = resolve_path(cwd.as_deref(), &chemin);
    if is_system_blocked(&abs) {
        return Err("Chemin système interdit".into());
    }
    let meta = fs::metadata(&abs).map_err(|e| format!("Fichier introuvable : {e}"))?;
    if !meta.is_file() || meta.len() > MAX_READ_BYTES {
        return Err("Fichier invalide ou trop volumineux".into());
    }
    let raw = fs::read(&abs).map_err(|e| format!("Lecture impossible : {e}"))?;
    let text = decode_bytes_lossy(&raw);
    let ext = abs
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let lines: Vec<&str> = text.lines().collect();
    let mut symboles = Vec::new();

    for (idx, line) in lines.iter().enumerate() {
        if symboles.len() >= 180 {
            break;
        }
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        let sig: String = t.chars().take(96).collect();
        if ext == "rs" {
            for (prefix, kind) in [
                ("pub async fn ", "fn"),
                ("async fn ", "fn"),
                ("pub fn ", "fn"),
                ("fn ", "fn"),
                ("pub struct ", "struct"),
                ("struct ", "struct"),
                ("pub enum ", "enum"),
                ("enum ", "enum"),
                ("pub trait ", "trait"),
                ("trait ", "trait"),
                ("impl ", "impl"),
            ] {
                if let Some(rest) = t.strip_prefix(prefix) {
                    let name: String = rest
                        .chars()
                        .take_while(|c| c.is_alphanumeric() || *c == '_')
                        .collect();
                    if !name.is_empty() {
                        symboles.push(OutlineSymbol {
                            kind: kind.into(),
                            name,
                            line: idx + 1,
                            signature: sig,
                        });
                    }
                    break;
                }
            }
        } else if ext == "py" {
            for (prefix, kind) in [("async def ", "def"), ("def ", "def"), ("class ", "class")] {
                if let Some(rest) = t.strip_prefix(prefix) {
                    let name: String = rest
                        .chars()
                        .take_while(|c| c.is_alphanumeric() || *c == '_')
                        .collect();
                    if !name.is_empty() {
                        symboles.push(OutlineSymbol {
                            kind: kind.into(),
                            name,
                            line: idx + 1,
                            signature: sig,
                        });
                    }
                    break;
                }
            }
        } else {
            for (prefix, kind) in [
                ("export async function ", "function"),
                ("export function ", "function"),
                ("async function ", "function"),
                ("function ", "function"),
                ("export class ", "class"),
                ("class ", "class"),
                ("export interface ", "interface"),
                ("interface ", "interface"),
            ] {
                if let Some(rest) = t.strip_prefix(prefix) {
                    let name: String = rest
                        .chars()
                        .take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '$')
                        .collect();
                    if !name.is_empty() {
                        symboles.push(OutlineSymbol {
                            kind: kind.into(),
                            name,
                            line: idx + 1,
                            signature: sig,
                        });
                    }
                    break;
                }
            }
        }
    }

    Ok(OutlineResult {
        ok: true,
        chemin: abs.to_string_lossy().into_owned(),
        total_lignes: lines.len(),
        symboles,
    })
}

#[derive(Deserialize)]
pub struct MultiEditItem {
    pub target: String,
    pub replacement: String,
    pub all: Option<bool>,
}

#[derive(Serialize)]
pub struct MultiEditResult {
    pub ok: bool,
    pub chemin: String,
    pub appliques: usize,
    pub erreur: Option<String>,
}

#[tauri::command]
pub fn athena_multi_edit(
    chemin: String,
    edits: Vec<MultiEditItem>,
    cwd: Option<String>,
) -> Result<MultiEditResult, String> {
    let abs = resolve_path(cwd.as_deref(), &chemin);
    if is_system_blocked(&abs) {
        return Err("Chemin système interdit".into());
    }
    if edits.is_empty() {
        return Err("Liste d'éditions vide".into());
    }
    let raw = fs::read(&abs).map_err(|e| format!("Lecture impossible : {e}"))?;
    let orig = decode_bytes_lossy(&raw).replace("\r\n", "\n");
    let mut cur = orig.clone();
    for (idx, ed) in edits.iter().enumerate() {
        let needle = ed.target.replace("\r\n", "\n");
        let repl = ed.replacement.replace("\r\n", "\n");
        if needle.is_empty() {
            return Err(format!("Édition #{} vide (rollback atomique)", idx + 1));
        }
        let pos = match cur.find(&needle) {
            Some(p) => p,
            None => {
                return Err(format!(
                    "Édition #{} introuvable dans {} (rollback atomique effectué)",
                    idx + 1,
                    chemin
                ))
            }
        };
        if !ed.all.unwrap_or(false) && cur[(pos + needle.len())..].contains(&needle) {
            return Err(format!(
                "Édition #{} ambiguë dans {} (rollback atomique effectué)",
                idx + 1,
                chemin
            ));
        }
        if ed.all.unwrap_or(false) {
            cur = cur.replace(&needle, &repl);
        } else {
            let mut next = String::with_capacity(cur.len() + repl.len());
            next.push_str(&cur[..pos]);
            next.push_str(&repl);
            next.push_str(&cur[(pos + needle.len())..]);
            cur = next;
        }
    }
    if cur.len() > MAX_WRITE_BYTES {
        return Err("Fichier résultant trop volumineux".into());
    }
    fs::write(&abs, cur.as_bytes()).map_err(|e| format!("Écriture impossible : {e}"))?;
    Ok(MultiEditResult {
        ok: true,
        chemin: abs.to_string_lossy().into_owned(),
        appliques: edits.len(),
        erreur: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_windows_system_dirs() {
        assert!(is_system_blocked(Path::new("C:\\Windows\\System32\\cmd.exe")));
        assert!(is_system_blocked(Path::new("C:/Program Files/test.txt")));
        assert!(!is_system_blocked(Path::new("C:/Users/dev/project/main.rs")));
    }

    #[test]
    fn write_read_patch_roundtrip() {
        let tmp = std::env::temp_dir().join(format!("athena_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let dir = tmp.to_string_lossy().into_owned();

        let wr = athena_write("hello.txt".into(), "line1\nline2\nline3\n".into(), Some(dir.clone())).unwrap();
        assert!(wr.ok);
        assert_eq!(wr.lignes, 3);

        let rd = athena_read("hello.txt".into(), Some(2), Some(3), Some(dir.clone())).unwrap();
        assert_eq!(rd.contenu, "line2\nline3");

        let pt = athena_patch("hello.txt".into(), None, Some("line2".into()), Some("LINE_TWO".into()), Some(dir.clone())).unwrap();
        assert_eq!(pt.appliques, 1);
        assert_eq!(pt.mode_match, "exact");
        assert!(pt.diff_applique.contains("-line2") && pt.diff_applique.contains("+LINE_TWO"));

        let rd2 = athena_read("hello.txt".into(), None, None, Some(dir)).unwrap();
        assert!(rd2.contenu.contains("LINE_TWO"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn patch_normalise_crlf_and_fuzzy_block() {
        let tmp = std::env::temp_dir().join(format!("athena_fuzzy_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let dir = tmp.to_string_lossy().into_owned();

        // Fichier CRLF avec espaces de fin de ligne
        let src = "function calculer(a, b) {   \r\n  const total = a + b;\r\n  return total;\r\n}\r\n";
        athena_write("calc.js".into(), src.into(), Some(dir.clone())).unwrap();

        // Niveau 2 : match normalisé (LF au lieu de CRLF + pas d'espaces de fin)
        let p2 = athena_patch(
            "calc.js".into(),
            None,
            Some("function calculer(a, b) {\n  const total = a + b;\n  return total;\n}".into()),
            Some("function calculer(a, b) {\n  const total = Number(a) + Number(b);\n  return total;\n}".into()),
            Some(dir.clone()),
        )
        .unwrap();
        assert_eq!(p2.mode_match, "normalise");
        assert_eq!(p2.syntaxe_ok, Some(true));

        // Niveau 3 : match flou (indentation différente + micro-variation)
        let p3 = athena_patch(
            "calc.js".into(),
            None,
            Some("function calculer(a, b) {\n    const total = Number(a) + Number(b);\n    return total;\n}".into()),
            Some("function calculer(a, b) {\n  return Number(a) + Number(b);\n}".into()),
            Some(dir.clone()),
        )
        .unwrap();
        assert_eq!(p3.mode_match, "flou");
        assert!(p3.diff_applique.contains("@@ -1,"));

        // Revert checkpoint restaure la version précédente
        let rev = athena_checkpoint_revert("calc.js".into(), Some(dir.clone())).unwrap();
        assert_eq!(rev.action, "restaure");
        let after_rev = athena_read("calc.js".into(), None, None, Some(dir)).unwrap();
        assert!(after_rev.contenu.contains("const total = Number(a)"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn css_and_json_syntax_check() {
        assert!(check_css_braces(".a { color: red; /* { */ }").is_ok());
        assert!(check_css_braces(".a { color: red;").is_err());
        assert!(check_css_braces(".a }").is_err());
    }

    #[test]
    fn outline_and_atomic_multi_edit() {
        let tmp = std::env::temp_dir().join(format!("athena_v2_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let dir = tmp.to_string_lossy().into_owned();
        let src = "function alpha() {\n  return 1;\n}\nfunction beta() {\n  return 2;\n}\n";
        athena_write("mod.js".into(), src.into(), Some(dir.clone())).unwrap();

        let out = athena_outline("mod.js".into(), Some(dir.clone())).unwrap();
        assert_eq!(out.symboles.len(), 2);
        assert_eq!(out.symboles[0].name, "alpha");
        assert_eq!(out.symboles[1].line, 4);

        // Échec atomique sur la 2e édition : le fichier reste intact
        let bad = athena_multi_edit(
            "mod.js".into(),
            vec![
                MultiEditItem { target: "return 1;".into(), replacement: "return 10;".into(), all: None },
                MultiEditItem { target: "INEXISTANT".into(), replacement: "x".into(), all: None },
            ],
            Some(dir.clone()),
        );
        assert!(bad.is_err());
        let intact = athena_read("mod.js".into(), None, None, Some(dir.clone())).unwrap();
        assert!(intact.contenu.contains("return 1;"));

        // Succès atomique sur les 2 éditions
        let ok = athena_multi_edit(
            "mod.js".into(),
            vec![
                MultiEditItem { target: "return 1;".into(), replacement: "return 10;".into(), all: None },
                MultiEditItem { target: "return 2;".into(), replacement: "return 20;".into(), all: None },
            ],
            Some(dir.clone()),
        )
        .unwrap();
        assert_eq!(ok.appliques, 2);
        let after = athena_read("mod.js".into(), None, None, Some(dir)).unwrap();
        assert!(after.contenu.contains("return 10;") && after.contenu.contains("return 20;"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
