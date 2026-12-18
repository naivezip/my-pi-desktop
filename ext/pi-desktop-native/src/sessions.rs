//! Local Pi session scanner, cold JSONL branch reader, and trash validation.

use std::{
    collections::{HashMap, HashSet},
    env,
    fs::{self, File},
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use nsh_core::prelude::JsObject;
use serde_json::{Map, Value, json};

use crate::config::{expand_tilde, home_dir, resolve_agent_dir_with};

const FIRST_USER_MESSAGE_MAX_CHARS: usize = 160;

/// Metadata summary for a single local Pi session `.jsonl` file.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct LocalSessionSummary {
    /// Session UUID / identifier from the JSONL session header.
    pub session_id: String,
    /// Absolute path to the `.jsonl` session file on disk.
    pub session_path: String,
    /// Workspace working directory associated with this session (may be empty for legacy sessions).
    pub cwd: String,
    /// User-assigned display name from the latest `session_info` entry, if any.
    pub session_name: Option<String>,
    /// Trimmed single-line preview of the first user message, if present.
    pub first_user_message: Option<String>,
    /// Most recent activity timestamp in epoch milliseconds.
    pub updated_at_ms: u64,
    /// Number of `message` entries recorded in the session file.
    pub message_count: u32,
}

/// Local Pi sessions grouped by workspace `cwd`, sorted by most recently updated.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct LocalSessionWorkspaceGroup {
    /// Workspace directory path representing this group.
    pub cwd: String,
    /// Most recent activity timestamp across sessions in this group (epoch milliseconds).
    pub updated_at_ms: u64,
    /// Sessions belonging to this workspace, sorted descending by `updatedAtMs`.
    pub sessions: Vec<LocalSessionSummary>,
}

/// Result of scanning Pi's local session directory without spawning `pi`.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct LocalSessionScanResult {
    /// Resolved root session storage directory that was scanned.
    pub sessions_dir: String,
    /// Sessions grouped by workspace `cwd`, sorted descending by `updatedAtMs`.
    pub groups: Vec<LocalSessionWorkspaceGroup>,
    /// Flat list of all discovered sessions, sorted descending by `updatedAtMs`.
    pub sessions: Vec<LocalSessionSummary>,
}

/// Resolves Pi's local session storage directory following Pi CLI precedence:
/// `PI_CODING_AGENT_SESSION_DIR` > `<PI_CODING_AGENT_DIR>/sessions` > `~/.pi/agent/sessions`.
pub fn resolve_sessions_dir() -> Result<PathBuf, String> {
    let env_session_dir = env::var("PI_CODING_AGENT_SESSION_DIR").ok();
    let env_agent_dir = env::var("PI_CODING_AGENT_DIR").ok();
    let home = home_dir();
    resolve_sessions_dir_with(
        env_session_dir.as_deref(),
        env_agent_dir.as_deref(),
        home.as_deref(),
    )
}

pub(crate) fn resolve_sessions_dir_with(
    env_session_dir: Option<&str>,
    env_agent_dir: Option<&str>,
    home: Option<&Path>,
) -> Result<PathBuf, String> {
    if let Some(raw) = env_session_dir.map(str::trim).filter(|s| !s.is_empty()) {
        return expand_tilde(raw, home);
    }
    Ok(resolve_agent_dir_with(env_agent_dir, home)?.join("sessions"))
}

/// Scans Pi's local session directory without spawning any `pi` subprocess.
pub fn scan_local_sessions() -> Result<LocalSessionScanResult, String> {
    let sessions_dir = resolve_sessions_dir()?;
    scan_local_sessions_in(&sessions_dir)
}

pub(crate) fn scan_local_sessions_in(sessions_dir: &Path) -> Result<LocalSessionScanResult, String> {
    let dir_display = sessions_dir.to_string_lossy().into_owned();
    if !sessions_dir.is_dir() {
        return Ok(LocalSessionScanResult {
            sessions_dir: dir_display,
            groups: Vec::new(),
            sessions: Vec::new(),
        });
    }

    let candidates = collect_session_files(sessions_dir);
    let mut sessions = Vec::with_capacity(candidates.len());
    for file_path in candidates {
        if let Some(summary) = parse_session_summary(&file_path) {
            sessions.push(summary);
        }
    }

    sessions.sort_by(|a, b| {
        b.updated_at_ms
            .cmp(&a.updated_at_ms)
            .then_with(|| b.session_path.cmp(&a.session_path))
    });

    let groups = group_sessions_by_cwd(&sessions);
    Ok(LocalSessionScanResult {
        sessions_dir: dir_display,
        groups,
        sessions,
    })
}

