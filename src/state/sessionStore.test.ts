import { expect, test } from "nsh/test";
import { RpcClient } from "../rpc/client";
import type {
  AgentMessage,
  ModelInfo,
  RpcSessionState,
  RpcTransport,
  RpcTransportExit,
  SessionStats,
  SessionTreeNode,
  ThinkingLevel,
} from "../rpc/types";
import type {
  ExtensionNotifyPayload,
  PendingExtensionUiRequest,
} from "./types";
import {
  formatCompactTokens,
  formatContextSummary,
  formatCostUsd,
} from "../components/StatsBar";
import {
  createSessionStore,
  extractEditData,
  replayMessagesToTimeline,
} from "./sessionStore";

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

const ALT_MODEL: ModelInfo = {
  id: "gpt-4o-mini",
  name: "GPT-4o mini",
  api: "openai-responses",
  provider: "openai",
  baseUrl: "https://api.openai.com",
  reasoning: false,
  input: ["text"],
  contextWindow: 128_000,
  maxTokens: 4096,
  cost: { input: 0.15, output: 0.6, cacheRead: 0.075, cacheWrite: 0 },
};

class FakeRpcTransport implements RpcTransport {
  readonly commands: Array<{ id?: string; type: string; [key: string]: unknown }> = [];
  private readonly stdoutListeners = new Set<(line: string) => void>();
  private readonly stderrListeners = new Set<(line: string) => void>();
  private readonly exitListeners = new Set<(event: RpcTransportExit) => void>();
  private readonly handler: (
    cmd: { id?: string; type: string; [key: string]: unknown },
    transport: FakeRpcTransport,
  ) => void;

  constructor(
    handler: (
      cmd: { id?: string; type: string; [key: string]: unknown },
      transport: FakeRpcTransport,
    ) => void,
  ) {
    this.handler = handler;
  }

  async sendLine(line: string): Promise<void> {
    const cmd = JSON.parse(line) as { id?: string; type: string; [key: string]: unknown };
    this.commands.push(cmd);
    this.handler(cmd, this);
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
    this.emitExit({ exitCode: 0, expected: true, error: null });
  }

  emitJson(payload: unknown): void {
    const line = JSON.stringify(payload);
    for (const listener of this.stdoutListeners) {
      listener(line);
    }
  }

  emitStderr(line: string): void {
    for (const listener of this.stderrListeners) {
      listener(line);
    }
  }

  emitExit(event: RpcTransportExit): void {
    for (const listener of this.exitListeners) {
      listener(event);
    }
  }
}

function makeStats(overrides?: Partial<SessionStats>): SessionStats {
  return {
    sessionId: "sess-1",
    sessionFile: "C:\\sessions\\sess-1.jsonl",
    userMessages: 1,
    assistantMessages: 1,
    toolCalls: 1,
    toolResults: 1,
    totalMessages: 3,
    tokens: {
      input: 1200,
      output: 450,
      cacheRead: 300,
      cacheWrite: 100,
      total: 2050,
    },
    cost: 0.0125,
    contextUsage: {
      tokens: 4200,
      contextWindow: 200_000,
      percent: 2.1,
    },
    ...overrides,
  };
}

test("replayMessagesToTimeline pairs thinking, text, toolCall, and edit toolResult in original order", () => {
  let seq = 0;
  const createId = (prefix: string) => `${prefix}-${++seq}`;

  const messages: AgentMessage[] = [
    { role: "user", content: "Fix the greeting", timestamp: 1 },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Need to inspect and edit app.ts" },
        { type: "text", text: "Updating the greeting now." },
        {
          type: "toolCall",
          id: "tc-edit-1",
          name: "edit",
          arguments: {
            path: "src/app.ts",
            edits: [{ oldText: 'const x = "hi";', newText: 'const x = "hello";' }],
          },
        },
        {
          type: "toolCall",
          id: "tc-bash-2",
          name: "bash",
          arguments: { command: "npm test" },
        },
      ],
      stopReason: "toolUse",
      model: "claude-sonnet-4",
      timestamp: 2,
    },
    {
      role: "toolResult",
      toolCallId: "tc-edit-1",
      toolName: "edit",
      content: [{ type: "text", text: "Edited src/app.ts" }],
      details: {
        diff: "-hi\n+hello",
        patch: "--- src/app.ts\n+++ src/app.ts\n@@ -1 +1 @@\n-const x = \"hi\";\n+const x = \"hello\";",
        firstChangedLine: 1,
      },
      isError: false,
      durationMs: 14,
      timestamp: 3,
    },
    {
      role: "toolResult",
      toolCallId: "tc-bash-2",
      toolName: "bash",
      content: [{ type: "text", text: "Test failed" }],
      isError: true,
      durationMs: 42,
      timestamp: 4,
    },
  ];

  const items = replayMessagesToTimeline(messages, createId);
  expect(items).toHaveLength(2);
  expect(items[0]?.kind).toBe("user");
  const assistant = items[1];
  expect(assistant?.kind).toBe("assistant");
  if (assistant?.kind === "assistant") {
    expect(assistant.blocks.map((b) => b.kind)).toEqual([
      "thinking",
      "text",
      "tool_call",
      "tool_call",
    ]);
    const editBlock = assistant.blocks[2];
    if (editBlock?.kind === "tool_call") {
      expect(editBlock.toolCall.status).toBe("success");
      expect(editBlock.toolCall.editData?.path).toBe("src/app.ts");
      expect(editBlock.toolCall.editData?.patch).toContain("@@ -1 +1 @@");
      expect(editBlock.toolCall.editData?.edits).toHaveLength(1);
    }
    const bashBlock = assistant.blocks[3];
    if (bashBlock?.kind === "tool_call") {
      expect(bashBlock.toolCall.status).toBe("error");
      expect(bashBlock.toolCall.isError).toBe(true);
      expect(bashBlock.toolCall.outputText).toBe("Test failed");
    }
  }
});

