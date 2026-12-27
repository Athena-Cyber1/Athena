use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use uuid::Uuid;

#[derive(Clone, Serialize)]
pub struct BgTaskInfo {
    pub id: String,
    pub label: String,
    pub commande: String,
    pub status: String, // "running" | "done" | "error" | "cancelled"
    pub code: Option<i32>,
    pub output: String,
    pub started_at: u64,
    pub duree_ms: u128,
}

struct BgEntry {
    info: BgTaskInfo,
    handle: Option<JoinHandle<()>>,
}

#[derive(Default)]
pub struct OrchestratorState {
    tasks: Arc<Mutex<HashMap<String, BgEntry>>>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub async fn bg_spawn(
    app: AppHandle,
    state: State<'_, OrchestratorState>,
    label: Option<String>,
    commande: String,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<BgTaskInfo, String> {
    let id = Uuid::new_v4().to_string();
    let title = label
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| commande.chars().take(48).collect());
    let info = BgTaskInfo {
        id: id.clone(),
        label: title,
        commande: commande.clone(),
        status: "running".into(),
        code: None,
        output: String::new(),
        started_at: now_ms(),
        duree_ms: 0,
    };

    let tasks_arc = state.tasks.clone();
    let id_clone = id.clone();
    let app_clone = app.clone();
    let timeout = timeout_ms.unwrap_or(180_000);

    let handle = tokio::spawn(async move {
        let t0 = Instant::now();
        let res = crate::shell::run_shell_command(&commande, cwd.as_deref(), timeout, None).await;
        let updated = {
            let mut guard = tasks_arc.lock().await;
            if let Some(entry) = guard.get_mut(&id_clone) {
                if entry.info.status != "cancelled" {
                    entry.info.duree_ms = t0.elapsed().as_millis();
                    match res {
                        Ok(r) => {
                            entry.info.code = Some(r.code);
                            entry.info.status = if r.ok { "done".into() } else { "error".into() };
                            let mut combined = r.stdout;
                            if !r.stderr.is_empty() {
                                if !combined.is_empty() {
                                    combined.push('\n');
                                }
                                combined.push_str(&r.stderr);
                            }
                            entry.info.output = combined;
                        }
                        Err(e) => {
                            entry.info.status = "error".into();
                            entry.info.output = e;
                        }
                    }
                }
                entry.handle = None;
                Some(entry.info.clone())
            } else {
                None
            }
        };
        if let Some(snapshot) = updated {
            let _ = app_clone.emit("athena:task-update", snapshot);
        }
    });

    {
        let mut guard = state.tasks.lock().await;
        guard.insert(
            id.clone(),
            BgEntry {
                info: info.clone(),
                handle: Some(handle),
            },
        );
    }

    let _ = app.emit("athena:task-update", info.clone());
    Ok(info)
}

#[tauri::command]
pub async fn bg_list(state: State<'_, OrchestratorState>) -> Result<Vec<BgTaskInfo>, String> {
    let guard = state.tasks.lock().await;
    let mut list: Vec<BgTaskInfo> = guard.values().map(|e| e.info.clone()).collect();
    list.sort_by_key(|x| std::cmp::Reverse(x.started_at));
    Ok(list)
}

#[tauri::command]
pub async fn bg_cancel(
    app: AppHandle,
    state: State<'_, OrchestratorState>,
    id: String,
) -> Result<bool, String> {
    let updated = {
        let mut guard = state.tasks.lock().await;
        if let Some(entry) = guard.get_mut(&id) {
            if let Some(h) = entry.handle.take() {
                h.abort();
            }
            entry.info.status = "cancelled".into();
            Some(entry.info.clone())
        } else {
            None
        }
    };
    if let Some(snapshot) = updated {
        let _ = app.emit("athena:task-update", snapshot);
        return Ok(true);
    }
    Ok(false)
}