fn collect_session_files(sessions_dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let Ok(entries) = fs::read_dir(sessions_dir) else {
        return files;
    };

    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        if is_jsonl_file(&path) {
            files.push(path);
        } else if path.is_dir()
            && let Ok(sub_entries) = fs::read_dir(&path)
        {
            for sub in sub_entries.filter_map(Result::ok) {
                let sub_path = sub.path();
                if is_jsonl_file(&sub_path) {
                    files.push(sub_path);
                }
            }
        }
    }
    files
}

fn is_jsonl_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("jsonl"))
}

fn group_sessions_by_cwd(sessions: &[LocalSessionSummary]) -> Vec<LocalSessionWorkspaceGroup> {
    let mut by_key: HashMap<String, usize> = HashMap::new();
    let mut groups: Vec<LocalSessionWorkspaceGroup> = Vec::new();

    for session in sessions {
        let key = normalize_cwd_key(&session.cwd);
        if let Some(&idx) = by_key.get(&key) {
            let group = &mut groups[idx];
            if session.updated_at_ms > group.updated_at_ms {
                group.updated_at_ms = session.updated_at_ms;
            }
            if group.cwd.is_empty() && !session.cwd.is_empty() {
                group.cwd = session.cwd.clone();
            }
            group.sessions.push(session.clone());
        } else {
            let idx = groups.len();
            by_key.insert(key, idx);
            groups.push(LocalSessionWorkspaceGroup {
                cwd: session.cwd.clone(),
                updated_at_ms: session.updated_at_ms,
                sessions: vec![session.clone()],
            });
        }
    }

    groups.sort_by(|a, b| {
        b.updated_at_ms
            .cmp(&a.updated_at_ms)
            .then_with(|| a.cwd.cmp(&b.cwd))
    });
    groups
}

fn normalize_cwd_key(cwd: &str) -> String {
    let trimmed = cwd.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    #[cfg(windows)]
    {
        let mut s = trimmed.replace('/', "\\");
        while s.len() > 3 && s.ends_with('\\') {
            s.pop();
        }
        s.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        let mut s = trimmed.to_owned();
        while s.len() > 1 && s.ends_with('/') {
            s.pop();
        }
        s
    }
}

/// Decodes Pi's `--<encoded-cwd>--` session subdirectory name back to a workspace path.
pub(crate) fn decode_session_dir_name(dir_name: &str) -> Option<String> {
    let inner = dir_name.strip_prefix("--")?.strip_suffix("--")?;
    if inner.is_empty() {
        return None;
    }

    let bytes = inner.as_bytes();
    #[cfg(windows)]
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b'-'
        && bytes[2] == b'-'
    {
        let drive = (bytes[0] as char).to_ascii_uppercase();
        let rest = &inner[3..];
        let prefix = format!("{drive}:\\");
        if rest.is_empty() {
            return Some(prefix);
        }
        if let Some(resolved) = resolve_encoded_segments(&prefix, rest, '\\') {
            return Some(resolved);
        }
        return Some(format!("{prefix}{}", rest.replace('-', "\\")));
    }

    #[cfg(not(windows))]
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b'-'
        && bytes[2] == b'-'
    {
        let drive = (bytes[0] as char).to_ascii_uppercase();
        let rest = &inner[3..];
        if rest.is_empty() {
            return Some(format!("{drive}:\\"));
        }
        return Some(format!("{drive}:\\{}", rest.replace('-', "\\")));
    }

    #[cfg(not(windows))]
    if let Some(resolved) = resolve_encoded_segments("/", inner, '/') {
        return Some(resolved);
    }
    Some(format!("/{}", inner.replace('-', "/")))
}

/// Attempts to resolve an ambiguous `-`-encoded path against existing directories on disk,
/// preferring longer segment names containing literal `-` when they exist.
fn resolve_encoded_segments(prefix: &str, encoded: &str, sep: char) -> Option<String> {
    let parts: Vec<&str> = encoded.split('-').collect();
    if parts.is_empty() {
        return None;
    }
    let mut current = PathBuf::from(prefix);
    if !current.exists() {
        return None;
    }

    let mut idx = 0;
    while idx < parts.len() {
        let mut matched = None;
        for end in (idx + 1..=parts.len()).rev() {
            let candidate = parts[idx..end].join("-");
            let next_path = current.join(&candidate);
            if next_path.exists() {
                matched = Some((end, next_path));
                break;
            }
        }
        if let Some((next_idx, next_path)) = matched {
            current = next_path;
            idx = next_idx;
        } else {
            let remainder = parts[idx..].join(&sep.to_string());
            current.push(remainder);
            break;
        }
    }

    Some(current.to_string_lossy().into_owned())
}