test("extractEditData handles legacy oldText/newText and incomplete payloads safely", () => {
  const legacy = extractEditData(
    "edit",
    { path: "a.ts", oldText: "old", newText: "new" },
    undefined,
  );
  expect(legacy?.path).toBe("a.ts");
  expect(legacy?.edits).toEqual([{ oldText: "old", newText: "new" }]);

  const incomplete = extractEditData("edit", {}, undefined);
  expect(incomplete).toBeUndefined();

  const nonEdit = extractEditData("read", { path: "a.ts" }, undefined);
  expect(nonEdit).toBeUndefined();
});

test("reconstructs streaming message_update without partial, handles compaction, and settles on agent_settled", async () => {
  let statsCallCount = 0;
  let transportRef: FakeRpcTransport | null = null;

  const store = createSessionStore({
    initialCwd: "C:\\repo\\pi",
    clientFactory: async () => {
      const transport = new FakeRpcTransport((cmd, t) => {
        if (cmd.type === "get_state") {
          const state: RpcSessionState = {
            model: SAMPLE_MODEL,
            thinkingLevel: "medium",
            isStreaming: false,
            isCompacting: false,
            steeringMode: "one-at-a-time",
            followUpMode: "one-at-a-time",
            sessionId: "sess-stream",
            sessionFile: "C:\\sessions\\sess-stream.jsonl",
            autoCompactionEnabled: true,
            messageCount: 0,
            pendingMessageCount: 0,
          };
          t.emitJson({ id: cmd.id, type: "response", command: "get_state", success: true, data: state });
        } else if (cmd.type === "get_messages") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_messages",
            success: true,
            data: { messages: [] },
          });
        } else if (cmd.type === "get_available_models") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_models",
            success: true,
            data: { models: [SAMPLE_MODEL, ALT_MODEL] },
          });
        } else if (cmd.type === "get_available_thinking_levels") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_thinking_levels",
            success: true,
            data: { levels: ["off", "low", "medium", "high"] satisfies ThinkingLevel[] },
          });
        } else if (cmd.type === "get_session_stats") {
          statsCallCount += 1;
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_session_stats",
            success: true,
            data: makeStats({
              tokens: {
                input: 100 * statsCallCount,
                output: 50 * statsCallCount,
                cacheRead: 0,
                cacheWrite: 0,
                total: 150 * statsCallCount,
              },
            }),
          });
        } else if (cmd.type === "prompt") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "prompt",
            success: true,
            data: { disposition: "started" },
          });
        }
      });
      transportRef = transport;
      return new RpcClient(transport);
    },
  });

  await store.connect();
  expect(store.connectionStatus()).toBe("online");
  expect(store.sessionId()).toBe("sess-stream");
  expect(store.stats()?.tokens.total).toBe(150);

  const accepted = await store.sendPrompt("Refactor foo.ts");
  expect(accepted).toBe(true);
  expect(store.isRunning()).toBe(true);

  // Duplicate / empty prompt while running should be ignored.
  expect(await store.sendPrompt("   ")).toBe(false);
  expect(await store.sendPrompt("Duplicate")).toBe(false);

  const t = transportRef!;
  t.emitJson({ type: "agent_start" });
  t.emitJson({
    type: "message_start",
    message: { role: "user", content: "Refactor foo.ts", timestamp: 10 },
  });
  t.emitJson({
    type: "message_start",
    message: { role: "assistant", content: [], stopReason: "pending", timestamp: 11 },
  });

  // Stream thinking -> text -> toolcall WITHOUT partial/message snapshots.
  t.emitJson({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
  });
  t.emitJson({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Checking " },
  });
  t.emitJson({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "foo.ts" },
  });
  t.emitJson({
    type: "message_update",
    assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "Checking foo.ts" },
  });
  t.emitJson({
    type: "message_update",
    assistantMessageEvent: { type: "text_start", contentIndex: 1 },
  });
  t.emitJson({
    type: "message_update",
    assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Applying edit." },
  });
  t.emitJson({
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_start", contentIndex: 2, id: "call-1", toolName: "edit" },
  });
  t.emitJson({
    type: "message_update",
    assistantMessageEvent: { type: "toolcall_delta", contentIndex: 2, delta: '{"path":"foo.ts"}' },
  });
  t.emitJson({
    type: "message_update",
    assistantMessageEvent: {
      type: "toolcall_end",
      contentIndex: 2,
      toolCall: {
        type: "toolCall",
        id: "call-1",
        name: "edit",
        arguments: { path: "foo.ts", edits: [{ oldText: "a", newText: "b" }] },
      },
    },
  });

  // Compaction event while streaming must NOT break active assistant message.
  t.emitJson({ type: "compaction_start", reason: "threshold" });
  expect(store.isCompacting()).toBe(true);
  t.emitJson({
    type: "compaction_end",
    reason: "threshold",
    aborted: false,
    willRetry: false,
    result: { summary: "Compacted earlier turns", firstKeptEntryId: "e1", tokensBefore: 5000, estimatedTokensAfter: 1200 },
  });

  t.emitJson({
    type: "tool_execution_start",
    toolCallId: "call-1",
    toolName: "edit",
    args: { path: "foo.ts", edits: [{ oldText: "a", newText: "b" }] },
  });
  t.emitJson({
    type: "tool_execution_end",
    toolCallId: "call-1",
    toolName: "edit",
    isError: false,
    durationMs: 25,
    result: {
      content: [{ type: "text", text: "Updated foo.ts" }],
      details: { patch: "--- foo.ts\n+++ foo.ts\n@@ -1 +1 @@\n-a\n+b", diff: "-a\n+b" },
    },
  });
  t.emitJson({
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Checking foo.ts" },
        { type: "text", text: "Applying edit." },
        {
          type: "toolCall",
          id: "call-1",
          name: "edit",
          arguments: { path: "foo.ts", edits: [{ oldText: "a", newText: "b" }] },
        },
      ],
      stopReason: "toolUse",
      timestamp: 12,
    },
  });

  // agent_end alone must keep isRunning true until agent_settled.
  t.emitJson({ type: "agent_end", messages: [], willRetry: false });
  expect(store.isRunning()).toBe(true);

  t.emitJson({ type: "agent_settled", aborted: false });
  expect(store.isRunning()).toBe(false);

  const items = store.timeline();
  expect(items.map((i) => i.kind)).toEqual(["user", "assistant", "compaction"]);
  const assistant = items[1];
  if (assistant?.kind === "assistant") {
    expect(assistant.isStreaming).toBe(false);
    expect(assistant.blocks).toHaveLength(3);
    const tc = assistant.blocks[2];
    if (tc?.kind === "tool_call") {
      expect(tc.toolCall.status).toBe("success");
      expect(tc.toolCall.editData?.patch).toContain("--- foo.ts");
    }
  }
});

