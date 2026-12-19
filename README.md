# Pi Desktop

Native cross-platform desktop UI for Pi built with [NSH](https://nsh.dev/) (TSX UI + Rust `nshm` bridge) communicating with `pi --mode rpc`.

## Implemented Features (M1-M3)

### M1: Core RPC Session & Diagnostics (Issues 01-07)

- `pi` CLI discovery across custom path, system `PATH` (with Windows command resolution), and local repo dev fallback
- Thin Rust `nshm` RPC transport (`ext/pi-desktop-native`) with strict LF JSONL framing, bounded `stderr` ring buffer, and process-tree cleanup on exit
- Streaming chat timeline (`TextView` Markdown), abort (`agent_settled`), and history replay (`get_messages`)
- Collapsible Thinking blocks, structured tool-call cards, embedded `DiffView` for `edit` calls, and usage/cost stats bar
- Model picker, thinking-level selector, and manual/automatic compaction feedback
- Missing-CLI onboarding (native file picker + dev local CLI), no-models notice, crash recovery banner (`switch_session`), and `stderr` diagnostics drawer

### M2: Multi-Workspace Sessions, Concurrency & Rich Input (Issues 08-13)

- Frameless custom `TitleBar` with native drag region and platform window controls, paired with a resizable, collapsible two-column `SplitView`
- Desktop-only configuration persisted atomically to `desktop.json` (respecting `PI_CODING_AGENT_DIR`, never modifying `settings.json`)
- Rust local session scanner (`PI_CODING_AGENT_SESSION_DIR` > `PI_CODING_AGENT_DIR/sessions` > `~/.pi/agent/sessions`) and workspace sidebar with instant search, inline session renaming (`set_session_name`), non-destructive workspace hiding, and Trash-confirmed session deletion (`move_to_trash`)
- Concurrent multi-session pool with instant cold history preview (`readSessionMessages`), lazy `pi --mode rpc` spawning, live sidebar status (`idle`, `running`, `unread_done`, `error`), and idle LRU eviction (default 4, skipping active/busy/awaiting sessions)
- Running `steer` (`Enter`) and `follow_up` (`Alt+Enter` or mode toggle) queue panel, direct execution for extension slash commands while running, and `Esc` executing `clear_queue` before `abort` with draft refill
- Inline `!bash` (in context) and `!!bash` (local only) execution with streaming `bash_execution_update` cards, `abort_bash`, and history replay
- `/` command completion (`get_commands` with `extension` / `prompt` / `skill` badges), `@file` fuzzy workspace picker (auto-refreshing on workspace switch), and image attachments via picker, clipboard paste, or drag-and-drop

### M3: Extension UI, Session Tree & Desktop Polish (Issues 14-17)

- Active-session Extension UI (`select`, `confirm`, `input`, `editor` with timeout countdown that closes locally without sending stale responses) plus non-blocking `notify`, `setStatus`, `setWidget` (`aboveEditor` / `belowEditor`), `setTitle`, and per-session `set_editor_text`
- Non-intrusive background Extension UI routing: inactive sessions never steal input focus or pop global modals, instead lighting up a sidebar `Needs Input` badge and a clickable corner jump toast (auto-cleared on answer, timeout, or process exit)
- Session Tree drawer (`get_tree`) showing branch hierarchy and active leaf badge, `fork` with original prompt refill (`get_fork_messages`), branch `clone` (preserving state when `cancelled: true`), and `export_html` with native Save dialog and file-manager reveal
- Unified Settings dialog managing `customPiPath`, `extraPiArgs` (apply to new sessions or save and restart current session), immediate `System` / `Light` / `Dark` theme switching (`PI_DESKTOP_THEME`), idle LRU process limit (`1..16`), and active session `auto_compaction` / `auto_retry` switches
- Cross-platform native application menu (`Menu.setApplicationMenu`) and global shortcuts (`Ctrl/Cmd+N` New Session, `Ctrl/Cmd+B` Toggle Sidebar, `Ctrl/Cmd+K` Focus Search, `Ctrl/Cmd+,` Open Settings)

## Development

Prerequisites:
- `nsh` CLI (`0.10.0`)
- Rust toolchain (`cargo` / `rustc`)
- `pi` CLI installed on `PATH` (or selected via onboarding/Settings)

Commands (run inside `apps/pi-desktop`):

```sh
nsh check
nsh test
nsh build
nsh run --target windows .
```

Rust unit tests:

```sh
cargo test --manifest-path ext/pi-desktop-native/Cargo.toml
```
