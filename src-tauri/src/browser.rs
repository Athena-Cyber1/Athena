use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

const BROWSER_LABEL: &str = "athena-browser";

#[derive(Serialize)]
pub struct BrowserResult {
    pub ok: bool,
    pub url: String,
    pub natif: bool,
    pub message: String,
}

fn normalize_url(raw: &str) -> Result<tauri::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL vide".into());
    }
    let candidate = if trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("file://")
    {
        trimmed.to_string()
    } else if std::path::Path::new(trimmed).exists() {
        let p = trimmed.replace('\\', "/");
        if p.starts_with('/') {
            format!("file://{p}")
        } else {
            format!("file:///{p}")
        }
    } else {
        format!("https://{trimmed}")
    };
    tauri::Url::parse(&candidate).map_err(|e| format!("URL invalide : {e}"))
}

#[tauri::command]
pub fn browser_open(
    app: AppHandle,
    url: String,
    titre: Option<String>,
) -> Result<BrowserResult, String> {
    let parsed = normalize_url(&url)?;
    let final_url = parsed.to_string();

    if let Some(win) = app.get_webview_window(BROWSER_LABEL) {
        let _ = win.navigate(parsed);
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(BrowserResult {
            ok: true,
            url: final_url,
            natif: true,
            message: "Navigation effectuée dans WebView2 natif (60+ FPS)".into(),
        });
    }

    let title = titre.unwrap_or_else(|| format!("Athéna Navigateur — {}", url));
    WebviewWindowBuilder::new(&app, BROWSER_LABEL, WebviewUrl::External(parsed))
        .title(title)
        .inner_size(1120.0, 760.0)
        .min_inner_size(640.0, 480.0)
        .resizable(true)
        .center()
        .build()
        .map_err(|e| format!("Ouverture navigateur natif impossible : {e}"))?;

    Ok(BrowserResult {
        ok: true,
        url: final_url,
        natif: true,
        message: "Navigateur WebView2 natif ouvert (60+ FPS)".into(),
    })
}

#[tauri::command]
pub fn browser_eval(app: AppHandle, script: String) -> Result<bool, String> {
    let win = app
        .get_webview_window(BROWSER_LABEL)
        .ok_or_else(|| "Aucune fenêtre navigateur native ouverte".to_string())?;
    win.eval(&script)
        .map_err(|e| format!("Évaluation JS impossible : {e}"))?;
    Ok(true)
}

#[tauri::command]
pub fn browser_close(app: AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window(BROWSER_LABEL) {
        let _ = win.close();
        return Ok(true);
    }
    Ok(false)
}