test("rolls back model and thinking level on error, detects empty models and startup no-models, and preserves history across crash/restart", async () => {
  let connectCount = 0;
  let returnEmptyModels = false;
  let switchedSessionPath: string | null = null;
  let activeTransport: FakeRpcTransport | null = null;

  const store = createSessionStore({
    initialCwd: "C:\\repo\\pi",
    clientFactory: async (params) => {
      connectCount += 1;
      const transport = new FakeRpcTransport((cmd, t) => {
        if (cmd.type === "get_state") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_state",
            success: true,
            data: {
              model: SAMPLE_MODEL,
              thinkingLevel: "medium",
              isStreaming: false,
              isCompacting: false,
              steeringMode: "one-at-a-time",
              followUpMode: "one-at-a-time",
              sessionId: `sess-${connectCount}`,
              sessionFile: params.sessionPath ?? "C:\\sessions\\orig.jsonl",
              autoCompactionEnabled: true,
              messageCount: 1,
              pendingMessageCount: 0,
            },
          });
        } else if (cmd.type === "get_messages") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_messages",
            success: true,
            data: {
              messages: [{ role: "user", content: "Existing message", timestamp: 1 }],
            },
          });
        } else if (cmd.type === "get_available_models") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_models",
            success: true,
            data: { models: returnEmptyModels ? [] : [SAMPLE_MODEL, ALT_MODEL] },
          });
        } else if (cmd.type === "get_available_thinking_levels") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_thinking_levels",
            success: true,
            data: { levels: ["off", "low", "medium", "high"] },
          });
        } else if (cmd.type === "get_session_stats") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_session_stats",
            success: true,
            data: makeStats({ contextUsage: { tokens: null, contextWindow: 200_000, percent: null } }),
          });
        } else if (cmd.type === "set_model") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "set_model",
            success: false,
            error: "Provider auth missing",
          });
        } else if (cmd.type === "set_thinking_level") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "set_thinking_level",
            success: false,
            error: "Thinking level rejected",
          });
        } else if (cmd.type === "switch_session") {
          switchedSessionPath = String(cmd.sessionPath);
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "switch_session",
            success: true,
            data: { cancelled: false },
          });
        }
      });
      activeTransport = transport;
      return new RpcClient(transport);
    },
  });

  await store.connect();
  expect(store.timeline()).toHaveLength(1);
  expect(store.activeModel()?.id).toBe("claude-sonnet-4");
  expect(store.thinkingLevel()).toBe("medium");

  // Model & thinking rollback on error
  await store.selectModel("openai", "gpt-4o-mini");
  expect(store.activeModel()?.id).toBe("claude-sonnet-4");
  expect(store.modelSwitchError()).toBe("Provider auth missing");

  await store.selectThinkingLevel("high");
  expect(store.thinkingLevel()).toBe("medium");
  expect(store.thinkingSwitchError()).toBe("Thinking level rejected");

  // Unexpected crash preserves existing chat timeline
  activeTransport!.emitStderr("fatal error: child died");
  activeTransport!.emitExit({ exitCode: 1, expected: false, error: "process crashed" });
  expect(store.connectionStatus()).toBe("crashed");
  expect(store.crash()?.exitCode).toBe(1);
  expect(store.timeline()).toHaveLength(1);
  expect(store.stderrLines()).toContain("fatal error: child died");

  // Restart preserves timeline and uses saved sessionFile
  returnEmptyModels = true;
  await store.restartSession();
  expect(store.connectionStatus()).toBe("online");
  expect(store.timeline()).toHaveLength(1);
  expect(store.noModels()?.reason).toBe("empty_models");
  expect(switchedSessionPath).toBeNull(); // params.sessionPath matched state.sessionFile
});

test("detects startup exit-1 no-models stderr during handshake", async () => {
  let transportRef: FakeRpcTransport | null = null;
  const store = createSessionStore({
    initialCwd: "C:\\repo\\pi",
    clientFactory: async () => {
      const transport = new FakeRpcTransport((cmd, t) => {
        if (cmd.type === "get_state") {
          t.emitStderr("No models available. Use /login or set an API key.");
          t.emitExit({ exitCode: 1, expected: false, error: null });
        }
      });
      transportRef = transport;
      return new RpcClient(transport);
    },
  });

  await expect(store.connect()).rejects.toThrow();
  expect(transportRef).toBeDefined();
  expect(store.connectionStatus()).toBe("crashed");
  expect(store.noModels()?.reason).toBe("startup_no_models");
});

