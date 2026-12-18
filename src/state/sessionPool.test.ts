import { expect, test } from "nsh/test";
import { RpcClient } from "../rpc/client";
import type {
  AgentMessage,
  ModelInfo,
  RpcSessionState,
  RpcTransport,
  RpcTransportExit,
  SessionStats,
} from "../rpc/types";
import {
  createDesktopConfig,
  DEFAULT_MAX_IDLE_PROCESSES,
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  type DesktopConfigData,
} from "./desktopConfig";
import { createSessionPool, type LocalSessionSummary } from "./sessionPool";

const SAMPLE_MODEL: ModelInfo = {
  id: "claude-sonnet-4",
  name: "Claude Sonnet 4",
  api: "anthropic-messages",
  provider: "anthropic",
  baseUrl: "https://api.anthropic.com",
  reasoning: true,
  input: ["text", "image"],
  contextWindow: 200_000,
  maxTokens: 8192,
  cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
};

class FakePoolTransport implements RpcTransport {
  readonly cwd: string;
  readonly sessionPath: string | null;
  readonly commands: Array<{ id?: string; type: string; [key: string]: unknown }> = [];
  stopCount = 0;

  private readonly stdoutListeners = new Set<(line: string) => void>();
  private readonly stderrListeners = new Set<(line: string) => void>();
  private readonly exitListeners = new Set<(event: RpcTransportExit) => void>();
  private readonly onCommand: (
    cmd: { id?: string; type: string; [key: string]: unknown },
    transport: FakePoolTransport,
  ) => void;

  constructor(
    cwd: string,
    sessionPath: string | null,
    onCommand: (
      cmd: { id?: string; type: string; [key: string]: unknown },
      transport: FakePoolTransport,
    ) => void,
  ) {
    this.cwd = cwd;
    this.sessionPath = sessionPath;
    this.onCommand = onCommand;
  }

  async sendLine(line: string): Promise<void> {
    const cmd = JSON.parse(line) as { id?: string; type: string; [key: string]: unknown };
    this.commands.push(cmd);
    this.onCommand(cmd, this);
  }

  onStdoutLine(listener: (line: string) => void): () => void {
    this.stdoutListeners.add(listener);
    return () => this.stdoutListeners.delete(listener);
  }

  onStderrLine(listener: (line: string) => void): () => void {
    this.stderrListeners.add(listener);
    return () => this.stderrListeners.delete(listener);
  }

  onExit(listener: (event: RpcTransportExit) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  async stop(): Promise<void> {
    this.stopCount += 1;
    this.emitExit({ exitCode: 0, expected: true, error: null });
  }

  emitJson(payload: unknown): void {
    const line = JSON.stringify(payload);
    for (const listener of this.stdoutListeners) {
      listener(line);
    }
  }

  emitExit(event: RpcTransportExit): void {
    for (const listener of this.exitListeners) {
      listener(event);
    }
  }
}

function makeSessionState(sessionId: string, sessionFile: string): RpcSessionState {
  return {
    model: SAMPLE_MODEL,
    thinkingLevel: "medium",
    isStreaming: false,
    isCompacting: false,
    steeringMode: "one-at-a-time",
    followUpMode: "one-at-a-time",
    sessionId,
    sessionFile,
    sessionName: undefined,
    autoCompactionEnabled: true,
    messageCount: 0,
    pendingMessageCount: 0,
  };
}

function makeStats(sessionId: string): SessionStats {
  return {
    sessionId,
    userMessages: 1,
    assistantMessages: 1,
    toolCalls: 0,
    toolResults: 0,
    totalMessages: 2,
    tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, total: 150 },
    cost: 0.001,
    contextUsage: { tokens: 150, contextWindow: 200_000, percent: 0.1 },
  };
}

