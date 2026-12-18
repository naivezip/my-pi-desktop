//! Workspace file listing/fuzzy ranking and image attachment reading (`Issue 13`).

use std::{
    env,
    fs,
    path::{Path, PathBuf},
};

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
use nsh_core::prelude::JsObject;

const DEFAULT_FILE_LIST_LIMIT: usize = 200;
const MAX_FILE_LIST_LIMIT: usize = 2000;
const MAX_WALKED_FILES: usize = 50_000;
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".nsh",
    "dist",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
    ".venv",
    "venv",
    "__pycache__",
    ".svelte-kit",
    ".parcel-cache",
    "coverage",
    ".idea",
    ".vscode",
    ".DS_Store",
];

/// Image file loaded from disk and encoded as base64 for chat prompt attachments.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct PickedImageFile {
    /// Absolute or resolved file path on disk.
    pub path: String,
    /// Base file name including extension.
    pub file_name: String,
    /// MIME type (`image/png`, `image/jpeg`, `image/gif`, or `image/webp`).
    pub mime_type: String,
    /// Standard base64-encoded image bytes.
    pub data_base64: String,
}

/// Walks `cwd` recursively (ignoring build/VCS noise directories) and returns
/// forward-slash relative file paths ranked against `query` up to `limit` (default 200).
pub fn list_workspace_files(
    cwd: &str,
    query: Option<&str>,
    limit: Option<u32>,
) -> Result<Vec<String>, String> {
    let trimmed_cwd = cwd.trim();
    if trimmed_cwd.is_empty() {
        return Err("Workspace directory `cwd` must not be empty".to_owned());
    }
    let root = Path::new(trimmed_cwd);
    if !root.is_dir() {
        return Err(format!("Workspace directory does not exist: {trimmed_cwd}"));
    }

    let cap = match limit {
        Some(0) => return Ok(Vec::new()),
        Some(n) => (n as usize).min(MAX_FILE_LIST_LIMIT),
        None => DEFAULT_FILE_LIST_LIMIT,
    };

    let all_paths = walk_workspace_files(root);
    let normalized_query = query
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(|q| q.replace('\\', "/"));

    let Some(q) = normalized_query else {
        let mut sorted = all_paths;
        sorted.sort_by(|a, b| {
            let depth_a = a.bytes().filter(|&b| b == b'/').count();
            let depth_b = b.bytes().filter(|&b| b == b'/').count();
            depth_a
                .cmp(&depth_b)
                .then_with(|| a.len().cmp(&b.len()))
                .then_with(|| a.cmp(b))
        });
        sorted.truncate(cap);
        return Ok(sorted);
    };

    let q_lower = q.to_ascii_lowercase();
    let q_chars: Vec<char> = q_lower.chars().collect();
    let mut scored: Vec<(i64, String)> = Vec::new();

    for rel in all_paths {
        if let Some(score) = fuzzy_score(&rel, &q_lower, &q_chars) {
            scored.push((score, rel));
        }
    }

    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.len().cmp(&b.1.len()))
            .then_with(|| a.1.cmp(&b.1))
    });
    scored.truncate(cap);
    Ok(scored.into_iter().map(|(_, path)| path).collect())
}

fn walk_workspace_files(root: &Path) -> Vec<String> {
    let mut files = Vec::new();
    let mut stack: Vec<(PathBuf, String)> = vec![(root.to_path_buf(), String::new())];

    while let Some((dir, rel_prefix)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.filter_map(Result::ok) {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            // Skip directory symlinks to prevent traversal cycles.
            if ft.is_symlink() && !ft.is_file() {
                continue;
            }
            let name_os = entry.file_name();
            let name = name_os.to_string_lossy();
            if ft.is_dir() {
                if IGNORED_DIRS.iter().any(|ignored| *ignored == name.as_ref()) {
                    continue;
                }
                let next_prefix = if rel_prefix.is_empty() {
                    name.into_owned()
                } else {
                    format!("{rel_prefix}/{name}")
                };
                stack.push((entry.path(), next_prefix));
            } else if ft.is_file() {
                let rel_path = if rel_prefix.is_empty() {
                    name.into_owned()
                } else {
                    format!("{rel_prefix}/{name}")
                };
                files.push(rel_path);
                if files.len() >= MAX_WALKED_FILES {
                    return files;
                }
            }
        }
    }

    files
}

