//! Thin `pi --mode rpc` subprocess transport, strict LF JSONL framing, and
//! Windows Job Object lifecycle management.

use std::{
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Stdio},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use nsh_core::prelude::JsObject;

use crate::discovery::{self, PiDiscoverySource};

#[cfg(windows)]
use std::os::windows::io::AsRawHandle;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Maximum buffered `stderr` lines retained per process.
pub const MAX_STDERR_LINES: usize = 500;

/// Default graceful shutdown timeout waiting for `stdin` EOF exit.
pub const DEFAULT_STOP_TIMEOUT_MS: u64 = 3000;

/// Options for spawning a `pi --mode rpc` subprocess.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct StartRpcProcessOptions {
    /// Target working directory for the `pi` session.
    pub cwd: String,
    /// Optional explicit path to the `pi` executable or JS entry point.
    pub pi_path: Option<String>,
    /// Optional session file path or session ID passed via `--session`.
    pub session_path: Option<String>,
    /// Optional additional CLI arguments appended after `--mode rpc`.
    pub extra_args: Option<Vec<String>>,
}

/// Metadata returned when a `pi --mode rpc` subprocess starts.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct StartedRpcProcess {
    /// Opaque handle ID used in subsequent `sendRpcLine` / `stopRpcProcess` calls.
    pub process_id: String,
    /// OS process identifier of the spawned root process.
    pub pid: u32,
    /// Resolved executable or script path used to launch `pi`.
    pub pi_path: String,
    /// Discovery source used for `pi_path`.
    pub source: PiDiscoverySource,
    /// Working directory the subprocess was launched in.
    pub cwd: String,
}

/// Event emitted for each complete LF-delimited JSONL line on `stdout`.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct RpcStdoutLineEvent {
    pub process_id: String,
    pub line: String,
}

/// Event emitted for each line on `stderr`.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct RpcStderrLineEvent {
    pub process_id: String,
    pub line: String,
}

/// Event emitted once a `pi --mode rpc` subprocess exits and pipes drain.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct RpcExitEvent {
    pub process_id: String,
    pub exit_code: Option<i32>,
    pub expected: bool,
    pub error: Option<String>,
}

/// Internal event stream emitted by [`RpcProcessManager`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RpcNativeEvent {
    StdoutLine(RpcStdoutLineEvent),
    StderrLine(RpcStderrLineEvent),
    Exit(RpcExitEvent),
}

pub type RpcEventSink = Arc<dyn Fn(RpcNativeEvent) + Send + Sync>;

/// Byte-level LF (`0x0A`) line framer that strips an optional single preceding CR
/// (`0x0D`) and never splits on Unicode line/paragraph separators (`U+2028`, `U+2029`).
#[derive(Debug, Default)]
pub struct StrictLfFramer {
    buf: Vec<u8>,
}

impl StrictLfFramer {
    pub fn new() -> Self {
        Self::default()
    }

    /// Appends `chunk` and returns all complete LF-terminated lines.
    pub fn push_bytes(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(chunk);
        let mut lines = Vec::new();
        let mut start = 0;

        for (idx, &byte) in self.buf.iter().enumerate() {
            if byte == b'\n' {
                let raw = &self.buf[start..idx];
                let stripped = raw.strip_suffix(b"\r").unwrap_or(raw);
                lines.push(String::from_utf8_lossy(stripped).into_owned());
                start = idx + 1;
            }
        }

        if start > 0 {
            self.buf.drain(..start);
        }

        lines
    }

    /// Flushes any trailing unterminated bytes at EOF.
    pub fn finish(&mut self) -> Option<String> {
        if self.buf.is_empty() {
            return None;
        }
        let raw = self.buf.as_slice();
        let stripped = raw.strip_suffix(b"\r").unwrap_or(raw);
        let line = String::from_utf8_lossy(stripped).into_owned();
        self.buf.clear();
        Some(line)
    }
}

/// Bounded ring buffer retaining the most recent `stderr` lines.
#[derive(Debug)]
pub struct StderrRingBuffer {
    max_lines: usize,
    lines: VecDeque<String>,
}