function respondHandshake(
  cmd: { id?: string; type: string; [key: string]: unknown },
  transport: FakePoolTransport,
  sessionId: string,
  history: readonly AgentMessage[] = [],
): boolean {
  if (cmd.type === "get_state") {
    transport.emitJson({
      id: cmd.id,
      type: "response",
      command: "get_state",
      success: true,
      data: makeSessionState(sessionId, transport.sessionPath ?? `C:\\sessions\\${sessionId}.jsonl`),
    });
    return true;
  }
  if (cmd.type === "get_messages") {
    transport.emitJson({
      id: cmd.id,
      type: "response",
      command: "get_messages",
      success: true,
      data: { messages: history },
    });
    return true;
  }
  if (cmd.type === "get_available_models") {
    transport.emitJson({
      id: cmd.id,
      type: "response",
      command: "get_available_models",
      success: true,
      data: { models: [SAMPLE_MODEL] },
    });
    return true;
  }
  if (cmd.type === "get_available_thinking_levels") {
    transport.emitJson({
      id: cmd.id,
      type: "response",
      command: "get_available_thinking_levels",
      success: true,
      data: { levels: ["off", "low", "medium", "high"] },
    });
    return true;
  }
  if (cmd.type === "get_session_stats") {
    transport.emitJson({
      id: cmd.id,
      type: "response",
      command: "get_session_stats",
      success: true,
      data: makeStats(sessionId),
    });
    return true;
  }
  if (cmd.type === "get_commands") {
    transport.emitJson({
      id: cmd.id,
      type: "response",
      command: "get_commands",
      success: true,
      data: { commands: [] },
    });
    return true;
  }
  return false;
}

test("desktopConfig manages workspaces, clamped debounced width, and config persistence", async () => {
  let savedPayloads: DesktopConfigData[] = [];
  let persisted: Partial<DesktopConfigData> = {
    workspaces: ["C:\\repo-a"],
    activeWorkspace: "C:\\repo-a",
    sidebarWidth: 280,
    sidebarCollapsed: false,
    customPiPath: null,
    lastSessionPath: "C:\\sessions\\a.jsonl",
    maxIdleProcesses: 3,
  };

  let timerSeq = 0;
  const scheduledTimers = new Map<number, () => void>();

  const config = createDesktopConfig({
    saveDebounceMs: 120,
    timers: {
      setTimeout(cb) {
        timerSeq += 1;
        scheduledTimers.set(timerSeq, cb);
        return timerSeq;
      },
      clearTimeout(id) {
        scheduledTimers.delete(id);
      },
    },
    storage: {
      async loadDesktopConfig() {
        return persisted;
      },
      async saveDesktopConfig(next) {
        persisted = next;
        savedPayloads.push(next);
      },
    },
  });

  expect(config.sidebarWidth()).toBe(DEFAULT_SIDEBAR_WIDTH);
  expect(config.maxIdleProcesses()).toBe(DEFAULT_MAX_IDLE_PROCESSES);

  await config.load();
  expect(config.workspaces()).toEqual(["C:\\repo-a"]);
  expect(config.sidebarWidth()).toBe(280);
  expect(config.maxIdleProcesses()).toBe(3);
  expect(config.extraPiArgs()).toEqual([]);
  expect(config.themeMode()).toBe("system");

  // Dedupe Windows paths differing only by trailing slash or casing.
  expect(config.addWorkspace("c:\\repo-a\\")).toBe(false);
  expect(config.addWorkspace("C:\\repo-b\\")).toBe(true);
  expect(config.workspaces()).toEqual(["C:\\repo-a", "C:\\repo-b"]);
  await config.flush();

  // Debounced sidebar width updates clamp and coalesce into one save.
  savedPayloads = [];
  config.setSidebarWidth(90);
  expect(config.sidebarWidth()).toBe(MIN_SIDEBAR_WIDTH);
  config.setSidebarWidth(999);
  expect(config.sidebarWidth()).toBe(MAX_SIDEBAR_WIDTH);
  config.setSidebarWidth(310);
  expect(savedPayloads.length).toBe(0);
  expect(scheduledTimers.size).toBe(1);

  for (const cb of scheduledTimers.values()) {
    cb();
  }
  scheduledTimers.clear();
  await config.flush();
  expect(savedPayloads.length).toBe(1);
  expect(savedPayloads[0]?.sidebarWidth).toBe(310);

  // Hiding the active workspace updates activeWorkspace to the remaining workspace.
  expect(config.hideWorkspace("C:\\repo-a")).toBe(true);
  expect(config.workspaces()).toEqual(["C:\\repo-b"]);
  expect(config.activeWorkspace()).toBe("C:\\repo-b");

  expect(config.toggleSidebar()).toBe(true);
  config.setCustomPiPath("C:\\tools\\pi.cmd");
  config.setExtraPiArgs([" --no-extensions ", "", "--thinking", "high"]);
  config.setThemeMode("dark");
  config.setLastSessionPath("C:\\sessions\\b.jsonl");
  await config.flush();

  expect(persisted.sidebarCollapsed).toBe(true);
  expect(persisted.customPiPath).toBe("C:\\tools\\pi.cmd");
  expect(persisted.extraPiArgs).toEqual(["--no-extensions", "--thinking", "high"]);
  expect(persisted.themeMode).toBe("dark");
  expect(persisted.lastSessionPath).toBe("C:\\sessions\\b.jsonl");
  config.dispose();
});

