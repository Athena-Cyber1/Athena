use regex::Regex;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use walkdir::WalkDir;

use crate::fs_tools::resolve_path;

#[derive(Serialize, Clone)]
pub struct RepoMapResult {
    pub ok: bool,
    pub dossier: String,
    pub fichiers_total: usize,
    pub carte: String,
    pub duree_ms: u128,
}

struct CachedMap {
    cwd: String,
    at: Instant,
    result: RepoMapResult,
}

static MAP_CACHE: OnceLock<Mutex<Option<CachedMap>>> = OnceLock::new();

fn extract_symbols(ext: &str, content: &str) -> Vec<String> {
    let pattern = match ext {
        "rs" => r"(?m)^[ \t]*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|mod)\s+([A-Za-z_][A-Za-z0-9_]*)",
        "js" | "cjs" | "mjs" | "ts" | "tsx" | "jsx" => {
            r"(?m)^[ \t]*(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type)\s+([A-Za-z_$][A-Za-z0-9_$]*)"
        }
        "py" => r"(?m)^[ \t]*(?:async\s+)?(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)",
        "go" => r"(?m)^[ \t]*(?:func(?:\s*\([^)]*\))?|type)\s+([A-Za-z_][A-Za-z0-9_]*)",
        _ => return Vec::new(),
    };
    let Ok(rx) = Regex::new(pattern) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for cap in rx.captures_iter(content) {
        if let Some(m) = cap.get(1) {
            let name = m.as_str().to_string();
            if seen.insert(name.clone()) {
                out.push(name);
                if out.len() >= 10 {
                    break;
                }
            }
        }
    }
    out
}

/// Génère une Repo Map compacte (~700 tokens max) du projet actif :
/// arborescence des fichiers clés + symboles principaux (fonctions/classes/structs).
/// Mis en cache 15 secondes par dossier pour une latence quasi nulle.
#[tauri::command]
pub fn athena_repo_map(cwd: Option<String>, force: Option<bool>) -> Result<RepoMapResult, String> {
    let abs: PathBuf = resolve_path(cwd.as_deref(), ".");
    let cwd_key = abs.to_string_lossy().into_owned();

    if !force.unwrap_or(false) {
        if let Ok(guard) = MAP_CACHE.get_or_init(|| Mutex::new(None)).lock() {
            if let Some(ref c) = *guard {
                if c.cwd == cwd_key && c.at.elapsed() < Duration::from_secs(15) {
                    return Ok(c.result.clone());
                }
            }
        }
    }

    let t0 = Instant::now();
    let skip: HashSet<&str> = [
        "node_modules", ".git", "target", ".next", "dist", "build", "__pycache__", ".venv",
        "vendor", "coverage", ".turbo",
    ]
    .into_iter()
    .collect();

    let mut lines: Vec<String> = Vec::new();
    let mut total_files = 0usize;

    for entry in WalkDir::new(&abs)
        .max_depth(5)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let n = e.file_name().to_string_lossy();
            !skip.contains(n.as_ref())
        })
        .flatten()
    {
        if t0.elapsed().as_millis() > 400 {
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        total_files += 1;
        if lines.len() >= 65 {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(&abs)
            .unwrap_or(entry.path())
            .to_string_lossy()
            .replace('\\', "/");
        let ext = entry
            .path()
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        let meta_len = entry.metadata().map(|m| m.len()).unwrap_or(0);
        if meta_len > 0 && meta_len <= 250_000 && matches!(ext.as_str(), "rs" | "js" | "cjs" | "mjs" | "ts" | "tsx" | "jsx" | "py" | "go") {
            if let Ok(txt) = fs::read_to_string(entry.path()) {
                let syms = extract_symbols(&ext, &txt);
                if !syms.is_empty() {
                    lines.push(format!("- {rel}  [{}]", syms.join(", ")));
                    continue;
                }
            }
        }
        lines.push(format!("- {rel}"));
    }

    let mut carte = format!(
        "CARTE DU PROJET ({total_files} fichiers analysés dans {cwd_key}) :\n{}",
        lines.join("\n")
    );
    if carte.len() > 3600 {
        carte.truncate(3600);
        carte.push_str("\n…");
    }

    let res = RepoMapResult {
        ok: true,
        dossier: cwd_key.clone(),
        fichiers_total: total_files,
        carte,
        duree_ms: t0.elapsed().as_millis(),
    };

    if let Ok(mut guard) = MAP_CACHE.get_or_init(|| Mutex::new(None)).lock() {
        *guard = Some(CachedMap {
            cwd: cwd_key,
            at: Instant::now(),
            result: res.clone(),
        });
    }

    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_rust_and_js_symbols() {
        let rs = extract_symbols("rs", "pub async fn browser_open() {}\nstruct Config {}");
        assert!(rs.contains(&"browser_open".to_string()));
        assert!(rs.contains(&"Config".to_string()));
        let js = extract_symbols("js", "export async function renderView() {}\nclass Harness {}");
        assert!(js.contains(&"renderView".to_string()));
        assert!(js.contains(&"Harness".to_string()));
    }
}
