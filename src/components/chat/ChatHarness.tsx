import { mount, View } from "nsh";
import { Window } from "nsh/desktop";
import { RpcClient } from "../../rpc/client";
import type { RpcTransport, RpcTransportExit } from "../../rpc/types";
import { createSessionStore } from "../../state/sessionStore";
import { StatsBar } from "../StatsBar";
import { ChatComposer, MessageTimeline } from "./index";

class HarnessMockTransport implements RpcTransport {
  private readonly stdoutListeners = new Set<(line: string) => void>();
  private readonly stderrListeners = new Set<(line: string) => void>();
  private readonly exitListeners = new Set<(event: RpcTransportExit) => void>();
  private statsRuns = 0;

  async sendLine(line: string): Promise<void> {
    const cmd = JSON.parse(line) as { id?: string; type: string; message?: string };
    if (cmd.type === "get_state") {
      this.emit({
        id: cmd.id,
        type: "response",
        command: "get_state",
        success: true,
        data: {
          thinkingLevel: "medium",
          isStreaming: false,
          isCompacting: false,
          steeringMode: "one-at-a-time",
          followUpMode: "one-at-a-time",
          sessionId: "harness-1",
          autoCompactionEnabled: true,
          messageCount: 3,
          pendingMessageCount: 0,
        },
      });
    } else if (cmd.type === "get_messages") {
      this.emit({
        id: cmd.id,
        type: "response",
        command: "get_messages",
        success: true,
        data: {
          messages: [
            { role: "user", content: "Inspect hello.ts", timestamp: 1 },
            {
              role: "assistant",
              content: [
                { type: "thinking", thinking: "Step 1: check hello.ts\nStep 2: edit" },
                { type: "text", text: "I updated **hello.ts** and ran tests." },
                {
                  type: "toolCall",
                  id: "tc-edit-1",
                  name: "edit",
                  arguments: {
                    path: "src/hello.ts",
                    edits: [{ oldText: "const a = 1;", newText: "const a = 2;" }],
                  },
                },
                {
                  type: "toolCall",
                  id: "tc-bash-1",
                  name: "bash",
                  arguments: { command: "npm test" },
                },
              ],
              stopReason: "stop",
              model: "claude-sonnet-4",
              timestamp: 2,
            },
            {
              role: "toolResult",
              toolCallId: "tc-edit-1",
              toolName: "edit",
              content: [{ type: "text", text: "Edited src/hello.ts" }],
              details: {
                diff: "-const a = 1;\n+const a = 2;",
                patch:
                  "--- src/hello.ts\n+++ src/hello.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;",
              },
              isError: false,
              durationMs: 12,
              timestamp: 3,
            },
            {
              role: "toolResult",
              toolCallId: "tc-bash-1",
              toolName: "bash",
              content: [
                {
                  type: "text",
                  text: "Line 1 failure\nLine 2 trace\nLine 3 detail\nLine 4 stack\nLine 5 final-marker",
                },
              ],
              isError: true,
              durationMs: 85,
              timestamp: 4,
            },
          ],
        },
      });
    } else if (cmd.type === "get_available_models") {
      this.emit({
        id: cmd.id,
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
              contextWindow: 200_000,
              maxTokens: 8192,
              cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
            },
          ],
        },
      });
    } else if (cmd.type === "get_available_thinking_levels") {
      this.emit({
        id: cmd.id,
        type: "response",
        command: "get_available_thinking_levels",
        success: true,
        data: { levels: ["off", "low", "medium", "high"] },
      });
    } else if (cmd.type === "get_session_stats") {
      this.statsRuns += 1;
      this.emit({
        id: cmd.id,
        type: "response",
        command: "get_session_stats",
        success: true,
        data: {
          sessionId: "harness-1",
          userMessages: 1,
          assistantMessages: 1,
          toolCalls: 2,
          toolResults: 2,
          totalMessages: 4,
          tokens: { input: 1000, output: 500, cacheRead: 200, cacheWrite: 0, total: 1700 },
          cost: 0.015,
          contextUsage:
            this.statsRuns === 1
              ? { tokens: null, contextWindow: 200_000, percent: null }
              : { tokens: 2400, contextWindow: 200_000, percent: 1.2 },
        },
      });
    } else if (cmd.type === "prompt") {
      this.emit({
        id: cmd.id,
        type: "response",
        command: "prompt",
        success: true,
        data: { disposition: "started" },
      });
      this.emit({ type: "agent_start" });
      this.emit({
        type: "message_start",
        message: { role: "assistant", content: [], stopReason: "pending", timestamp: 10 },
      });
      this.emit({
        type: "message_update",
        assistantMessageEvent: { type: "text_start", contentIndex: 0 },
      });
      this.emit({
        type: "message_update",
        assistantMessageEvent: {
          type: "text_delta",
          contentIndex: 0,
          delta: `Reply to: ${cmd.message ?? ""}`,
        },
      });
      // Keep stream open if message is "hang" so Abort button can be tested.
      if (cmd.message !== "hang") {
        this.emit({
          type: "message_update",
          assistantMessageEvent: {
            type: "text_end",
            contentIndex: 0,
            content: `Reply to: ${cmd.message ?? ""}`,
          },
        });
        this.emit({
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: `Reply to: ${cmd.message ?? ""}` }],
            stopReason: "stop",
            timestamp: 11,
          },
        });
        this.emit({ type: "agent_settled", aborted: false });
      }
    } else if (cmd.type === "abort") {
      this.emit({ id: cmd.id, type: "response", command: "abort", success: true });
      this.emit({ type: "agent_settled", aborted: true });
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

  async stop(): Promise<void> {}

  private emit(payload: unknown): void {
    const line = JSON.stringify(payload);
    for (const listener of this.stdoutListeners) {
      listener(line);
    }
  }
}

export function ChatHarness() {
  const store = createSessionStore({
    initialCwd: "C:\\repo\\pi",
    clientFactory: async () => new RpcClient(new HarnessMockTransport()),
  });

  queueMicrotask(() => {
    void store.connect();
  });

  return (
    <View class="flex-1 bg-background">
      <MessageTimeline items={store.timeline()} isRunning={store.isRunning()} />
      <ChatComposer
        isRunning={store.isRunning()}
        isAborting={store.isAborting()}
        disabled={!store.canSend() && !store.isRunning()}
        onSend={(text) => store.sendPrompt(text)}
        onAbort={() => store.abort()}
      />
      <StatsBar
        stats={store.stats()}
        isRunning={store.isRunning()}
        isCompacting={store.isCompacting()}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="Chat Harness" defaultSize={{ width: 960, height: 720 }}>
    {ChatHarness}
  </Window>
));
