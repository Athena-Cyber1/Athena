use serde::Serialize;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl};

const BROWSER_LABEL: &str = "athena-browser";

static LAST_BOUNDS: OnceLock<Mutex<Option<(f64, f64, f64, f64)>>> = OnceLock::new();

fn last_bounds() -> &'static Mutex<Option<(f64, f64, f64, f64)>> {
    LAST_BOUNDS.get_or_init(|| Mutex::new(None))
}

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

/// Sous Windows, `wry` crée les WebView enfants sans `WS_CLIPSIBLINGS`, et
/// DirectComposition peut laisser la WebView `main` (plein écran) masquer ou
/// intercepter les clics de la WebView enfant `athena-browser`.
///
/// Solution Win32 garantie (zéro seconde fenêtre) :
/// 1. Ajouter `WS_CLIPSIBLINGS` sur les deux HWNDs conteneurs.
/// 2. Découper une région exacte (`SetWindowRgn` avec `RGN_DIFF`) dans `main`
///    au rectangle physique de `#navigateur-corps` quand le navigateur est
///    visible — et restaurer `SetWindowRgn(hwnd, NULL, 1)` dès qu'il est masqué
///    ou fermé.
/// 3. Placer `athena-browser` en tête du Z-order (`HWND_TOP`).
#[cfg(windows)]
fn apply_win32_layout(app: &AppHandle, hole_logical: Option<(f64, f64, f64, f64)>) {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        CombineRgn, CreateRectRgn, DeleteObject, SetWindowRgn, RGN_DIFF,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_STYLE, HWND_TOP,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, WS_CLIPSIBLINGS,
    };

    let scale = app
        .get_window("main")
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0);

    let hole_phys = hole_logical.map(|(x, y, w, h)| {
        let l = (x * scale).round() as i32;
        let t = (y * scale).round() as i32;
        let r = ((x + w) * scale).round() as i32;
        let b = ((y + h) * scale).round() as i32;
        (l, t, r, b)
    });

    if let Some(main_wv) = app.get_webview("main") {
        let _ = main_wv.with_webview(move |platform_wv| unsafe {
            let mut raw_hwnd = std::mem::zeroed();
            if platform_wv.controller().ParentWindow(&mut raw_hwnd).is_ok() {
                let hwnd = raw_hwnd.0 as HWND;
                if !hwnd.is_null() {
                    let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
                    if (style & (WS_CLIPSIBLINGS as isize)) == 0 {
                        SetWindowLongPtrW(hwnd, GWL_STYLE, style | (WS_CLIPSIBLINGS as isize));
                    }
                    if let Some((l, t, r, b)) = hole_phys {
                        let mut rc: RECT = std::mem::zeroed();
                        if GetClientRect(hwnd, &mut rc) != 0 && r > l && b > t {
                            let full = CreateRectRgn(0, 0, rc.right, rc.bottom);
                            let hole = CreateRectRgn(l, t, r, b);
                            let dest = CreateRectRgn(0, 0, 0, 0);
                            if !full.is_null() && !hole.is_null() && !dest.is_null() {
                                CombineRgn(dest, full, hole, RGN_DIFF);
                                // Windows prend possession de `dest` après SetWindowRgn
                                if SetWindowRgn(hwnd, dest, 1) == 0 {
                                    DeleteObject(dest as _);
                                }
                            } else if !dest.is_null() {
                                DeleteObject(dest as _);
                            }
                            if !full.is_null() {
                                DeleteObject(full as _);
                            }
                            if !hole.is_null() {
                                DeleteObject(hole as _);
                            }
                        }
                    } else {
                        SetWindowRgn(hwnd, std::ptr::null_mut(), 1);
                    }
                }
            }
        });
    }

    if hole_phys.is_some() {
        if let Some(browser_wv) = app.get_webview(BROWSER_LABEL) {
            let _ = browser_wv.with_webview(move |platform_wv| unsafe {
                let mut raw_hwnd = std::mem::zeroed();
                if platform_wv.controller().ParentWindow(&mut raw_hwnd).is_ok() {
                    let hwnd = raw_hwnd.0 as HWND;
                    if !hwnd.is_null() {
                        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
                        if (style & (WS_CLIPSIBLINGS as isize)) == 0 {
                            SetWindowLongPtrW(hwnd, GWL_STYLE, style | (WS_CLIPSIBLINGS as isize));
                        }
                        SetWindowPos(
                            hwnd,
                            HWND_TOP,
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE
                                | SWP_NOSIZE
                                | SWP_NOACTIVATE
                                | SWP_FRAMECHANGED
                                | SWP_SHOWWINDOW,
                        );
                    }
                }
            });
        }
    }
}

