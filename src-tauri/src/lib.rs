pub mod browser;
pub mod docs_extract;
pub mod fs_tools;
pub mod mcp;
pub mod memory;
pub mod node_runtime;
pub mod orchestrator;
pub mod preview_server;
pub mod pty;
pub mod repo_map;
pub mod shell;
pub mod storage;

use serde::Serialize;

#[derive(Serialize)]
pub struct HealthInfo {
    pub ok: bool,
    pub mode: &'static str,
    pub runtime: &'static str,
    pub version: &'static str,
    pub os: &'static str,
}

#[tauri::command]
fn athena_health() -> HealthInfo {
    HealthInfo {
        ok: true,
        mode: "tauri-rust",
        runtime: "rust",
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let node_rt = node_runtime::NodeRuntimeState::default();
    node_rt.bootstrap();
    let node_rt_exit = node_rt.clone();

    let app = tauri::Builder::default()
        .manage(shell::ShellState::default())
        .manage(pty::PtyManager::default())
        .manage(orchestrator::OrchestratorState::default())
        .manage(node_rt)
        .invoke_handler(tauri::generate_handler![
            athena_health,
            fs_tools::athena_read,
            fs_tools::athena_list,
            fs_tools::athena_write,
            fs_tools::athena_patch,
            fs_tools::athena_grep,
            fs_tools::athena_search_files,
            fs_tools::athena_outline,
            fs_tools::athena_multi_edit,
            fs_tools::athena_checkpoint_revert,
            fs_tools::athena_pick_folder,
            repo_map::athena_repo_map,
            docs_extract::athena_read_binary,
            mcp::mcp_list_servers,
            mcp::mcp_list_tools,
            mcp::mcp_call_tool,
            shell::athena_exec,
            shell::athena_run_file,
            shell::athena_kill,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            memory::memory_read,
            memory::memory_write,
            browser::browser_open,
            browser::browser_set_bounds,
            browser::browser_set_visible,
            browser::browser_nav,
            browser::browser_eval,
            browser::browser_eval_json,
            browser::browser_capture,
            browser::browser_close,
            storage::storage_save_conversations,
            storage::storage_load_conversations,
            storage::storage_search_conversations,
            storage::storage_save_attachment,
            storage::storage_load_attachment,
            orchestrator::bg_spawn,
            orchestrator::bg_list,
            orchestrator::bg_cancel,
        ])
        .build(tauri::generate_context!())
        .expect("Erreur fatale lors de la construction d'Athéna Desktop (Rust)");

    app.run(move |_handle, event| {
        if let tauri::RunEvent::Exit = event {
            node_rt_exit.shutdown();
        }
    });
}