test("cold preview hydrates messages without spawning rpc, then lazily spawns on sendPrompt", async () => {
  const spawned: Array<{ cwd: string; sessionPath: string | null; transport: FakePoolTransport }> = [];
  const readCalls: string[] = [];

  const sessionSummary: LocalSessionSummary = {
    sessionPath: "C:\\sessions\\cold-1.jsonl",
    sessionId: "cold-1",
    cwd: "C:\\repo-alpha",
    title: "Cold History Session",
    updatedAt: 1000,
  };

  const pool = createSessionPool({
    async readSessionMessages(sessionPath) {
      readCalls.push(sessionPath);
      return [
        { role: "user", content: "Old question", timestamp: 10 },
        {
          role: "assistant",
          content: [{ type: "text", text: "Old answer" }],
          stopReason: "stop",
          timestamp: 11,
        },
      ];
    },
    async createClient(params) {
      const transport = new FakePoolTransport(
        params.cwd,
        params.sessionPath ?? null,
        (cmd, tr) => {
          if (
            respondHandshake(cmd, tr, "cold-1", [
              { role: "user", content: "Old question", timestamp: 10 },
              {
                role: "assistant",
                content: [{ type: "text", text: "Old answer" }],
                stopReason: "stop",
                timestamp: 11,
              },
            ])
          ) {
            return;
          }
          if (cmd.type === "prompt") {
            tr.emitJson({
              id: cmd.id,
              type: "response",
              command: "prompt",
              success: true,
              data: { disposition: "started" },
            });
            tr.emitJson({ type: "agent_start" });
            tr.emitJson({
              type: "message_end",
              message: {
                role: "assistant",
                content: [{ type: "text", text: `Reply: ${String(cmd.message ?? "")}` }],
                stopReason: "stop",
                timestamp: 20,
              },
            });
            tr.emitJson({ type: "agent_settled", aborted: false });
          }
        },
      );
      spawned.push({ cwd: params.cwd, sessionPath: params.sessionPath ?? null, transport });
      return new RpcClient(transport);
    },
  });

  pool.setDiscoveredSessions([sessionSummary]);
  const selected = await pool.selectSession(sessionSummary.sessionPath);

  expect(readCalls).toEqual([sessionSummary.sessionPath]);
  expect(spawned.length).toBe(0);
  expect(selected.isHot).toBe(false);
  expect(pool.hotCount()).toBe(0);
  expect(pool.activeTimeline().length).toBe(2);
  expect(pool.activeTimeline()[0]?.kind).toBe("user");

  const sent = await pool.sendPrompt(sessionSummary.sessionPath, "Follow up now");
  expect(sent).toBe(true);
  expect(spawned.length).toBe(1);
  expect(spawned[0]?.cwd).toBe("C:\\repo-alpha");
  expect(spawned[0]?.sessionPath).toBe("C:\\sessions\\cold-1.jsonl");
  expect(pool.hotCount()).toBe(1);
  expect(
    pool.activeTimeline().some(
      (item) =>
        item.kind === "assistant" &&
        item.blocks.some((b) => b.kind === "text" && b.text === "Reply: Follow up now"),
    ),
  ).toBe(true);

  await pool.disposeAll();
});