test("StatsBar formatters never emit NaN for missing or null contextUsage", () => {
  expect(formatCompactTokens(null)).toBe("--");
  expect(formatCompactTokens(undefined)).toBe("--");
  expect(formatCompactTokens(Number.NaN)).toBe("--");
  expect(formatCompactTokens(1530)).toBe("1.5k");
  expect(formatCostUsd(0.0042)).toBe("$0.0042");
  expect(formatCostUsd(Number.NaN)).toBe("$--");
  expect(formatContextSummary(undefined)).toBe("Context: --");
  expect(formatContextSummary({ tokens: null, contextWindow: 200_000, percent: null })).toBe(
    "Context: -- / 200.0k",
  );
  expect(formatContextSummary({ tokens: 40_000, contextWindow: 200_000, percent: 20 })).toBe(
    "Context: 40.0k / 200.0k (20.0%)",
  );
});

test("replayMessagesToTimeline preserves user images and maps bashExecution to kind=bash", () => {
  let seq = 0;
  const createId = (prefix: string) => `${prefix}-${++seq}`;
  const img = { type: "image" as const, data: "aGVsbG8=", mimeType: "image/png" };

  const messages: AgentMessage[] = [
    {
      role: "user",
      content: [{ type: "text", text: "Check screenshot" }, img],
      timestamp: 100,
    },
    {
      role: "bashExecution",
      command: "ls -la",
      output: "total 4\nREADME.md\n",
      exitCode: 0,
      cancelled: false,
      truncated: true,
      fullOutputPath: "C:\\tmp\\bash-1.log",
      excludeFromContext: true,
      timestamp: 200,
    },
  ];

  const items = replayMessagesToTimeline(messages, createId);
  expect(items).toHaveLength(2);

  const userItem = items[0];
  expect(userItem?.kind).toBe("user");
  if (userItem?.kind === "user") {
    expect(userItem.text).toBe("Check screenshot");
    expect(userItem.imageCount).toBe(1);
    expect(userItem.images).toEqual([img]);
  }

  const bashItem = items[1];
  expect(bashItem?.kind).toBe("bash");
  if (bashItem?.kind === "bash") {
    expect(bashItem.command).toBe("ls -la");
    expect(bashItem.output).toBe("total 4\nREADME.md\n");
    expect(bashItem.isRunning).toBe(false);
    expect(bashItem.exitCode).toBe(0);
    expect(bashItem.cancelled).toBe(false);
    expect(bashItem.truncated).toBe(true);
    expect(bashItem.excludeFromContext).toBe(true);
    expect(bashItem.fullOutputPath).toBe("C:\\tmp\\bash-1.log");
  }
});

test("handles steer/followUp queues, extension commands while running, and strict clearQueue before abort", async () => {
  const commandOrder: string[] = [];
  let transportRef: FakeRpcTransport | null = null;

  const store = createSessionStore({
    initialCwd: "C:\\repo\\pi",
    clientFactory: async () => {
      const transport = new FakeRpcTransport((cmd, t) => {
        commandOrder.push(cmd.type);
        if (cmd.type === "get_commands") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_commands",
            success: true,
            data: {
              commands: [
                { name: "deploy", description: "Deploy app", source: "extension" },
                { name: "summarize", description: "Summarize", source: "prompt" },
              ],
            },
          });
        } else if (cmd.type === "get_state") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_state",
            success: true,
            data: {
              model: SAMPLE_MODEL,
              thinkingLevel: "medium",
              isStreaming: false,
              isCompacting: false,
              steeringMode: "one-at-a-time",
              followUpMode: "one-at-a-time",
              sessionId: "sess-q",
              autoCompactionEnabled: true,
              messageCount: 0,
              pendingMessageCount: 0,
            },
          });
        } else if (cmd.type === "get_messages") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_messages",
            success: true,
            data: { messages: [] },
          });
        } else if (cmd.type === "get_available_models") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_models",
            success: true,
            data: { models: [SAMPLE_MODEL] },
          });
        } else if (cmd.type === "get_available_thinking_levels") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_thinking_levels",
            success: true,
            data: { levels: ["medium"] },
          });
        } else if (cmd.type === "get_session_stats") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_session_stats",
            success: true,
            data: makeStats(),
          });
        } else if (cmd.type === "prompt") {
          const isExtension = String(cmd.message).startsWith("/deploy");
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "prompt",
            success: true,
            data: { disposition: isExtension ? "handled" : "started" },
          });
        } else if (cmd.type === "steer") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "steer",
            success: true,
            data: { disposition: "queued" },
          });
          t.emitJson({
            type: "queue_update",
            steering: [String(cmd.message)],
            followUp: [],
          });
        } else if (cmd.type === "follow_up") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "follow_up",
            success: true,
            data: { disposition: "queued" },
          });
          t.emitJson({
            type: "queue_update",
            steering: ["steer one"],
            followUp: [String(cmd.message)],
          });
        } else if (cmd.type === "clear_queue") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "clear_queue",
            success: true,
            data: { steering: ["steer one"], followUp: ["follow one"] },
          });
          t.emitJson({ type: "queue_update", steering: [], followUp: [] });
        } else if (cmd.type === "abort") {
          t.emitJson({ id: cmd.id, type: "response", command: "abort", success: true });
          t.emitJson({ type: "agent_settled", aborted: true });
        }
      });
      transportRef = transport;
      return new RpcClient(transport);
    },
  });

  await store.connect();
  expect(store.availableCommands().map((c) => c.name)).toEqual(["deploy", "summarize"]);

  const img = { type: "image" as const, data: "Zm9v", mimeType: "image/png" };
  expect(await store.sendPrompt("Start work", [img])).toBe(true);
  expect(store.isRunning()).toBe(true);
  expect(store.isBusy()).toBe(true);
  expect(store.canEvictIdle()).toBe(false);

  const firstUser = store.timeline()[0];
  expect(firstUser?.kind).toBe("user");
  if (firstUser?.kind === "user") {
    expect(firstUser.images).toEqual([img]);
    expect(firstUser.imageCount).toBe(1);
  }

  // Queue steer and followUp while running
  expect(await store.sendSteer("steer one", [img])).toBe(true);
  expect(await store.sendFollowUp("follow one")).toBe(true);
  expect(store.steeringQueue()).toEqual(["steer one"]);
  expect(store.followUpQueue()).toEqual(["follow one"]);
  // Queuing must not inject optimistic user items into timeline
  expect(store.timeline()).toHaveLength(1);

  // Extension slash command submitted while running must use prompt() immediately and keep isRunning=true
  expect(await store.sendSteer("/deploy prod")).toBe(true);
  expect(store.isRunning()).toBe(true);
  const lastPromptCmd = transportRef!.commands.filter((c) => c.type === "prompt").at(-1);
  expect(lastPromptCmd?.message).toBe("/deploy prod");

  // Esc: clear_queue MUST run strictly before abort and return merged queued text
  commandOrder.length = 0;
  const restoredText = await store.clearQueueAndAbort();
  expect(restoredText).toBe("steer one\n\nfollow one");
  expect(commandOrder.slice(0, 2)).toEqual(["clear_queue", "abort"]);
  expect(store.steeringQueue()).toEqual([]);
  expect(store.followUpQueue()).toEqual([]);
  expect(store.isRunning()).toBe(false);
  expect(store.isBusy()).toBe(false);
  expect(store.canEvictIdle()).toBe(true);
});

