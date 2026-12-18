//! Desktop-only UI state persistence (`desktop.json`), strictly separate from Pi CLI's `settings.json`.

use std::{
    env,
    ffi::OsString,
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

const DEFAULT_SIDEBAR_WIDTH: u32 = 260;
const DEFAULT_MAX_IDLE_PROCESSES: u32 = 4;

static TMP_WRITE_SEQ: AtomicU64 = AtomicU64::new(1);

/// Desktop color theme preference (`"system" | "light" | "dark"`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, PropEnum)]
pub enum ThemeMode {
    /// Follow the operating system color scheme.
    #[default]
    System,
    /// Force light theme.
    Light,
    /// Force dark theme.
    Dark,
}

impl ThemeMode {
    /// Parses a raw theme mode string, falling back to [`ThemeMode::System`] for unknown values.
    pub fn from_raw(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "light" => Self::Light,
            "dark" => Self::Dark,
            _ => Self::System,
        }
    }

    /// Returns the canonical lowercase string representation.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }
}

impl Serialize for ThemeMode {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for ThemeMode {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let opt = Option::<String>::deserialize(deserializer)?;
        Ok(opt
            .as_deref()
            .map(Self::from_raw)
            .unwrap_or(Self::System))
    }
}

/// Desktop-specific UI & window configuration persisted to `desktop.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopConfig {
    /// Workspace directory paths pinned to the desktop sidebar.
    pub workspaces: Vec<String>,
    /// Currently selected workspace directory path, if any.
    pub active_workspace: Option<String>,
    /// Width of the left sidebar pane in logical pixels.
    pub sidebar_width: u32,
    /// Whether the left sidebar pane is currently collapsed.
    pub sidebar_collapsed: bool,
    /// Optional user-configured override path to the `pi` CLI executable.
    pub custom_pi_path: Option<String>,
    /// Additional CLI arguments passed to `pi --mode rpc` when spawning sessions.
    pub extra_pi_args: Vec<String>,
    /// Desktop color theme preference (`"system" | "light" | "dark"`).
    pub theme_mode: ThemeMode,
    /// Path to the most recently active local session `.jsonl` file.
    pub last_session_path: Option<String>,
    /// Maximum number of idle `pi --mode rpc` processes kept warm in the LRU pool.
    pub max_idle_processes: u32,
}

impl Default for DesktopConfig {
    fn default() -> Self {
        Self {
            workspaces: Vec::new(),
            active_workspace: None,
            sidebar_width: DEFAULT_SIDEBAR_WIDTH,
            sidebar_collapsed: false,
            custom_pi_path: None,
            extra_pi_args: Vec::new(),
            theme_mode: ThemeMode::System,
            last_session_path: None,
            max_idle_processes: DEFAULT_MAX_IDLE_PROCESSES,
        }
    }
}

impl DesktopConfig {
    fn sanitize(mut self) -> Self {
        if self.sidebar_width == 0 {
            self.sidebar_width = DEFAULT_SIDEBAR_WIDTH;
        }
        if self.max_idle_processes == 0 {
            self.max_idle_processes = DEFAULT_MAX_IDLE_PROCESSES;
        }

        let mut deduped = Vec::with_capacity(self.workspaces.len());
        for raw in self.workspaces {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && !deduped.iter().any(|existing: &String| existing == trimmed) {
                deduped.push(trimmed.to_owned());
            }
        }
        self.workspaces = deduped;

        self.extra_pi_args = self
            .extra_pi_args
            .into_iter()
            .map(|arg| arg.trim().to_owned())
            .filter(|arg| !arg.is_empty())
            .collect();

        self.active_workspace = normalize_opt_string(self.active_workspace);
        self.custom_pi_path = normalize_opt_string(self.custom_pi_path);
        self.last_session_path = normalize_opt_string(self.last_session_path);
        self
    }
}

