use serde::Serialize;
use std::fs;
use std::path::PathBuf;

const MAX_MEMORY_BYTES: usize = 128 * 1024;

#[derive(Serialize)]
pub struct MemoryReadResult {
    pub ok: bool,
    pub existe: bool,
    pub chemin: String,
    pub contenu: String,
    pub dossier: String,
}

#[derive(Serialize)]
pub struct MemoryWriteResult {
    pub ok: bool,
    pub chemin: String,
    pub octets: usize,
}

fn resolve_dir(cwd: Option<&str>) -> PathBuf {
    cwd.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

#[tauri::command]
pub fn memory_read(cwd: Option<String>) -> Result<MemoryReadResult, String> {
    let dir = resolve_dir(cwd.as_deref());
    let primary = dir.join("ATHENA.md");
    let alt = dir.join(".athena").join("ATHENA.md");
    let chosen = if primary.is_file() {
        primary
    } else if alt.is_file() {
        alt
    } else {
        primary
    };

    if !chosen.is_file() {
        return Ok(MemoryReadResult {
            ok: true,
            existe: false,
            chemin: chosen.to_string_lossy().into_owned(),
            contenu: String::new(),
            dossier: dir.to_string_lossy().into_owned(),
        });
    }

    let raw = fs::read_to_string(&chosen).map_err(|e| format!("Lecture ATHENA.md impossible : {e}"))?;
    let trimmed = if raw.len() > MAX_MEMORY_BYTES {
        raw.chars().take(MAX_MEMORY_BYTES).collect()
    } else {
        raw
    };

    Ok(MemoryReadResult {
        ok: true,
        existe: true,
        chemin: chosen.to_string_lossy().into_owned(),
        contenu: trimmed,
        dossier: dir.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub fn memory_write(cwd: Option<String>, contenu: String) -> Result<MemoryWriteResult, String> {
    if contenu.len() > MAX_MEMORY_BYTES {
        return Err("Mémoire ATHENA.md trop volumineuse (> 128 Ko)".into());
    }
    let dir = resolve_dir(cwd.as_deref());
    let target = dir.join("ATHENA.md");
    fs::write(&target, &contenu).map_err(|e| format!("Écriture ATHENA.md impossible : {e}"))?;
    Ok(MemoryWriteResult {
        ok: true,
        chemin: target.to_string_lossy().into_owned(),
        octets: contenu.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_roundtrip() {
        let tmp = std::env::temp_dir().join(format!("athena_mem_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let d = tmp.to_string_lossy().into_owned();

        let r0 = memory_read(Some(d.clone())).unwrap();
        assert!(!r0.existe);

        let w = memory_write(Some(d.clone()), "# Projet Test\n- Stack: Rust\n".into()).unwrap();
        assert!(w.ok);

        let r1 = memory_read(Some(d)).unwrap();
        assert!(r1.existe);
        assert!(r1.contenu.contains("Stack: Rust"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
