import { mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import { RpcClient } from "../../rpc/client";
import type { ImageContent, RpcTransport, RpcTransportExit } from "../../rpc/types";
import { createSessionStore } from "../../state/sessionStore";
import { StatsBar } from "../StatsBar";
import { ChatComposer, MessageTimeline, type ExternalDraftValue } from "./index";

// Valid 1x1 transparent PNG in base64 for image thumbnail tests.
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const WORKSPACE_FILES: Record<string, readonly string[]> = {
  "C:\\repo\\pi": [
    "README.md",
    "package.json",
    "src/hello.ts",
    "src/components/chat/ChatComposer.tsx",
    "src/state/sessionStore.ts",
  ],
  "C:\\repo\\other": [
    "Cargo.toml",
    "src/main.rs",
    "docs/architecture.md",
  ],
};

class HarnessMockTransport implements RpcTransport {
  private readonly stdoutListeners = new Set<(line: string) => void>();
  private readonly stderrListeners = new Set<(line: string) => void>();
  private readonly exitListeners = new Set<(event: RpcTransportExit) => void>();
  private statsRuns = 0;
  private steeringQueue: string[] = [];
  private followUpQueue: string[] = [];
  private pendingBashCmdId: string | null = null;
  private pendingBashCommand = "";

  async sendLine(line: string): Promise<void> {
    const cmd = JSON.parse(line) as {
      id?: string;
      type: string;
      message?: string;
      images?: ImageContent[];
      command?: string;
      excludeFromContext?: boolean;
    };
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
          messageCount: 5,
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
            {
              role: "bashExecution",
              command: "git status -s",
              output: "M src/hello.ts",
              exitCode: 0,
              cancelled: false,
              truncated: false,
              excludeFromContext: false,
              timestamp: 5,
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
              input: ["text", "image"],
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
    } else if (cmd.type === "get_commands") {
      this.emit({
        id: cmd.id,
        type: "response",
        command: "get_commands",
        success: true,
        data: {
          commands: [
            { name: "compact", description: "Compact conversation history", source: "extension" },
            { name: "plan", description: "Draft an implementation plan", source: "prompt" },
            { name: "review", description: "Run code review checklist", source: "skill" },
          ],
        },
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
          totalMessages: 5,
          tokens: { input: 1000, output: 500, cacheRead: 200, cacheWrite: 0, total: 1700 },
          cost: 0.015,
          contextUsage:
            this.statsRuns === 1
              ? { tokens: null, contextWindow: 200_000, percent: null }
              : { tokens: 2400, contextWindow: 200_000, percent: 1.2 },
        },
      });
    } else if (cmd.type === "prompt") {
      if (cmd.message === "/compact") {
        this.emit({
          id: cmd.id,
          type: "response",
          command: "prompt",
          success: true,
          data: { disposition: "handled" },
        });
        this.emit({
          type: "compaction_end",
          reason: "manual",
          aborted: false,
          willRetry: false,
          result: {
            summary: "Compacted via extension /compact",
            firstKeptEntryId: "entry-1",
            tokensBefore: 1000,
            estimatedTokensAfter: 300,
          },
        });
        return;
      }

      const imageSuffix =
        cmd.images && cmd.images.length > 0 ? ` [images:${cmd.images.length}]` : "";
      const replyText = `Reply to: ${cmd.message ?? ""}${imageSuffix}`;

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
          delta: replyText,
        },
      });
      // Keep stream open if message is "hang" so Abort, queue, and Esc refill can be tested.
      if (cmd.message !== "hang") {
        this.emit({
          type: "message_update",
          assistantMessageEvent: {
            type: "text_end",
            contentIndex: 0,
            content: replyText,
          },
        });
        this.emit({
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: replyText }],
            stopReason: "stop",
            timestamp: 11,
          },
        });
        this.emit({ type: "agent_settled", aborted: false });
      }
    } else if (cmd.type === "steer") {
      if (cmd.message) {
        this.steeringQueue = [...this.steeringQueue, cmd.message];
      }
      this.emit({
        id: cmd.id,
        type: "response",
        command: "steer",
        success: true,
        data: { disposition: "queued" },
      });
      this.emit({
        type: "queue_update",
        steering: this.steeringQueue,
        followUp: this.followUpQueue,
      });
    } else if (cmd.type === "follow_up") {
      if (cmd.message) {
        this.followUpQueue = [...this.followUpQueue, cmd.message];
      }
      this.emit({
        id: cmd.id,
        type: "response",
        command: "follow_up",
        success: true,
        data: { disposition: "queued" },
      });
      this.emit({
        type: "queue_update",
        steering: this.steeringQueue,
        followUp: this.followUpQueue,
      });
    } else if (cmd.type === "clear_queue") {
      const steering = this.steeringQueue;
      const followUp = this.followUpQueue;
      this.steeringQueue = [];
      this.followUpQueue = [];
      this.emit({
        id: cmd.id,
        type: "response",
        command: "clear_queue",
        success: true,
        data: { steering, followUp },
      });
      this.emit({
        type: "queue_update",
        steering: [],
        followUp: [],
      });
    } else if (cmd.type === "abort") {
      this.emit({ id: cmd.id, type: "response", command: "abort", success: true });
      this.emit({ type: "agent_settled", aborted: true });
    } else if (cmd.type === "bash") {
      const commandText = cmd.command ?? "";
      if (commandText === "slow-bash") {
        this.pendingBashCmdId = cmd.id ?? null;
        this.pendingBashCommand = commandText;
        this.emit({
          type: "bash_execution_update",
          id: cmd.id,
          delta: "step 1 running...\n",
        });
        return;
      }
      const out = `ran: ${commandText}`;
      this.emit({
        type: "bash_execution_update",
        id: cmd.id,
        delta: out,
      });
      this.emit({
        id: cmd.id,
        type: "response",
        command: "bash",
        success: true,
        data: {
          output: out,
          exitCode: 0,
          cancelled: false,
          truncated: false,
        },
      });
    } else if (cmd.type === "abort_bash") {
      const pendingId = this.pendingBashCmdId;
      this.pendingBashCmdId = null;
      if (pendingId) {
        this.emit({
          id: pendingId,
          type: "response",
          command: "bash",
          success: true,
          data: {
            output: `aborted: ${this.pendingBashCommand}`,
            cancelled: true,
            truncated: false,
          },
        });
      }
      this.emit({ id: cmd.id, type: "response", command: "abort_bash", success: true });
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
  const activeCwd = signal("C:\\repo\\pi");
  const activeSessionKey = signal("session-a");
  const externalDraft = signal<ExternalDraftValue | null>(null);
  const showWidgetSlots = signal(false);
  let externalDraftVersion = 0;

  const store = createSessionStore({
    initialCwd: "C:\\repo\\pi",
    clientFactory: async () => new RpcClient(new HarnessMockTransport()),
  });

  queueMicrotask(() => {
    void store.connect();
  });

  function searchWorkspaceFiles(query: string): readonly string[] {
    const files = WORKSPACE_FILES[activeCwd()] ?? [];
    const normalized = query.trim().toLowerCase();
    if (normalized.length === 0) {
      return files;
    }
    return files.filter((f) => f.toLowerCase().includes(normalized));
  }

  return (
    <View class="flex-1 bg-background">
      <View class="flex-row items-center justify-between px-4 py-1.5 border-b border-border bg-card gap-2">
        <View class="flex-row items-center gap-2">
          <Text testID="harness-cwd" class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
            {() => activeCwd()}
          </Text>
          <Text
            testID="harness-session-key"
            class="text-muted-foreground font-mono"
            style={{ fontSize: 11 }}
          >
            {() => activeSessionKey()}
          </Text>
        </View>
        <View class="flex-row items-center gap-1.5">
          <Button
            testID="harness-toggle-session"
            class="px-2 py-0.5 rounded bg-secondary border border-border"
            onPress={() => {
              activeSessionKey.update((k) => (k === "session-a" ? "session-b" : "session-a"));
            }}
          >
            <Text class="text-secondary-foreground" style={{ fontSize: 11 }}>
              Switch Session
            </Text>
          </Button>
          <Button
            testID="harness-prefill-session-a"
            class="px-2 py-0.5 rounded bg-secondary border border-border"
            onPress={() => {
              externalDraftVersion += 1;
              externalDraft.set({
                version: externalDraftVersion,
                text: `prefilled-a-${externalDraftVersion}`,
                sessionKey: "session-a",
              });
            }}
          >
            <Text class="text-secondary-foreground" style={{ fontSize: 11 }}>
              Prefill A
            </Text>
          </Button>
          <Button
            testID="harness-toggle-widgets"
            class="px-2 py-0.5 rounded bg-secondary border border-border"
            onPress={() => showWidgetSlots.update((v) => !v)}
          >
            <Text class="text-secondary-foreground" style={{ fontSize: 11 }}>
              Toggle Widgets
            </Text>
          </Button>
          <Button
            testID="harness-switch-workspace"
            class="px-2 py-0.5 rounded bg-secondary border border-border"
            onPress={() => {
              const next =
                activeCwd() === "C:\\repo\\pi" ? "C:\\repo\\other" : "C:\\repo\\pi";
              activeCwd.set(next);
              store.setCwd(next);
            }}
          >
            <Text class="text-secondary-foreground" style={{ fontSize: 11 }}>
              Switch Workspace
            </Text>
          </Button>
        </View>
      </View>

      <MessageTimeline
        items={store.timeline()}
        isRunning={store.isRunning()}
        onAbortBash={() => store.abortBash()}
      />

      <ChatComposer
        isRunning={store.isRunning()}
        isAborting={store.isAborting()}
        isBashRunning={store.isBashRunning()}
        disabled={!store.canSend() && !store.isRunning()}
        workspaceCwd={activeCwd()}
        sessionKey={activeSessionKey()}
        externalDraft={externalDraft()}
        aboveEditorSlot={
          <If when={showWidgetSlots()}>
            <View testID="harness-above-editor-widget" class="px-2 py-1 rounded bg-muted/40">
              <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                Above editor widget
              </Text>
            </View>
          </If>
        }
        belowEditorSlot={
          <If when={showWidgetSlots()}>
            <View testID="harness-below-editor-widget" class="px-2 py-1 rounded bg-muted/40">
              <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                Below editor widget
              </Text>
            </View>
          </If>
        }
        steeringQueue={store.steeringQueue()}
        followUpQueue={store.followUpQueue()}
        commands={store.availableCommands()}
        onSendPrompt={(text, images) => store.sendPrompt(text, images)}
        onSendSteer={(text, images) => store.sendSteer(text, images)}
        onSendFollowUp={(text, images) => store.sendFollowUp(text, images)}
        onEscClearAndAbort={() => store.clearQueueAndAbort()}
        onAbort={() => store.abort()}
        onRunBash={(command, excludeFromContext) => store.runBash(command, excludeFromContext)}
        onSearchFiles={searchWorkspaceFiles}
        onPickImages={() => [
          {
            type: "image",
            mimeType: "image/png",
            data: SAMPLE_PNG_BASE64,
            fileName: "picked.png",
          },
        ]}
        onDropFilePaths={(paths) =>
          paths.map((p) => ({
            type: "image",
            mimeType: "image/png",
            data: SAMPLE_PNG_BASE64,
            fileName: p.split(/[\\/]/).pop() ?? "dropped.png",
          }))
        }
      />

      <StatsBar
        stats={store.stats()}
        isRunning={store.isRunning()}
        isCompacting={store.isCompacting()}
        extensionStatusSlot={
          <If when={showWidgetSlots()}>
            <Text testID="harness-ext-status-pill" class="text-muted-foreground" style={{ fontSize: 11 }}>
              ext: ready
            </Text>
          </If>
        }
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="Chat Harness" defaultSize={{ width: 960, height: 720 }}>
    {ChatHarness}
  </Window>
));
