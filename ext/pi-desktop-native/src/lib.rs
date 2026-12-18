//! Local Rust `nshm` bridge for Pi Desktop (`pi-desktop-native`).

pub mod discovery;
pub mod rpc;

use std::{
    cell::RefCell,
    env,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use nsh_core::{
    element::{CallbackArgs, Local},
    file_dialog::{FileFilter, OpenDialog},
    prelude::*,
};
use tokio::sync::mpsc;

use discovery::{DiscoveredPi, PiDiscoverySource};
use rpc::{
    DEFAULT_STOP_TIMEOUT_MS, RpcExitEvent, RpcNativeEvent, RpcProcessManager, RpcStderrLineEvent,
    RpcStdoutLineEvent, StartRpcProcessOptions, StartedRpcProcess,
};

static NEXT_LISTENER_ID: AtomicU64 = AtomicU64::new(1);

thread_local! {
    static DISCOVERY_LISTENERS: RefCell<Vec<(u64, Callback<PiDiscoveryResult>)>> =
        const { RefCell::new(Vec::new()) };
    static RPC_STDOUT_LISTENERS: RefCell<Vec<(u64, Callback<RpcStdoutLineEvent>)>> =
        const { RefCell::new(Vec::new()) };
    static RPC_STDERR_LISTENERS: RefCell<Vec<(u64, Callback<RpcStderrLineEvent>)>> =
        const { RefCell::new(Vec::new()) };
    static RPC_EXIT_LISTENERS: RefCell<Vec<(u64, Callback<RpcExitEvent>)>> =
        const { RefCell::new(Vec::new()) };
}

#[derive(Default)]
struct RpcLocalState {
    manager: OnceLock<Arc<RpcProcessManager>>,
}

impl RpcLocalState {
    fn manager(&self) -> Arc<RpcProcessManager> {
        self.manager
            .get_or_init(|| {
                let (tx, mut rx) = mpsc::unbounded_channel::<RpcNativeEvent>();
                spawn(async move {
                    while let Some(ev) = rx.recv().await {
                        dispatch_rpc_event(ev);
                    }
                });
                Arc::new(RpcProcessManager::new(Arc::new(move |ev| {
                    let _ = tx.send(ev);
                })))
            })
            .clone()
    }
}

impl Local for RpcLocalState {
    fn close(&self) {
        if let Some(manager) = self.manager.get() {
            manager.stop_all(Duration::from_millis(1500));
        }
    }
}

/// What `pi-desktop-native` exports to TSX (`import { ... } from "pi-desktop-native"`).
#[native_module("pi-desktop-native")]
fn native(registry: &mut Registry) {
    registry.module::<PiBridge>();
}

/// Result of discovering the `pi` CLI executable and probing `--version`.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct PiDiscoveryResult {
    /// Resolved path to the `pi` CLI executable or JS entry point, if found.
    pub path: Option<String>,
    /// Trimmed version string reported by `pi --version`, if available.
    pub version: Option<String>,
    /// Discovery tier (`custom`, `path`, `dev_fallback`, or `not_found`).
    pub source: PiDiscoverySource,
    /// Diagnostic error message if discovery or version probing failed.
    pub error: Option<String>,
}

impl From<DiscoveredPi> for PiDiscoveryResult {
    fn from(value: DiscoveredPi) -> Self {
        Self {
            path: value.path.map(|p| p.to_string_lossy().into_owned()),
            version: value.version,
            source: value.source,
            error: value.error,
        }
    }
}

/// Native bridge for discovering `pi` and managing `pi --mode rpc` subprocesses.
#[module]
pub struct PiBridge;

#[module]
impl PiBridge {
    /// Subscribes to `pi` discovery updates pushed from Rust to TSX.
    pub fn on_discovery(#[args(result)] listener: Callback<PiDiscoveryResult>) -> Stop {
        register_listener(&DISCOVERY_LISTENERS, listener)
    }

    /// Asynchronously discovers `pi` (custom path -> system PATH -> local repo fallback),
    /// probes `--version`, pushes the result to registered listeners, and resolves with it.
    pub async fn discover_pi(custom_path: Option<String>) -> Result<PiDiscoveryResult, String> {
        let discovered = blocking(move || discovery::discover_pi(custom_path.as_deref()))
            .await
            .map_err(|e| format!("Discovery task failed: {e}"))?;
        let result = PiDiscoveryResult::from(discovered);
        post_to_listeners(&DISCOVERY_LISTENERS, &result);
        Ok(result)
    }

    /// Returns the desktop process's initial working directory.
    pub async fn get_initial_cwd() -> Result<String, String> {
        let cwd = env::current_dir()
            .map_err(|e| format!("Failed to read current working directory: {e}"))?;
        Ok(cwd.to_string_lossy().into_owned())
    }

    /// Checks whether this repository's locally built CLI (`packages/coding-agent/dist/`)
    /// is available and probes `--version`.
    pub async fn detect_dev_local_cli() -> Result<PiDiscoveryResult, String> {
        let discovered = blocking(discovery::detect_dev_local_cli)
            .await
            .map_err(|e| format!("Local CLI detection task failed: {e}"))?;
        Ok(PiDiscoveryResult::from(discovered))
    }

