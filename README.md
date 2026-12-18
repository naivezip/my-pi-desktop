# Pi Desktop

Native cross-platform desktop UI for Pi built with [NSH](https://nsh.dev/) (TSX UI + Rust `nshm` bridge) communicating with `pi --mode rpc`.

## Current Scope (M1)

- `pi` CLI discovery (custom path, system `PATH` with Windows command resolution, dev-mode fallback)
- Thin Rust `nshm` RPC transport (`ext/pi-desktop-native`) with strict LF JSONL framing, isolated `stderr` ring buffer, and process-tree cleanup on exit
- Single-session chat loop with streaming Markdown (`TextView`), abort (`agent_settled`), and history replay (`get_messages`)
- Collapsible Thinking blocks, structured tool-call cards, embedded `DiffView` for `edit` calls, and session usage/cost stats bar
- Model picker, thinking-level selector, and manual/automatic compaction feedback
- Missing-CLI onboarding (native file picker + dev local CLI), no-models notice, crash recovery banner (`switch_session`), and `stderr` diagnostics drawer

## Development

Prerequisites:
- `nsh` CLI (`0.10.0`)
- Rust toolchain (`cargo` / `rustc`)
- `pi` CLI installed on `PATH` (or selected via onboarding)

Commands:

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
