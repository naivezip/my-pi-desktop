import { host, mount } from "nsh";
import { Window } from "nsh/desktop";
import type {
  PiDiscoveryResult,
  RpcExitEvent,
  RpcStderrLineEvent,
  RpcStdoutLineEvent,
  StartedRpcProcess,
  StartRpcProcessOptions,
} from "pi-desktop-native";
import { App, type AppNativeBridge } from "./AppShell";

interface HarnessParams {
  missingPi?: boolean;
  devFallbackAvailable?: boolean;
  crashAfterPrompt?: boolean;
}

function createInMemoryBridge(params: HarnessParams): AppNativeBridge {
  const discoveryListeners = new Set<(result: PiDiscoveryResult) => void>();
  const stdoutListeners = new Set<(event: RpcStdoutLineEvent) => void>();
  const stderrListeners = new Set<(event: RpcStderrLineEvent) => void>();
  const exitListeners = new Set<(event: RpcExitEvent) => void>();

  let procSeq = 0;
  let statsRuns = 0;
  let currentMissing = Boolean(params.missingPi);

  const emitStdout = (processId: string, payload: unknown) => {
    const line = JSON.stringify(payload);
    for (const listener of stdoutListeners) {
      listener({ processId, line });
    }
  };

  const emitStderr = (processId: string, line: string) => {
    for (const listener of stderrListeners) {
      listener({ processId, line });
    }
  };

  const emitExit = (event: RpcExitEvent) => {
    for (const listener of exitListeners) {
      listener(event);
    }
  };

  return {
    onDiscovery(listener) {
      discoveryListeners.add(listener);
      return () => discoveryListeners.delete(listener);
    },
    async discoverPi(customPath) {
      let res: PiDiscoveryResult;
      if (customPath && customPath.trim().length > 0) {
        currentMissing = false;
        res = {
          path: customPath.trim(),
          version: "1.4.0",
          source: customPath.includes("dist") ? "dev_fallback" : "custom",
          error: null,
        };
      } else if (currentMissing) {
        res = {
          path: null,
          version: null,
          source: "not_found",
          error: "pi executable not found on PATH",
        };
      } else {
        res = {
          path: "C:\\npm\\pi.cmd",
          version: "1.4.0",
          source: "path",
          error: null,
        };
      }
      for (const listener of discoveryListeners) {
        listener(res);
      }
      return res;
    },
    async getInitialCwd() {
      return "C:\\workspace\\pi-app";
    },
    async detectDevLocalCli() {
      if (params.devFallbackAvailable) {
        return {
          path: "C:\\workspace\\pi\\packages\\coding-agent\\dist\\bundle\\cli.js",
          version: "1.4.0-dev",
          source: "dev_fallback",
          error: null,
        };
      }
      return {
        path: null,
        version: null,
        source: "not_found",
        error: "dev CLI not built",
      };
    },
    async pickPiExecutable() {
      return "C:\\picked\\pi.exe";
    },
    async startRpcProcess(opts: StartRpcProcessOptions): Promise<StartedRpcProcess> {
      procSeq += 1;
      return {
        processId: `proc-${procSeq}`,
        pid: 2000 + procSeq,
        piPath: opts.piPath ?? "C:\\npm\\pi.cmd",
        source: "path",
        cwd: opts.cwd,
      };
    },
    async sendRpcLine(processId: string, line: string): Promise<void> {
      const cmd = JSON.parse(line) as {
        id?: string;
        type: string;
        message?: string;
        sessionPath?: string;
      };
      if (cmd.type === "get_state") {
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "get_state",
          success: true,
          data: {
            model: {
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
            thinkingLevel: "medium",
            isStreaming: false,
            isCompacting: false,
            steeringMode: "one-at-a-time",
            followUpMode: "one-at-a-time",
            sessionId: `sess-${procSeq}`,
            sessionFile: "C:\\sessions\\sess-1.jsonl",
            sessionName: "Desktop M1",
            autoCompactionEnabled: true,
            messageCount: 1,
            pendingMessageCount: 0,
          },
        });
      } else if (cmd.type === "get_messages") {
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "get_messages",
          success: true,
          data: {
            messages: [{ role: "user", content: "Initial history prompt", timestamp: 1 }],
          },
        });
      } else if (cmd.type === "get_available_models") {
        emitStdout(processId, {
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
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "get_available_thinking_levels",
          success: true,
          data: { levels: ["off", "low", "medium", "high"] },
        });
      } else if (cmd.type === "get_session_stats") {
        statsRuns += 1;
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "get_session_stats",
          success: true,
          data: {
            sessionId: `sess-${procSeq}`,
            userMessages: statsRuns,
            assistantMessages: statsRuns,
            toolCalls: 0,
            toolResults: 0,
            totalMessages: statsRuns * 2,
            tokens: {
              input: 500 * statsRuns,
              output: 250 * statsRuns,
              cacheRead: 0,
              cacheWrite: 0,
              total: 750 * statsRuns,
            },
            cost: 0.005 * statsRuns,
            contextUsage: {
              tokens: 1200 * statsRuns,
              contextWindow: 200_000,
              percent: 0.6 * statsRuns,
            },
          },
        });
      } else if (cmd.type === "prompt") {
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "prompt",
          success: true,
          data: { disposition: "started" },
        });
        if (params.crashAfterPrompt && procSeq === 1) {
          emitStderr(processId, "fatal: simulated child crash");
          emitExit({
            processId,
            exitCode: 1,
            expected: false,
            error: "simulated exit 1",
          });
          return;
        }
        emitStdout(processId, { type: "agent_start" });
        emitStdout(processId, {
          type: "message_start",
          message: { role: "assistant", content: [], stopReason: "pending", timestamp: 2 },
        });
        emitStdout(processId, {
          type: "message_update",
          assistantMessageEvent: { type: "text_start", contentIndex: 0 },
        });
        emitStdout(processId, {
          type: "message_update",
          assistantMessageEvent: {
            type: "text_delta",
            contentIndex: 0,
            delta: `Handled: ${cmd.message ?? ""}`,
          },
        });
        if (cmd.message !== "hang") {
          emitStdout(processId, {
            type: "message_end",
            message: {
              role: "assistant",
              content: [{ type: "text", text: `Handled: ${cmd.message ?? ""}` }],
              stopReason: "stop",
              timestamp: 3,
            },
          });
          emitStdout(processId, { type: "agent_settled", aborted: false });
        }
      } else if (cmd.type === "abort") {
        emitStdout(processId, { id: cmd.id, type: "response", command: "abort", success: true });
        emitStdout(processId, { type: "agent_settled", aborted: true });
      } else if (cmd.type === "switch_session") {
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "switch_session",
          success: true,
          data: { cancelled: false },
        });
      }
    },
    async stopRpcProcess() {},
    async stopAllRpcProcesses() {},
    onRpcStdoutLine(listener) {
      stdoutListeners.add(listener);
      return () => stdoutListeners.delete(listener);
    },
    onRpcStderrLine(listener) {
      stderrListeners.add(listener);
      return () => stderrListeners.delete(listener);
    },
    onRpcExit(listener) {
      exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
  };
}

mount(() => {
  const params = (host.params ?? {}) as HarnessParams;
  const bridge = createInMemoryBridge(params);
  return (
    <Window id="main" title="Pi Desktop Harness" defaultSize={{ width: 1080, height: 760 }}>
      {() => <App bridge={bridge} />}
    </Window>
  );
});