fn fuzzy_score(path: &str, q_lower: &str, q_chars: &[char]) -> Option<i64> {
    if q_chars.is_empty() {
        return Some(0);
    }

    let path_lower = path.to_ascii_lowercase();
    let basename_start = path_lower.rfind('/').map(|i| i + 1).unwrap_or(0);
    let basename_lower = &path_lower[basename_start..];

    let mut score: i64 = 0;
    if basename_lower == q_lower {
        score += 10_000;
    } else if basename_lower.starts_with(q_lower) {
        score += 5_000;
    } else if basename_lower.contains(q_lower) {
        score += 3_000;
    } else if path_lower.contains(q_lower) {
        score += 1_500;
    }

    let mut q_idx = 0usize;
    let mut prev_match_idx: Option<usize> = None;
    let mut prev_char: Option<char> = None;

    for (char_idx, ch) in path_lower.chars().enumerate() {
        if q_idx < q_chars.len() && ch == q_chars[q_idx] {
            let mut bonus = 10i64;
            if prev_match_idx == Some(char_idx.saturating_sub(1)) && char_idx > 0 {
                bonus += 25;
            }
            if char_idx == 0 || matches!(prev_char, Some('/' | '_' | '-' | '.')) {
                bonus += 30;
            }
            if char_idx >= basename_start {
                bonus += 20;
            }
            if let Some(prev) = prev_match_idx {
                let gap = char_idx.saturating_sub(prev + 1) as i64;
                bonus -= gap * 2;
            }
            score += bonus;
            prev_match_idx = Some(char_idx);
            q_idx += 1;
        }
        prev_char = Some(ch);
    }

    if q_idx != q_chars.len() {
        return None;
    }

    score -= path.len() as i64;
    Some(score)
}

/// Validates an image file's extension/size and reads it into a base64 [`PickedImageFile`].
pub fn read_image_file(path: &str) -> Result<PickedImageFile, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Image file path must not be empty".to_owned());
    }
    read_image_path(Path::new(trimmed))
}

pub(crate) fn read_image_path(path: &Path) -> Result<PickedImageFile, String> {
    let mime_type = image_mime_for_path(path).ok_or_else(|| {
        format!(
            "Unsupported image file type `{}` (supported: png, jpg, jpeg, gif, webp)",
            path.display()
        )
    })?;

    let meta = fs::metadata(path)
        .map_err(|err| format!("Cannot access image file `{}`: {err}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("Image path is not a file: `{}`", path.display()));
    }
    if meta.len() == 0 {
        return Err(format!("Image file is empty: `{}`", path.display()));
    }
    if meta.len() > MAX_IMAGE_BYTES {
        return Err(format!(
            "Image file `{}` exceeds maximum size of {} MB",
            path.display(),
            MAX_IMAGE_BYTES / (1024 * 1024)
        ));
    }

    let bytes = fs::read(path)
        .map_err(|err| format!("Failed reading image file `{}`: {err}", path.display()))?;
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());

    Ok(PickedImageFile {
        path: path.to_string_lossy().into_owned(),
        file_name,
        mime_type: mime_type.to_owned(),
        data_base64: BASE64_STANDARD.encode(&bytes),
    })
}

fn image_mime_for_path(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

/// Normalizes a suggested default file name for HTML session exports.
pub(crate) fn normalize_export_html_file_name(default_file_name: Option<&str>) -> String {
    let trimmed = default_file_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("session.html");

    let base_name = Path::new(trimmed)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "session.html".to_owned());

    let lower = base_name.to_ascii_lowercase();
    if lower.ends_with(".html") || lower.ends_with(".htm") {
        base_name
    } else {
        format!("{base_name}.html")
    }
}

/// Validates and normalizes an existing filesystem path before revealing it in the OS file manager.
pub(crate) fn validate_reveal_target(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Reveal path must not be empty".to_owned());
    }
    let raw = PathBuf::from(trimmed);
    let abs = if raw.is_absolute() {
        raw
    } else {
        env::current_dir()
            .map_err(|err| format!("Failed to resolve current directory: {err}"))?
            .join(raw)
    };
    let clean = strip_windows_verbatim_prefix(abs);
    fs::symlink_metadata(&clean).map_err(|err| {
        format!(
            "Target path does not exist or cannot be accessed `{}`: {err}",
            clean.display()
        )
    })?;
    Ok(clean)
}