test("streams inline bash output by request id, supports abortBash, and blocks idle eviction while running", async () => {
  let activeBashCmdId = "";
  let resolveBashResponse: ((cancelled: boolean) => void) | null = null;
  let abortBashCalled = false;

  const store = createSessionStore({
    initialCwd: "C:\\repo\\pi",
    clientFactory: async () => {
      const transport = new FakeRpcTransport((cmd, t) => {
        if (cmd.type === "get_commands") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_commands",
            success: true,
            data: { commands: [] },
          });
        } else if (cmd.type === "get_state") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_state",
            success: true,
            data: {
              model: SAMPLE_MODEL,
              thinkingLevel: "off",
              isStreaming: false,
              isCompacting: false,
              steeringMode: "one-at-a-time",
              followUpMode: "one-at-a-time",
              sessionId: "sess-bash",
              autoCompactionEnabled: true,
              messageCount: 0,
              pendingMessageCount: 0,
            },
          });
        } else if (cmd.type === "get_messages") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_messages",
            success: true,
            data: { messages: [] },
          });
        } else if (cmd.type === "get_available_models") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_models",
            success: true,
            data: { models: [SAMPLE_MODEL] },
          });
        } else if (cmd.type === "get_available_thinking_levels") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_thinking_levels",
            success: true,
            data: { levels: ["off"] },
          });
        } else if (cmd.type === "get_session_stats") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_session_stats",
            success: true,
            data: makeStats(),
          });
        } else if (cmd.type === "bash") {
          activeBashCmdId = String(cmd.id);
          t.emitJson({
            type: "bash_execution_update",
            id: activeBashCmdId,
            delta: "chunk-1\n",
          });
          t.emitJson({
            type: "bash_execution_update",
            id: "unrelated-req",
            delta: "should-be-ignored\n",
          });
          resolveBashResponse = (cancelled) => {
            t.emitJson({
              id: activeBashCmdId,
              type: "response",
              command: "bash",
              success: true,
              data: {
                output: "chunk-1\nchunk-2\n",
                exitCode: cancelled ? undefined : 0,
                cancelled,
                truncated: false,
              },
            });
          };
        } else if (cmd.type === "abort_bash") {
          abortBashCalled = true;
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "abort_bash",
            success: true,
          });
          resolveBashResponse?.(true);
        }
      });
      return new RpcClient(transport);
    },
  });

  await store.connect();

  const bashPromise = store.runBash("npm test", true);
  expect(store.isBashRunning()).toBe(true);
  expect(store.isBusy()).toBe(true);
  expect(store.canEvictIdle()).toBe(false);

  const runningItem = store.timeline()[0];
  expect(runningItem?.kind).toBe("bash");
  if (runningItem?.kind === "bash") {
    expect(runningItem.requestId).toBe(activeBashCmdId);
    expect(runningItem.isRunning).toBe(true);
    expect(runningItem.excludeFromContext).toBe(true);
    expect(runningItem.output).toBe("chunk-1\n");
  }

  await store.abortBash();
  expect(abortBashCalled).toBe(true);
  expect(await bashPromise).toBe(true);
  expect(store.isBashRunning()).toBe(false);
  expect(store.canEvictIdle()).toBe(true);

  const finishedItem = store.timeline()[0];
  if (finishedItem?.kind === "bash") {
    expect(finishedItem.isRunning).toBe(false);
    expect(finishedItem.cancelled).toBe(true);
    expect(finishedItem.output).toBe("chunk-1\nchunk-2\n");
  }
});