test("runs Session A and B concurrently without cross-talk, tracks unread_done, and clears on switch", async () => {
  const transports = new Map<string, FakePoolTransport>();
  let seq = 0;

  const pool = createSessionPool({
    async createClient(params) {
      seq += 1;
      const id = `sess-${seq}`;
      const transport = new FakePoolTransport(
        params.cwd,
        params.sessionPath ?? null,
        (cmd, tr) => {
          if (respondHandshake(cmd, tr, id)) {
            return;
          }
          if (cmd.type === "prompt") {
            tr.emitJson({
              id: cmd.id,
              type: "response",
              command: "prompt",
              success: true,
              data: { disposition: "started" },
            });
            tr.emitJson({ type: "agent_start" });
            tr.emitJson({
              type: "message_start",
              message: { role: "assistant", content: [], stopReason: "pending", timestamp: 2 },
            });
            tr.emitJson({
              type: "message_update",
              assistantMessageEvent: { type: "text_start", contentIndex: 0 },
            });
            tr.emitJson({
              type: "message_update",
              assistantMessageEvent: {
                type: "text_delta",
                contentIndex: 0,
                delta: `Stream(${id}): ${String(cmd.message ?? "")}`,
              },
            });
            // Keep session A open until test completes it manually; session B settles immediately.
            if (id === "sess-2") {
              tr.emitJson({
                type: "message_end",
                message: {
                  role: "assistant",
                  content: [{ type: "text", text: `Stream(${id}): ${String(cmd.message ?? "")}` }],
                  stopReason: "stop",
                  timestamp: 3,
                },
              });
              tr.emitJson({ type: "agent_settled", aborted: false });
            }
          }
        },
      );
      transports.set(id, transport);
      return new RpcClient(transport);
    },
  });

  const sessionA = await pool.createNewSession("C:\\repo-a");
  await pool.sendPrompt(sessionA.sessionKey, "Task A");
  expect(pool.getStatus(sessionA.sessionKey)).toBe("running");

  const sessionB = await pool.createNewSession("C:\\repo-b");
  expect(pool.activeSessionKey()).toBe(sessionB.sessionKey);
  await pool.sendPrompt(sessionB.sessionKey, "Task B");

  // Session A is still running in the background while B finished cleanly.
  expect(pool.getStatus(sessionA.sessionKey)).toBe("running");
  expect(pool.getStatus(sessionB.sessionKey)).toBe("idle");
  expect(
    pool.activeTimeline().some(
      (item) =>
        item.kind === "assistant" &&
        item.blocks.some((b) => b.kind === "text" && b.text === "Stream(sess-2): Task B"),
    ),
  ).toBe(true);

  // Background Session A emits incremental tool/text output and finishes while B is active.
  const transportA = transports.get("sess-1")!;
  transportA.emitJson({
    type: "message_update",
    assistantMessageEvent: {
      type: "text_delta",
      contentIndex: 0,
      delta: " [done in background]",
    },
  });
  transportA.emitJson({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "Stream(sess-1): Task A [done in background]" }],
      stopReason: "stop",
      timestamp: 4,
    },
  });
  transportA.emitJson({ type: "agent_settled", aborted: false });

  expect(pool.getStatus(sessionA.sessionKey)).toBe("unread_done");
  // Session B's timeline was never polluted by A's events.
  expect(
    pool.activeTimeline().some(
      (item) =>
        item.kind === "assistant" &&
        item.blocks.some((b) => b.kind === "text" && b.text.includes("Task A")),
    ),
  ).toBe(false);

  // Switching back to A clears unread_done and shows full background result.
  await pool.selectSession(sessionA.sessionKey);
  expect(pool.getStatus(sessionA.sessionKey)).toBe("idle");
  expect(
    pool.activeTimeline().some(
      (item) =>
        item.kind === "assistant" &&
        item.blocks.some(
          (b) => b.kind === "text" && b.text === "Stream(sess-1): Task A [done in background]",
        ),
    ),
  ).toBe(true);

  await pool.disposeAll();
});