fn normalize_opt_string(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

/// Returns the current user's home directory, matching Node's `os.homedir()` lookup order.
pub(crate) fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        if let Some(profile) = env::var_os("USERPROFILE").filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(profile));
        }
        if let Some(home) = env::var_os("HOME").filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(home));
        }
        let drive = env::var_os("HOMEDRIVE").filter(|v| !v.is_empty())?;
        let path = env::var_os("HOMEPATH").filter(|v| !v.is_empty())?;
        let mut combined = OsString::from(drive);
        combined.push(path);
        Some(PathBuf::from(combined))
    }
    #[cfg(not(windows))]
    {
        env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    }
}

/// Expands a leading `~`, `~/`, or (on Windows) `~\` using `home`.
pub(crate) fn expand_tilde(raw: &str, home: Option<&Path>) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return home
            .map(Path::to_path_buf)
            .ok_or_else(|| "Cannot resolve `~`: home directory is unavailable".to_owned());
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        let base = home
            .ok_or_else(|| "Cannot resolve `~/`: home directory is unavailable".to_owned())?;
        return Ok(base.join(rest));
    }
    #[cfg(windows)]
    if let Some(rest) = trimmed.strip_prefix("~\\") {
        let base = home
            .ok_or_else(|| "Cannot resolve `~\\`: home directory is unavailable".to_owned())?;
        return Ok(base.join(rest));
    }
    Ok(PathBuf::from(trimmed))
}

/// Resolves Pi's agent config directory (`PI_CODING_AGENT_DIR` if non-empty, else `~/.pi/agent`).
pub(crate) fn resolve_agent_dir_with(
    env_agent_dir: Option<&str>,
    home: Option<&Path>,
) -> Result<PathBuf, String> {
    if let Some(raw) = env_agent_dir.map(str::trim).filter(|s| !s.is_empty()) {
        return expand_tilde(raw, home);
    }
    let home = home.ok_or_else(|| "Home directory is unavailable".to_owned())?;
    Ok(home.join(".pi").join("agent"))
}

/// Resolves the `desktop.json` file path (`<agent_dir>/desktop.json`).
pub fn resolve_desktop_config_path() -> Result<PathBuf, String> {
    let env_dir = env::var("PI_CODING_AGENT_DIR").ok();
    let home = home_dir();
    resolve_desktop_config_path_with(env_dir.as_deref(), home.as_deref())
}

pub(crate) fn resolve_desktop_config_path_with(
    env_agent_dir: Option<&str>,
    home: Option<&Path>,
) -> Result<PathBuf, String> {
    Ok(resolve_agent_dir_with(env_agent_dir, home)?.join("desktop.json"))
}

/// Loads `desktop.json`, returning safe defaults if missing or corrupt.
pub fn load_desktop_config() -> Result<DesktopConfig, String> {
    let path = resolve_desktop_config_path()?;
    load_desktop_config_from(&path)
}

pub(crate) fn load_desktop_config_from(path: &Path) -> Result<DesktopConfig, String> {
    let raw = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return Ok(DesktopConfig::default());
        }
        Err(err) => {
            return Err(format!(
                "Failed to read desktop config `{}`: {err}",
                path.display()
            ));
        }
    };

    if raw.trim().is_empty() {
        return Ok(DesktopConfig::default());
    }

    match serde_json::from_str::<DesktopConfig>(&raw) {
        Ok(parsed) => Ok(parsed.sanitize()),
        Err(_) => Ok(DesktopConfig::default()),
    }
}

/// Atomically writes `desktop.json` using a sibling temp file and rename.
pub fn save_desktop_config(config: DesktopConfig) -> Result<(), String> {
    let path = resolve_desktop_config_path()?;
    save_desktop_config_to(&path, config)
}