test("supports cold hydration, setSessionName, newSession, switchSession, and lifecycle callbacks", async () => {
  const finishedEvents: Array<{ aborted: boolean }> = [];
  const crashEvents: Array<{ exitCode: number | null; errorMessage: string | null }> = [];
  const infoEvents: Array<string | null> = [];
  let activityCount = 0;
  let currentSessionId = "sess-a";
  let currentSessionFile = "C:\\sessions\\a.jsonl";
  let currentSessionName: string | undefined = "Session A";
  let currentMessages: AgentMessage[] = [{ role: "user", content: "Hello A", timestamp: 1 }];
  let transportRef: FakeRpcTransport | null = null;

  const store = createSessionStore({
    initialCwd: "C:\\repo\\pi",
    onStreamingFinished: (info) => finishedEvents.push(info),
    onCrash: (crashInfo) => crashEvents.push(crashInfo),
    onSessionInfoChanged: (name) => infoEvents.push(name),
    onActivity: () => {
      activityCount += 1;
    },
    clientFactory: async () => {
      const transport = new FakeRpcTransport((cmd, t) => {
        if (cmd.type === "get_commands") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_commands",
            success: true,
            data: { commands: [] },
          });
        } else if (cmd.type === "get_state") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_state",
            success: true,
            data: {
              model: SAMPLE_MODEL,
              thinkingLevel: "medium",
              isStreaming: false,
              isCompacting: false,
              steeringMode: "one-at-a-time",
              followUpMode: "one-at-a-time",
              sessionId: currentSessionId,
              sessionFile: currentSessionFile,
              sessionName: currentSessionName,
              autoCompactionEnabled: true,
              messageCount: currentMessages.length,
              pendingMessageCount: 0,
            },
          });
        } else if (cmd.type === "get_messages") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_messages",
            success: true,
            data: { messages: currentMessages },
          });
        } else if (cmd.type === "get_available_models") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_models",
            success: true,
            data: { models: [SAMPLE_MODEL] },
          });
        } else if (cmd.type === "get_available_thinking_levels") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_thinking_levels",
            success: true,
            data: { levels: ["medium"] },
          });
        } else if (cmd.type === "get_session_stats") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_session_stats",
            success: true,
            data: makeStats({ sessionId: currentSessionId }),
          });
        } else if (cmd.type === "set_session_name") {
          currentSessionName = String(cmd.name);
          t.emitJson({ id: cmd.id, type: "response", command: "set_session_name", success: true });
        } else if (cmd.type === "new_session") {
          currentSessionId = "sess-new";
          currentSessionFile = "C:\\sessions\\new.jsonl";
          currentSessionName = undefined;
          currentMessages = [];
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "new_session",
            success: true,
            data: { cancelled: false },
          });
        } else if (cmd.type === "switch_session") {
          currentSessionId = "sess-b";
          currentSessionFile = String(cmd.sessionPath);
          currentSessionName = "Session B";
          currentMessages = [{ role: "user", content: "Hello B", timestamp: 2 }];
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "switch_session",
            success: true,
            data: { cancelled: false },
          });
        }
      });
      transportRef = transport;
      return new RpcClient(transport);
    },
  });

  // Cold hydration before connecting must keep store offline without spawning RPC
  store.hydrateColdMessages(
    [{ role: "user", content: "Cold message", timestamp: 5 }],
    { sessionId: "cold-1", sessionFile: "C:\\sessions\\cold.jsonl", sessionName: "Cold Preview" },
  );
  expect(store.connectionStatus()).toBe("offline");
  expect(store.sessionName()).toBe("Cold Preview");
  expect(store.timeline()).toHaveLength(1);

  await store.connect();
  expect(store.sessionId()).toBe("sess-a");
  expect(activityCount).toBeGreaterThan(0);

  await store.setSessionName("Renamed A");
  expect(store.sessionName()).toBe("Renamed A");
  expect(infoEvents).toContain("Renamed A");

  expect(await store.switchSession("C:\\sessions\\b.jsonl")).toEqual({ cancelled: false });
  expect(store.sessionId()).toBe("sess-b");
  expect(store.sessionName()).toBe("Session B");
  expect(store.timeline()[0]?.kind).toBe("user");

  expect(await store.newSession()).toEqual({ cancelled: false });
  expect(store.sessionId()).toBe("sess-new");
  expect(store.sessionName()).toBeNull();
  expect(store.timeline()).toEqual([]);

  transportRef!.emitJson({ type: "agent_settled", aborted: false });
  expect(finishedEvents).toEqual([{ aborted: false }]);

  transportRef!.emitExit({ exitCode: 1, expected: false, error: "boom" });
  expect(crashEvents).toEqual([{ exitCode: 1, errorMessage: "boom" }]);
});