fn parse_session_summary(file_path: &Path) -> Option<LocalSessionSummary> {
    let file = File::open(file_path).ok()?;
    let mtime_ms = file
        .metadata()
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let mut reader = BufReader::new(file);
    let mut raw_line = Vec::new();

    let mut session_id: Option<String> = None;
    let mut cwd = String::new();
    let mut header_ts_ms: Option<u64> = None;
    let mut last_activity_ms: Option<u64> = None;
    let mut session_name: Option<String> = None;
    let mut first_user_message: Option<String> = None;
    let mut message_count: u32 = 0;

    loop {
        raw_line.clear();
        let Ok(bytes_read) = reader.read_until(b'\n', &mut raw_line) else {
            break;
        };
        if bytes_read == 0 {
            break;
        }
        let line = String::from_utf8_lossy(&raw_line);
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };

        let entry_type = obj.get("type").and_then(Value::as_str);
        if session_id.is_none() {
            if entry_type != Some("session") {
                return None;
            }
            let Some(id) = obj
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                return None;
            };
            session_id = Some(id.to_owned());
            if let Some(header_cwd) = obj
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                cwd = header_cwd.to_owned();
            }
            header_ts_ms = obj
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(parse_iso8601_ms);
            continue;
        }

        match entry_type {
            Some("session_info") => {
                session_name = obj
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                if let Some(ts) = obj
                    .get("timestamp")
                    .and_then(Value::as_str)
                    .and_then(parse_iso8601_ms)
                {
                    last_activity_ms = Some(last_activity_ms.unwrap_or(0).max(ts));
                }
            }
            Some("message") => {
                message_count = message_count.saturating_add(1);
                let Some(msg) = obj.get("message").and_then(Value::as_object) else {
                    continue;
                };
                let role = msg.get("role").and_then(Value::as_str);
                if matches!(role, Some("user" | "assistant")) {
                    let activity_ts = extract_number_u64(msg.get("timestamp")).or_else(|| {
                        obj.get("timestamp")
                            .and_then(Value::as_str)
                            .and_then(parse_iso8601_ms)
                    });
                    if let Some(ts) = activity_ts {
                        last_activity_ms = Some(last_activity_ms.unwrap_or(0).max(ts));
                    }

                    if role == Some("user")
                        && first_user_message.is_none()
                        && let Some(content) = msg.get("content")
                    {
                        let text = extract_text_snippet(content, FIRST_USER_MESSAGE_MAX_CHARS);
                        if !text.is_empty() {
                            first_user_message = Some(text);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    let session_id = session_id?;
    if cwd.is_empty()
        && let Some(parent_name) = file_path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
        && let Some(decoded) = decode_session_dir_name(parent_name)
    {
        cwd = decoded;
    }

    let updated_at_ms = last_activity_ms
        .filter(|&ts| ts > 0)
        .or(header_ts_ms)
        .unwrap_or(mtime_ms);

    Some(LocalSessionSummary {
        session_id,
        session_path: file_path.to_string_lossy().into_owned(),
        cwd,
        session_name,
        first_user_message,
        updated_at_ms,
        message_count,
    })
}

fn extract_text_snippet(content: &Value, max_chars: usize) -> String {
    let raw = match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => {
            let mut parts = Vec::new();
            for block in blocks {
                if let Some(obj) = block.as_object()
                    && obj.get("type").and_then(Value::as_str) == Some("text")
                    && let Some(text) = obj.get("text").and_then(Value::as_str)
                {
                    parts.push(text);
                }
            }
            parts.join(" ")
        }
        _ => String::new(),
    };

    let normalized: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() {
        return String::new();
    }

    let mut chars = normalized.chars();
    let collected: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        let trimmed_len = max_chars.saturating_sub(3);
        let head: String = collected.chars().take(trimmed_len).collect();
        format!("{}...", head.trim_end())
    } else {
        collected
    }
}

fn extract_number_u64(val: Option<&Value>) -> Option<u64> {
    let v = val?;
    if let Some(n) = v.as_u64() {
        return Some(n);
    }
    if let Some(f) = v.as_f64()
        && f.is_finite()
        && f >= 0.0
    {
        return Some(f as u64);
    }
    None
}

/// Parses the active branch / linear entries from a local Pi `.jsonl` session file
/// into a serialized `AgentMessage[]` JSON array string for cold history preview.
pub fn read_session_messages(session_path: &str) -> Result<String, String> {
    let trimmed = session_path.trim();
    if trimmed.is_empty() {
        return Err("Session path must not be empty".to_owned());
    }
    let path = Path::new(trimmed);
    let file = File::open(path)
        .map_err(|err| format!("Failed to open session file `{trimmed}`: {err}"))?;

    let mut reader = BufReader::new(file);
    let mut raw_line = Vec::new();
    let mut entries: Vec<Map<String, Value>> = Vec::new();
    let mut header_seen = false;
    let mut header_version: u64 = 1;

    loop {
        raw_line.clear();
        let bytes_read = reader
            .read_until(b'\n', &mut raw_line)
            .map_err(|err| format!("Failed reading session file `{trimmed}`: {err}"))?;
        if bytes_read == 0 {
            break;
        }
        let line = String::from_utf8_lossy(&raw_line);
        let line_trimmed = line.trim();
        if line_trimmed.is_empty() {
            continue;
        }
        let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(line_trimmed) else {
            continue;
        };

        let entry_type = obj.get("type").and_then(Value::as_str);
        if !header_seen {
            if entry_type != Some("session") {
                return Err(format!("Invalid Pi session file (missing session header): {trimmed}"));
            }
            let valid_id = obj
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
            if !valid_id {
                return Err(format!("Invalid Pi session header (missing id): {trimmed}"));
            }
            header_seen = true;
            header_version = obj.get("version").and_then(Value::as_u64).unwrap_or(1);
            continue;
        }

        if entry_type == Some("session") {
            continue;
        }
        entries.push(obj);
    }

    if !header_seen {
        return Err(format!("Empty or invalid Pi session file: {trimmed}"));
    }

    let messages = project_active_branch_messages(entries, header_version);
    serde_json::to_string(&messages)
        .map_err(|err| format!("Failed to serialize session messages: {err}"))
}

fn project_active_branch_messages(
    mut entries: Vec<Map<String, Value>>,
    header_version: u64,
) -> Vec<Value> {
    if entries.is_empty() {
        return Vec::new();
    }

    // Apply v1 -> v2 synthetic tree links and v2 -> v3 `hookMessage` role normalization.
    if header_version < 2 {
        let mut prev_id: Option<String> = None;
        for (idx, entry) in entries.iter_mut().enumerate() {
            if !entry
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty())
            {
                let id = format!("v1-{idx}");
                entry.insert("id".to_owned(), Value::String(id.clone()));
                entry.insert(
                    "parentId".to_owned(),
                    prev_id.clone().map(Value::String).unwrap_or(Value::Null),
                );
                prev_id = Some(id);
            } else {
                prev_id = entry
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
            }
        }
    }

    if header_version < 3 {
        for entry in &mut entries {
            if entry.get("type").and_then(Value::as_str) == Some("message")
                && let Some(Value::Object(msg)) = entry.get_mut("message")
                && msg.get("role").and_then(Value::as_str) == Some("hookMessage")
            {
                msg.insert("role".to_owned(), Value::String("custom".to_owned()));
            }
        }
    }

    // Build entry index and locate active leaf (last entry with an id).
    let mut by_id: HashMap<String, usize> = HashMap::with_capacity(entries.len());
    let mut leaf_id: Option<String> = None;
    for (idx, entry) in entries.iter().enumerate() {
        if let Some(id) = entry.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            by_id.insert(id.to_owned(), idx);
            leaf_id = Some(id.to_owned());
        }
    }

    let path_indices: Vec<usize> = if let Some(leaf) = leaf_id {
        let mut chain = Vec::new();
        let mut visited = HashSet::new();
        let mut current = Some(leaf);
        while let Some(id) = current {
            if !visited.insert(id.clone()) {
                break;
            }
            let Some(&idx) = by_id.get(&id) else {
                break;
            };
            chain.push(idx);
            current = entries[idx]
                .get("parentId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
        }
        chain.reverse();
        chain
    } else {
        (0..entries.len()).collect()
    };

    // Apply `buildContextEntries()` compaction boundary semantics.
    let mut latest_compaction_pos: Option<usize> = None;
    for (pos, &idx) in path_indices.iter().enumerate() {
        if entries[idx].get("type").and_then(Value::as_str) == Some("compaction") {
            latest_compaction_pos = Some(pos);
        }
    }

    let context_indices: Vec<usize> = match latest_compaction_pos {
        None => path_indices,
        Some(comp_pos) => {
            let comp_idx = path_indices[comp_pos];
            let first_kept_id = entries[comp_idx]
                .get("firstKeptEntryId")
                .and_then(Value::as_str)
                .unwrap_or("");
            let mut ctx = vec![comp_idx];
            let mut found_first_kept = false;
            for &idx in &path_indices[..comp_pos] {
                let entry = &entries[idx];
                if entry.get("id").and_then(Value::as_str) == Some(first_kept_id) {
                    found_first_kept = true;
                }
                let is_system_msg = entry.get("type").and_then(Value::as_str) == Some("message")
                    && entry
                        .get("message")
                        .and_then(Value::as_object)
                        .and_then(|m| m.get("role"))
                        .and_then(Value::as_str)
                        == Some("system");
                if found_first_kept && !is_system_msg {
                    ctx.push(idx);
                }
            }
            ctx.extend_from_slice(&path_indices[comp_pos + 1..]);
            ctx
        }
    };

    // Collect latest `context_edit` replacement per target entry id.
    let mut edits: HashMap<String, Option<Value>> = HashMap::new();
    for &idx in &context_indices {
        let entry = &entries[idx];
        if entry.get("type").and_then(Value::as_str) == Some("context_edit")
            && let Some(target_id) = entry.get("targetId").and_then(Value::as_str)
        {
            let replacement = entry.get("replacement").cloned();
            if let Some(rep) = replacement {
                if rep.is_null() {
                    edits.insert(target_id.to_owned(), None);
                } else if let Some(content) = rep.get("content").cloned() {
                    edits.insert(target_id.to_owned(), Some(content));
                }
            }
        }
    }

    let mut out = Vec::new();
    for (pos, &idx) in context_indices.iter().enumerate() {
        let entry = &entries[idx];
        let entry_type = entry.get("type").and_then(Value::as_str);
        if entry_type == Some("compaction") && pos > 0 {
            continue;
        }
        let mut projected = entry_to_context_messages(entry);
        if let Some(entry_id) = entry.get("id").and_then(Value::as_str)
            && let Some(edit) = edits.get(entry_id)
        {
            match edit {
                None => projected.clear(),
                Some(new_content) => {
                    for msg in &mut projected {
                        apply_context_edit_to_message(msg, new_content);
                    }
                }
            }
        }
        out.extend(projected);
    }
    out
}

fn entry_to_context_messages(entry: &Map<String, Value>) -> Vec<Value> {
    let entry_type = entry.get("type").and_then(Value::as_str);
    let entry_ts = entry
        .get("timestamp")
        .and_then(Value::as_str)
        .and_then(parse_iso8601_ms)
        .unwrap_or(0);

    match entry_type {
        Some("message") => {
            let Some(Value::Object(msg)) = entry.get("message") else {
                return Vec::new();
            };
            let mut cloned = msg.clone();
            let role = cloned.get("role").and_then(Value::as_str).unwrap_or("");
            let content_is_missing = cloned.get("content").is_none_or(Value::is_null);
            if content_is_missing {
                if role == "system" {
                    cloned.insert("content".to_owned(), Value::String(String::new()));
                } else if matches!(role, "user" | "assistant" | "toolResult") {
                    cloned.insert("content".to_owned(), Value::Array(Vec::new()));
                }
            }
            vec![Value::Object(cloned)]
        }
        Some("custom_message") => {
            let custom_type = entry
                .get("customType")
                .and_then(Value::as_str)
                .unwrap_or("");
            let content = entry
                .get("content")
                .cloned()
                .filter(|v| !v.is_null())
                .unwrap_or_else(|| Value::Array(Vec::new()));
            let display = entry
                .get("display")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let mut obj = Map::new();
            obj.insert("role".to_owned(), Value::String("custom".to_owned()));
            obj.insert(
                "customType".to_owned(),
                Value::String(custom_type.to_owned()),
            );
            obj.insert("content".to_owned(), content);
            obj.insert("display".to_owned(), Value::Bool(display));
            if let Some(details) = entry.get("details").filter(|v| !v.is_null()) {
                obj.insert("details".to_owned(), details.clone());
            }
            obj.insert("timestamp".to_owned(), Value::Number(entry_ts.into()));
            vec![Value::Object(obj)]
        }
        Some("branch_summary") => {
            let Some(summary) = entry
                .get("summary")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                return Vec::new();
            };
            let from_id = entry.get("fromId").cloned().unwrap_or(Value::Null);
            vec![json!({
                "role": "branchSummary",
                "summary": summary,
                "fromId": from_id,
                "timestamp": entry_ts,
            })]
        }
        Some("compaction") => {
            let summary = entry.get("summary").and_then(Value::as_str).unwrap_or("");
            let tokens_before = entry
                .get("tokensBefore")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let comp_msg = json!({
                "role": "compactionSummary",
                "summary": summary,
                "tokensBefore": tokens_before,
                "timestamp": entry_ts,
            });
            if let Some(sys_msg) = entry.get("systemMessage").filter(|v| v.is_object()) {
                vec![sys_msg.clone(), comp_msg]
            } else {
                vec![comp_msg]
            }
        }
        _ => Vec::new(),
    }
}

