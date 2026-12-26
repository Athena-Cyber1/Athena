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
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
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

/// Vérification syntaxique rapide post-édition (Edit -> Check -> Self-Heal).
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
    if matches!(ext.as_str(), "js" | "cjs" | "mjs") {
        let mut cmd = std::process::Command::new("node");
        cmd.arg("--check").arg(abs);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                return (Some(true), None);
            }
            let err = String::from_utf8_lossy(&out.stderr).trim().chars().take(400).collect();
            return (Some(false), Some(err));
        }
    }
    if ext == "py" {
        let mut cmd = std::process::Command::new("python");
        cmd.args(["-m", "py_compile"]).arg(abs);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                return (Some(true), None);
            }
            let err = String::from_utf8_lossy(&out.stderr).trim().chars().take(400).collect();
            return (Some(false), Some(err));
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
    Ok(WriteResult {
        ok: true,
        chemin: abs.to_string_lossy().into_owned(),
        octets: contenu.len(),
        lignes: contenu.lines().count(),
        checkpoint: true,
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
    pub syntaxe_ok: Option<bool>,
    pub syntaxe_erreur: Option<String>,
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
    for b in ops {
        if b.old.is_empty() {
            continue;
        }
        if let Some(idx) = text.find(&b.old) {
            text.replace_range(idx..(idx + b.old.len()), &b.new);
            applied += 1;
        } else {
            return Err("Extrait introuvable dans le fichier cible".into());
        }
    }
    fs::write(&abs, &text).map_err(|e| format!("Écriture impossible : {e}"))?;
    let (syntaxe_ok, syntaxe_erreur) = post_edit_syntax_check(&abs, &text);
    Ok(PatchResult {
        ok: true,
        chemin: abs.to_string_lossy().into_owned(),
        appliques: applied,
        octets: text.len(),
        checkpoint: true,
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

        let rd2 = athena_read("hello.txt".into(), None, None, Some(dir)).unwrap();
        assert!(rd2.contenu.contains("LINE_TWO"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