test("LRU eviction stops oldest idle process while skipping active, running, compacting, and awaiting processes", async () => {
  let clock = 100;
  let seq = 0;
  const transportsBySession = new Map<string, FakePoolTransport>();

  const pool = createSessionPool({
    maxIdleProcesses: 2,
    now: () => {
      clock += 10;
      return clock;
    },
    async createClient(params) {
      seq += 1;
      const id = `lru-${seq}`;
      const transport = new FakePoolTransport(
        params.cwd,
        params.sessionPath ?? null,
        (cmd, tr) => {
          if (respondHandshake(cmd, tr, id)) {
            return;
          }
          if (cmd.type === "prompt") {
            tr.emitJson({
              id: cmd.id,
              type: "response",
              command: "prompt",
              success: true,
              data: { disposition: "started" },
            });
            tr.emitJson({ type: "agent_start" });
          }
        },
      );
      if (params.sessionPath) {
        transportsBySession.set(params.sessionPath, transport);
      }
      return new RpcClient(transport);
    },
  });

  const s1 = "C:\\sessions\\s1.jsonl";
  const s2 = "C:\\sessions\\s2.jsonl";
  const s3 = "C:\\sessions\\s3.jsonl";
  const s4 = "C:\\sessions\\s4.jsonl";
  const s5 = "C:\\sessions\\s5.jsonl";

  pool.setDiscoveredSessions([
    { sessionPath: s1, cwd: "C:\\repo", title: "S1", updatedAt: 1 },
    { sessionPath: s2, cwd: "C:\\repo", title: "S2", updatedAt: 2 },
    { sessionPath: s3, cwd: "C:\\repo", title: "S3", updatedAt: 3 },
    { sessionPath: s4, cwd: "C:\\repo", title: "S4", updatedAt: 4 },
    { sessionPath: s5, cwd: "C:\\repo", title: "S5", updatedAt: 5 },
  ]);

  // Spawn S1 (running), S2 (awaiting interaction), S3 (idle), S4 (idle), S5 (active idle).
  await pool.selectSession(s1);
  await pool.sendPrompt(s1, "Keep running");
  expect(pool.getStatus(s1)).toBe("running");

  await pool.selectSession(s2);
  await pool.ensureHot(s2);
  pool.setAwaitingInteraction(s2, true);

  await pool.selectSession(s3);
  await pool.ensureHot(s3);

  await pool.selectSession(s4);
  await pool.ensureHot(s4);

  // S1 is running and S2 is awaiting interaction; S3 & S4 are idle (count = 2 <= max 2).
  expect(pool.idleHotCount()).toBe(2);
  expect(pool.getEntry(s1)?.isHot).toBe(true);
  expect(pool.getEntry(s2)?.isHot).toBe(true);
  expect(pool.getEntry(s3)?.isHot).toBe(true);
  expect(pool.getEntry(s4)?.isHot).toBe(true);

  // Opening S5 makes idle hot processes = [S3, S4, S5] -> oldest idle S3 must be evicted!
  await pool.selectSession(s5);
  await pool.ensureHot(s5);

  expect(pool.getEntry(s1)?.isHot).toBe(true);
  expect(pool.getEntry(s2)?.isHot).toBe(true);
  expect(pool.getEntry(s3)?.isHot).toBe(false);
  expect(transportsBySession.get(s3)?.stopCount).toBe(1);
  expect(pool.getEntry(s4)?.isHot).toBe(true);
  expect(pool.getEntry(s5)?.isHot).toBe(true);
  expect(pool.idleHotCount()).toBe(2);

  // Releasing interaction on S2 triggers idle eviction down to maxIdleProcesses (2).
  // Since S2 just finished interacting, S4 is now oldest idle and gets evicted while S1 stays running.
  pool.setAwaitingInteraction(s2, false);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(pool.idleHotCount()).toBe(2);
  expect(pool.getEntry(s4)?.isHot).toBe(false);
  expect(pool.getEntry(s2)?.isHot).toBe(true);
  expect(pool.getEntry(s1)?.isHot).toBe(true);

  // Touch S5 then re-open S4: S2 (older than S5 and S4) is now evicted.
  pool.touchSession(s5);
  await pool.selectSession(s4);
  await pool.ensureHot(s4);
  expect(pool.getEntry(s2)?.isHot).toBe(false);
  expect(pool.getEntry(s4)?.isHot).toBe(true);
  expect(pool.getEntry(s5)?.isHot).toBe(true);
  expect(pool.getEntry(s1)?.isHot).toBe(true);

  await pool.disposeAll();
});

