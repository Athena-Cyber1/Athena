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

fn attachments_dir() -> Result<PathBuf, String> {
    let base = conversations_path()?
        .parent()
        .ok_or_else(|| "Dossier ~/.athena introuvable".to_string())?
        .join("attachments");
    fs::create_dir_all(&base).map_err(|e| format!("Création ~/.athena/attachments impossible : {e}"))?;
    Ok(base)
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
        let p = attachments_dir()?.join(format!("{id}.txt"));
        fs::write(&p, contenu.as_bytes()).map_err(|e| format!("Sauvegarde pièce jointe impossible : {e}"))?;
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
