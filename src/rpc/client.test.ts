import { expect, test } from "nsh/test";
import {
  createPiBridgeTransport,
  RpcClient,
  RpcCommandError,
  RpcTransportError,
} from "./client";
import type {
  NativeRpcBridge,
  RpcEvent,
  RpcExtensionUIRequest,
  RpcTransport,
  RpcTransportExit,
} from "./types";

class MockRpcTransport implements RpcTransport {
  readonly sentLines: string[] = [];
  stopCalls = 0;
  lastStopTimeout: number | undefined;
  private readonly stdoutListeners = new Set<(line: string) => void>();
  private readonly stderrListeners = new Set<(line: string) => void>();
  private readonly exitListeners = new Set<(event: RpcTransportExit) => void>();
  onSend?: (line: string, parsed: Record<string, unknown>) => void;

  async sendLine(line: string): Promise<void> {
    this.sentLines.push(line);
    if (this.onSend) {
      this.onSend(line, JSON.parse(line) as Record<string, unknown>);
    }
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

  async stop(timeoutMs?: number): Promise<void> {
    this.stopCalls += 1;
    this.lastStopTimeout = timeoutMs;
  }

  emitStdout(line: string): void {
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

test("correlates concurrent out-of-order responses by unique request id", async () => {
  const transport = new MockRpcTransport();
  const client = new RpcClient(transport);
  const idsByCommand = new Map<string, string>();

  transport.onSend = (_line, parsed) => {
    idsByCommand.set(String(parsed.type), String(parsed.id));
  };

  const statePromise = client.getState();
  const messagesPromise = client.getMessages();
  const modelsPromise = client.getAvailableModels();

  const stateId = idsByCommand.get("get_state")!;
  const messagesId = idsByCommand.get("get_messages")!;
  const modelsId = idsByCommand.get("get_available_models")!;

  expect(new Set([stateId, messagesId, modelsId]).size).toBe(3);

  // Reply out of order: models first, then state, then messages.
  transport.emitStdout(
    JSON.stringify({
      id: modelsId,
      type: "response",
      command: "get_available_models",
      success: true,
      data: {
        models: [
          {
            id: "claude-sonnet-4",
            name: "Claude Sonnet 4",
            api: "anthropic-messages",
            provider: "anthropic",
            baseUrl: "https://api.anthropic.com",
            reasoning: true,
            input: ["text"],
            contextWindow: 200000,
            maxTokens: 8192,
            cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
          },
        ],
      },
    }),
  );

  transport.emitStdout(
    JSON.stringify({
      id: stateId,
      type: "response",
      command: "get_state",
      success: true,
      data: {
        thinkingLevel: "medium",
        isStreaming: false,
        isCompacting: false,
        steeringMode: "one-at-a-time",
        followUpMode: "one-at-a-time",
        sessionId: "sess-42",
        autoCompactionEnabled: true,
        messageCount: 1,
        pendingMessageCount: 0,
      },
    }),
  );

  transport.emitStdout(
    JSON.stringify({
      id: messagesId,
      type: "response",
      command: "get_messages",
      success: true,
      data: {
        messages: [{ role: "user", content: "hello", timestamp: 100 }],
      },
    }),
  );

  const [models, state, messages] = await Promise.all([
    modelsPromise,
    statePromise,
    messagesPromise,
  ]);

  expect(models[0]?.id).toBe("claude-sonnet-4");
  expect(state.sessionId).toBe("sess-42");
  expect(messages).toHaveLength(1);
});

test("delivers fast synchronous tail events and agent_settled to pre-prompt listeners", async () => {
  const transport = new MockRpcTransport();
  const client = new RpcClient(transport);
  const seenEvents: RpcEvent[] = [];

  client.onEvent((event) => {
    seenEvents.push(event);
  });

  transport.onSend = (_line, parsed) => {
    if (parsed.type === "prompt") {
      transport.emitStdout(
        JSON.stringify({
          id: parsed.id,
          type: "response",
          command: "prompt",
          success: true,
          data: { disposition: "started" },
        }),
      );
      transport.emitStdout(JSON.stringify({ type: "agent_start" }));
      transport.emitStdout(
        JSON.stringify({
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Done!" },
        }),
      );
      transport.emitStdout(JSON.stringify({ type: "agent_settled", aborted: false }));
    }
  };

  const res = await client.prompt("hi");
  expect(res.disposition).toBe("started");
  expect(seenEvents.map((e) => e.type)).toEqual([
    "agent_start",
    "message_update",
    "agent_settled",
  ]);
});

test("rejects matching request with RpcCommandError on error response and leaves others intact", async () => {
  const transport = new MockRpcTransport();
  const client = new RpcClient(transport);
  const ids = new Map<string, string>();
  transport.onSend = (_line, parsed) => {
    ids.set(String(parsed.type), String(parsed.id));
  };

  const failPromise = client.setModel("bad", "missing");
  const okPromise = client.getSessionStats();

  transport.emitStdout(
    JSON.stringify({
      id: ids.get("set_model"),
      type: "response",
      command: "set_model",
      success: false,
      error: "Model not found",
    }),
  );
  transport.emitStdout(
    JSON.stringify({
      id: ids.get("get_session_stats"),
      type: "response",
      command: "get_session_stats",
      success: true,
      data: {
        sessionId: "s1",
        userMessages: 1,
        assistantMessages: 1,
        toolCalls: 0,
        toolResults: 0,
        totalMessages: 2,
        tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, total: 15 },
        cost: 0.001,
      },
    }),
  );

  await expect(failPromise).rejects.toThrow(RpcCommandError);
  const stats = await okPromise;
  expect(stats.tokens.total).toBe(15);
});

test("rejects pending requests on unexpected exit and dispose", async () => {
  const transport = new MockRpcTransport();
  const client = new RpcClient(transport);
  const exits: RpcTransportExit[] = [];
  client.onExit((e) => exits.push(e));

  const pending = client.getState();
  transport.emitExit({ exitCode: 1, expected: false, error: "crashed" });

  await expect(pending).rejects.toThrow(RpcTransportError);
  expect(exits).toEqual([{ exitCode: 1, expected: false, error: "crashed" }]);
  expect(client.isClosed()).toBe(true);

  const transport2 = new MockRpcTransport();
  const client2 = new RpcClient(transport2);
  const pending2 = client2.abort();
  await client2.dispose(1500);
  await expect(pending2).rejects.toThrow(RpcTransportError);
  expect(transport2.stopCalls).toBe(1);
  expect(transport2.lastStopTimeout).toBe(1500);
});

test("createPiBridgeTransport filters callbacks by processId", async () => {
  const callbacks: {
    stdout?: (e: { processId: string; line: string }) => void;
    stderr?: (e: { processId: string; line: string }) => void;
    exit?: (e: { processId: string; exitCode?: number | null; expected: boolean; error?: string | null }) => void;
  } = {};

  const sent: Array<{ processId: string; line: string }> = [];
  const bridge: NativeRpcBridge = {
    async sendRpcLine(processId, line) {
      sent.push({ processId, line });
    },
    async stopRpcProcess() {},
    onRpcStdoutLine(listener) {
      callbacks.stdout = listener;
      return () => {
        callbacks.stdout = undefined;
      };
    },
    onRpcStderrLine(listener) {
      callbacks.stderr = listener;
      return () => {
        callbacks.stderr = undefined;
      };
    },
    onRpcExit(listener) {
      callbacks.exit = listener;
      return () => {
        callbacks.exit = undefined;
      };
    },
  };

  const transport = createPiBridgeTransport(bridge, "proc-1");
  const out: string[] = [];
  const err: string[] = [];
  const exits: RpcTransportExit[] = [];
  transport.onStdoutLine((l) => out.push(l));
  transport.onStderrLine((l) => err.push(l));
  transport.onExit((e) => exits.push(e));

  await transport.sendLine('{"type":"get_state"}');
  callbacks.stdout?.({ processId: "proc-2", line: "ignore" });
  callbacks.stdout?.({ processId: "proc-1", line: "keep" });
  callbacks.stderr?.({ processId: "proc-2", line: "err-ignore" });
  callbacks.stderr?.({ processId: "proc-1", line: "err-keep" });
  callbacks.exit?.({ processId: "proc-2", exitCode: 0, expected: true });
  callbacks.exit?.({ processId: "proc-1", exitCode: 1, expected: false, error: "boom" });

  expect(sent).toEqual([{ processId: "proc-1", line: '{"type":"get_state"}' }]);
  expect(out).toEqual(["keep"]);
  expect(err).toEqual(["err-keep"]);
  expect(exits).toEqual([{ exitCode: 1, expected: false, error: "boom" }]);
});

test("supports steer, followUp, clearQueue, newSession, setSessionName, getCommands, and prompt images", async () => {
  const transport = new MockRpcTransport();
  const client = new RpcClient(transport);
  const events: RpcEvent[] = [];
  client.onEvent((event) => events.push(event));

  const sentCommands: Array<Record<string, unknown>> = [];
  transport.onSend = (_line, parsed) => {
    sentCommands.push(parsed);
    const id = String(parsed.id);
    if (parsed.type === "prompt") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "prompt",
          success: true,
          data: { disposition: "started" },
        }),
      );
    } else if (parsed.type === "steer") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "steer",
          success: true,
          data: { disposition: "queued" },
        }),
      );
      transport.emitStdout(
        JSON.stringify({
          type: "queue_update",
          steering: [String(parsed.message)],
          followUp: [],
        }),
      );
    } else if (parsed.type === "follow_up") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "follow_up",
          success: true,
          data: { disposition: "queued" },
        }),
      );
    } else if (parsed.type === "clear_queue") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "clear_queue",
          success: true,
          data: { steering: ["s1"], followUp: ["f1"] },
        }),
      );
    } else if (parsed.type === "new_session") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "new_session",
          success: true,
          data: { cancelled: false },
        }),
      );
    } else if (parsed.type === "set_session_name") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "set_session_name",
          success: true,
        }),
      );
    } else if (parsed.type === "get_commands") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "get_commands",
          success: true,
          data: {
            commands: [
              { name: "review", description: "Review changes", source: "extension" },
              { name: "skill:tdd", description: "TDD workflow", source: "skill" },
            ],
          },
        }),
      );
    }
  };

  const img = { type: "image" as const, data: "Zm9v", mimeType: "image/png" };
  expect(await client.prompt("inspect", { images: [img] })).toEqual({ disposition: "started" });
  expect(await client.steer("focus on tests", [img])).toEqual({ disposition: "queued" });
  expect(await client.followUp("summarize")).toEqual({ disposition: "queued" });
  expect(await client.clearQueue()).toEqual({ steering: ["s1"], followUp: ["f1"] });
  expect(await client.newSession("parent.jsonl")).toEqual({ cancelled: false });
  await client.setSessionName("M2 work");
  const commands = await client.getCommands();

  expect(commands).toEqual([
    { name: "review", description: "Review changes", source: "extension" },
    { name: "skill:tdd", description: "TDD workflow", source: "skill" },
  ]);
  expect(sentCommands[0]?.images).toEqual([img]);
  expect(sentCommands[1]?.images).toEqual([img]);
  expect(sentCommands[4]?.parentSession).toBe("parent.jsonl");
  expect(sentCommands[5]?.name).toBe("M2 work");
  expect(events).toContainEqual({
    type: "queue_update",
    steering: ["focus on tests"],
    followUp: [],
  });
});