pub(crate) fn save_desktop_config_to(path: &Path, config: DesktopConfig) -> Result<(), String> {
    let sanitized = config.sanitize();
    let parent = path.parent().ok_or_else(|| {
        format!(
            "Desktop config path `{}` has no parent directory",
            path.display()
        )
    })?;
    fs::create_dir_all(parent).map_err(|err| {
        format!(
            "Failed to create desktop config directory `{}`: {err}",
            parent.display()
        )
    })?;

    let mut payload = serde_json::to_string_pretty(&sanitized)
        .map_err(|err| format!("Failed to serialize desktop config: {err}"))?;
    payload.push('\n');

    let seq = TMP_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(".desktop.json.tmp.{}.{seq}.{nanos}", std::process::id());
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> io::Result<()> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(payload.as_bytes())?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed writing temporary desktop config `{}`: {err}",
            tmp_path.display()
        ));
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed committing desktop config `{}`: {err}",
            path.display()
        ));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(label: &str) -> Self {
            let seq = TMP_WRITE_SEQ.fetch_add(1, Ordering::Relaxed);
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system time")
                .as_nanos();
            let dir = env::temp_dir().join(format!(
                "pi-desktop-config-{label}-{}-{seq}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self { path: dir }
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn resolves_desktop_json_path_respecting_pi_coding_agent_dir() {
        let home = Path::new("/tmp/home-user");
        let default_path = resolve_desktop_config_path_with(None, Some(home)).expect("default path");
        assert_eq!(default_path, home.join(".pi").join("agent").join("desktop.json"));

        let blank_env = resolve_desktop_config_path_with(Some("   "), Some(home)).expect("blank env");
        assert_eq!(blank_env, home.join(".pi").join("agent").join("desktop.json"));

        let custom = resolve_desktop_config_path_with(Some("/var/pi-agent"), Some(home))
            .expect("custom env");
        assert_eq!(custom, PathBuf::from("/var/pi-agent").join("desktop.json"));

        let tilde_custom = resolve_desktop_config_path_with(Some("~/custom-pi"), Some(home))
            .expect("tilde custom");
        assert_eq!(tilde_custom, home.join("custom-pi").join("desktop.json"));
    }

    #[test]
    fn missing_and_corrupt_files_return_safe_defaults() {
        let tmp = TempDir::new("defaults");
        let missing = tmp.path.join("desktop.json");
        assert_eq!(
            load_desktop_config_from(&missing).expect("missing"),
            DesktopConfig::default()
        );

        let corrupt = tmp.path.join("corrupt.json");
        fs::write(&corrupt, "{not valid json!!!").expect("write corrupt");
        assert_eq!(
            load_desktop_config_from(&corrupt).expect("corrupt"),
            DesktopConfig::default()
        );

        let partial = tmp.path.join("partial.json");
        fs::write(&partial, r#"{"sidebarCollapsed": true, "workspaces": [" /repo/a ", "", "/repo/a"]}"#)
            .expect("write partial");
        let loaded = load_desktop_config_from(&partial).expect("partial");
        assert!(loaded.sidebar_collapsed);
        assert_eq!(loaded.sidebar_width, 260);
        assert_eq!(loaded.max_idle_processes, 4);
        assert_eq!(loaded.workspaces, vec!["/repo/a".to_owned()]);
        assert_eq!(loaded.extra_pi_args, Vec::<String>::new());
        assert_eq!(loaded.theme_mode, ThemeMode::System);
    }

    #[test]
    fn sanitizes_theme_mode_and_extra_pi_args_and_preserves_backward_compat() {
        let tmp = TempDir::new("m3-config");
        let legacy_m2 = tmp.path.join("m2-desktop.json");
        fs::write(
            &legacy_m2,
            r#"{
  "workspaces": ["/ws/one"],
  "activeWorkspace": "/ws/one",
  "sidebarWidth": 280,
  "sidebarCollapsed": false,
  "customPiPath": null,
  "lastSessionPath": null,
  "maxIdleProcesses": 4
}"#,
        )
        .expect("write legacy m2 config");
        let loaded_legacy = load_desktop_config_from(&legacy_m2).expect("load legacy");
        assert_eq!(loaded_legacy.extra_pi_args, Vec::<String>::new());
        assert_eq!(loaded_legacy.theme_mode, ThemeMode::System);

        let unknown_theme = tmp.path.join("unknown-theme.json");
        fs::write(
            &unknown_theme,
            r#"{"themeMode": "neon-purple", "extraPiArgs": [" --verbose ", "", " -e ", "foo.ts"]}"#,
        )
        .expect("write unknown theme");
        let sanitized = load_desktop_config_from(&unknown_theme).expect("load sanitized");
        assert_eq!(sanitized.theme_mode, ThemeMode::System);
        assert_eq!(
            sanitized.extra_pi_args,
            vec!["--verbose".to_owned(), "-e".to_owned(), "foo.ts".to_owned()]
        );

        let case_theme = tmp.path.join("case-theme.json");
        fs::write(&case_theme, r#"{"themeMode": "  DARK "}"#).expect("write case theme");
        assert_eq!(
            load_desktop_config_from(&case_theme)
                .expect("load case theme")
                .theme_mode,
            ThemeMode::Dark
        );

        let dark_cfg = DesktopConfig {
            theme_mode: ThemeMode::Dark,
            extra_pi_args: vec!["--no-session".to_owned(), "  ".to_owned(), "--no-tools".to_owned()],
            ..DesktopConfig::default()
        };
        let saved_path = tmp.path.join("saved.json");
        save_desktop_config_to(&saved_path, dark_cfg).expect("save m3");
        let reloaded = load_desktop_config_from(&saved_path).expect("reload m3");
        assert_eq!(reloaded.theme_mode, ThemeMode::Dark);
        assert_eq!(
            reloaded.extra_pi_args,
            vec!["--no-session".to_owned(), "--no-tools".to_owned()]
        );
        let raw = fs::read_to_string(&saved_path).expect("read raw");
        assert!(raw.contains("\"extraPiArgs\""));
        assert!(raw.contains("\"themeMode\": \"dark\""));
    }

    #[test]
    fn save_desktop_config_writes_atomically_and_never_touches_settings_json() {
        let tmp = TempDir::new("save");
        let agent_dir = tmp.path.join("agent");
        fs::create_dir_all(&agent_dir).expect("mkdir");
        let settings_path = agent_dir.join("settings.json");
        let settings_original = "{\"theme\":\"dark\",\"untouched\":true}\n";
        fs::write(&settings_path, settings_original).expect("write settings");

        let config_path = agent_dir.join("desktop.json");
        let input = DesktopConfig {
            workspaces: vec!["/ws/one".to_owned(), "/ws/two".to_owned()],
            active_workspace: Some("/ws/one".to_owned()),
            sidebar_width: 310,
            sidebar_collapsed: true,
            custom_pi_path: Some("/usr/local/bin/pi".to_owned()),
            extra_pi_args: vec!["--provider".to_owned(), "anthropic".to_owned()],
            theme_mode: ThemeMode::Light,
            last_session_path: Some("/sessions/s1.jsonl".to_owned()),
            max_idle_processes: 6,
        };
        save_desktop_config_to(&config_path, input.clone()).expect("save first");
        assert_eq!(load_desktop_config_from(&config_path).expect("reload"), input);

        // Overwrite atomically and verify camelCase keys & untouched settings.json
        let updated = DesktopConfig {
            sidebar_collapsed: false,
            ..input
        };
        save_desktop_config_to(&config_path, updated.clone()).expect("save overwrite");
        assert_eq!(load_desktop_config_from(&config_path).expect("reload updated"), updated);

        let disk_raw = fs::read_to_string(&config_path).expect("read raw");
        assert!(disk_raw.contains("\"activeWorkspace\""));
        assert!(disk_raw.contains("\"sidebarWidth\""));
        assert!(disk_raw.contains("\"maxIdleProcesses\""));
        assert_eq!(fs::read_to_string(&settings_path).expect("read settings"), settings_original);

        let leftover_tmps: Vec<_> = fs::read_dir(&agent_dir)
            .expect("readdir")
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp."))
            .collect();
        assert!(leftover_tmps.is_empty(), "temp files must be cleaned up");
    }
}
