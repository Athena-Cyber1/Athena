use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const MAX_ATTACHMENTS_FILES: usize = 200;

fn conversations_path() -> Result<PathBuf, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .map_err(|_| "Répertoire utilisateur introuvable".to_string())?;
    let dir = home.join(".athena");
    fs::create_dir_all(&dir).map_err(|e| format!("Création ~/.athena impossible : {e}"))?;
    Ok(dir.join("conversations.json"))
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(|e| format!("Écriture tmp impossible : {e}"))?;
    // Sur Windows, fs::rename échoue parfois si la cible est verrouillée ou existe déjà
    if let Err(_) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(path);
        fs::rename(&tmp, path).map_err(|e| format!("Remplacement fichier impossible : {e}"))?;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct StorageSaveResult {
    pub ok: bool,
    pub octets: usize,
}

#[derive(Serialize, Debug, Clone)]
pub struct ConversationSearchHit {
    pub id: String,
    pub titre: String,
    pub extrait: String,
    pub score: usize,
    pub maj: i64,
}

#[tauri::command]
pub async fn storage_save_conversations(payload: String) -> Result<StorageSaveResult, String> {
    let bytes = payload.len();
    tokio::task::spawn_blocking(move || {
        let p = conversations_path()?;
        atomic_write(&p, payload.as_bytes())
    })
    .await
    .map_err(|e| format!("Erreur tâche stockage : {e}"))??;
    Ok(StorageSaveResult { ok: true, octets: bytes })
}

#[tauri::command]
pub async fn storage_load_conversations() -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let p = conversations_path()?;
        if !p.is_file() {
            return Ok(String::new());
        }
        fs::read_to_string(&p).map_err(|e| format!("Lecture conversations.json impossible : {e}"))
    })
    .await
    .map_err(|e| format!("Erreur tâche stockage : {e}"))?
}

fn floor_utf8_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn ceil_utf8_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}

fn search_conversations_in_json(raw: &str, query: &str, limit: usize) -> Vec<ConversationSearchHit> {
    let terms: Vec<String> = query
        .split_whitespace()
        .map(|t| t.trim().to_lowercase())
        .filter(|t| t.len() >= 2)
        .collect();
    if terms.is_empty() || raw.trim().is_empty() {
        return Vec::new();
    }
    let Ok(Value::Array(convos)) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let mut hits = Vec::new();
    for c in convos {
        let Some(id) = c.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let titre = c.get("titre").and_then(|v| v.as_str()).unwrap_or("Sans titre");
        let maj = c.get("maj").and_then(|v| v.as_i64()).unwrap_or(0);
        let titre_low = titre.to_lowercase();
        let mut score: usize = 0;
        let mut extrait = String::new();

        for term in &terms {
            if titre_low.contains(term) {
                score += 5;
            }
        }
        if let Some(msgs) = c.get("messages").and_then(|v| v.as_array()) {
            for m in msgs {
                let Some(content) = m.get("content").and_then(|v| v.as_str()) else {
                    continue;
                };
                let low = content.to_lowercase();
                let mut msg_hits = 0usize;
                for term in &terms {
                    if low.contains(term) {
                        msg_hits += 1;
                    }
                }
                if msg_hits > 0 {
                    score += msg_hits;
                    if extrait.is_empty() {
                        if let Some(first_term) = terms.iter().find(|t| low.contains(t.as_str())) {
                            if let Some(pos) = low.find(first_term.as_str()) {
                                let start = floor_utf8_boundary(content, pos.saturating_sub(45));
                                let end = ceil_utf8_boundary(content, (pos + first_term.len() + 95).min(content.len()));
                                extrait = content[start..end].replace('\n', " ").trim().to_string();
                            }
                        }
                    }
                }
            }
        }
        if score > 0 {
            if extrait.is_empty() {
                extrait = titre.to_string();
            }
            hits.push(ConversationSearchHit {
                id: id.to_string(),
                titre: titre.to_string(),
                extrait,
                score,
                maj,
            });
        }
    }
    hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| b.maj.cmp(&a.maj)));
    hits.truncate(limit.clamp(1, 50));
    hits
}