test("deleteSession trashes file, disposes hot process, and falls back smoothly when active", async () => {
  const trashed: string[] = [];
  const transports = new Map<string, FakePoolTransport>();

  const pool = createSessionPool({
    async trashSession(sessionPath) {
      trashed.push(sessionPath);
    },
    async createClient(params) {
      const transport = new FakePoolTransport(
        params.cwd,
        params.sessionPath ?? null,
        (cmd, tr) => {
          respondHandshake(cmd, tr, params.sessionPath ?? "new");
        },
      );
      if (params.sessionPath) {
        transports.set(params.sessionPath, transport);
      }
      return new RpcClient(transport);
    },
  });

  const s1 = "C:\\sessions\\del-1.jsonl";
  const s2 = "C:\\sessions\\del-2.jsonl";

  pool.setDiscoveredSessions([
    { sessionPath: s1, cwd: "C:\\repo", title: "First", updatedAt: 10 },
    { sessionPath: s2, cwd: "C:\\repo", title: "Second", updatedAt: 20 },
  ]);

  await pool.selectSession(s1);
  await pool.ensureHot(s1);

  const nextActive = await pool.deleteSession(s1);
  expect(trashed).toEqual([s1]);
  expect(transports.get(s1)?.stopCount).toBe(1);
  expect(nextActive).toBe(s2);
  expect(pool.activeSessionKey()).toBe(s2);
  expect(pool.entries().map((e) => e.sessionKey)).toEqual([s2]);

  // Deleting the last remaining session returns clean blank state (null).
  const finalActive = await pool.deleteSession(s2);
  expect(trashed).toEqual([s1, s2]);
  expect(finalActive).toBeNull();
  expect(pool.activeSessionKey()).toBeNull();
  expect(pool.entries().length).toBe(0);
});

test("unexpected child exit marks session status as error", async () => {
  let latestTransport: FakePoolTransport | null = null;
  const pool = createSessionPool({
    async createClient(params) {
      const transport = new FakePoolTransport(
        params.cwd,
        params.sessionPath ?? null,
        (cmd, tr) => {
          respondHandshake(cmd, tr, "err-1");
        },
      );
      latestTransport = transport;
      return new RpcClient(transport);
    },
  });

  const created = await pool.createNewSession("C:\\repo");
  expect(pool.getStatus(created.sessionKey)).toBe("idle");

  latestTransport!.emitExit({ exitCode: 1, expected: false, error: "boom" });
  expect(pool.getStatus(created.sessionKey)).toBe("error");
  expect(pool.getEntry(created.sessionKey)?.hasError).toBe(true);

  await pool.disposeAll();
});

