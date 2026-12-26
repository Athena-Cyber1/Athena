use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct McpServerConfig {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

#[derive(Debug, Deserialize)]
struct McpConfigFile {
    #[serde(rename = "mcpServers", default)]
    mcp_servers: HashMap<String, McpServerConfig>,
}

#[derive(Serialize)]
pub struct McpServerSummary {
    pub nom: String,
    pub command: String,
    pub args: Vec<String>,
    pub source: String,
}

fn load_all_servers(cwd: Option<&str>) -> Vec<(String, McpServerConfig, String)> {
    let mut map: HashMap<String, (McpServerConfig, String)> = HashMap::new();
    let mut paths: Vec<(PathBuf, String)> = Vec::new();
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        paths.push((PathBuf::from(home).join(".athena").join("mcp.json"), "global".into()));
    }
    if let Some(d) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        paths.push((PathBuf::from(d).join(".athena").join("mcp.json"), "projet".into()));
    }
    for (p, src) in paths {
        if let Ok(raw) = fs::read_to_string(&p) {
            if let Ok(cfg) = serde_json::from_str::<McpConfigFile>(&raw) {
                for (name, sc) in cfg.mcp_servers {
                    map.insert(name, (sc, src.clone()));
                }
            }
        }
    }
    let mut out: Vec<(String, McpServerConfig, String)> = map
        .into_iter()
        .map(|(k, (v, s))| (k, v, s))
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

async fn run_mcp_request(
    cfg: &McpServerConfig,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let mut cmd = Command::new(&cfg.command);
    cmd.args(&cfg.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    for (k, v) in &cfg.env {
        cmd.env(k, v);
    }
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Lancement serveur MCP « {} » impossible : {e}", cfg.command))?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "stdin MCP indisponible".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "stdout MCP indisponible".to_string())?;
    let mut reader = BufReader::new(stdout).lines();

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "athena-desktop", "version": env!("CARGO_PKG_VERSION") }
        }
    });
    let notif = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" });
    let call_req = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": method,
        "params": params
    });

    let payload = format!("{init_req}\n{notif}\n{call_req}\n");
    stdin
        .write_all(payload.as_bytes())
        .await
        .map_err(|e| format!("Écriture stdin MCP impossible : {e}"))?;
    let _ = stdin.flush().await;
    drop(stdin);

    let result = tokio::time::timeout(std::time::Duration::from_secs(15), async {
        while let Ok(Some(line)) = reader.next_line().await {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
                if v.get("id") == Some(&json!(2)) {
                    if let Some(err) = v.get("error") {
                        return Err(format!("Erreur MCP : {err}"));
                    }
                    return Ok(v.get("result").cloned().unwrap_or(Value::Null));
                }
            }
        }
        Err("Le serveur MCP s'est fermé avant de répondre".to_string())
    })
    .await
    .map_err(|_| "Délai dépassé serveur MCP (15 s)".to_string())?;

    let _ = child.kill().await;
    result
}

#[tauri::command]
pub fn mcp_list_servers(cwd: Option<String>) -> Vec<McpServerSummary> {
    load_all_servers(cwd.as_deref())
        .into_iter()
        .map(|(nom, cfg, source)| McpServerSummary {
            nom,
            command: cfg.command,
            args: cfg.args,
            source,
        })
        .collect()
}

#[tauri::command]
pub async fn mcp_list_tools(server: String, cwd: Option<String>) -> Result<Value, String> {
    let servers = load_all_servers(cwd.as_deref());
    let (_, cfg, _) = servers
        .into_iter()
        .find(|(n, _, _)| n == &server)
        .ok_or_else(|| format!("Serveur MCP introuvable : {server}"))?;
    run_mcp_request(&cfg, "tools/list", json!({})).await
}

#[tauri::command]
pub async fn mcp_call_tool(
    server: String,
    tool: String,
    arguments: Option<Value>,
    cwd: Option<String>,
) -> Result<Value, String> {
    let servers = load_all_servers(cwd.as_deref());
    let (_, cfg, _) = servers
        .into_iter()
        .find(|(n, _, _)| n == &server)
        .ok_or_else(|| format!("Serveur MCP introuvable : {server}"))?;
    run_mcp_request(
        &cfg,
        "tools/call",
        json!({ "name": tool, "arguments": arguments.unwrap_or_else(|| json!({})) }),
    )
    .await
}