#[tauri::command]
pub async fn storage_search_conversations(
    query: String,
    limit: Option<usize>,
) -> Result<Vec<ConversationSearchHit>, String> {
    let lim = limit.unwrap_or(15);
    tokio::task::spawn_blocking(move || {
        let p = conversations_path()?;
        if !p.is_file() {
            return Ok(Vec::new());
        }
        let raw = fs::read_to_string(&p)
            .map_err(|e| format!("Lecture conversations.json impossible : {e}"))?;
        Ok(search_conversations_in_json(&raw, &query, lim))
    })
    .await
    .map_err(|e| format!("Erreur tâche recherche : {e}"))?
}

fn attachments_dir() -> Result<PathBuf, String> {
    let base = conversations_path()?
        .parent()
        .ok_or_else(|| "Dossier ~/.athena introuvable".to_string())?
        .join("attachments");
    fs::create_dir_all(&base).map_err(|e| format!("Création ~/.athena/attachments impossible : {e}"))?;
    Ok(base)
}

fn prune_attachments_dir(dir: &Path, max_files: usize) {
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<(PathBuf, SystemTime)> = rd
        .filter_map(|e| e.ok())
        .map(|e| {
            let p = e.path();
            let mtime = e
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            (p, mtime)
        })
        .filter(|(p, _)| p.extension().and_then(|s| s.to_str()) == Some("txt"))
        .collect();
    if entries.len() <= max_files {
        return;
    }
    entries.sort_by_key(|(_, t)| *t);
    let to_remove = entries.len() - max_files;
    for (p, _) in entries.into_iter().take(to_remove) {
        let _ = fs::remove_file(p);
    }
}

fn sanitize_id(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect()
}

#[tauri::command]
pub async fn storage_save_attachment(file_id: String, contenu: String) -> Result<bool, String> {
    let id = sanitize_id(&file_id);
    if id.is_empty() {
        return Err("file_id invalide".into());
    }
    tokio::task::spawn_blocking(move || {
        let dir = attachments_dir()?;
        let p = dir.join(format!("{id}.txt"));
        atomic_write(&p, contenu.as_bytes())?;
        prune_attachments_dir(&dir, MAX_ATTACHMENTS_FILES);
        Ok::<bool, String>(true)
    })
    .await
    .map_err(|e| format!("Erreur tâche pièce jointe : {e}"))?
}

#[tauri::command]
pub async fn storage_load_attachment(file_id: String) -> Result<Option<String>, String> {
    let id = sanitize_id(&file_id);
    if id.is_empty() {
        return Ok(None);
    }
    tokio::task::spawn_blocking(move || {
        let p = attachments_dir()?.join(format!("{id}.txt"));
        if !p.is_file() {
            return Ok(None);
        }
        fs::read_to_string(&p)
            .map(Some)
            .map_err(|e| format!("Lecture pièce jointe impossible : {e}"))
    })
    .await
    .map_err(|e| format!("Erreur tâche pièce jointe : {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_id_strips_path_traversal() {
        assert_eq!(sanitize_id("../../etc/passwd?foo=1"), "etcpasswdfoo1");
        assert_eq!(sanitize_id("att_2026-abc"), "att_2026-abc");
    }

    #[test]
    fn search_conversations_ranks_title_above_body() {
        let sample = r#"[
          {"id":"c1","titre":"Notes diverses","maj":100,"messages":[{"role":"user","content":"J'ai un bug de parser SSE"}]},
          {"id":"c2","titre":"Correction parser SSE","maj":90,"messages":[{"role":"user","content":"details"}]}
        ]"#;
        let hits = search_conversations_in_json(sample, "parser sse", 10);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].id, "c2");
        assert_eq!(hits[1].id, "c1");
        assert!(hits[1].extrait.contains("parser SSE"));
    }

    #[test]
    fn prune_attachments_keeps_newest_files() {
        let tmp = std::env::temp_dir().join(format!("athena_prune_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        for i in 0..5 {
            fs::write(tmp.join(format!("f{i}.txt")), format!("v{i}")).unwrap();
        }
        prune_attachments_dir(&tmp, 3);
        let remaining = fs::read_dir(&tmp).unwrap().count();
        let _ = fs::remove_dir_all(&tmp);
        assert_eq!(remaining, 3);
    }
}
