use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const BROWSER_LABEL: &str = "athena-browser";

#[derive(Serialize)]
pub struct BrowserResult {
    pub ok: bool,
    pub url: String,
    pub natif: bool,
    pub message: String,
}

#[derive(Clone, Serialize)]
struct BrowserUrlEvent {
    url: String,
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
pub async fn browser_open(app: AppHandle, url: String) -> Result<BrowserResult, String> {
    let parsed = normalize_url(&url)?;
    let final_url = parsed.to_string();

    if let Some(win) = app.get_webview_window(BROWSER_LABEL) {
        win.navigate(parsed)
            .map_err(|e| format!("Navigation impossible : {e}"))?;
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit("athena:browser-url", BrowserUrlEvent { url: final_url.clone() });
        return Ok(BrowserResult {
            ok: true,
            url: final_url,
            natif: true,
            message: "Page ouverte dans le navigateur natif WebView2".into(),
        });
    }

    let app_for_nav = app.clone();
    let builder = WebviewWindowBuilder::new(&app, BROWSER_LABEL, WebviewUrl::External(parsed))
        .title("Athéna — Navigateur")
        .inner_size(1080.0, 760.0)
        .min_inner_size(520.0, 400.0)
        .resizable(true)
        .center()
        .focused(true)
        .on_navigation(move |nav_url| {
            let _ = app_for_nav.emit(
                "athena:browser-url",
                BrowserUrlEvent {
                    url: nav_url.to_string(),
                },
            );
            true
        });

    builder
        .build()
        .map_err(|e| format!("Création fenêtre navigateur impossible : {e}"))?;

    let _ = app.emit("athena:browser-url", BrowserUrlEvent { url: final_url.clone() });

    Ok(BrowserResult {
        ok: true,
        url: final_url,
        natif: true,
        message: "Navigateur natif WebView2 ouvert (60-144 FPS)".into(),
    })
}

#[tauri::command]
pub async fn browser_focus(app: AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window(BROWSER_LABEL) {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub async fn browser_nav(app: AppHandle, action: String) -> Result<bool, String> {
    let Some(win) = app.get_webview_window(BROWSER_LABEL) else {
        return Ok(false);
    };
    let js = match action.as_str() {
        "back" | "retour" => "window.history.back();",
        "forward" | "suivant" => "window.history.forward();",
        "reload" | "recharger" => "window.location.reload();",
        _ => return Err(format!("Action navigateur inconnue : {action}")),
    };
    win.eval(js).map_err(|e| format!("Navigation impossible : {e}"))?;
    let _ = win.set_focus();
    Ok(true)
}

#[tauri::command]
pub async fn browser_eval(app: AppHandle, script: String) -> Result<bool, String> {
    let win = app
        .get_webview_window(BROWSER_LABEL)
        .ok_or_else(|| "Aucun navigateur natif ouvert".to_string())?;
    win.eval(&script)
        .map_err(|e| format!("Évaluation JS impossible : {e}"))?;
    Ok(true)
}

#[tauri::command]
pub async fn browser_close(app: AppHandle) -> Result<bool, String> {
    if let Some(win) = app.get_webview_window(BROWSER_LABEL) {
        let _ = win.close();
        return Ok(true);
    }
    Ok(false)
}
