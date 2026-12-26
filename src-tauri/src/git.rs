use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;

#[derive(Serialize)]
pub struct GitFileStatus {
    pub status: String,
    pub path: String,
}

#[derive(Serialize)]
pub struct GitStatusResult {
    pub ok: bool,
    pub is_repo: bool,
    pub branch: String,
    pub ahead: u32,
    pub behind: u32,
    pub modified_count: usize,
    pub files: Vec<GitFileStatus>,
    pub cwd: String,
}

#[derive(Serialize)]
pub struct GitDiffResult {
    pub ok: bool,
    pub is_repo: bool,
    pub branch: String,
    pub diff: String,
    pub stat: String,
    pub fichier: Option<String>,
}

fn git_cmd(dir: &PathBuf, args: &[&str]) -> Option<std::process::Output> {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(dir);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.output().ok()
}

fn resolve_cwd(cwd: Option<&str>) -> PathBuf {
    cwd.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

#[tauri::command]
pub fn git_status(cwd: Option<String>) -> Result<GitStatusResult, String> {
    let dir = resolve_cwd(cwd.as_deref());
    let Some(out) = git_cmd(&dir, &["status", "--porcelain=v1", "--branch"]) else {
        return Ok(GitStatusResult {
            ok: false,
            is_repo: false,
            branch: String::new(),
            ahead: 0,
            behind: 0,
            modified_count: 0,
            files: vec![],
            cwd: dir.to_string_lossy().into_owned(),
        });
    };
    if !out.status.success() {
        return Ok(GitStatusResult {
            ok: true,
            is_repo: false,
            branch: String::new(),
            ahead: 0,
            behind: 0,
            modified_count: 0,
            files: vec![],
            cwd: dir.to_string_lossy().into_owned(),
        });
    }

    let text = String::from_utf8_lossy(&out.stdout);
    let mut branch = String::from("HEAD");
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut files = Vec::new();

    for (i, line) in text.lines().enumerate() {
        if i == 0 && line.starts_with("## ") {
            let rest = &line[3..];
            let main_part = rest.split("...").next().unwrap_or(rest);
            branch = main_part.split(' ').next().unwrap_or("HEAD").trim().to_string();
            if branch == "No" || branch.is_empty() {
                branch = "main".into();
            }
            if let Some(bracket_start) = rest.find('[') {
                let bracket = &rest[bracket_start..];
                for chunk in bracket.trim_matches(|c| c == '[' || c == ']').split(',') {
                    let c = chunk.trim();
                    if let Some(n) = c.strip_prefix("ahead ") {
                        ahead = n.trim().parse().unwrap_or(0);
                    } else if let Some(n) = c.strip_prefix("behind ") {
                        behind = n.trim().parse().unwrap_or(0);
                    }
                }
            }
            continue;
        }
        if line.len() >= 4 {
            let status = line[..2].trim().to_string();
            let path = line[3..].trim().to_string();
            if !path.is_empty() {
                files.push(GitFileStatus {
                    status: if status.is_empty() { "M".into() } else { status },
                    path,
                });
            }
        }
    }

    let modified_count = files.len();
    Ok(GitStatusResult {
        ok: true,
        is_repo: true,
        branch,
        ahead,
        behind,
        modified_count,
        files,
        cwd: dir.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub fn git_diff(cwd: Option<String>, fichier: Option<String>) -> Result<GitDiffResult, String> {
    let dir = resolve_cwd(cwd.as_deref());
    let status = git_status(cwd)?;
    if !status.is_repo {
        return Ok(GitDiffResult {
            ok: true,
            is_repo: false,
            branch: String::new(),
            diff: String::new(),
            stat: String::new(),
            fichier,
        });
    }

    let mut diff_args = vec!["diff", "HEAD"];
    let mut stat_args = vec!["diff", "--stat", "HEAD"];
    let target = fichier.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if let Some(f) = target {
        diff_args.push("--");
        diff_args.push(f);
        stat_args.push("--");
        stat_args.push(f);
    }

    let diff_out = git_cmd(&dir, &diff_args)
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let stat_out = git_cmd(&dir, &stat_args)
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();

    let diff_clean = if diff_out.len() > 200_000 {
        format!("{}\n… [diff tronqué à 200 Ko]", &diff_out[..200_000])
    } else {
        diff_out
    };

    Ok(GitDiffResult {
        ok: true,
        is_repo: true,
        branch: status.branch,
        diff: diff_clean,
        stat: stat_out,
        fichier,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_current_repo_status() {
        let res = git_status(None).unwrap();
        assert!(res.ok);
    }
}
