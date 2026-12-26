use serde::Serialize;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl};

const BROWSER_LABEL: &str = "athena-browser";

#[derive(Serialize)]
pub struct BrowserResult {
    pub ok: bool,
    pub url: String,
    pub natif: bool,
    pub embedded: bool,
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
pub async fn browser_open(
    app: AppHandle,
    url: String,
    x: Option<f64>,
    y: Option<f64>,
    w: Option<f64>,
    h: Option<f64>,
) -> Result<BrowserResult, String> {
    let parsed = normalize_url(&url)?;
    let final_url = parsed.to_string();

    let pos = LogicalPosition::new(x.unwrap_or(760.0).max(0.0), y.unwrap_or(86.0).max(0.0));
    let size = LogicalSize::new(w.unwrap_or(560.0).max(200.0), h.unwrap_or(720.0).max(200.0));

    /* Si le Child WebView2 natif existe déjà, on navigue + repositionne sans rien recréer. */
    if let Some(wv) = app.get_webview(BROWSER_LABEL) {
        let _ = wv.navigate(parsed);
        let _ = wv.set_position(pos);
        let _ = wv.set_size(size);
        let _ = wv.show();
        let _ = wv.set_focus();
        let _ = app.emit("athena:browser-url", BrowserUrlEvent { url: final_url.clone() });
        return Ok(BrowserResult {
            ok: true,
            url: final_url,
            natif: true,
            embedded: true,
            message: "Navigation effectuée dans WebView2 intégré (60-144 FPS)".into(),
        });
    }

    let main_win = app
        .get_window("main")
        .ok_or_else(|| "Fenêtre principale introuvable".to_string())?;

    let app_for_nav = app.clone();
    let builder = WebviewBuilder::new(BROWSER_LABEL, WebviewUrl::External(parsed))
        .on_navigation(move |nav_url| {
            let _ = app_for_nav.emit(
                "athena:browser-url",
                BrowserUrlEvent {
                    url: nav_url.to_string(),
                },
            );
            true
        });

    main_win
        .add_child(builder, pos, size)
        .map_err(|e| format!("Création WebView2 intégré impossible : {e}"))?;

    let _ = app.emit("athena:browser-url", BrowserUrlEvent { url: final_url.clone() });

    Ok(BrowserResult {
        ok: true,
        url: final_url,
        natif: true,
        embedded: true,
        message: "Navigateur WebView2 intégré ouvert (60-144 FPS)".into(),
    })
}

#[tauri::command]
pub async fn browser_set_bounds(
    app: AppHandle,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<bool, String> {
    if let Some(wv) = app.get_webview(BROWSER_LABEL) {
        if w >= 80.0 && h >= 80.0 {
            let _ = wv.set_position(LogicalPosition::new(x.max(0.0), y.max(0.0)));
            let _ = wv.set_size(LogicalSize::new(w, h));
        }
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub async fn browser_set_visible(app: AppHandle, visible: bool) -> Result<bool, String> {
    if let Some(wv) = app.get_webview(BROWSER_LABEL) {
        if visible {
            let _ = wv.show();
        } else {
            let _ = wv.hide();
        }
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub async fn browser_nav(app: AppHandle, action: String) -> Result<bool, String> {
    let Some(wv) = app.get_webview(BROWSER_LABEL) else {
        return Ok(false);
    };
    let js = match action.as_str() {
        "back" | "retour" => "window.history.back();",
        "forward" | "suivant" => "window.history.forward();",
        "reload" | "recharger" => "window.location.reload();",
        _ => return Err(format!("Action navigateur inconnue : {action}")),
    };
    wv.eval(js).map_err(|e| format!("Navigation impossible : {e}"))?;
    Ok(true)
}

#[tauri::command]
pub async fn browser_eval(app: AppHandle, script: String) -> Result<bool, String> {
    let wv = app
        .get_webview(BROWSER_LABEL)
        .ok_or_else(|| "Aucun navigateur natif ouvert".to_string())?;
    wv.eval(&script)
        .map_err(|e| format!("Évaluation JS impossible : {e}"))?;
    Ok(true)
}

#[tauri::command]
pub async fn browser_close(app: AppHandle) -> Result<bool, String> {
    if let Some(wv) = app.get_webview(BROWSER_LABEL) {
        let _ = wv.close();
        return Ok(true);
    }
    Ok(false)
}
