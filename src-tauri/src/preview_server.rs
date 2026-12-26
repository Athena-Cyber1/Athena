use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};

struct PreviewState {
    port: u16,
    root: PathBuf,
}

static SERVER: OnceLock<Mutex<PreviewState>> = OnceLock::new();

fn mime_for(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" | "cjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "wasm" => "application/wasm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "pdf" => "application/pdf",
        "txt" | "md" | "csv" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(b) = u8::from_str_radix(hex, 16) {
                    out.push(b);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn safe_join(root: &Path, req_path: &str) -> Option<PathBuf> {
    let clean = req_path.split('?').next().unwrap_or(req_path);
    let decoded = percent_decode(clean);
    let trimmed = decoded.trim_start_matches('/');
    let mut rel = PathBuf::new();
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(c) => rel.push(c),
            Component::CurDir => {}
            _ => return None,
        }
    }
    let full = root.join(rel);
    if full.is_dir() {
        let idx = full.join("index.html");
        if idx.is_file() {
            return Some(idx);
        }
    }
    if full.is_file() {
        Some(full)
    } else {
        None
    }
}

fn handle_client(mut stream: std::net::TcpStream) {
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(2)));
    let mut buf = [0u8; 4096];
    let n = match stream.read(&mut buf) {
        Ok(n) if n > 0 => n,
        _ => return,
    };
    let req = String::from_utf8_lossy(&buf[..n]);
    let first_line = req.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");
    if method != "GET" && method != "HEAD" {
        let _ = stream.write_all(b"HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        return;
    }
    let root = SERVER
        .get()
        .and_then(|m| m.lock().ok().map(|s| s.root.clone()))
        .unwrap_or_else(|| PathBuf::from("."));

    if let Some(file_path) = safe_join(&root, target) {
        if let Ok(bytes) = fs::read(&file_path) {
            let mime = mime_for(&file_path);
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
                bytes.len()
            );
            let _ = stream.write_all(header.as_bytes());
            if method == "GET" {
                let _ = stream.write_all(&bytes);
            }
            return;
        }
    }
    let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nNot Found");
}

fn ensure_server(root: &Path) -> Option<u16> {
    let lock = SERVER.get_or_init(|| {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind preview server");
        let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
        let init_root = root.to_path_buf();
        std::thread::spawn(move || {
            for conn in listener.incoming().flatten() {
                std::thread::spawn(move || handle_client(conn));
            }
        });
        Mutex::new(PreviewState { port, root: init_root })
    });
    let mut guard = lock.lock().ok()?;
    guard.root = root.to_path_buf();
    if guard.port > 0 { Some(guard.port) } else { None }
}

/// Retourne une URL `http://127.0.0.1:<port>/<rel>` pour servir un fichier local sans CORS `file://`.
pub fn url_for_file(file: &Path, cwd: Option<&Path>) -> Option<String> {
    if !file.is_file() {
        return None;
    }
    let root = cwd
        .filter(|d| d.is_dir() && file.starts_with(d))
        .map(PathBuf::from)
        .or_else(|| file.parent().map(PathBuf::from))?;
    let rel = file.strip_prefix(&root).ok()?;
    let port = ensure_server(&root)?;
    let rel_str = rel
        .to_string_lossy()
        .replace('\\', "/")
        .split('/')
        .map(|seg| seg.replace(' ', "%20"))
        .collect::<Vec<_>>()
        .join("/");
    Some(format!("http://127.0.0.1:{port}/{rel_str}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_local_html_over_http() {
        let tmp = std::env::temp_dir().join(format!("athena_prev_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let html = tmp.join("game.html");
        fs::write(&html, "<h1>Arcade OK</h1>").unwrap();
        let url = url_for_file(&html, Some(&tmp)).expect("preview url");
        assert!(url.starts_with("http://127.0.0.1:"));
        assert!(url.ends_with("/game.html"));
        let _ = fs::remove_dir_all(&tmp);
    }
}