fn apply_context_edit_to_message(msg: &mut Value, new_content: &Value) {
    let Some(obj) = msg.as_object_mut() else {
        return;
    };
    let Some(role) = obj.get("role").and_then(Value::as_str) else {
        return;
    };
    if !matches!(role, "user" | "assistant" | "toolResult" | "custom") {
        return;
    }
    let normalized = if matches!(role, "assistant" | "toolResult")
        && let Some(text) = new_content.as_str()
    {
        json!([{ "type": "text", "text": text }])
    } else {
        new_content.clone()
    };
    obj.insert("content".to_owned(), normalized);
}

/// Validates and normalizes a session `.jsonl` path before moving it to the OS trash.
pub(crate) fn validate_trash_target(session_path: &str) -> Result<PathBuf, String> {
    let trimmed = session_path.trim();
    if trimmed.is_empty() {
        return Err("Session path must not be empty".to_owned());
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
    let meta = fs::symlink_metadata(&clean).map_err(|err| {
        format!(
            "Session file does not exist or cannot be accessed `{}`: {err}",
            clean.display()
        )
    })?;
    if meta.is_dir() {
        return Err(format!(
            "Refusing to trash a directory instead of a session file: `{}`",
            clean.display()
        ));
    }
    let is_jsonl = clean
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("jsonl"));
    if !is_jsonl {
        return Err(format!(
            "Refusing to trash non-session file `{}` (expected `.jsonl`)",
            clean.display()
        ));
    }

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

/// Parses an RFC 3339 / ISO-8601 UTC or offset timestamp into epoch milliseconds.
pub(crate) fn parse_iso8601_ms(input: &str) -> Option<u64> {
    let s = input.trim();
    if s.len() < 19 {
        return None;
    }
    let b = s.as_bytes();
    if b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b't' | b' ') || b[13] != b':' || b[16] != b':' {
        return None;
    }

    let year: i64 = s[0..4].parse().ok()?;
    let month: u32 = s[5..7].parse().ok()?;
    let day: u32 = s[8..10].parse().ok()?;
    let hour: i64 = s[11..13].parse().ok()?;
    let min: i64 = s[14..16].parse().ok()?;
    let sec: i64 = s[17..19].parse().ok()?;

    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&min)
        || !(0..=60).contains(&sec)
    {
        return None;
    }

    let mut rest = &s[19..];
    let mut millis: i64 = 0;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let digits_len = after_dot
            .bytes()
            .take_while(|c| c.is_ascii_digit())
            .count();
        if digits_len == 0 {
            return None;
        }
        let frac = &after_dot[..digits_len];
        let mut ms_val: i64 = 0;
        for i in 0..3 {
            let d = frac
                .as_bytes()
                .get(i)
                .map(|c| (c - b'0') as i64)
                .unwrap_or(0);
            ms_val = ms_val * 10 + d;
        }
        millis = ms_val;
        rest = &after_dot[digits_len..];
    }

    let offset_secs: i64 = if rest.is_empty() || rest.eq_ignore_ascii_case("z") {
        0
    } else if rest.starts_with('+') || rest.starts_with('-') {
        let sign: i64 = if rest.starts_with('+') { 1 } else { -1 };
        let tz = &rest[1..];
        let (tz_h, tz_m) = if let Some((h, m)) = tz.split_once(':') {
            (h.parse::<i64>().ok()?, m.parse::<i64>().ok()?)
        } else if tz.len() == 4 {
            (tz[0..2].parse::<i64>().ok()?, tz[2..4].parse::<i64>().ok()?)
        } else if tz.len() == 2 {
            (tz.parse::<i64>().ok()?, 0)
        } else {
            return None;
        };
        if !(0..=23).contains(&tz_h) || !(0..=59).contains(&tz_m) {
            return None;
        }
        sign * (tz_h * 3600 + tz_m * 60)
    } else {
        return None;
    };

    let days = days_from_civil(year, month, day);
    let secs_utc = days * 86_400 + hour * 3600 + min * 60 + sec - offset_secs;
    let total_ms = secs_utc.checked_mul(1000)?.checked_add(millis)?;
    u64::try_from(total_ms).ok()
}

