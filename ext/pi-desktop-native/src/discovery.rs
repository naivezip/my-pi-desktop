//! `pi` CLI discovery and `--version` probing.

use std::{
    env,
    ffi::OsStr,
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

use nsh_core::prelude::PropEnum;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const VERSION_TIMEOUT: Duration = Duration::from_secs(5);

/// Ordered Windows command extensions used when resolving `pi` on `PATH` or
/// resolving an extensionless custom path on Windows.
const WINDOWS_EXTENSIONS: &[&str] = &[".exe", ".cmd", ".bat", ".ps1", ".com"];

/// Where the `pi` executable was discovered from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PiDiscoverySource {
    /// Explicit path provided by configuration or `PI_CLI_PATH`.
    Custom,
    /// Resolved from the system `PATH`.
    Path,
    /// Fallback to the locally built CLI inside this monorepo (`packages/coding-agent`).
    #[prop(rename = "dev_fallback")]
    DevFallback,
    /// No usable `pi` CLI executable was found.
    #[prop(rename = "not_found")]
    NotFound,
}

/// Result of discovering and probing `pi`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredPi {
    pub path: Option<PathBuf>,
    pub version: Option<String>,
    pub source: PiDiscoverySource,
    pub error: Option<String>,
}

/// Inputs for deterministic `pi` CLI location resolution.
#[derive(Debug, Clone)]
pub struct DiscoveryInputs<'a> {
    pub custom_path: Option<&'a str>,
    pub path_env: Option<&'a OsStr>,
    pub pathext_env: Option<&'a OsStr>,
    pub start_dirs: &'a [PathBuf],
    pub is_windows: bool,
}

/// Discovers `pi` in the host environment and probes `--version`.
pub fn discover_pi(custom_path: Option<&str>) -> DiscoveredPi {
    let env_custom = env::var("PI_CLI_PATH").ok();
    let effective_custom = effective_custom_path(custom_path, env_custom.as_deref());
    let start_dirs = collect_start_dirs();
    let path_env = env::var_os("PATH");
    let pathext_env = env::var_os("PATHEXT");

    let inputs = DiscoveryInputs {
        custom_path: effective_custom.as_deref(),
        path_env: path_env.as_deref(),
        pathext_env: pathext_env.as_deref(),
        start_dirs: &start_dirs,
        is_windows: cfg!(windows),
    };

    discover_pi_with(&inputs, probe_version)
}

/// Resolves the `pi` executable path without spawning `--version`.
pub fn resolve_pi_executable(custom_path: Option<&str>) -> Result<(PathBuf, PiDiscoverySource), String> {
    let env_custom = env::var("PI_CLI_PATH").ok();
    let effective_custom = effective_custom_path(custom_path, env_custom.as_deref());
    let start_dirs = collect_start_dirs();
    let path_env = env::var_os("PATH");
    let pathext_env = env::var_os("PATHEXT");

    let inputs = DiscoveryInputs {
        custom_path: effective_custom.as_deref(),
        path_env: path_env.as_deref(),
        pathext_env: pathext_env.as_deref(),
        start_dirs: &start_dirs,
        is_windows: cfg!(windows),
    };

    resolve_pi_path_only(&inputs)
}

/// Directly detects this repository's locally built CLI (`packages/coding-agent/dist/`)
/// without consulting custom overrides or system `PATH`.
pub fn detect_dev_local_cli() -> DiscoveredPi {
    let start_dirs = collect_start_dirs();
    detect_dev_local_cli_in(&start_dirs, cfg!(windows), probe_version)
}

/// Testable helper for [`detect_dev_local_cli`].
pub fn detect_dev_local_cli_in<F>(
    start_dirs: &[PathBuf],
    is_windows: bool,
    probe: F,
) -> DiscoveredPi
where
    F: FnOnce(&Path) -> Result<String, String>,
{
    match resolve_dev_fallback(start_dirs, is_windows) {
        Some(path) => finalize_discovery(path, PiDiscoverySource::DevFallback, probe),
        None => DiscoveredPi {
            path: None,
            version: None,
            source: PiDiscoverySource::NotFound,
            error: Some(
                "Local repo CLI not found under packages/coding-agent/dist (run `npm run build` in packages/coding-agent)"
                    .to_owned(),
            ),
        },
    }
}

fn effective_custom_path(custom_path: Option<&str>, env_custom: Option<&str>) -> Option<String> {
    custom_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| env_custom.map(str::trim).filter(|s| !s.is_empty()))
        .map(str::to_owned)
}

