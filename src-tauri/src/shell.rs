use serde::Serialize;
use std::collections::HashSet;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::State;
use tokio::process::Command;
use tokio::sync::Mutex;

const MAX_OUT_BYTES: usize = 64 * 1024;

#[derive(Default)]
pub struct ShellState {
    pub active_pids: Arc<Mutex<HashSet<u32>>>,
}

#[derive(Serialize)]
pub struct ExecResult {
    pub ok: bool,
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
    pub duree_ms: u128,
    pub tronque: bool,
}

fn is_dangerous_command(cmd: &str) -> bool {
    let low = cmd.to_lowercase();
    let patterns = [
        "rm -rf /",
        "rm -rf /*",
        "format c:",
        "del /f /s /q c:\\",
        "rd /s /q c:\\",
        ":(){ :|:& };:",
    ];
    patterns.iter().any(|p| low.contains(p))
}

fn truncate_utf8(s: &[u8], limit: usize) -> (String, bool) {
    if s.len() <= limit {
        return (String::from_utf8_lossy(s).into_owned(), false);
    }
    let slice = &s[..limit];
    let mut out = String::from_utf8_lossy(slice).into_owned();
    out.push_str("\n… [sortie tronquée]");
    (out, true)
}

pub async fn run_shell_command(
    commande: &str,
    cwd: Option<&str>,
    timeout_ms: u64,
    active_pids: Option<Arc<Mutex<HashSet<u32>>>>,
) -> Result<ExecResult, String> {
    let cmd_str = commande.trim();
    if cmd_str.is_empty() {
        return Err("Commande vide".into());
    }
    if is_dangerous_command(cmd_str) {
        return Err("Commande bloquée par mesure de sécurité".into());
    }

    let workdir = cwd
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

    let t0 = Instant::now();

    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("powershell.exe");
        let wrapped = format!(
            "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; {}",
            cmd_str
        );
        c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &wrapped]);
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };

    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = Command::new("sh");
        c.args(["-lc", cmd_str]);
        c
    };

    cmd.current_dir(&workdir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let child = cmd.spawn().map_err(|e| format!("Lancement shell impossible : {e}"))?;
    let pid = child.id();
    if let (Some(p), Some(ref set)) = (pid, &active_pids) {
        set.lock().await.insert(p);
    }

    let dur = Duration::from_millis(timeout_ms.clamp(200, 180_000));
    let waited = tokio::time::timeout(dur, child.wait_with_output()).await;

    if let (Some(p), Some(ref set)) = (pid, &active_pids) {
        set.lock().await.remove(&p);
    }

    match waited {
        Ok(Ok(out)) => {
            let (stdout, t1) = truncate_utf8(&out.stdout, MAX_OUT_BYTES);
            let (stderr, t2) = truncate_utf8(&out.stderr, MAX_OUT_BYTES);
            let code = out.status.code().unwrap_or(-1);
            Ok(ExecResult {
                ok: code == 0,
                code,
                stdout,
                stderr,
                duree_ms: t0.elapsed().as_millis(),
                tronque: t1 || t2,
            })
        }
        Ok(Err(e)) => Err(format!("Erreur exécution : {e}")),
        Err(_) => Ok(ExecResult {
            ok: false,
            code: 124,
            stdout: String::new(),
            stderr: format!("Temps limite dépassé ({} ms)", timeout_ms),
            duree_ms: t0.elapsed().as_millis(),
            tronque: false,
        }),
    }
}

#[tauri::command]
pub async fn athena_exec(
    commande: String,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
    state: State<'_, ShellState>,
) -> Result<ExecResult, String> {
    run_shell_command(
        &commande,
        cwd.as_deref(),
        timeout_ms.unwrap_or(60_000),
        Some(state.active_pids.clone()),
    )
    .await
}

#[tauri::command]
pub async fn athena_run_file(
    chemin: String,
    test: Option<bool>,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
    state: State<'_, ShellState>,
) -> Result<ExecResult, String> {
    let abs = crate::fs_tools::resolve_path(cwd.as_deref(), &chemin);
    if !abs.is_file() {
        return Err(format!("Fichier introuvable : {}", abs.display()));
    }
    let ext = abs
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let mode_test = test.unwrap_or(false);
    let quoted = format!("\"{}\"", abs.to_string_lossy().replace('"', "\\\""));
    let cmd = match ext.as_str() {
        "py" => if mode_test { format!("python -m pytest -q {quoted}") } else { format!("python {quoted}") },
        "js" | "mjs" | "cjs" => if mode_test { format!("node --test {quoted}") } else { format!("node {quoted}") },
        "ts" => if mode_test { format!("bun test {quoted}") } else { format!("bun run {quoted}") },
        "rs" => if mode_test { "cargo test".into() } else { "cargo run".into() },
        "ps1" => format!("powershell -NoProfile -ExecutionPolicy Bypass -File {quoted}"),
        "sh" => format!("bash {quoted}"),
        _ => return Err(format!("Extension non exécutable : .{ext}")),
    };
    let parent = abs.parent().map(|p| p.to_string_lossy().into_owned());
    run_shell_command(
        &cmd,
        parent.as_deref(),
        timeout_ms.unwrap_or(60_000),
        Some(state.active_pids.clone()),
    )
    .await
}

#[derive(Serialize)]
pub struct KillResult {
    pub ok: bool,
    pub arrets: usize,
}

#[tauri::command]
pub async fn athena_kill(state: State<'_, ShellState>) -> Result<KillResult, String> {
    let pids: Vec<u32> = {
        let mut guard = state.active_pids.lock().await;
        let v: Vec<u32> = guard.iter().copied().collect();
        guard.clear();
        v
    };
    let mut killed = 0usize;
    for pid in pids {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(0x08000000)
                .output();
            killed += 1;
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = std::process::Command::new("kill")
                .args(["-9", &pid.to_string()])
                .output();
            killed += 1;
        }
    }
    Ok(KillResult { ok: true, arrets: killed })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_dangerous_commands() {
        assert!(is_dangerous_command("rm -rf /"));
        assert!(is_dangerous_command("FORMAT C:"));
        assert!(!is_dangerous_command("cargo test --quiet"));
    }
}