test("handles extension UI blocking/non-blocking methods, timeout expiry without stale response, and exit cleanup", async () => {
  const notifications: ExtensionNotifyPayload[] = [];
  const pendingHistory: Array<PendingExtensionUiRequest | null> = [];
  const editorTexts: string[] = [];
  const titles: Array<string | null> = [];
  let transportRef: FakeRpcTransport | null = null;

  const store = createSessionStore({
    initialCwd: "C:\\repo\\pi",
    onExtensionNotify: (n) => notifications.push(n),
    onPendingUiRequestChange: (req) => pendingHistory.push(req),
    onExtensionSetEditorText: (text) => editorTexts.push(text),
    onExtensionTitleChange: (title) => titles.push(title),
    clientFactory: async () => {
      const transport = new FakeRpcTransport((cmd, t) => {
        if (cmd.type === "get_commands") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_commands",
            success: true,
            data: { commands: [] },
          });
        } else if (cmd.type === "get_state") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_state",
            success: true,
            data: {
              model: SAMPLE_MODEL,
              thinkingLevel: "medium",
              isStreaming: false,
              isCompacting: false,
              steeringMode: "one-at-a-time",
              followUpMode: "one-at-a-time",
              sessionId: "sess-ui",
              autoCompactionEnabled: true,
              messageCount: 0,
              pendingMessageCount: 0,
            },
          });
        } else if (cmd.type === "get_messages") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_messages",
            success: true,
            data: { messages: [] },
          });
        } else if (cmd.type === "get_available_models") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_models",
            success: true,
            data: { models: [SAMPLE_MODEL] },
          });
        } else if (cmd.type === "get_available_thinking_levels") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_thinking_levels",
            success: true,
            data: { levels: ["medium"] },
          });
        } else if (cmd.type === "get_session_stats") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_session_stats",
            success: true,
            data: makeStats({ sessionId: "sess-ui" }),
          });
        }
      });
      transportRef = transport;
      return new RpcClient(transport);
    },
  });

  await store.connect();
  const t = transportRef!;

  // Non-blocking extension UI requests
  t.emitJson({
    type: "extension_ui_request",
    id: "n-1",
    method: "notify",
    message: "Build succeeded",
    notifyType: "info",
  });
  t.emitJson({
    type: "extension_ui_request",
    id: "s-1",
    method: "setStatus",
    statusKey: "git",
    statusText: "main",
  });
  t.emitJson({
    type: "extension_ui_request",
    id: "w-1",
    method: "setWidget",
    widgetKey: "tasks",
    widgetLines: ["Step 1", "Step 2"],
    widgetPlacement: "aboveEditor",
  });
  t.emitJson({
    type: "extension_ui_request",
    id: "w-2",
    method: "setWidget",
    widgetKey: "hints",
    widgetLines: ["Press Esc"],
    widgetPlacement: "belowEditor",
  });
  t.emitJson({
    type: "extension_ui_request",
    id: "t-1",
    method: "setTitle",
    title: "Custom Title",
  });
  t.emitJson({
    type: "extension_ui_request",
    id: "e-1",
    method: "set_editor_text",
    text: "prefilled command",
  });

  expect(notifications).toEqual([{ id: "n-1", message: "Build succeeded", notifyType: "info" }]);
  expect(store.extensionStatuses()).toEqual({ git: "main" });
  expect(store.extensionWidgetsAbove()).toEqual({ tasks: ["Step 1", "Step 2"] });
  expect(store.extensionWidgetsBelow()).toEqual({ hints: ["Press Esc"] });
  expect(store.extensionTitle()).toBe("Custom Title");
  expect(titles).toEqual(["Custom Title"]);
  expect(editorTexts).toEqual(["prefilled command"]);

  // Clear status and widget
  t.emitJson({
    type: "extension_ui_request",
    id: "s-2",
    method: "setStatus",
    statusKey: "git",
    statusText: undefined,
  });
  t.emitJson({
    type: "extension_ui_request",
    id: "w-3",
    method: "setWidget",
    widgetKey: "tasks",
    widgetLines: undefined,
  });
  expect(store.extensionStatuses()).toEqual({});
  expect(store.extensionWidgetsAbove()).toEqual({});

  // Blocking select request makes store busy / non-evictable until responded
  t.emitJson({
    type: "extension_ui_request",
    id: "dlg-select",
    method: "select",
    title: "Pick env",
    options: ["staging", "prod"],
    timeout: 5000,
  });
  expect(store.pendingUiRequest()?.method).toBe("select");
  expect(store.pendingUiRequest()?.expiresAtMs).toBeDefined();
  expect(store.isBusy()).toBe(true);
  expect(store.canEvictIdle()).toBe(false);

  expect(await store.respondExtensionUi("dlg-select", { kind: "value", value: "prod" })).toBe(true);
  expect(store.pendingUiRequest()).toBeNull();
  expect(store.canEvictIdle()).toBe(true);
  expect(t.commands.at(-1)).toEqual({
    type: "extension_ui_response",
    id: "dlg-select",
    value: "prod",
  });

  // Explicit cancellation
  t.emitJson({
    type: "extension_ui_request",
    id: "dlg-editor",
    method: "editor",
    title: "Edit notes",
    prefill: "draft",
  });
  expect(await store.cancelExtensionUi("dlg-editor")).toBe(true);
  expect(t.commands.at(-1)).toEqual({
    type: "extension_ui_response",
    id: "dlg-editor",
    cancelled: true,
  });

  // Timeout expiry clears pendingUiRequest WITHOUT sending a stale response
  const commandCountBeforeTimeout = t.commands.length;
  t.emitJson({
    type: "extension_ui_request",
    id: "dlg-timeout",
    method: "confirm",
    title: "Proceed?",
    message: "Timed prompt",
    timeout: 25,
  });
  expect(store.pendingUiRequest()?.id).toBe("dlg-timeout");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(store.pendingUiRequest()).toBeNull();
  expect(t.commands.length).toBe(commandCountBeforeTimeout);
  expect(await store.respondExtensionUi("dlg-timeout", { kind: "confirmed", confirmed: true })).toBe(false);
  expect(t.commands.length).toBe(commandCountBeforeTimeout);

  // Crash clears any pending UI request
  t.emitJson({
    type: "extension_ui_request",
    id: "dlg-crash",
    method: "input",
    title: "Token",
    placeholder: "sk-...",
  });
  expect(store.pendingUiRequest()?.id).toBe("dlg-crash");
  t.emitExit({ exitCode: 1, expected: false, error: "died" });
  expect(store.pendingUiRequest()).toBeNull();
  expect(pendingHistory.at(-1)).toBeNull();
});

