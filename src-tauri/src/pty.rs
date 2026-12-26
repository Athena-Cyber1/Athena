use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
}

#[derive(Default)]
pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
}

#[derive(Clone, Serialize)]
struct PtyDataEvent {
    id: String,
    data: String,
}

#[derive(Clone, Serialize)]
struct PtyExitEvent {
    id: String,
    code: i32,
}

#[derive(Serialize)]
pub struct PtySpawnResult {
    pub ok: bool,
    pub id: String,
    pub shell: String,
    pub cwd: String,
}

#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    state: State<'_, PtyManager>,
    cwd: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
) -> Result<PtySpawnResult, String> {
    let pty_system = native_pty_system();
    let size = PtySize {
        rows: rows.unwrap_or(28).clamp(8, 200),
        cols: cols.unwrap_or(100).clamp(20, 400),
        pixel_width: 0,
        pixel_height: 0,
    };
    let pair = pty_system
        .openpty(size)
        .map_err(|e| format!("Ouverture PTY impossible : {e}"))?;

    #[cfg(target_os = "windows")]
    let shell_bin = "powershell.exe".to_string();
    #[cfg(not(target_os = "windows"))]
    let shell_bin = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());

    let mut cmd = CommandBuilder::new(&shell_bin);
    #[cfg(target_os = "windows")]
    {
        cmd.arg("-NoLogo");
    }

    let workdir = cwd
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && std::path::Path::new(s).is_dir())
        .map(str::to_string)
        .unwrap_or_else(|| {
            std::env::current_dir()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|_| ".".into())
        });
    cmd.cwd(&workdir);

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Spawn shell PTY impossible : {e}"))?;
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Clone reader PTY impossible : {e}"))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("Writer PTY impossible : {e}"))?;

    let id = Uuid::new_v4().to_string();
    {
        let mut map = state.sessions.lock().map_err(|_| "Verrou PTY corrompu")?;
        map.insert(
            id.clone(),
            PtySession {
                master: pair.master,
                writer,
                child,
            },
        );
    }

    let id_thread = id.clone();
    let sessions_ref = state.sessions.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let chunk = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let _ = app.emit(
                        "athena:pty-data",
                        PtyDataEvent {
                            id: id_thread.clone(),
                            data: chunk,
                        },
                    );
                }
                Err(_) => break,
            }
        }
        if let Ok(mut map) = sessions_ref.lock() {
            map.remove(&id_thread);
        }
        let _ = app.emit(
            "athena:pty-exit",
            PtyExitEvent {
                id: id_thread,
                code: 0,
            },
        );
    });

    Ok(PtySpawnResult {
        ok: true,
        id,
        shell: shell_bin,
        cwd: workdir,
    })
}

#[tauri::command]
pub fn pty_write(state: State<'_, PtyManager>, id: String, data: String) -> Result<bool, String> {
    let mut map = state.sessions.lock().map_err(|_| "Verrou PTY corrompu")?;
    let session = map.get_mut(&id).ok_or_else(|| "Session PTY introuvable".to_string())?;
    session
        .writer
        .write_all(data.as_bytes())
        .and_then(|_| session.writer.flush())
        .map_err(|e| format!("Écriture PTY impossible : {e}"))?;
    Ok(true)
}

#[tauri::command]
pub fn pty_resize(
    state: State<'_, PtyManager>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<bool, String> {
    let map = state.sessions.lock().map_err(|_| "Verrou PTY corrompu")?;
    let session = map.get(&id).ok_or_else(|| "Session PTY introuvable".to_string())?;
    session
        .master
        .resize(PtySize {
            rows: rows.clamp(8, 200),
            cols: cols.clamp(20, 400),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Resize PTY impossible : {e}"))?;
    Ok(true)
}

#[tauri::command]
pub fn pty_kill(state: State<'_, PtyManager>, id: String) -> Result<bool, String> {
    let mut map = state.sessions.lock().map_err(|_| "Verrou PTY corrompu")?;
    if let Some(mut session) = map.remove(&id) {
        let _ = session.child.kill();
        return Ok(true);
    }
    Ok(false)
}