impl StderrRingBuffer {
    pub fn new(max_lines: usize) -> Self {
        Self {
            max_lines: max_lines.max(1),
            lines: VecDeque::with_capacity(max_lines.min(64)),
        }
    }

    pub fn push(&mut self, line: String) {
        if self.lines.len() >= self.max_lines {
            self.lines.pop_front();
        }
        self.lines.push_back(line);
    }

    pub fn snapshot(&self) -> Vec<String> {
        self.lines.iter().cloned().collect()
    }
}

#[cfg(windows)]
mod win_job {
    use std::ptr;

    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE},
        System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject, TerminateJobObject,
        },
    };

    /// RAII Windows Job Object configured with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`
    /// so child and grandchild processes cannot outlive the handle or host app.
    pub struct JobObject(HANDLE);

    // SAFETY: Win32 Job Object handles are process-global kernel handles safe to send/share.
    unsafe impl Send for JobObject {}
    // SAFETY: Win32 Job Object handles are thread-safe kernel handles.
    unsafe impl Sync for JobObject {}

    impl JobObject {
        pub fn new_kill_on_close() -> Result<Self, String> {
            // SAFETY: null security attributes and unnamed job object are valid Win32 inputs.
            let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
            if handle.is_null() {
                return Err(format!(
                    "CreateJobObjectW failed: {}",
                    std::io::Error::last_os_error()
                ));
            }

            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            // SAFETY: `handle` is valid and `info` matches `JobObjectExtendedLimitInformation`.
            let ok = unsafe {
                SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    (&raw const info).cast(),
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if ok == 0 {
                let err = std::io::Error::last_os_error();
                unsafe { CloseHandle(handle) };
                return Err(format!("SetInformationJobObject failed: {err}"));
            }

            Ok(Self(handle))
        }

        pub fn assign_raw_process(&self, process_handle: isize) -> Result<(), String> {
            // SAFETY: `self.0` is a valid job handle and `process_handle` is the child HANDLE.
            let ok = unsafe { AssignProcessToJobObject(self.0, process_handle as HANDLE) };
            if ok == 0 {
                return Err(format!(
                    "AssignProcessToJobObject failed: {}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok(())
        }

        pub fn terminate(&self, exit_code: u32) -> bool {
            // SAFETY: `self.0` is a valid job handle.
            unsafe { TerminateJobObject(self.0, exit_code) != 0 }
        }
    }

    impl Drop for JobObject {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` is owned exclusively by this `JobObject`.
                unsafe { CloseHandle(self.0) };
            }
        }
    }
}

struct ManagedProcess {
    pid: u32,
    stdin: Mutex<Option<ChildStdin>>,
    stderr_ring: Mutex<StderrRingBuffer>,
    expected_shutdown: AtomicBool,
    exited: AtomicBool,
    exit_state: Mutex<bool>,
    exit_cond: Condvar,
    #[cfg(windows)]
    job: Mutex<Option<win_job::JobObject>>,
}

impl ManagedProcess {
    fn mark_expected_shutdown(&self) {
        self.expected_shutdown.store(true, Ordering::SeqCst);
    }

    fn close_stdin(&self) {
        let stdin = self.stdin.lock().expect("stdin mutex").take();
        drop(stdin);
    }

    fn wait_for_exit(&self, timeout: Duration) -> bool {
        let guard = self.exit_state.lock().expect("exit_state mutex");
        if *guard {
            return true;
        }
        let (guard, _) = self
            .exit_cond
            .wait_timeout_while(guard, timeout, |exited| !*exited)
            .expect("exit_cond wait");
        *guard
    }

    fn mark_exited(&self) {
        self.exited.store(true, Ordering::SeqCst);
        let mut guard = self.exit_state.lock().expect("exit_state mutex");
        *guard = true;
        self.exit_cond.notify_all();
    }

    fn force_kill_tree(&self) {
        #[cfg(windows)]
        {
            let killed_via_job = self
                .job
                .lock()
                .expect("job mutex")
                .as_ref()
                .is_some_and(|job| job.terminate(1));
            if !killed_via_job {
                let mut cmd = std::process::Command::new("taskkill");
                cmd.args(["/F", "/T", "/PID", &self.pid.to_string()])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .creation_flags(CREATE_NO_WINDOW);
                let _ = cmd.status();
            }
        }
        #[cfg(not(windows))]
        {
            let mut cmd = std::process::Command::new("kill");
            cmd.args(["-9", &self.pid.to_string()])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            let _ = cmd.status();
        }
    }

    fn release_handles_after_exit(&self) {
        self.close_stdin();
        #[cfg(windows)]
        {
            let _ = self.job.lock().expect("job mutex").take();
        }
    }
}

/// Manages active and recently exited `pi --mode rpc` subprocesses.
pub struct RpcProcessManager {
    processes: Mutex<HashMap<String, Arc<ManagedProcess>>>,
    next_id: AtomicU64,
    sink: RpcEventSink,
}

impl RpcProcessManager {
    pub fn new(sink: RpcEventSink) -> Self {
        Self {
            processes: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            sink,
        }
    }

    /// Spawns `pi --mode rpc` for `options.cwd` using resolved `pi` discovery.
    pub fn start_process(&self, options: StartRpcProcessOptions) -> Result<StartedRpcProcess, String> {
        let cwd_trimmed = options.cwd.trim();
        if cwd_trimmed.is_empty() {
            return Err("Working directory `cwd` must not be empty".to_owned());
        }
        let cwd_path = PathBuf::from(cwd_trimmed);
        if !cwd_path.is_dir() {
            return Err(format!("Working directory does not exist: {cwd_trimmed}"));
        }

        let (pi_path, source) = discovery::resolve_pi_executable(options.pi_path.as_deref())?;
        self.spawn_resolved(&pi_path, source, &cwd_path, options.session_path.as_deref(), options.extra_args.as_deref())
    }

    /// Spawns a specific executable directly (used internally and by unit tests).
    pub(crate) fn spawn_resolved(
        &self,
        pi_path: &Path,
        source: PiDiscoverySource,
        cwd_path: &Path,
        session_path: Option<&str>,
        extra_args: Option<&[String]>,
    ) -> Result<StartedRpcProcess, String> {
        let owned_args = build_rpc_args(session_path, extra_args);
        let arg_refs: Vec<&str> = owned_args.iter().map(String::as_str).collect();

        let mut cmd = discovery::build_pi_command(pi_path, &arg_refs);
        cmd.current_dir(cwd_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(windows)]
        let job = win_job::JobObject::new_kill_on_close()?;

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn `{}`: {e}", pi_path.display()))?;

        let pid = child.id();

        #[cfg(windows)]
        let job_opt = {
            let raw_handle = child.as_raw_handle() as isize;
            match job.assign_raw_process(raw_handle) {
                Ok(()) => Some(job),
                Err(err) => {
                    // Only tolerate assignment failure if the child already exited immediately.
                    match child.try_wait() {
                        Ok(Some(_)) => None,
                        _ => {
                            let _ = child.kill();
                            let _ = child.wait();
                            return Err(err);
                        }
                    }
                }
            }
        };

        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();

        let id_num = self.next_id.fetch_add(1, Ordering::Relaxed);
        let process_id = format!("rpc-{id_num}");

        let managed = Arc::new(ManagedProcess {
            pid,
            stdin: Mutex::new(stdin),
            stderr_ring: Mutex::new(StderrRingBuffer::new(MAX_STDERR_LINES)),
            expected_shutdown: AtomicBool::new(false),
            exited: AtomicBool::new(false),
            exit_state: Mutex::new(false),
            exit_cond: Condvar::new(),
            #[cfg(windows)]
            job: Mutex::new(job_opt),
        });

        self.processes
            .lock()
            .expect("processes mutex")
            .insert(process_id.clone(), managed.clone());

        self.spawn_io_and_wait_threads(process_id.clone(), child, stdout, stderr, managed);

        Ok(StartedRpcProcess {
            process_id,
            pid,
            pi_path: pi_path.to_string_lossy().into_owned(),
            source,
            cwd: cwd_path.to_string_lossy().into_owned(),
        })
    }

    fn spawn_io_and_wait_threads(
        &self,
        process_id: String,
        mut child: Child,
        stdout: Option<std::process::ChildStdout>,
        stderr: Option<std::process::ChildStderr>,
        managed: Arc<ManagedProcess>,
    ) {
        let stdout_handle = stdout.map(|mut pipe| {
            let pid_str = process_id.clone();
            let sink = self.sink.clone();
            thread::spawn(move || {
                let mut framer = StrictLfFramer::new();
                let mut buf = [0u8; 4096];
                loop {
                    match pipe.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            for line in framer.push_bytes(&buf[..n]) {
                                sink(RpcNativeEvent::StdoutLine(RpcStdoutLineEvent {
                                    process_id: pid_str.clone(),
                                    line,
                                }));
                            }
                        }
                        Err(_) => break,
                    }
                }
                if let Some(last) = framer.finish() {
                    sink(RpcNativeEvent::StdoutLine(RpcStdoutLineEvent {
                        process_id: pid_str,
                        line: last,
                    }));
                }
            })
        });

        let stderr_handle = stderr.map(|mut pipe| {
            let pid_str = process_id.clone();
            let sink = self.sink.clone();
            let proc_ref = managed.clone();
            thread::spawn(move || {
                let mut framer = StrictLfFramer::new();
                let mut buf = [0u8; 4096];
                loop {
                    match pipe.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            for line in framer.push_bytes(&buf[..n]) {
                                proc_ref
                                    .stderr_ring
                                    .lock()
                                    .expect("stderr_ring mutex")
                                    .push(line.clone());
                                sink(RpcNativeEvent::StderrLine(RpcStderrLineEvent {
                                    process_id: pid_str.clone(),
                                    line,
                                }));
                            }
                        }
                        Err(_) => break,
                    }
                }
                if let Some(last) = framer.finish() {
                    proc_ref
                        .stderr_ring
                        .lock()
                        .expect("stderr_ring mutex")
                        .push(last.clone());
                    sink(RpcNativeEvent::StderrLine(RpcStderrLineEvent {
                        process_id: pid_str,
                        line: last,
                    }));
                }
            })
        });

        let sink = self.sink.clone();
        thread::spawn(move || {
            let wait_result = child.wait();

            // Drain stdout and stderr before emitting Exit so trailing responses or
            // startup error lines always arrive before the exit notification.
            if let Some(h) = stdout_handle {
                let _ = h.join();
            }
            if let Some(h) = stderr_handle {
                let _ = h.join();
            }

            managed.release_handles_after_exit();
            managed.mark_exited();

            let expected = managed.expected_shutdown.load(Ordering::SeqCst);
            let (exit_code, error) = match wait_result {
                Ok(status) => (status.code(), None),
                Err(err) => (None, Some(format!("Failed waiting for child process: {err}"))),
            };

            sink(RpcNativeEvent::Exit(RpcExitEvent {
                process_id,
                exit_code,
                expected,
                error,
            }));
        });
    }

    /// Writes a single JSONL line (appending `\n`) to the child's `stdin` and flushes.
    pub fn send_line(&self, process_id: &str, line: &str) -> Result<(), String> {
        let proc_ref = self
            .processes
            .lock()
            .expect("processes mutex")
            .get(process_id)
            .cloned()
            .ok_or_else(|| format!("Unknown RPC process: {process_id}"))?;

        if proc_ref.exited.load(Ordering::SeqCst) {
            return Err(format!("RPC process already exited: {process_id}"));
        }

        let mut guard = proc_ref.stdin.lock().expect("stdin mutex");
        let stdin = guard
            .as_mut()
            .ok_or_else(|| format!("RPC stdin is closed: {process_id}"))?;

        let clean = line.trim_end_matches(['\r', '\n']);
        stdin
            .write_all(clean.as_bytes())
            .and_then(|()| stdin.write_all(b"\n"))
            .and_then(|()| stdin.flush())
            .map_err(|e| format!("Failed writing to RPC stdin ({process_id}): {e}"))
    }

    /// Gracefully stops `process_id` via `stdin` EOF, force-killing the process tree
    /// if it does not exit within `timeout`.
    pub fn stop_process(&self, process_id: &str, timeout: Duration) -> Result<(), String> {
        let proc_ref = self
            .processes
            .lock()
            .expect("processes mutex")
            .get(process_id)
            .cloned();

        let Some(proc_ref) = proc_ref else {
            return Ok(());
        };

        Self::stop_managed(&proc_ref, timeout);
        Ok(())
    }

    /// Gracefully stops all active RPC processes (closing stdin EOF, force-killing on timeout).
    pub fn stop_all(&self, timeout: Duration) {
        let active: Vec<Arc<ManagedProcess>> = self
            .processes
            .lock()
            .expect("processes mutex")
            .values()
            .filter(|p| !p.exited.load(Ordering::SeqCst))
            .cloned()
            .collect();

        let deadline = Instant::now() + timeout;
        for proc_ref in &active {
            proc_ref.mark_expected_shutdown();
            proc_ref.close_stdin();
        }
        for proc_ref in active {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if !proc_ref.wait_for_exit(remaining) {
                proc_ref.force_kill_tree();
                let _ = proc_ref.wait_for_exit(Duration::from_millis(1000));
            }
        }
    }

    fn stop_managed(proc_ref: &ManagedProcess, timeout: Duration) {
        if proc_ref.exited.load(Ordering::SeqCst) {
            return;
        }
        proc_ref.mark_expected_shutdown();
        proc_ref.close_stdin();

        if !proc_ref.wait_for_exit(timeout) {
            proc_ref.force_kill_tree();
            let _ = proc_ref.wait_for_exit(Duration::from_millis(1000));
        }
    }

    /// Returns the buffered `stderr` lines for `process_id`.
    pub fn stderr_buffer(&self, process_id: &str) -> Vec<String> {
        let proc_ref = self
            .processes
            .lock()
            .expect("processes mutex")
            .get(process_id)
            .cloned();

        match proc_ref {
            Some(p) => p.stderr_ring.lock().expect("stderr_ring mutex").snapshot(),
            None => Vec::new(),
        }
    }
}

/// Builds the CLI argument vector for spawning `pi --mode rpc`.
pub(crate) fn build_rpc_args(
    session_path: Option<&str>,
    extra_args: Option<&[String]>,
) -> Vec<String> {
    let mut owned_args = vec!["--mode".to_owned(), "rpc".to_owned()];
    if let Some(session) = session_path.map(str::trim).filter(|s| !s.is_empty()) {
        owned_args.push("--session".to_owned());
        owned_args.push(session.to_owned());
    }
    if let Some(extra) = extra_args {
        owned_args.extend(
            extra
                .iter()
                .map(|arg| arg.trim())
                .filter(|arg| !arg.is_empty())
                .map(str::to_owned),
        );
    }
    owned_args
}

impl Drop for RpcProcessManager {
    fn drop(&mut self) {
        self.stop_all(Duration::from_millis(1000));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, fs, sync::mpsc};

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
                "pi-desktop-rpc-{label}-{}-{nanos}",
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

    fn is_pid_alive(pid: u32) -> bool {
        #[cfg(windows)]
        {
            use windows_sys::Win32::{
                Foundation::{CloseHandle, STILL_ACTIVE},
                System::Threading::{
                    GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
                },
            };
            // SAFETY: querying process exit status for `pid`.
            let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if handle.is_null() {
                return false;
            }
            let mut exit_code: u32 = 0;
            // SAFETY: `handle` is valid and `exit_code` is writable.
            let ok = unsafe { GetExitCodeProcess(handle, &raw mut exit_code) };
            unsafe { CloseHandle(handle) };
            ok != 0 && exit_code == STILL_ACTIVE as u32
        }
        #[cfg(not(windows))]
        {
            std::path::Path::new(&format!("/proc/{pid}")).exists()
        }
    }

    #[test]
    fn strict_lf_framing_preserves_unicode_separators_and_handles_chunked_crlf() {
        let mut framer = StrictLfFramer::new();
        let line_with_unicode = "{\"text\":\"a\u{2028}b\u{2029}c\u{0085}d\\r\"}";
        let payload = format!("{line_with_unicode}\r\n{{\"ok\":1}}\n{{\"mid\":\"x\ry\"}}\r\ntail");
        let bytes = payload.as_bytes();

        // Feed in tiny 3-byte chunks so multi-byte UTF-8 sequences (including U+2028/U+2029)
        // and `\r\n` boundaries are split across chunks.
        let mut collected = Vec::new();
        for chunk in bytes.chunks(3) {
            collected.extend(framer.push_bytes(chunk));
        }
        assert_eq!(
            collected,
            vec![
                line_with_unicode.to_owned(),
                "{\"ok\":1}".to_owned(),
                "{\"mid\":\"x\ry\"}".to_owned(),
            ]
        );
        assert_eq!(framer.finish(), Some("tail".to_owned()));
        assert_eq!(framer.finish(), None);
    }

    #[test]
    fn stderr_ring_buffer_retains_latest_500_lines() {
        let mut ring = StderrRingBuffer::new(MAX_STDERR_LINES);
        for i in 0..620 {
            ring.push(format!("err-{i}"));
        }
        let snap = ring.snapshot();
        assert_eq!(snap.len(), 500);
        assert_eq!(snap.first().map(String::as_str), Some("err-120"));
        assert_eq!(snap.last().map(String::as_str), Some("err-619"));
    }

    #[test]
    fn rpc_process_graceful_shutdown_via_stdin_eof_and_stderr_isolation() {
        let tmp = TempDir::new("graceful");
        let script = tmp.write_file(
            "mock-pi.js",
            r#"
const readline = require("node:readline");
process.stderr.write("diag-startup\n");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  process.stderr.write("diag-echo\n");
  process.stdout.write(JSON.stringify({ echo: line, sep: "x\u2028y\u2029z" }) + "\n");
});
rl.on("close", () => {
  process.stderr.write("diag-eof\n");
  process.exit(0);
});
"#,
        );

        let (tx, rx) = mpsc::channel();
        let manager = RpcProcessManager::new(Arc::new(move |ev| {
            let _ = tx.send(ev);
        }));

        let started = manager
            .spawn_resolved(&script, PiDiscoverySource::Custom, &tmp.path, None, None)
            .expect("spawn mock pi");

        manager
            .send_line(&started.process_id, "{\"id\":\"1\",\"type\":\"get_state\"}")
            .expect("send line");

        let mut got_stdout = None;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(RpcNativeEvent::StdoutLine(ev)) = rx.recv_timeout(Duration::from_millis(200)) {
                got_stdout = Some(ev.line);
                break;
            }
        }
        let stdout_line = got_stdout.expect("stdout line");
        assert!(stdout_line.contains("\"echo\":\"{\\\"id\\\":\\\"1\\\",\\\"type\\\":\\\"get_state\\\"}\""));
        assert!(stdout_line.contains('\u{2028}'));
        assert!(stdout_line.contains('\u{2029}'));

        manager
            .stop_process(&started.process_id, Duration::from_secs(3))
            .expect("graceful stop");

        let mut exit_event = None;
        let mut stderr_lines = Vec::new();
        let drain_deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < drain_deadline {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(RpcNativeEvent::StderrLine(ev)) => stderr_lines.push(ev.line),
                Ok(RpcNativeEvent::Exit(ev)) => {
                    exit_event = Some(ev);
                    break;
                }
                Ok(RpcNativeEvent::StdoutLine(ev)) => {
                    panic!("unexpected stdout line mixed with stderr: {}", ev.line);
                }
                Err(_) => continue,
            }
        }

        let exit_event = exit_event.expect("exit event");
        assert!(exit_event.expected);
        assert_eq!(exit_event.exit_code, Some(0));

        let buffered = manager.stderr_buffer(&started.process_id);
        assert!(buffered.contains(&"diag-startup".to_owned()));
        assert!(buffered.contains(&"diag-echo".to_owned()));
        assert!(buffered.contains(&"diag-eof".to_owned()));
        assert!(!buffered.iter().any(|l| l.contains("\"echo\"")));
        let _ = stderr_lines;
    }

    #[test]
    fn rpc_process_force_kills_hanging_process_tree_without_orphans() {
        let tmp = TempDir::new("force-kill");
        let pid_file = tmp.path.join("grandchild.pid");
        let child_js = tmp.write_file(
            "hang-pi.js",
            r#"
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const pidFile = process.env.GRANDCHILD_PID_FILE;
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
fs.writeFileSync(pidFile, String(child.pid));
process.stdout.write("ready\n");
// Intentionally ignore stdin EOF and hang forever so timeout kill is exercised.
process.stdin.resume();
setInterval(() => {}, 1000);
"#,
        );

        let entry = if cfg!(windows) {
            tmp.write_file(
                "hang-pi.cmd",
                &format!(
                    "@echo off\r\nset GRANDCHILD_PID_FILE={}\r\nnode \"{}\" %*\r\n",
                    pid_file.display(),
                    child_js.display()
                ),
            )
        } else {
            // Wrap with env var on Unix via tiny wrapper script.
            let sh = tmp.write_file(
                "hang-pi.sh",
                &format!(
                    "#!/bin/sh\nexport GRANDCHILD_PID_FILE=\"{}\"\nexec node \"{}\" \"$@\"\n",
                    pid_file.display(),
                    child_js.display()
                ),
            );
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mut perms = fs::metadata(&sh).expect("meta").permissions();
                perms.set_mode(0o755);
                fs::set_permissions(&sh, perms).expect("chmod");
            }
            sh
        };

        let (tx, rx) = mpsc::channel();
        let manager = RpcProcessManager::new(Arc::new(move |ev| {
            let _ = tx.send(ev);
        }));

        let started = manager
            .spawn_resolved(&entry, PiDiscoverySource::Custom, &tmp.path, None, None)
            .expect("spawn hanging process");

        // Wait until child reports ready and grandchild pid file is written.
        let ready_deadline = Instant::now() + Duration::from_secs(5);
        let mut saw_ready = false;
        while Instant::now() < ready_deadline {
            if let Ok(RpcNativeEvent::StdoutLine(ev)) = rx.recv_timeout(Duration::from_millis(100))
                && ev.line == "ready"
            {
                saw_ready = true;
                break;
            }
        }
        assert!(saw_ready, "hanging child did not emit ready");

        let grandchild_pid: u32 = fs::read_to_string(&pid_file)
            .expect("read grandchild pid")
            .trim()
            .parse()
            .expect("parse grandchild pid");

        let stop_start = Instant::now();
        manager
            .stop_process(&started.process_id, Duration::from_millis(150))
            .expect("force stop");
        assert!(stop_start.elapsed() < Duration::from_secs(3));

        let mut exit_event = None;
        let exit_deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < exit_deadline {
            if let Ok(RpcNativeEvent::Exit(ev)) = rx.recv_timeout(Duration::from_millis(100)) {
                exit_event = Some(ev);
                break;
            }
        }
        let exit_event = exit_event.expect("exit event after forced kill");
        assert!(exit_event.expected);

        // Give the OS a brief moment to finalize process teardown and verify zero orphans.
        let wait_dead = Instant::now() + Duration::from_secs(2);
        while Instant::now() < wait_dead
            && (is_pid_alive(started.pid) || is_pid_alive(grandchild_pid))
        {
            thread::sleep(Duration::from_millis(25));
        }

        assert!(!is_pid_alive(started.pid), "root pid survived kill");
        #[cfg(windows)]
        assert!(
            !is_pid_alive(grandchild_pid),
            "grandchild pid survived Windows Job Object termination"
        );
    }

    #[test]
    fn build_rpc_args_appends_session_and_non_empty_extra_args() {
        assert_eq!(build_rpc_args(None, None), vec!["--mode", "rpc"]);

        let extra = vec![
            " --provider ".to_owned(),
            "anthropic".to_owned(),
            "   ".to_owned(),
            "--no-tools".to_owned(),
        ];
        let args = build_rpc_args(Some("  /tmp/s1.jsonl "), Some(&extra));
        assert_eq!(
            args,
            vec![
                "--mode",
                "rpc",
                "--session",
                "/tmp/s1.jsonl",
                "--provider",
                "anthropic",
                "--no-tools",
            ]
        );

        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let cmd = discovery::build_pi_command(Path::new("pi.exe"), &arg_refs);
        let cmd_args: Vec<String> = cmd
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(cmd_args, args);
    }
}