#[cfg(not(windows))]
fn apply_win32_layout(_app: &AppHandle, _hole_logical: Option<(f64, f64, f64, f64)>) {}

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

    let bx = x.unwrap_or(760.0).max(0.0);
    let by = y.unwrap_or(86.0).max(0.0);
    let bw = w.unwrap_or(560.0).max(200.0);
    let bh = h.unwrap_or(720.0).max(200.0);

    if let Ok(mut guard) = last_bounds().lock() {
        *guard = Some((bx, by, bw, bh));
    }

    let pos = LogicalPosition::new(bx, by);
    let size = LogicalSize::new(bw, bh);

    if let Some(wv) = app.get_webview(BROWSER_LABEL) {
        wv.navigate(parsed)
            .map_err(|e| format!("Navigation impossible : {e}"))?;
        let _ = wv.set_position(pos);
        let _ = wv.set_size(size);
        let _ = wv.show();
        apply_win32_layout(&app, Some((bx, by, bw, bh)));
        let _ = app.emit(
            "athena:browser-url",
            BrowserUrlEvent {
                url: final_url.clone(),
            },
        );
        return Ok(BrowserResult {
            ok: true,
            url: final_url,
            natif: true,
            embedded: true,
            message: "Page ouverte dans le navigateur intégré".into(),
        });
    }

    let main_win = app
        .get_window("main")
        .ok_or_else(|| "Fenêtre principale introuvable".to_string())?;

    let app_for_nav = app.clone();
    let builder = WebviewBuilder::new(BROWSER_LABEL, WebviewUrl::External(parsed)).on_navigation(
        move |nav_url| {
            let _ = app_for_nav.emit(
                "athena:browser-url",
                BrowserUrlEvent {
                    url: nav_url.to_string(),
                },
            );
            true
        },
    );

    main_win
        .add_child(builder, pos, size)
        .map_err(|e| format!("Création navigateur intégré impossible : {e}"))?;

    apply_win32_layout(&app, Some((bx, by, bw, bh)));
    let _ = app.emit(
        "athena:browser-url",
        BrowserUrlEvent {
            url: final_url.clone(),
        },
    );

    Ok(BrowserResult {
        ok: true,
        url: final_url,
        natif: true,
        embedded: true,
        message: "Navigateur intégré ouvert".into(),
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
            let bx = x.max(0.0);
            let by = y.max(0.0);
            if let Ok(mut guard) = last_bounds().lock() {
                *guard = Some((bx, by, w, h));
            }
            let _ = wv.set_position(LogicalPosition::new(bx, by));
            let _ = wv.set_size(LogicalSize::new(w, h));
            apply_win32_layout(&app, Some((bx, by, w, h)));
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
            let b = last_bounds().lock().ok().and_then(|g| *g);
            apply_win32_layout(&app, b);
        } else {
            let _ = wv.hide();
            apply_win32_layout(&app, None);
        }
        return Ok(true);
    }
    if !visible {
        apply_win32_layout(&app, None);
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
    wv.eval(js)
        .map_err(|e| format!("Navigation impossible : {e}"))?;
    Ok(true)
}

#[tauri::command]
pub async fn browser_eval(app: AppHandle, script: String) -> Result<bool, String> {
    let wv = app
        .get_webview(BROWSER_LABEL)
        .ok_or_else(|| "Aucun navigateur intégré ouvert".to_string())?;
    wv.eval(&script)
        .map_err(|e| format!("Évaluation JS impossible : {e}"))?;
    Ok(true)
}

/// Exécute un script JS dans le navigateur intégré et retourne sa valeur JSON
/// réelle (indispensable pour `snapshot`, `texte`, `html`, `cliquer`, `taper`…).
#[tauri::command]
pub async fn browser_eval_json(app: AppHandle, script: String) -> Result<serde_json::Value, String> {
    let wv = app
        .get_webview(BROWSER_LABEL)
        .ok_or_else(|| "Aucun navigateur intégré ouvert — ouvre d'abord une URL.".to_string())?;

    #[cfg(windows)]
    {
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
        let tx = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
        let tx_cb = tx.clone();

        wv.with_webview(move |platform_wv| unsafe {
            let js = windows_core::HSTRING::from(script);
            let handler = webview2_com::ExecuteScriptCompletedHandler::create(Box::new(
                move |error, result| {
                    if let Ok(mut guard) = tx_cb.lock() {
                        if let Some(sender) = guard.take() {
                            let _ = sender.send(match error {
                                Ok(()) => Ok(result),
                                Err(e) => Err(format!("ExecuteScript échoué : {e}")),
                            });
                        }
                    }
                    Ok(())
                },
            ));
            match platform_wv.controller().CoreWebView2() {
                Ok(core_wv) => {
                    if let Err(e) = core_wv.ExecuteScript(&js, &handler) {
                        if let Ok(mut guard) = tx.lock() {
                            if let Some(sender) = guard.take() {
                                let _ = sender.send(Err(format!("ExecuteScript appel refusé : {e}")));
                            }
                        }
                    }
                }
                Err(e) => {
                    if let Ok(mut guard) = tx.lock() {
                        if let Some(sender) = guard.take() {
                            let _ = sender.send(Err(format!("CoreWebView2 indisponible : {e}")));
                        }
                    }
                }
            }
        })
        .map_err(|e| format!("Accès WebView2 impossible : {e}"))?;

        let raw = tokio::time::timeout(std::time::Duration::from_secs(10), rx)
            .await
            .map_err(|_| "Délai dépassé lors de la lecture de la page (10 s)".to_string())?
            .map_err(|_| "Canal WebView2 fermé avant réponse".to_string())??;

        let parsed: serde_json::Value =
            serde_json::from_str(&raw).unwrap_or(serde_json::Value::String(raw));
        return Ok(parsed);
    }

    #[cfg(not(windows))]
    {
        let _ = (wv, script);
        Err("Extraction DOM synchrone disponible uniquement sous Windows WebView2".into())
    }
}

#[tauri::command]
pub async fn browser_close(app: AppHandle) -> Result<bool, String> {
    if let Ok(mut guard) = last_bounds().lock() {
        *guard = None;
    }
    apply_win32_layout(&app, None);
    if let Some(wv) = app.get_webview(BROWSER_LABEL) {
        let _ = wv.close();
        return Ok(true);
    }
    Ok(false)
}