fn collect_start_dirs() -> Vec<PathBuf> {
    let mut start_dirs = Vec::new();
    if let Ok(cwd) = env::current_dir() {
        start_dirs.push(cwd);
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if !start_dirs.contains(&manifest_dir) {
        start_dirs.push(manifest_dir);
    }
    start_dirs
}

fn resolve_pi_path_only(inputs: &DiscoveryInputs<'_>) -> Result<(PathBuf, PiDiscoverySource), String> {
    if let Some(raw_custom) = inputs.custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        return resolve_custom_path(Path::new(raw_custom), inputs.is_windows)
            .map(|p| (p, PiDiscoverySource::Custom))
            .ok_or_else(|| format!("Custom pi path not found: {raw_custom}"));
    }

    if let Some(path_env) = inputs.path_env
        && let Some(resolved) =
            resolve_from_path(path_env, inputs.pathext_env, inputs.is_windows)
    {
        return Ok((resolved, PiDiscoverySource::Path));
    }

    if let Some(resolved) = resolve_dev_fallback(inputs.start_dirs, inputs.is_windows) {
        return Ok((resolved, PiDiscoverySource::DevFallback));
    }

    Err(
        "Could not find `pi` in custom path, system PATH, or packages/coding-agent dist"
            .to_owned(),
    )
}

/// Resolves `pi` using explicit inputs and runs `probe` to read its version.
pub fn discover_pi_with<F>(inputs: &DiscoveryInputs<'_>, probe: F) -> DiscoveredPi
where
    F: FnOnce(&Path) -> Result<String, String>,
{
    match resolve_pi_path_only(inputs) {
        Ok((path, source)) => finalize_discovery(path, source, probe),
        Err(error) => DiscoveredPi {
            path: None,
            version: None,
            source: PiDiscoverySource::NotFound,
            error: Some(error),
        },
    }
}

fn finalize_discovery<F>(path: PathBuf, source: PiDiscoverySource, probe: F) -> DiscoveredPi
where
    F: FnOnce(&Path) -> Result<String, String>,
{
    match probe(&path) {
        Ok(version) => DiscoveredPi {
            path: Some(path),
            version: Some(version),
            source,
            error: None,
        },
        Err(err) => DiscoveredPi {
            path: Some(path),
            version: None,
            source,
            error: Some(err),
        },
    }
}

fn resolve_custom_path(candidate: &Path, is_windows: bool) -> Option<PathBuf> {
    if candidate.extension().is_some() {
        return is_usable_file(candidate, is_windows).then(|| candidate.to_path_buf());
    }

    if is_windows {
        for ext in WINDOWS_EXTENSIONS {
            let with_ext = append_extension(candidate, ext);
            if with_ext.is_file() {
                return Some(with_ext);
            }
        }
        return None;
    }

    is_usable_file(candidate, false).then(|| candidate.to_path_buf())
}

fn resolve_from_path(
    path_env: &OsStr,
    pathext_env: Option<&OsStr>,
    is_windows: bool,
) -> Option<PathBuf> {
    let extensions = windows_extension_order(pathext_env);

    for dir in env::split_paths(path_env) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        if is_windows {
            // Check Windows runnable extensions in order and skip extensionless
            // Unix shims (such as npm's `pi` shell wrapper) that CreateProcess cannot launch.
            for ext in &extensions {
                let candidate = dir.join(format!("pi{ext}"));
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        } else {
            let candidate = dir.join("pi");
            if is_usable_file(&candidate, false) {
                return Some(candidate);
            }
        }
    }

    None
}

fn windows_extension_order(pathext_env: Option<&OsStr>) -> Vec<String> {
    let mut ordered = Vec::new();

    if let Some(raw) = pathext_env {
        for entry in raw.to_string_lossy().split(';') {
            let normalized = entry.trim().to_ascii_lowercase();
            if WINDOWS_EXTENSIONS.contains(&normalized.as_str()) && !ordered.contains(&normalized) {
                ordered.push(normalized);
            }
        }
    }

    for &ext in WINDOWS_EXTENSIONS {
        if !ordered.iter().any(|existing| existing == ext) {
            ordered.push(ext.to_owned());
        }
    }

    ordered
}

fn resolve_dev_fallback(start_dirs: &[PathBuf], is_windows: bool) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if is_windows {
        candidates.push("packages/coding-agent/dist/bundle/cli.js");
        candidates.push("packages/coding-agent/dist/cli.js");
        candidates.push("packages/coding-agent/dist/pi.exe");
    } else {
        candidates.push("packages/coding-agent/dist/bundle/cli.js");
        candidates.push("packages/coding-agent/dist/cli.js");
        candidates.push("packages/coding-agent/dist/pi");
    }

    for start in start_dirs {
        for ancestor in start.ancestors() {
            if !ancestor.join("packages/coding-agent/package.json").is_file() {
                continue;
            }
            for rel in &candidates {
                let full = ancestor.join(rel);
                if full.is_file() {
                    return Some(full);
                }
            }
        }
    }

    None
}