test("correlates bash request id before sendLine and streams bash_execution_update", async () => {
  const transport = new MockRpcTransport();
  const client = new RpcClient(transport);
  const events: RpcEvent[] = [];
  client.onEvent((event) => events.push(event));

  let observedIdBeforeSend = "";
  let bashCmdId = "";
  let abortBashSent = false;

  transport.onSend = (_line, parsed) => {
    if (parsed.type === "bash") {
      bashCmdId = String(parsed.id);
      expect(parsed.excludeFromContext).toBe(true);
      expect(observedIdBeforeSend).toBe(bashCmdId);

      transport.emitStdout(
        JSON.stringify({
          type: "bash_execution_update",
          id: bashCmdId,
          delta: "line 1\n",
        }),
      );
      transport.emitStdout(
        JSON.stringify({
          id: bashCmdId,
          type: "response",
          command: "bash",
          success: true,
          data: {
            output: "line 1\nline 2\n",
            exitCode: 0,
            cancelled: false,
            truncated: false,
          },
        }),
      );
    } else if (parsed.type === "abort_bash") {
      abortBashSent = true;
      transport.emitStdout(
        JSON.stringify({
          id: String(parsed.id),
          type: "response",
          command: "abort_bash",
          success: true,
        }),
      );
    }
  };

  const result = await client.bash("echo hi", {
    excludeFromContext: true,
    onRequestId: (id) => {
      observedIdBeforeSend = id;
    },
  });
  await client.abortBash();

  expect(result).toEqual({
    output: "line 1\nline 2\n",
    exitCode: 0,
    cancelled: false,
    truncated: false,
  });
  expect(abortBashSent).toBe(true);
  expect(events).toEqual([
    { type: "bash_execution_update", id: bashCmdId, delta: "line 1\n" },
  ]);
});