    /// Opens the OS native file picker to choose a `pi` executable or script path.
    pub async fn pick_pi_executable() -> Result<Option<String>, String> {
        let dialog = OpenDialog::files()
            .title("Select pi executable")
            .filter(FileFilter::new(
                "Executables & Scripts",
                ["exe", "cmd", "bat", "ps1", "js", "mjs", "cjs"],
            ));
        let picked = pick_paths(dialog).await?;
        Ok(picked
            .and_then(|mut paths| paths.drain(..).next())
            .map(|path| path.to_string_lossy().into_owned()))
    }

    /// Spawns a `pi --mode rpc` subprocess attached to `options.cwd`.
    pub async fn start_rpc_process(
        options: StartRpcProcessOptions,
        sys: System,
    ) -> Result<StartedRpcProcess, String> {
        let manager = sys.locals.get::<RpcLocalState>().manager();
        blocking(move || manager.start_process(options))
            .await
            .map_err(|e| format!("Spawn task failed: {e}"))?
    }

    /// Writes a single JSONL line (terminated by `\n`) to the subprocess's `stdin`.
    pub async fn send_rpc_line(
        process_id: String,
        line: String,
        sys: System,
    ) -> Result<(), String> {
        let manager = sys.locals.get::<RpcLocalState>().manager();
        blocking(move || manager.send_line(&process_id, &line))
            .await
            .map_err(|e| format!("Send task failed: {e}"))?
    }

    /// Gracefully stops a `pi --mode rpc` subprocess via `stdin` EOF, force-killing
    /// the process tree after `timeoutMs` (default 3000ms).
    pub async fn stop_rpc_process(
        process_id: String,
        timeout_ms: Option<u32>,
        sys: System,
    ) -> Result<(), String> {
        let manager = sys.locals.get::<RpcLocalState>().manager();
        let timeout = Duration::from_millis(u64::from(timeout_ms.unwrap_or(DEFAULT_STOP_TIMEOUT_MS as u32)));
        blocking(move || manager.stop_process(&process_id, timeout))
            .await
            .map_err(|e| format!("Stop task failed: {e}"))?
    }

    /// Gracefully stops all active `pi --mode rpc` subprocesses managed by this app instance.
    pub async fn stop_all_rpc_processes(
        timeout_ms: Option<u32>,
        sys: System,
    ) -> Result<(), String> {
        let manager = sys.locals.get::<RpcLocalState>().manager();
        let timeout = Duration::from_millis(u64::from(timeout_ms.unwrap_or(DEFAULT_STOP_TIMEOUT_MS as u32)));
        blocking(move || manager.stop_all(timeout))
            .await
            .map_err(|e| format!("Stop-all task failed: {e}"))?;
        Ok(())
    }

    /// Returns the bounded ring buffer (up to 500 lines) of `stderr` lines for `processId`.
    pub fn get_stderr_buffer(process_id: String, sys: System) -> Vec<String> {
        let manager = sys.locals.get::<RpcLocalState>().manager();
        manager.stderr_buffer(&process_id)
    }

    /// Subscribes to LF-framed `stdout` JSONL lines emitted by `pi --mode rpc`.
    pub fn on_rpc_stdout_line(#[args(event)] listener: Callback<RpcStdoutLineEvent>) -> Stop {
        register_listener(&RPC_STDOUT_LISTENERS, listener)
    }

    /// Subscribes to `stderr` diagnostic lines emitted by `pi --mode rpc`.
    pub fn on_rpc_stderr_line(#[args(event)] listener: Callback<RpcStderrLineEvent>) -> Stop {
        register_listener(&RPC_STDERR_LISTENERS, listener)
    }

    /// Subscribes to `pi --mode rpc` process exit events (after stdout/stderr drain).
    pub fn on_rpc_exit(#[args(event)] listener: Callback<RpcExitEvent>) -> Stop {
        register_listener(&RPC_EXIT_LISTENERS, listener)
    }
}

fn register_listener<T: 'static>(
    slot: &'static std::thread::LocalKey<RefCell<Vec<(u64, Callback<T>)>>>,
    listener: Callback<T>,
) -> Stop {
    let id = NEXT_LISTENER_ID.fetch_add(1, Ordering::Relaxed);
    slot.with(|listeners| {
        listeners.borrow_mut().push((id, listener));
    });
    Stop::new(move || {
        slot.with(|listeners| {
            listeners
                .borrow_mut()
                .retain(|(entry_id, _)| *entry_id != id);
        });
    })
}

fn post_to_listeners<T>(
    slot: &'static std::thread::LocalKey<RefCell<Vec<(u64, Callback<T>)>>>,
    payload: &T,
) where
    T: Clone + CallbackArgs + 'static,
{
    let callbacks: Vec<Callback<T>> = slot.with(|listeners| {
        listeners
            .borrow()
            .iter()
            .map(|(_, cb)| cb.clone())
            .collect()
    });
    for cb in callbacks {
        cb.post(payload.clone());
    }
}

fn dispatch_rpc_event(ev: RpcNativeEvent) {
    match ev {
        RpcNativeEvent::StdoutLine(event) => post_to_listeners(&RPC_STDOUT_LISTENERS, &event),
        RpcNativeEvent::StderrLine(event) => post_to_listeners(&RPC_STDERR_LISTENERS, &event),
        RpcNativeEvent::Exit(event) => post_to_listeners(&RPC_EXIT_LISTENERS, &event),
    }
}