fn append_extension(base: &Path, ext: &str) -> PathBuf {
    let mut os = base.as_os_str().to_os_string();
    os.push(ext);
    PathBuf::from(os)
}

fn is_usable_file(path: &Path, is_windows: bool) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    if is_windows {
        return true;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // `.js`/`.mjs`/`.cjs` entry points are invoked via `node`, so they do not
        // strictly require +x, whereas bare binaries do.
        let is_script = matches!(
            path.extension().and_then(|e| e.to_str()),
            Some("js" | "mjs" | "cjs")
        );
        is_script || (meta.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Builds a [`Command`] configured to launch the discovered `pi` CLI with `args`
/// without opening a visible console window on Windows.
pub fn build_pi_command(executable: &Path, args: &[&str]) -> Command {
    let ext = executable
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());

    let mut cmd = match ext.as_deref() {
        Some("cmd" | "bat") if cfg!(windows) => {
            let mut c = Command::new("cmd.exe");
            c.arg("/C").arg(executable);
            c
        }
        Some("ps1") if cfg!(windows) => {
            let mut c = Command::new("powershell.exe");
            c.args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(executable);
            c
        }
        Some("js" | "mjs" | "cjs") => {
            let mut c = Command::new("node");
            c.arg(executable);
            c
        }
        _ => Command::new(executable),
    };

    cmd.args(args);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    cmd
}

/// Executes `executable --version` with a bounded timeout and returns the trimmed version.
pub fn probe_version(executable: &Path) -> Result<String, String> {
    let mut cmd = build_pi_command(executable, &["--version"]);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn `{}`: {e}", executable.display()))?;

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();

    let stdout_handle = thread::spawn(move || {
        let mut buf = String::new();
        if let Some(ref mut pipe) = stdout_pipe {
            let _ = pipe.read_to_string(&mut buf);
        }
        buf
    });
    let stderr_handle = thread::spawn(move || {
        let mut buf = String::new();
        if let Some(ref mut pipe) = stderr_pipe {
            let _ = pipe.read_to_string(&mut buf);
        }
        buf
    });

    let deadline = Instant::now() + VERSION_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!(
                        "`{} --version` timed out after {}s",
                        executable.display(),
                        VERSION_TIMEOUT.as_secs()
                    ));
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(e) => {
                return Err(format!(
                    "Failed waiting for `{}`: {e}",
                    executable.display()
                ));
            }
        }
    };

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();

    if !status.success() {
        let detail = stderr.trim();
        let detail = if detail.is_empty() {
            stdout.trim()
        } else {
            detail
        };
        return Err(format!(
            "`--version` exited with {status}{}",
            if detail.is_empty() {
                String::new()
            } else {
                format!(": {detail}")
            }
        ));
    }

    let version = stdout
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_owned);

    version.ok_or_else(|| "Empty output from `--version`".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(label: &str) -> Self {
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("system time")
                .as_nanos();
            let dir = env::temp_dir().join(format!(
                "pi-desktop-discovery-{label}-{}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self { path: dir }
        }

        fn write_file(&self, rel: &str) -> PathBuf {
            let full = self.path.join(rel);
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent).expect("create parent dirs");
            }
            fs::write(&full, "stub").expect("write stub file");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mut perms = fs::metadata(&full).expect("metadata").permissions();
                perms.set_mode(0o755);
                fs::set_permissions(&full, perms).expect("chmod");
            }
            full
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn explicit_custom_path_wins_over_path_and_dev_fallback() {
        let tmp = TempDir::new("custom");
        let custom = tmp.write_file("custom/my-pi.exe");
        let path_dir = tmp.path.join("path_bin");
        tmp.write_file("path_bin/pi.cmd");
        tmp.write_file("repo/packages/coding-agent/package.json");
        tmp.write_file("repo/packages/coding-agent/dist/bundle/cli.js");

        let custom_str = custom.to_string_lossy().into_owned();
        let path_env = OsString::from(&path_dir);
        let start_dirs = [tmp.path.join("repo/apps/pi-desktop")];

        let result = discover_pi_with(
            &DiscoveryInputs {
                custom_path: Some(&custom_str),
                path_env: Some(path_env.as_os_str()),
                pathext_env: Some(OsStr::new(".EXE;.CMD;.BAT;.PS1")),
                start_dirs: &start_dirs,
                is_windows: true,
            },
            |p| {
                assert_eq!(p, custom.as_path());
                Ok("9.9.9-custom".to_owned())
            },
        );

        assert_eq!(result.source, PiDiscoverySource::Custom);
        assert_eq!(result.path.as_deref(), Some(custom.as_path()));
        assert_eq!(result.version.as_deref(), Some("9.9.9-custom"));
        assert_eq!(result.error, None);
    }

    #[test]
    fn missing_explicit_custom_path_returns_not_found_with_error() {
        let tmp = TempDir::new("missing-custom");
        let path_dir = tmp.path.join("path_bin");
        tmp.write_file("path_bin/pi.cmd");
        let missing = tmp.path.join("does-not-exist/pi.exe");
        let missing_str = missing.to_string_lossy().into_owned();
        let path_env = OsString::from(&path_dir);

        let result = discover_pi_with(
            &DiscoveryInputs {
                custom_path: Some(&missing_str),
                path_env: Some(path_env.as_os_str()),
                pathext_env: None,
                start_dirs: &[],
                is_windows: true,
            },
            |_| unreachable!("probe must not run when custom path is missing"),
        );

        assert_eq!(result.source, PiDiscoverySource::NotFound);
        assert_eq!(result.path, None);
        assert_eq!(result.version, None);
        assert!(result.error.as_deref().is_some_and(|e| e.contains("not found")));
    }

    #[test]
    fn windows_path_skips_extensionless_shim_and_respects_extension_priority() {
        let tmp = TempDir::new("win-pathext");
        // Extensionless Unix shim (like npm's `pi`), plus `pi.ps1` and `pi.cmd`.
        tmp.write_file("npm/pi");
        tmp.write_file("npm/pi.ps1");
        let expected_cmd = tmp.write_file("npm/pi.cmd");

        let path_env = OsString::from(tmp.path.join("npm"));
        let result = discover_pi_with(
            &DiscoveryInputs {
                custom_path: None,
                path_env: Some(path_env.as_os_str()),
                pathext_env: Some(OsStr::new(".COM;.EXE;.BAT;.CMD")),
                start_dirs: &[],
                is_windows: true,
            },
            |p| {
                assert_eq!(p, expected_cmd.as_path());
                Ok("1.4.0".to_owned())
            },
        );

        assert_eq!(result.source, PiDiscoverySource::Path);
        assert_eq!(result.path.as_deref(), Some(expected_cmd.as_path()));
        assert_eq!(result.version.as_deref(), Some("1.4.0"));
        assert_eq!(result.error, None);
    }

    #[test]
    fn windows_path_falls_back_to_ps1_when_cmd_and_exe_absent() {
        let tmp = TempDir::new("win-ps1");
        tmp.write_file("npm/pi");
        let expected_ps1 = tmp.write_file("npm/pi.ps1");

        let path_env = OsString::from(tmp.path.join("npm"));
        let result = discover_pi_with(
            &DiscoveryInputs {
                custom_path: None,
                path_env: Some(path_env.as_os_str()),
                pathext_env: Some(OsStr::new(".EXE;.CMD;.BAT")),
                start_dirs: &[],
                is_windows: true,
            },
            |_| Ok("1.4.0".to_owned()),
        );

        assert_eq!(result.source, PiDiscoverySource::Path);
        assert_eq!(result.path.as_deref(), Some(expected_ps1.as_path()));
    }

    #[test]
    fn windows_custom_path_without_extension_resolves_cmd_over_shim() {
        let tmp = TempDir::new("win-custom-ext");
        tmp.write_file("bin/pi");
        let expected_cmd = tmp.write_file("bin/pi.cmd");
        let custom_base = tmp.path.join("bin/pi");
        let custom_str = custom_base.to_string_lossy().into_owned();

        let result = discover_pi_with(
            &DiscoveryInputs {
                custom_path: Some(&custom_str),
                path_env: None,
                pathext_env: None,
                start_dirs: &[],
                is_windows: true,
            },
            |_| Ok("1.4.0".to_owned()),
        );

        assert_eq!(result.source, PiDiscoverySource::Custom);
        assert_eq!(result.path.as_deref(), Some(expected_cmd.as_path()));
    }

    #[test]
    fn dev_mode_fallback_discovers_repo_bundle_cli_from_nested_app_dir() {
        let tmp = TempDir::new("dev-fallback");
        tmp.write_file("packages/coding-agent/package.json");
        let expected_bundle = tmp.write_file("packages/coding-agent/dist/bundle/cli.js");
        tmp.write_file("packages/coding-agent/dist/cli.js");

        let app_dir = tmp.path.join("apps/pi-desktop");
        fs::create_dir_all(&app_dir).expect("create nested app dir");
        let empty_path = tmp.path.join("empty_bin");
        fs::create_dir_all(&empty_path).expect("create empty path dir");
        let path_env = OsString::from(&empty_path);

        let result = discover_pi_with(
            &DiscoveryInputs {
                custom_path: None,
                path_env: Some(path_env.as_os_str()),
                pathext_env: Some(OsStr::new(".EXE;.CMD;.BAT;.PS1")),
                start_dirs: &[app_dir],
                is_windows: true,
            },
            |p| {
                assert_eq!(p, expected_bundle.as_path());
                Ok("1.6.0-dev".to_owned())
            },
        );

        assert_eq!(result.source, PiDiscoverySource::DevFallback);
        assert_eq!(result.path.as_deref(), Some(expected_bundle.as_path()));
        assert_eq!(result.version.as_deref(), Some("1.6.0-dev"));
        assert_eq!(result.error, None);
    }

    #[test]
    fn not_found_when_no_tier_has_pi() {
        let tmp = TempDir::new("not-found");
        let empty_path = tmp.path.join("empty_bin");
        fs::create_dir_all(&empty_path).expect("create empty bin");
        let path_env = OsString::from(&empty_path);
        let isolated_dir = tmp.path.join("isolated");
        fs::create_dir_all(&isolated_dir).expect("create isolated dir");

        let result = discover_pi_with(
            &DiscoveryInputs {
                custom_path: None,
                path_env: Some(path_env.as_os_str()),
                pathext_env: Some(OsStr::new(".EXE;.CMD;.BAT;.PS1")),
                start_dirs: &[isolated_dir],
                is_windows: true,
            },
            |_| unreachable!("probe must not run when pi is not found"),
        );

        assert_eq!(result.source, PiDiscoverySource::NotFound);
        assert_eq!(result.path, None);
        assert_eq!(result.version, None);
        assert!(result.error.is_some());
    }

    #[test]
    fn probe_version_executes_platform_script_and_trims_output() {
        let tmp = TempDir::new("probe");
        let script = if cfg!(windows) {
            let full = tmp.path.join("pi.cmd");
            fs::write(&full, "@echo off\r\necho   1.2.3-smoke  \r\n").expect("write cmd");
            full
        } else {
            let full = tmp.path.join("pi");
            fs::write(&full, "#!/bin/sh\necho '  1.2.3-smoke  '\n").expect("write sh");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mut perms = fs::metadata(&full).expect("metadata").permissions();
                perms.set_mode(0o755);
                fs::set_permissions(&full, perms).expect("chmod");
            }
            full
        };

        let version = probe_version(&script).expect("probe version");
        assert_eq!(version, "1.2.3-smoke");
    }

    #[test]
    fn detect_dev_local_cli_finds_unbundled_cli_when_bundle_absent() {
        let tmp = TempDir::new("dev-local-only");
        tmp.write_file("packages/coding-agent/package.json");
        let expected = tmp.write_file("packages/coding-agent/dist/cli.js");
        let app_dir = tmp.path.join("apps/pi-desktop");
        fs::create_dir_all(&app_dir).expect("create app dir");

        let res = detect_dev_local_cli_in(&[app_dir], true, |p| {
            assert_eq!(p, expected.as_path());
            Ok("1.6.0-local".to_owned())
        });

        assert_eq!(res.source, PiDiscoverySource::DevFallback);
        assert_eq!(res.path.as_deref(), Some(expected.as_path()));
        assert_eq!(res.version.as_deref(), Some("1.6.0-local"));
    }
}