test("handles extension UI requests/responses, tree/fork/clone/exportHtml, and auto compaction/retry", async () => {
  const transport = new MockRpcTransport();
  const client = new RpcClient(transport);
  const uiRequests: RpcExtensionUIRequest[] = [];
  const protocolErrors: string[] = [];
  client.onExtensionUIRequest((req) => uiRequests.push(req));
  client.onProtocolError((msg) => protocolErrors.push(msg));

  transport.onSend = (_line, parsed) => {
    const id = String(parsed.id);
    if (parsed.type === "get_tree") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "get_tree",
          success: true,
          data: {
            leafId: "e-2",
            tree: [
              {
                entry: {
                  type: "message",
                  id: "e-1",
                  parentId: null,
                  timestamp: "2026-12-18T12:00:00Z",
                  message: { role: "user", content: "Hello", timestamp: 1 },
                },
                children: [],
              },
            ],
          },
        }),
      );
    } else if (parsed.type === "get_fork_messages") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "get_fork_messages",
          success: true,
          data: { messages: [{ entryId: "e-1", text: "Hello" }] },
        }),
      );
    } else if (parsed.type === "fork") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "fork",
          success: true,
          data: { text: "Hello", cancelled: false },
        }),
      );
    } else if (parsed.type === "clone") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "clone",
          success: true,
          data: { cancelled: false },
        }),
      );
    } else if (parsed.type === "export_html") {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: "export_html",
          success: true,
          data: { path: String(parsed.outputPath ?? "C:\\tmp\\out.html") },
        }),
      );
    } else if (
      parsed.type === "set_auto_compaction" ||
      parsed.type === "set_auto_retry" ||
      parsed.type === "abort_retry"
    ) {
      transport.emitStdout(
        JSON.stringify({
          id,
          type: "response",
          command: String(parsed.type),
          success: true,
        }),
      );
    }
  };

  transport.emitStdout(
    JSON.stringify({
      type: "extension_ui_request",
      id: "ui-1",
      method: "confirm",
      title: "Deploy",
      message: "Ship now?",
      timeout: 5000,
    }),
  );
  transport.emitStdout(JSON.stringify({ type: "extension_ui_request", id: "bad" }));

  expect(uiRequests).toEqual([
    {
      type: "extension_ui_request",
      id: "ui-1",
      method: "confirm",
      title: "Deploy",
      message: "Ship now?",
      timeout: 5000,
    },
  ]);
  expect(protocolErrors).toHaveLength(1);

  await client.sendExtensionUiResponse({
    type: "extension_ui_response",
    id: "ui-1",
    confirmed: true,
  });
  expect(JSON.parse(transport.sentLines.at(-1)!)).toEqual({
    type: "extension_ui_response",
    id: "ui-1",
    confirmed: true,
  });

  const treeRes = await client.getTree();
  expect(treeRes.leafId).toBe("e-2");
  expect(treeRes.tree).toHaveLength(1);
  expect(await client.getForkMessages()).toEqual([{ entryId: "e-1", text: "Hello" }]);
  expect(await client.fork("e-1")).toEqual({ text: "Hello", cancelled: false });
  expect(await client.clone()).toEqual({ cancelled: false });
  expect(await client.exportHtml("C:\\exports\\session.html")).toEqual({
    path: "C:\\exports\\session.html",
  });
  await client.setAutoCompaction(false);
  await client.setAutoRetry(false);
  await client.abortRetry();
});