test("Issue 15: background Extension UI does not steal focus, emits jump toast, skips LRU eviction, and clears on response/timeout/exit", async () => {
  const transports = new Map<string, FakePoolTransport>();
  let seq = 0;

  const pool = createSessionPool({
    maxIdleProcesses: 2,
    async createClient(params) {
      seq += 1;
      const id = `ext-${seq}`;
      const transport = new FakePoolTransport(
        params.cwd,
        params.sessionPath ?? null,
        (cmd, tr) => {
          respondHandshake(cmd, tr, id);
        },
      );
      transports.set(id, transport);
      return new RpcClient(transport);
    },
  });

  const sessionA = await pool.createNewSession("C:\\workspace\\alpha");
  const sessionB = await pool.createNewSession("C:\\workspace\\beta");
  expect(pool.activeSessionKey()).toBe(sessionB.sessionKey);

  // Background Session A requests blocking confirm; Session B must NOT show pendingUiRequest.
  const transportA = transports.get("ext-1")!;
  transportA.emitJson({
    type: "extension_ui_request",
    id: "req-danger",
    method: "confirm",
    title: "Delete temp files?",
    message: "Confirm cleanup in alpha",
  });

  expect(pool.activeEntry()?.pendingUiRequest).toBeNull();
  expect(pool.getEntry(sessionA.sessionKey)?.hasPendingUiRequest).toBe(true);

  const bgToast = pool.toasts().find((t) => t.kind === "background_ui_request");
  expect(bgToast?.kind).toBe("background_ui_request");
  if (bgToast?.kind === "background_ui_request") {
    expect(bgToast.sourceSessionKey).toBe(sessionA.sessionKey);
    expect(bgToast.workspaceName).toBe("alpha");
    expect(bgToast.title).toBe("Delete temp files?");
  }

  // Lowering limit to 1 & opening Session C must NOT evict Session A while pendingUiRequest is active.
  await pool.setMaxIdleProcesses(1);
  const sessionC = await pool.createNewSession("C:\\workspace\\gamma");
  expect(pool.getEntry(sessionA.sessionKey)?.isHot).toBe(true);
  expect(pool.getEntry(sessionB.sessionKey)?.isHot).toBe(false);
  expect(pool.getEntry(sessionC.sessionKey)?.isHot).toBe(true);

  // Switching back to Session A clears the background jump toast and reveals the pending prompt in-place.
  await pool.selectSession(sessionA.sessionKey);
  expect(pool.toasts().some((t) => t.kind === "background_ui_request")).toBe(false);
  expect(pool.activeEntry()?.pendingUiRequest?.id).toBe("req-danger");

  const answered = await pool.respondExtensionUi(sessionA.sessionKey, "req-danger", {
    kind: "confirmed",
    confirmed: true,
  });
  expect(answered).toBe(true);
  expect(pool.getEntry(sessionA.sessionKey)?.hasPendingUiRequest).toBe(false);
  expect(
    transportA.commands.some(
      (c) => c.type === "extension_ui_response" && c.id === "req-danger" && c.confirmed === true,
    ),
  ).toBe(true);

  // Now test timeout expiry & unexpected exit cleanup on background session.
  await pool.selectSession(sessionC.sessionKey);
  await pool.ensureHot(sessionA.sessionKey);
  const transportA2 = transports.get("ext-1")!;
  transportA2.emitJson({
    type: "extension_ui_request",
    id: "req-timeout",
    method: "input",
    title: "Timed out input",
    timeout: 25,
  });
  expect(pool.getEntry(sessionA.sessionKey)?.hasPendingUiRequest).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(pool.getEntry(sessionA.sessionKey)?.hasPendingUiRequest).toBe(false);
  expect(pool.toasts().some((t) => t.kind === "background_ui_request")).toBe(false);
  expect(
    transportA2.commands.some((c) => c.type === "extension_ui_response" && c.id === "req-timeout"),
  ).toBe(false);

  // Unexpected exit while background request is pending clears badge and toast immediately.
  transportA2.emitJson({
    type: "extension_ui_request",
    id: "req-crash",
    method: "select",
    title: "Choose option",
    options: ["One", "Two"],
  });
  expect(pool.getEntry(sessionA.sessionKey)?.hasPendingUiRequest).toBe(true);
  expect(pool.toasts().some((t) => t.kind === "background_ui_request")).toBe(true);
  transportA2.emitExit({ exitCode: 1, expected: false, error: "crashed" });
  expect(pool.getEntry(sessionA.sessionKey)?.hasPendingUiRequest).toBe(false);
  expect(pool.toasts().some((t) => t.kind === "background_ui_request")).toBe(false);

  await pool.disposeAll();
});

test("Issue 14: per-session drafts and set_editor_text never clobber other sessions", async () => {
  const transports = new Map<string, FakePoolTransport>();
  let seq = 0;

  const pool = createSessionPool({
    async createClient(params) {
      seq += 1;
      const id = `draft-${seq}`;
      const transport = new FakePoolTransport(
        params.cwd,
        params.sessionPath ?? null,
        (cmd, tr) => {
          respondHandshake(cmd, tr, id);
        },
      );
      transports.set(id, transport);
      return new RpcClient(transport);
    },
  });

  const sessionA = await pool.createNewSession("C:\\repo-a");
  const sessionB = await pool.createNewSession("C:\\repo-b");

  pool.setDraft(sessionB.sessionKey, "My unsent draft in B");
  expect(pool.activeDraft()).toBe("My unsent draft in B");

  // Background Session A receives set_editor_text; Session B's draft must stay intact.
  transports.get("draft-1")!.emitJson({
    type: "extension_ui_request",
    id: "set-ed-1",
    method: "set_editor_text",
    text: "Prefilled in A",
  });

  expect(pool.activeDraft()).toBe("My unsent draft in B");
  expect(pool.getDraft(sessionA.sessionKey)).toBe("Prefilled in A");

  await pool.selectSession(sessionA.sessionKey);
  expect(pool.activeDraft()).toBe("Prefilled in A");
  expect(pool.activeExternalDraft()?.text).toBe("Prefilled in A");

  await pool.selectSession(sessionB.sessionKey);
  expect(pool.activeDraft()).toBe("My unsent draft in B");

  await pool.disposeAll();
});

