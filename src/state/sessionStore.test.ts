import { expect, test } from "nsh/test";
import { RpcClient } from "../rpc/client";
import type {
  AgentMessage,
  ModelInfo,
  RpcSessionState,
  RpcTransport,
  RpcTransportExit,
  SessionStats,
  ThinkingLevel,
} from "../rpc/types";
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