fn strip_windows_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(label: &str) -> Self {
            let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system time")
                .as_nanos();
            let dir = env::temp_dir().join(format!(
                "pi-desktop-workspace-{label}-{}-{seq}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self { path: dir }
        }

        fn write_bytes(&self, rel: &str, data: &[u8]) -> PathBuf {
            let full = self.path.join(rel);
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent).expect("create parent");
            }
            fs::write(&full, data).expect("write file");
            full
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn list_workspace_files_ignores_noise_dirs_and_fuzzy_ranks() {
        let tmp = TempDir::new("files");
        tmp.write_bytes(".git/HEAD", b"ref: refs/heads/main");
        tmp.write_bytes("node_modules/pkg/index.js", b"");
        tmp.write_bytes("target/debug/app.exe", b"");
        tmp.write_bytes(".nsh/out/bundle.js", b"");
        tmp.write_bytes("dist/index.js", b"");
        tmp.write_bytes(".next/cache/data", b"");
        tmp.write_bytes("README.md", b"# hi");
        tmp.write_bytes("src/App.tsx", b"");
        tmp.write_bytes("src/components/ChatComposer.tsx", b"");
        tmp.write_bytes("src/state/sessionPool.ts", b"");
        tmp.write_bytes("src/state/sessionStore.ts", b"");

        let all = list_workspace_files(tmp.path.to_str().unwrap(), None, None).expect("all files");
        assert!(!all.iter().any(|p| p.contains(".git")
            || p.contains("node_modules")
            || p.contains("target")
            || p.contains(".nsh")
            || p.contains("dist")
            || p.contains(".next")));
        assert!(all.contains(&"README.md".to_owned()));
        assert!(all.contains(&"src/components/ChatComposer.tsx".to_owned()));

        let matched =
            list_workspace_files(tmp.path.to_str().unwrap(), Some("sespool"), Some(5))
                .expect("fuzzy");
        assert_eq!(matched.first().map(String::as_str), Some("src/state/sessionPool.ts"));

        let capped =
            list_workspace_files(tmp.path.to_str().unwrap(), None, Some(2)).expect("capped");
        assert_eq!(capped.len(), 2);
    }

    #[test]
    fn read_image_file_validates_extensions_and_encodes_base64() {
        let tmp = TempDir::new("images");
        let png = tmp.write_bytes("shot.PNG", b"\x89PNG\r\n\x1a\nhello");
        let picked = read_image_file(png.to_str().unwrap()).expect("read png");
        assert_eq!(picked.file_name, "shot.PNG");
        assert_eq!(picked.mime_type, "image/png");
        assert_eq!(
            picked.data_base64,
            BASE64_STANDARD.encode(b"\x89PNG\r\n\x1a\nhello")
        );

        let webp = tmp.write_bytes("pic.webp", b"RIFF0000WEBP");
        assert_eq!(
            read_image_file(webp.to_str().unwrap())
                .expect("webp")
                .mime_type,
            "image/webp"
        );

        let bad_ext = tmp.write_bytes("notes.txt", b"hello");
        assert!(read_image_file(bad_ext.to_str().unwrap()).is_err());

        let empty = tmp.write_bytes("empty.jpg", b"");
        assert!(read_image_file(empty.to_str().unwrap()).is_err());
    }

    #[test]
    fn normalize_export_html_file_name_and_validate_reveal_target() {
        assert_eq!(normalize_export_html_file_name(None), "session.html");
        assert_eq!(normalize_export_html_file_name(Some("  ")), "session.html");
        assert_eq!(
            normalize_export_html_file_name(Some("my-chat")),
            "my-chat.html"
        );
        assert_eq!(
            normalize_export_html_file_name(Some("report.HTML")),
            "report.HTML"
        );

        let tmp = TempDir::new("reveal");
        assert!(validate_reveal_target("").is_err());
        assert!(validate_reveal_target(tmp.path.join("missing.html").to_str().unwrap()).is_err());
        let html = tmp.write_bytes("export.html", b"<html></html>");
        assert_eq!(
            validate_reveal_target(html.to_str().unwrap()).expect("valid reveal target"),
            html
        );
    }
}
