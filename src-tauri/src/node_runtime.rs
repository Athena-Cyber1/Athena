use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
#[cfg(debug_assertions)]
use std::time::Instant;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Gère le cycle de vie des processus Node lancés automatiquement par le binaire Athéna
/// (zéro fenêtre console, zéro commande manuelle utilisateur, arrêt propre à la fermeture).
#[derive(Clone, Default)]
pub struct NodeRuntimeState {
    children: Arc<Mutex<Vec<u32>>>,
}

impl NodeRuntimeState {
    /// Démarre automatiquement les services Node nécessaires avant l'affichage de la fenêtre.
    /// - Toujours : lance `local-agent --auto` (:3020) en arrière-plan si absent.
    /// - En mode debug (devUrl = http://localhost:3000) : lance Next.js (:3000) si absent
    ///   et attend qu'il écoute avant d'ouvrir la fenêtre WebView.
    pub fn bootstrap(&self) {
        let Some(root) = find_project_root() else {
            return;
        };

        // 1. Agent local Node (:3020) — silencieux et non bloquant
        let agent_script = root.join("mini-services").join("local-agent").join("index.js");
        if agent_script.is_file() && !is_port_open(3020) {
            if let Some(child) = spawn_node_hidden(
                &root,
                &[agent_script.to_string_lossy().as_ref(), "--auto"],
            ) {
                self.track(child);
            }
        }

        // 2. Serveur Next.js (:3000) — requis en build debug (devUrl = http://localhost:3000)
        #[cfg(debug_assertions)]
        {
            if !is_port_open(3000) {
                let prepare = root.join("tools").join("prepare-assets.js");
                if prepare.is_file() {
                    let _ = run_node_hidden_sync(&root, &[prepare.to_string_lossy().as_ref()]);
                }
                let next_bin = root
                    .join("node_modules")
                    .join("next")
                    .join("dist")
                    .join("bin")
                    .join("next");
                if next_bin.is_file() {
                    if let Some(child) = spawn_node_hidden(
                        &root,
                        &[next_bin.to_string_lossy().as_ref(), "dev", "-p", "3000"],
                    ) {
                        self.track(child);
                        wait_for_port(3000, Duration::from_secs(25));
                    }
                }
            }
        }
    }

    fn track(&self, child: Child) {
        let pid = child.id();
        if let Ok(mut list) = self.children.lock() {
            list.push(pid);
        }
        // On laisse tourner le processus enfant jusqu'à shutdown()
        std::mem::forget(child);
    }

    /// Arrête proprement uniquement les processus Node lancés par cette instance d'Athéna.
    pub fn shutdown(&self) {
        let pids: Vec<u32> = {
            let Ok(mut list) = self.children.lock() else {
                return;
            };
            std::mem::take(&mut *list)
        };
        for pid in pids {
            kill_process_tree(pid);
        }
    }
}

fn is_valid_root(dir: &Path) -> bool {
    dir.join("package.json").is_file() && dir.join("docs").join("index.html").is_file()
}

pub fn find_project_root() -> Option<PathBuf> {
    // 1. Dossier courant
    if let Ok(cwd) = std::env::current_dir() {
        if is_valid_root(&cwd) {
            return Some(cwd);
        }
        if let Some(parent) = cwd.parent() {
            if is_valid_root(parent) {
                return Some(parent.to_path_buf());
            }
        }
    }

    // 2. Remontée depuis le binaire exécutable (ex. src-tauri/target/{debug,release}/athena-desktop.exe)
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent();
        for _ in 0..5 {
            if let Some(dir) = cur {
                if is_valid_root(dir) {
                    return Some(dir.to_path_buf());
                }
                cur = dir.parent();
            } else {
                break;
            }
        }
    }

    // 3. Repli compile-time (fonctionne même lancé depuis un raccourci Bureau)
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(parent) = manifest_dir.parent() {
        if is_valid_root(parent) {
            return Some(parent.to_path_buf());
        }
    }

    None
}

fn is_port_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(120)).is_ok()
}

#[cfg(debug_assertions)]
fn wait_for_port(port: u16, max_wait: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < max_wait {
        if is_port_open(port) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    false
}

fn resolve_node_binary() -> String {
    #[cfg(target_os = "windows")]
    {
        for candidate in [
            r"C:\Program Files\nodejs\node.exe",
            r"C:\Program Files (x86)\nodejs\node.exe",
        ] {
            if Path::new(candidate).is_file() {
                return candidate.to_string();
            }
        }
        "node.exe".to_string()
    }
    #[cfg(not(target_os = "windows"))]
    {
        "node".to_string()
    }
}

fn spawn_node_hidden(cwd: &Path, args: &[&str]) -> Option<Child> {
    let node_bin = resolve_node_binary();
    let mut cmd = Command::new(&node_bin);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn().ok()
}

#[cfg(debug_assertions)]
fn run_node_hidden_sync(cwd: &Path, args: &[&str]) -> bool {
    let node_bin = resolve_node_binary();
    let mut cmd = Command::new(&node_bin);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

fn kill_process_tree(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .output();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locates_athena_project_root() {
        let root = find_project_root();
        assert!(root.is_some(), "La racine du projet Athéna doit être détectée");
        let r = root.unwrap();
        assert!(r.join("package.json").is_file());
        assert!(r.join("docs").join("index.html").is_file());
    }
}