test("Issue 16: fork, clone (including cancelled), and exportHtml update pool and drafts cleanly", async () => {
  let activeFile = "C:\\sessions\\orig.jsonl";
  let activeId = "orig-1";
  let cloneCancelled = true;

  const pool = createSessionPool({
    async createClient(params) {
      const transport = new FakePoolTransport(
        params.cwd,
        params.sessionPath ?? null,
        (cmd, tr) => {
          if (cmd.type === "get_state") {
            tr.emitJson({
              id: cmd.id,
              type: "response",
              command: "get_state",
              success: true,
              data: makeSessionState(activeId, activeFile),
            });
            return;
          }
          if (respondHandshake(cmd, tr, activeId)) {
            return;
          }
          if (cmd.type === "fork") {
            activeFile = "C:\\sessions\\forked.jsonl";
            activeId = "forked-1";
            tr.emitJson({
              id: cmd.id,
              type: "response",
              command: "fork",
              success: true,
              data: { text: "Original user prompt to edit", cancelled: false },
            });
          } else if (cmd.type === "clone") {
            if (cloneCancelled) {
              tr.emitJson({
                id: cmd.id,
                type: "response",
                command: "clone",
                success: true,
                data: { cancelled: true },
              });
            } else {
              activeFile = "C:\\sessions\\cloned.jsonl";
              activeId = "cloned-1";
              tr.emitJson({
                id: cmd.id,
                type: "response",
                command: "clone",
                success: true,
                data: { cancelled: false },
              });
            }
          } else if (cmd.type === "export_html") {
            tr.emitJson({
              id: cmd.id,
              type: "response",
              command: "export_html",
              success: true,
              data: { path: String(cmd.outputPath ?? "C:\\exports\\out.html") },
            });
          }
        },
      );
      return new RpcClient(transport);
    },
  });

  pool.setDiscoveredSessions([
    {
      sessionPath: "C:\\sessions\\orig.jsonl",
      sessionId: "orig-1",
      cwd: "C:\\repo",
      title: "Original",
      updatedAt: 100,
    },
  ]);

  await pool.selectSession("C:\\sessions\\orig.jsonl");
  pool.setDraft("C:\\sessions\\orig.jsonl", "Keep old draft");

  // Cancelled clone preserves current session and draft.
  const cancelledClone = await pool.cloneSession("C:\\sessions\\orig.jsonl");
  expect(cancelledClone.cancelled).toBe(true);
  expect(pool.activeSessionKey()).toBe("C:\\sessions\\orig.jsonl");
  expect(pool.activeDraft()).toBe("Keep old draft");

  // Fork moves active hot session to forked.jsonl, keeps orig.jsonl cold, and prefills prompt.
  const forked = await pool.forkSession("C:\\sessions\\orig.jsonl", "entry-1");
  expect(forked.cancelled).toBe(false);
  expect(forked.newSessionKey).toBe("C:\\sessions\\forked.jsonl");
  expect(pool.activeSessionKey()).toBe("C:\\sessions\\forked.jsonl");
  expect(pool.activeDraft()).toBe("Original user prompt to edit");
  expect(pool.getEntry("C:\\sessions\\orig.jsonl")?.isHot).toBe(false);
  expect(pool.getDraft("C:\\sessions\\orig.jsonl")).toBe("Keep old draft");

  // Successful clone moves active hot session to cloned.jsonl.
  cloneCancelled = false;
  const cloned = await pool.cloneSession("C:\\sessions\\forked.jsonl");
  expect(cloned.cancelled).toBe(false);
  expect(cloned.newSessionKey).toBe("C:\\sessions\\cloned.jsonl");
  expect(pool.activeSessionKey()).toBe("C:\\sessions\\cloned.jsonl");

  const exported = await pool.exportSessionHtml(
    "C:\\sessions\\cloned.jsonl",
    "C:\\exports\\session.html",
  );
  expect(exported.path).toBe("C:\\exports\\session.html");

  await pool.disposeAll();
});