test("supports getTree, getForkMessages, fork, clone (including cancelled), exportHtml, and autoCompaction/autoRetry toggles", async () => {
  let cancelClone = false;
  let failAutoRetry = false;
  let currentSessionId = "sess-root";
  let currentMessages: AgentMessage[] = [{ role: "user", content: "Original prompt", timestamp: 1 }];

  const sampleTree: SessionTreeNode[] = [
    {
      entry: {
        type: "message",
        id: "entry-1",
        parentId: null,
        timestamp: "2026-12-18T12:00:00Z",
        message: { role: "user", content: "Original prompt", timestamp: 1 },
      },
      children: [
        {
          entry: {
            type: "message",
            id: "entry-2",
            parentId: "entry-1",
            timestamp: "2026-12-18T12:00:01Z",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "Reply" }],
              stopReason: "stop",
              timestamp: 2,
            },
          },
          children: [],
        },
      ],
    },
  ];

  const store = createSessionStore({
    initialCwd: "C:\\repo\\pi",
    clientFactory: async () => {
      const transport = new FakeRpcTransport((cmd, t) => {
        if (cmd.type === "get_commands") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_commands",
            success: true,
            data: { commands: [] },
          });
        } else if (cmd.type === "get_state") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_state",
            success: true,
            data: {
              model: SAMPLE_MODEL,
              thinkingLevel: "medium",
              isStreaming: false,
              isCompacting: false,
              steeringMode: "one-at-a-time",
              followUpMode: "one-at-a-time",
              sessionId: currentSessionId,
              sessionFile: `C:\\sessions\\${currentSessionId}.jsonl`,
              autoCompactionEnabled: false,
              autoRetryEnabled: true,
              messageCount: currentMessages.length,
              pendingMessageCount: 0,
            },
          });
        } else if (cmd.type === "get_messages") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_messages",
            success: true,
            data: { messages: currentMessages },
          });
        } else if (cmd.type === "get_available_models") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_models",
            success: true,
            data: { models: [SAMPLE_MODEL] },
          });
        } else if (cmd.type === "get_available_thinking_levels") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_available_thinking_levels",
            success: true,
            data: { levels: ["medium"] },
          });
        } else if (cmd.type === "get_session_stats") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_session_stats",
            success: true,
            data: makeStats({ sessionId: currentSessionId }),
          });
        } else if (cmd.type === "get_tree") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_tree",
            success: true,
            data: { tree: sampleTree, leafId: "entry-2" },
          });
        } else if (cmd.type === "get_fork_messages") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "get_fork_messages",
            success: true,
            data: { messages: [{ entryId: "entry-1", text: "Original prompt" }] },
          });
        } else if (cmd.type === "fork") {
          currentSessionId = "sess-forked";
          currentMessages = [];
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "fork",
            success: true,
            data: { text: "Original prompt", cancelled: false },
          });
        } else if (cmd.type === "clone") {
          if (cancelClone) {
            t.emitJson({
              id: cmd.id,
              type: "response",
              command: "clone",
              success: true,
              data: { cancelled: true },
            });
          } else {
            currentSessionId = "sess-cloned";
            currentMessages = [{ role: "user", content: "Cloned prompt", timestamp: 3 }];
            t.emitJson({
              id: cmd.id,
              type: "response",
              command: "clone",
              success: true,
              data: { cancelled: false },
            });
          }
        } else if (cmd.type === "export_html") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "export_html",
            success: true,
            data: { path: String(cmd.outputPath ?? "C:\\exports\\session.html") },
          });
        } else if (cmd.type === "set_auto_compaction") {
          t.emitJson({
            id: cmd.id,
            type: "response",
            command: "set_auto_compaction",
            success: true,
          });
        } else if (cmd.type === "set_auto_retry") {
          if (failAutoRetry) {
            t.emitJson({
              id: cmd.id,
              type: "response",
              command: "set_auto_retry",
              success: false,
              error: "Cannot toggle retry",
            });
          } else {
            t.emitJson({
              id: cmd.id,
              type: "response",
              command: "set_auto_retry",
              success: true,
            });
          }
        }
      });
      return new RpcClient(transport);
    },
  });

  await store.connect();
  expect(store.autoCompactionEnabled()).toBe(false);
  expect(store.autoRetryEnabled()).toBe(true);

  const treeRes = await store.getTree();
  expect(treeRes.leafId).toBe("entry-2");
  expect(treeRes.tree[0]?.entry.id).toBe("entry-1");
  expect(await store.getForkMessages()).toEqual([{ entryId: "entry-1", text: "Original prompt" }]);

  // Fork transitions to new session and returns refilled text
  expect(await store.fork("entry-1")).toEqual({ text: "Original prompt", cancelled: false });
  expect(store.sessionId()).toBe("sess-forked");
  expect(store.timeline()).toEqual([]);

  // Cancelled clone preserves current session
  cancelClone = true;
  expect(await store.clone()).toEqual({ cancelled: true });
  expect(store.sessionId()).toBe("sess-forked");

  // Successful clone transitions to cloned session
  cancelClone = false;
  expect(await store.clone()).toEqual({ cancelled: false });
  expect(store.sessionId()).toBe("sess-cloned");
  expect(store.timeline()).toHaveLength(1);

  expect(await store.exportHtml("C:\\exports\\out.html")).toEqual({ path: "C:\\exports\\out.html" });

  // Auto compaction & auto retry toggles + rollback on error
  await store.setAutoCompaction(true);
  expect(store.autoCompactionEnabled()).toBe(true);

  failAutoRetry = true;
  await store.setAutoRetry(false);
  expect(store.autoRetryEnabled()).toBe(true);
  expect(store.stderrLines().some((l) => l.includes("Cannot toggle retry"))).toBe(true);

  failAutoRetry = false;
  await store.setAutoRetry(false);
  expect(store.autoRetryEnabled()).toBe(false);
});
