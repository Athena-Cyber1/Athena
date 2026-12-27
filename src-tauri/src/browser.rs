use serde::Serialize;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewBuilder, WebviewUrl};

const BROWSER_LABEL: &str = "athena-browser";

type BoundsTuple = (f64, f64, f64, f64);

static LAST_BOUNDS: OnceLock<Mutex<Option<BoundsTuple>>> = OnceLock::new();

fn last_bounds() -> &'static Mutex<Option<BoundsTuple>> {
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

fn normalize_url(raw: &str, cwd: Option<&str>) -> Result<tauri::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL vide".into());
    }
    let cwd_path = cwd
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from);

    // 1. Chemin factice avec "..." (ex. file:///C:/Users/.../arcade.html) -> résolu dans le dossier projet
    if trimmed.contains("/.../") || trimmed.contains("\\...\\") {
        let base_name = trimmed
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("")
            .trim();
        if !base_name.is_empty() {
            let root = cwd_path
                .clone()
                .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from(".")));
            let resolved = root.join(base_name);
            if resolved.is_file() {
                if let Some(http_url) = crate::preview_server::url_for_file(&resolved, Some(&root)) {
                    return tauri::Url::parse(&http_url).map_err(|e| format!("URL invalide : {e}"));
                }
            }
        }
    }

    // 2. URL file:// pointant vers un fichier local existant -> servi en HTTP 127.0.0.1 (zéro CORS)
    if let Ok(u) = tauri::Url::parse(trimmed) {
        if u.scheme() == "file" {
            if let Ok(p) = u.to_file_path() {
                if p.is_file() {
                    if let Some(http_url) = crate::preview_server::url_for_file(&p, cwd_path.as_deref()) {
                        return tauri::Url::parse(&http_url).map_err(|e| format!("URL invalide : {e}"));
                    }
                }
            }
            return Ok(u);
        }
        if u.scheme() == "http" || u.scheme() == "https" {
            return Ok(u);
        }
    }

    // 3. Fichier absolu ou relatif existant -> servi via le serveur preview HTTP local
    let direct_path = std::path::PathBuf::from(trimmed);
    if direct_path.is_file() {
        if let Some(http_url) = crate::preview_server::url_for_file(&direct_path, cwd_path.as_deref()) {
            return tauri::Url::parse(&http_url).map_err(|e| format!("URL invalide : {e}"));
        }
    }
    if let Some(ref root) = cwd_path {
        let joined = root.join(trimmed);
        if joined.is_file() {
            if let Some(http_url) = crate::preview_server::url_for_file(&joined, Some(root)) {
                return tauri::Url::parse(&http_url).map_err(|e| format!("URL invalide : {e}"));
            }
        }
    }

    let candidate = format!("https://{trimmed}");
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
#[allow(clippy::too_many_arguments)]
pub async fn browser_open(
    app: AppHandle,
    url: String,
    x: Option<f64>,
    y: Option<f64>,
    w: Option<f64>,
    h: Option<f64>,
    visible: Option<bool>,
    cwd: Option<String>,
) -> Result<BrowserResult, String> {
    let parsed = normalize_url(&url, cwd.as_deref())?;
    let final_url = parsed.to_string();

    let raw_w = w.unwrap_or(0.0);
    let raw_h = h.unwrap_or(0.0);
    let has_valid_bounds = raw_w >= 80.0 && raw_h >= 80.0;
    let should_show = visible.unwrap_or(true) && has_valid_bounds;

    let bx = x.unwrap_or(760.0).max(0.0);
    let by = y.unwrap_or(86.0).max(0.0);
    let bw = if has_valid_bounds { raw_w } else { 560.0 };
    let bh = if has_valid_bounds { raw_h } else { 720.0 };

    if has_valid_bounds {
        if let Ok(mut guard) = last_bounds().lock() {
            *guard = Some((bx, by, bw, bh));
        }
    }

    let pos = LogicalPosition::new(bx, by);
    let size = LogicalSize::new(bw, bh);

    if let Some(wv) = app.get_webview(BROWSER_LABEL) {
        wv.navigate(parsed)
            .map_err(|e| format!("Navigation impossible : {e}"))?;
        if should_show {
            let _ = wv.set_position(pos);
            let _ = wv.set_size(size);
            let _ = wv.show();
            apply_win32_layout(&app, Some((bx, by, bw, bh)));
        } else {
            let _ = wv.hide();
            apply_win32_layout(&app, None);
        }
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

    let child_wv = main_win
        .add_child(builder, pos, size)
        .map_err(|e| format!("Création navigateur intégré impossible : {e}"))?;

    if should_show {
        apply_win32_layout(&app, Some((bx, by, bw, bh)));
    } else {
        let _ = child_wv.hide();
        apply_win32_layout(&app, None);
    }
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
        Ok(parsed)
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

#[cfg(windows)]
fn encode_png_rgba(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;

    fn crc32(data: &[u8]) -> u32 {
        let mut crc: u32 = 0xFFFF_FFFF;
        for &b in data {
            crc ^= b as u32;
            for _ in 0..8 {
                crc = if (crc & 1) != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
            }
        }
        !crc
    }
    fn write_chunk(out: &mut Vec<u8>, tag: &[u8; 4], payload: &[u8]) {
        out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        let start = out.len();
        out.extend_from_slice(tag);
        out.extend_from_slice(payload);
        let c = crc32(&out[start..]);
        out.extend_from_slice(&c.to_be_bytes());
    }

    let mut out = vec![137, 80, 78, 71, 13, 10, 26, 10];
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA
    write_chunk(&mut out, b"IHDR", &ihdr);

    let stride = (width as usize) * 4;
    let mut raw = Vec::with_capacity((stride + 1) * (height as usize));
    for y in 0..(height as usize) {
        raw.push(0); // filter: None
        raw.extend_from_slice(&rgba[y * stride..(y + 1) * stride]);
    }
    let mut enc = ZlibEncoder::new(Vec::new(), Compression::fast());
    let _ = enc.write_all(&raw);
    let compressed = enc.finish().unwrap_or_default();
    write_chunk(&mut out, b"IDAT", &compressed);
    write_chunk(&mut out, b"IEND", &[]);
    out
}

/// Capture visuelle PNG directe du navigateur intégré WebView2 (pour les modèles Vision).
#[tauri::command]
pub async fn browser_capture(app: AppHandle) -> Result<serde_json::Value, String> {
    let wv = app
        .get_webview(BROWSER_LABEL)
        .ok_or_else(|| "Aucun navigateur intégré ouvert".to_string())?;

    #[cfg(windows)]
    {
        use base64::Engine;
        use windows_sys::Win32::Foundation::{HWND, RECT};
        use windows_sys::Win32::Graphics::Gdi::{
            CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
            ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::GetClientRect;

        #[link(name = "user32")]
        extern "system" {
            fn PrintWindow(hwnd: HWND, hdc_blt: *mut std::ffi::c_void, n_flags: u32) -> i32;
        }

        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(u32, u32, Vec<u8>), String>>();
        let tx = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));

        wv.with_webview(move |platform_wv| unsafe {
            let res = (|| -> Result<(u32, u32, Vec<u8>), String> {
                let mut raw_hwnd = std::mem::zeroed();
                platform_wv
                    .controller()
                    .ParentWindow(&mut raw_hwnd)
                    .map_err(|e| format!("ParentWindow : {e}"))?;
                let hwnd = raw_hwnd.0 as HWND;
                let mut rc: RECT = std::mem::zeroed();
                if GetClientRect(hwnd, &mut rc) == 0 {
                    return Err("GetClientRect échoué".into());
                }
                let w = (rc.right - rc.left).max(1) as u32;
                let h = (rc.bottom - rc.top).max(1) as u32;
                let hdc_screen = GetDC(hwnd);
                let hdc_mem = CreateCompatibleDC(hdc_screen);
                let hbm = CreateCompatibleBitmap(hdc_screen, w as i32, h as i32);
                let old = SelectObject(hdc_mem, hbm as _);
                PrintWindow(hwnd, hdc_mem as _, 2);
                let mut bmi: BITMAPINFO = std::mem::zeroed();
                bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
                bmi.bmiHeader.biWidth = w as i32;
                bmi.bmiHeader.biHeight = -(h as i32); // top-down
                bmi.bmiHeader.biPlanes = 1;
                bmi.bmiHeader.biBitCount = 32;
                bmi.bmiHeader.biCompression = BI_RGB;
                let mut bgra = vec![0u8; (w * h * 4) as usize];
                GetDIBits(
                    hdc_mem,
                    hbm,
                    0,
                    h,
                    bgra.as_mut_ptr() as *mut _,
                    &mut bmi,
                    DIB_RGB_COLORS,
                );
                SelectObject(hdc_mem, old);
                DeleteObject(hbm as _);
                DeleteDC(hdc_mem);
                ReleaseDC(hwnd, hdc_screen);
                // Convert BGRA -> RGBA
                let (pixels, _) = bgra.as_chunks_mut::<4>();
                for px in pixels {
                    px.swap(0, 2);
                    px[3] = 255;
                }
                Ok((w, h, bgra))
            })();
            if let Ok(mut guard) = tx.lock() {
                if let Some(s) = guard.take() {
                    let _ = s.send(res);
                }
            }
        })
        .map_err(|e| format!("Capture impossible : {e}"))?;

        let (w, h, rgba) = tokio::time::timeout(std::time::Duration::from_secs(5), rx)
            .await
            .map_err(|_| "Délai dépassé capture WebView2".to_string())?
            .map_err(|_| "Canal capture fermé".to_string())??;
        let png = encode_png_rgba(w, h, &rgba);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&png);
        Ok(serde_json::json!({
            "ok": true,
            "largeur": w,
            "hauteur": h,
            "octets": png.len(),
            "image_data_url": format!("data:image/png;base64,{b64}")
        }))
    }

    #[cfg(not(windows))]
    {
        let _ = wv;
        Err("Capture WebView2 disponible uniquement sous Windows".into())
    }
}