/// Howard Hinnant's `days_from_civil` (days since 1970-01-01).
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = m as i64;
    let d = d as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::SystemTime;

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
                "pi-desktop-sessions-{label}-{}-{seq}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self { path: dir }
        }

        fn write_file(&self, rel: &str, content: &str) -> PathBuf {
            let full = self.path.join(rel);
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent).expect("create parent");
            }
            fs::write(&full, content).expect("write file");
            full
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn resolves_session_dir_with_cli_precedence() {
        let home = Path::new("/tmp/test-home");

        let default_dir = resolve_sessions_dir_with(None, None, Some(home)).expect("default");
        assert_eq!(default_dir, home.join(".pi").join("agent").join("sessions"));

        let agent_override =
            resolve_sessions_dir_with(None, Some("/opt/pi-agent"), Some(home)).expect("agent dir");
        assert_eq!(agent_override, PathBuf::from("/opt/pi-agent").join("sessions"));

        let session_override = resolve_sessions_dir_with(
            Some("~/custom-sessions"),
            Some("/opt/pi-agent"),
            Some(home),
        )
        .expect("session override");
        assert_eq!(session_override, home.join("custom-sessions"));

        let blank_session = resolve_sessions_dir_with(
            Some("  "),
            Some("/opt/pi-agent"),
            Some(home),
        )
        .expect("blank session override");
        assert_eq!(blank_session, PathBuf::from("/opt/pi-agent").join("sessions"));
    }

    #[test]
    fn decodes_windows_and_unix_session_dir_names() {
        assert_eq!(
            decode_session_dir_name("--C--Users-alice-repo--").as_deref(),
            Some("C:\\Users\\alice\\repo")
        );
        assert_eq!(
            decode_session_dir_name("--Users-alice-dev--").as_deref(),
            Some("/Users/alice/dev")
        );
        assert_eq!(decode_session_dir_name("not-encoded"), None);
    }

    #[test]
    fn scans_groups_parses_names_first_messages_and_tolerates_corrupt_jsonl() {
        let tmp = TempDir::new("scan");
        let sessions_root = tmp.path.join("sessions");
        fs::create_dir_all(&sessions_root).expect("mkdir");

        let ws_a = if cfg!(windows) {
            r"C:\work\alpha"
        } else {
            "/work/alpha"
        };
        let ws_b = if cfg!(windows) {
            r"C:\work\beta"
        } else {
            "/work/beta"
        };

        // Session 1: valid with custom name, multiple messages, and a malformed trailing line
        tmp.write_file(
            "sessions/--work-alpha--/2026-12-01_s1.jsonl",
            &format!(
                "{}\n{}\n{}\n{}\n{}\n{}\n",
                json!({"type":"session","version":3,"id":"s1","timestamp":"2026-12-01T10:00:00.000Z","cwd":ws_a}),
                json!({"type":"message","id":"m1","parentId":null,"timestamp":"2026-12-01T10:00:01.000Z","message":{"role":"user","content":[{"type":"text","text":"   Fix   the\nlogin bug   "}]}}),
                json!({"type":"message","id":"m2","parentId":"m1","timestamp":"2026-12-01T10:00:05.000Z","message":{"role":"assistant","content":[{"type":"text","text":"On it"}]}}),
                json!({"type":"session_info","id":"si1","parentId":"m2","timestamp":"2026-12-01T10:01:00.000Z","name":"Initial Name"}),
                json!({"type":"session_info","id":"si2","parentId":"si1","timestamp":"2026-12-01T10:02:00.000Z","name":"  Auth Fix  "}),
                "{\"type\":\"message\",\"truncated\":",
            ),
        );

        // Session 2: same workspace (different slash/case on Windows), newer timestamp, no custom name
        let ws_a_variant = if cfg!(windows) {
            "c:/work/alpha/"
        } else {
            "/work/alpha/"
        };
        tmp.write_file(
            "sessions/--work-alpha--/2026-12-02_s2.jsonl",
            &format!(
                "{}\n{}\n",
                json!({"type":"session","version":3,"id":"s2","timestamp":"2026-12-02T10:00:00.000Z","cwd":ws_a_variant}),
                json!({"type":"message","id":"m1","parentId":null,"timestamp":"2026-12-02T10:00:05.000Z","message":{"role":"user","content":"Second session prompt"}}),
            ),
        );

        // Session 3: missing cwd in header -> falls back to directory name decoding; malformed line before header
        tmp.write_file(
            "sessions/--C--work-beta--/2026-11-30_s3.jsonl",
            &format!(
                "{}\n{}\n{}\n",
                "{corrupt_prefix",
                json!({"type":"session","version":1,"id":"s3","timestamp":"2026-11-30T08:00:00.000Z"}),
                json!({"type":"message","message":{"role":"user","content":"Fallback cwd test"}}),
            ),
        );

        // Session 4: completely invalid non-session file -> ignored without breaking scan
        tmp.write_file("sessions/--work-alpha--/broken.jsonl", "not json\n{\"type\":\"message\"}\n");

        // Ensure `ws_b` variable is referenced cross-platform
        let _ = ws_b;

        let res = scan_local_sessions_in(&sessions_root).expect("scan");
        assert_eq!(res.sessions.len(), 3);
        assert_eq!(res.groups.len(), 2);

        // Sorted most-recent first: s2 > s1 > s3
        assert_eq!(res.sessions[0].session_id, "s2");
        assert_eq!(res.sessions[0].session_name, None);
        assert_eq!(
            res.sessions[0].first_user_message.as_deref(),
            Some("Second session prompt")
        );

        assert_eq!(res.sessions[1].session_id, "s1");
        assert_eq!(res.sessions[1].session_name.as_deref(), Some("Auth Fix"));
        assert_eq!(
            res.sessions[1].first_user_message.as_deref(),
            Some("Fix the login bug")
        );
        assert_eq!(res.sessions[1].message_count, 2);

        assert_eq!(res.sessions[2].session_id, "s3");
        assert_eq!(res.sessions[2].cwd, "C:\\work\\beta");

        // Groups: alpha (2 sessions) then beta (1 session)
        assert_eq!(res.groups[0].sessions.len(), 2);
        assert_eq!(res.groups[1].sessions.len(), 1);
    }

    #[test]
    fn read_session_messages_follows_active_branch_compaction_and_context_edits() {
        let tmp = TempDir::new("read-branch");
        let file = tmp.write_file(
            "branched.jsonl",
            &format!(
                "{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n",
                json!({"type":"session","version":3,"id":"s-branch","timestamp":"2026-12-01T10:00:00.000Z","cwd":"/repo"}),
                json!({"type":"message","id":"u1","parentId":null,"timestamp":"2026-12-01T10:00:01.000Z","message":{"role":"user","content":"Old message 1","timestamp":1000}}),
                json!({"type":"message","id":"a1","parentId":"u1","timestamp":"2026-12-01T10:00:02.000Z","message":{"role":"assistant","content":[{"type":"text","text":"Old reply"}],"timestamp":2000}}),
                // Abandoned branch off a1
                json!({"type":"message","id":"u-abandoned","parentId":"a1","timestamp":"2026-12-01T10:00:03.000Z","message":{"role":"user","content":"Abandoned branch","timestamp":3000}}),
                // Active branch continues from a1 -> compaction keeping a1 -> u2 -> context_edit on u2
                json!({"type":"compaction","id":"c1","parentId":"a1","timestamp":"2026-12-01T10:00:04.000Z","summary":"Compacted u1","firstKeptEntryId":"a1","tokensBefore":1234}),
                json!({"type":"message","id":"u2","parentId":"c1","timestamp":"2026-12-01T10:00:05.000Z","message":{"role":"user","content":"Active follow-up","timestamp":5000}}),
                json!({"type":"message","id":"b1","parentId":"u2","timestamp":"2026-12-01T10:00:06.000Z","message":{"role":"bashExecution","command":"ls","output":"a.txt","exitCode":0,"cancelled":false,"truncated":false,"timestamp":6000}}),
                json!({"type":"context_edit","id":"e1","parentId":"b1","timestamp":"2026-12-01T10:00:07.000Z","targetId":"u2","replacement":{"content":"Edited follow-up"}}),
            ),
        );

        let raw_json = read_session_messages(file.to_str().expect("utf8 path")).expect("read messages");
        let parsed: Vec<Value> = serde_json::from_str(&raw_json).expect("json array");

        // Expected: compactionSummary(c1), kept assistant(a1), edited user(u2), bashExecution(b1)
        assert_eq!(parsed.len(), 4);
        assert_eq!(parsed[0]["role"], "compactionSummary");
        assert_eq!(parsed[0]["summary"], "Compacted u1");
        assert_eq!(parsed[1]["role"], "assistant");
        assert_eq!(parsed[2]["role"], "user");
        assert_eq!(parsed[2]["content"], "Edited follow-up");
        assert_eq!(parsed[3]["role"], "bashExecution");
        assert_eq!(parsed[3]["command"], "ls");
    }

    #[test]
    fn parse_iso8601_handles_z_and_offsets() {
        assert_eq!(parse_iso8601_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_iso8601_ms("1970-01-01T00:00:01.250Z"), Some(1250));
        assert_eq!(parse_iso8601_ms("1970-01-01T08:00:00+08:00"), Some(0));
        assert_eq!(parse_iso8601_ms("bad-date"), None);
    }

    #[test]
    fn validate_trash_target_rejects_directories_missing_and_non_jsonl() {
        let tmp = TempDir::new("trash-validate");
        assert!(validate_trash_target("").is_err());
        assert!(validate_trash_target(tmp.path.to_str().unwrap()).is_err());

        let txt = tmp.write_file("notes.txt", "hello");
        assert!(validate_trash_target(txt.to_str().unwrap()).is_err());

        let jsonl = tmp.write_file("s1.jsonl", "{}");
        assert_eq!(
            validate_trash_target(jsonl.to_str().unwrap()).expect("valid jsonl"),
            jsonl
        );
    }
}
