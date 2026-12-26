use serde::Serialize;
use std::fs;
use std::path::PathBuf;

fn conversations_path() -> Result<PathBuf, String> {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .map_err(|_| "Répertoire utilisateur introuvable".to_string())?;
    let dir = home.join(".athena");
    fs::create_dir_all(&dir).map_err(|e| format!("Création ~/.athena impossible : {e}"))?;
    Ok(dir.join("conversations.json"))
}

#[derive(Serialize)]
pub struct StorageSaveResult {
    pub ok: bool,
    pub octets: usize,
}

#[tauri::command]
pub async fn storage_save_conversations(payload: String) -> Result<StorageSaveResult, String> {
    let bytes = payload.len();
    tokio::task::spawn_blocking(move || {
        let p = conversations_path()?;
        let tmp = p.with_extension("json.tmp");
        fs::write(&tmp, &payload).map_err(|e| format!("Écriture tmp impossible : {e}"))?;
        fs::rename(&tmp, &p).map_err(|e| format!("Remplacement conversations.json impossible : {e}"))?;
        Ok::<(), String>(())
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
