import { host, mount, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import type {
  DesktopConfig,
  LocalSessionScanResult,
  LocalSessionSummary,
  PickedImageFile,
  PiDiscoveryResult,
  RpcExitEvent,
  RpcStderrLineEvent,
  RpcStdoutLineEvent,
  StartedRpcProcess,
  StartRpcProcessOptions,
} from "pi-desktop-native";
import type {
  AgentMessage,
  ForkMessageItem,
  SessionTreeNode,
  SlashCommandInfo,
} from "../rpc/types";
import { App, type AppNativeBridge } from "./AppShell";

interface HarnessParams {
  missingPi?: boolean;
  devFallbackAvailable?: boolean;
  crashAfterPrompt?: boolean;
  initialConfig?: Partial<DesktopConfig>;
  localSessions?: LocalSessionSummary[];
  sessionMessagesByPath?: Record<string, AgentMessage[]>;
  workspaceFilesByCwd?: Record<string, string[]>;
  slashCommands?: SlashCommandInfo[];
  pickedImages?: PickedImageFile[];
  pickedWorkspaceDir?: string | null;
  pickedPiExecutable?: string | null;
  exportHtmlSavePath?: string | null;
  cloneCancelled?: boolean;
  delayedPromptReplyMs?: number;
  delayedExtensionUiMs?: number;
  enableBgHarnessControls?: boolean;
}

interface ProcessRecord {
  cwd: string;
  sessionId: string;
  sessionPath: string | null;
  sessionName: string | null;
  extraArgs: string[];
  autoCompactionEnabled: boolean;
  autoRetryEnabled: boolean;
  steering: string[];
  followUp: string[];
  extensionResponses: Array<{ id: string; value?: string; confirmed?: boolean; cancelled?: boolean }>;
}

function buildDefaultTree(sessionId: string): {
  tree: SessionTreeNode[];
  leafId: string;
  forkMessages: ForkMessageItem[];
} {
  const leafId = `${sessionId}-asst-1`;
  const user1Id = `${sessionId}-user-1`;
  const user2Id = `${sessionId}-user-2`;
  const tree: SessionTreeNode[] = [
    {
      entry: {
        type: "message",
        id: user1Id,
        parentId: null,
        timestamp: "2026-12-18T10:00:00.000Z",
        message: { role: "user", content: "Initial tree prompt", timestamp: 10 },
      },
      label: "checkpoint",
      children: [
        {
          entry: {
            type: "message",
            id: leafId,
            parentId: user1Id,
            timestamp: "2026-12-18T10:00:05.000Z",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "Tree assistant reply" }],
              stopReason: "stop",
              timestamp: 11,
            },
          },
          children: [
            {
              entry: {
                type: "message",
                id: user2Id,
                parentId: leafId,
                timestamp: "2026-12-18T10:01:00.000Z",
                message: { role: "user", content: "Second forkable prompt", timestamp: 12 },
              },
              children: [],
            },
          ],
        },
      ],
    },
  ];
  return {
    tree,
    leafId: user2Id,
    forkMessages: [
      { entryId: user1Id, text: "Initial tree prompt" },
      { entryId: user2Id, text: "Second forkable prompt" },
    ],
  };
}

function createInMemoryBridge(params: HarnessParams): AppNativeBridge & {
  emitBgConfirmOnFirstProcess(): void;
  settlePendingBgPrompt(): void;
} {
  const discoveryListeners = new Set<(result: PiDiscoveryResult) => void>();
  const stdoutListeners = new Set<(event: RpcStdoutLineEvent) => void>();
  const stderrListeners = new Set<(event: RpcStderrLineEvent) => void>();
  const exitListeners = new Set<(event: RpcExitEvent) => void>();

  let procSeq = 0;
  let statsRuns = 0;
  let bashSeq = 0;
  let branchSeq = 0;
  let firstProcessId: string | null = null;
  let pendingBgSettle: (() => void) | null = null;
  let currentMissing = Boolean(params.missingPi);

  let currentConfig: DesktopConfig = {
    workspaces: params.initialConfig?.workspaces ?? [],
    activeWorkspace: params.initialConfig?.activeWorkspace ?? null,
    sidebarWidth: params.initialConfig?.sidebarWidth ?? 260,
    sidebarCollapsed: params.initialConfig?.sidebarCollapsed ?? false,
    customPiPath: params.initialConfig?.customPiPath ?? null,
    extraPiArgs: params.initialConfig?.extraPiArgs ?? [],
    themeMode: params.initialConfig?.themeMode ?? "system",
    lastSessionPath: params.initialConfig?.lastSessionPath ?? null,
    maxIdleProcesses: params.initialConfig?.maxIdleProcesses ?? 4,
  };

  let localSessions: LocalSessionSummary[] = [...(params.localSessions ?? [])];
  const sessionMessagesByPath = new Map<string, AgentMessage[]>(
    Object.entries(params.sessionMessagesByPath ?? {}),
  );
  const processes = new Map<string, ProcessRecord>();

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
      return params.pickedPiExecutable ?? "C:\\picked\\pi.exe";
    },
    async loadDesktopConfig() {
      return {
        ...currentConfig,
        workspaces: [...currentConfig.workspaces],
        extraPiArgs: [...currentConfig.extraPiArgs],
      };
    },
    async saveDesktopConfig(config) {
      currentConfig = {
        ...config,
        workspaces: [...config.workspaces],
        extraPiArgs: [...config.extraPiArgs],
      };
    },
    async pickWorkspaceDirectory() {
      return params.pickedWorkspaceDir ?? "C:\\workspace\\extra-repo";
    },
    async pickExportHtmlPath(defaultFileName?: string | null) {
      if (params.exportHtmlSavePath === null) {
        return null;
      }
      return params.exportHtmlSavePath ?? `C:\\exports\\${defaultFileName ?? "session.html"}`;
    },
    async revealInFileManager(_path: string) {
      // No-op in headless harness; native Explorer/Finder reveal is verified in Rust unit tests.
    },
    async scanLocalSessions(): Promise<LocalSessionScanResult> {
      const grouped = new Map<string, LocalSessionSummary[]>();
      for (const item of localSessions) {
        const existing = grouped.get(item.cwd) ?? [];
        existing.push(item);
        grouped.set(item.cwd, existing);
      }
      const groups = Array.from(grouped.entries()).map(([cwd, sessions]) => ({
        cwd,
        updatedAtMs: Math.max(...sessions.map((s) => s.updatedAtMs)),
        sessions: [...sessions].sort((a, b) => b.updatedAtMs - a.updatedAtMs),
      }));
      return {
        sessionsDir: "C:\\sessions",
        groups,
        sessions: [...localSessions].sort((a, b) => b.updatedAtMs - a.updatedAtMs),
      };
    },
    async readSessionMessages(sessionPath: string) {
      const msgs = sessionMessagesByPath.get(sessionPath) ?? [];
      return JSON.stringify(msgs);
    },
    async deleteSessionToTrash(sessionPath: string) {
      localSessions = localSessions.filter((s) => s.sessionPath !== sessionPath);
      sessionMessagesByPath.delete(sessionPath);
    },
    async listWorkspaceFiles(cwd: string, query?: string | null, limit?: number | null) {
      const files = params.workspaceFilesByCwd?.[cwd] ?? [
        "src/App.tsx",
        "src/state/sessionPool.ts",
        "README.md",
      ];
      const q = (query ?? "").trim().toLowerCase();
      const filtered = q.length === 0 ? files : files.filter((f) => f.toLowerCase().includes(q));
      return filtered.slice(0, limit ?? 50);
    },
    async pickImageFiles() {
      return params.pickedImages ?? [];
    },
    async readImageFile(path: string) {
      const fileName = path.split(/[\\/]/).pop() ?? "image.png";
      return {
        path,
        fileName,
        mimeType: "image/png",
        dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      };
    },
    async startRpcProcess(opts: StartRpcProcessOptions): Promise<StartedRpcProcess> {
      procSeq += 1;
      const processId = `proc-${procSeq}`;
      if (firstProcessId === null) {
        firstProcessId = processId;
      }
      const matchedSummary = opts.sessionPath
        ? localSessions.find((s) => s.sessionPath === opts.sessionPath)
        : undefined;
      processes.set(processId, {
        cwd: opts.cwd,
        sessionId: matchedSummary?.sessionId ?? `sess-${procSeq}`,
        sessionPath: opts.sessionPath ?? null,
        sessionName:
          matchedSummary?.sessionName ??
          (params.localSessions ? null : "Desktop M1"),
        extraArgs: [...(opts.extraArgs ?? [])],
        autoCompactionEnabled: true,
        autoRetryEnabled: true,
        steering: [],
        followUp: [],
        extensionResponses: [],
      });
      return {
        processId,
        pid: 2000 + procSeq,
        piPath: opts.piPath ?? "C:\\npm\\pi.cmd",
        source: "path",
        cwd: opts.cwd,
      };
    },
    async sendRpcLine(processId: string, line: string): Promise<void> {
      const proc = processes.get(processId);
      const sessionSeq = processId.replace("proc-", "");
      const cmd = JSON.parse(line) as {
        id?: string;
        type: string;
        message?: string;
        sessionPath?: string;
        command?: string;
        excludeFromContext?: boolean;
        name?: string;
        entryId?: string;
        outputPath?: string;
        enabled?: boolean;
        value?: string;
        confirmed?: boolean;
        cancelled?: boolean;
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
              input: ["text", "image"],
              contextWindow: 200_000,
              maxTokens: 8192,
              cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
            },
            thinkingLevel: "medium",
            isStreaming: false,
            isCompacting: false,
            steeringMode: "one-at-a-time",
            followUpMode: "one-at-a-time",
            sessionId: proc?.sessionId ?? `sess-${sessionSeq}`,
            sessionFile: proc?.sessionPath ?? `C:\\sessions\\sess-${sessionSeq}.jsonl`,
            sessionName: proc?.sessionName ?? undefined,
            autoCompactionEnabled: proc?.autoCompactionEnabled ?? true,
            autoRetryEnabled: proc?.autoRetryEnabled ?? true,
            messageCount: 1,
            pendingMessageCount: 0,
          },
        });
      } else if (cmd.type === "get_messages") {
        const stored = proc?.sessionPath ? sessionMessagesByPath.get(proc.sessionPath) : undefined;
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "get_messages",
          success: true,
          data: {
            messages:
              stored ?? [{ role: "user", content: "Initial history prompt", timestamp: 1 }],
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
                input: ["text", "image"],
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
      } else if (cmd.type === "get_commands") {
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "get_commands",
          success: true,
          data: { commands: params.slashCommands ?? [] },
        });
      } else if (cmd.type === "get_session_stats") {
        statsRuns += 1;
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "get_session_stats",
          success: true,
          data: {
            sessionId: proc?.sessionId ?? `sess-${sessionSeq}`,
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

        if (cmd.message === "trigger-active-confirm") {
          emitStdout(processId, {
            type: "extension_ui_request",
            id: "ext-status-1",
            method: "setStatus",
            statusKey: "build",
            statusText: "Build: OK",
          });
          emitStdout(processId, {
            type: "extension_ui_request",
            id: "ext-widget-1",
            method: "setWidget",
            widgetKey: "tip",
            widgetLines: ["Extension tip above editor"],
            widgetPlacement: "aboveEditor",
          });
          emitStdout(processId, {
            type: "extension_ui_request",
            id: "ext-notify-1",
            method: "notify",
            message: "Extension ready",
            notifyType: "info",
          });
          emitStdout(processId, {
            type: "extension_ui_request",
            id: "ext-confirm-1",
            method: "confirm",
            title: "Run dangerous step?",
            message: "Proceed with cleanup?",
          });
        } else if (cmd.message === "trigger-set-editor") {
          emitStdout(processId, {
            type: "extension_ui_request",
            id: "ext-title-1",
            method: "setTitle",
            title: "Pi Desktop [Ext]",
          });
          emitStdout(processId, {
            type: "extension_ui_request",
            id: "ext-editor-1",
            method: "set_editor_text",
            text: "Prefilled from extension",
          });
        } else if (cmd.message === "trigger-bg-confirm") {
          setTimeout(() => {
            emitStdout(processId, {
              type: "extension_ui_request",
              id: "ext-bg-confirm-1",
              method: "confirm",
              title: "Approve Background Task?",
              message: "Background session needs approval",
            });
          }, params.delayedExtensionUiMs ?? 120);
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
          const finishPrompt = () => {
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
          };
          if (cmd.message === "slow-bg" && params.enableBgHarnessControls) {
            pendingBgSettle = finishPrompt;
          } else if (cmd.message === "slow-bg" && params.delayedPromptReplyMs) {
            setTimeout(finishPrompt, params.delayedPromptReplyMs);
          } else {
            finishPrompt();
          }
        }
      } else if (cmd.type === "extension_ui_response") {
        if (proc && cmd.id) {
          proc.extensionResponses.push({
            id: cmd.id,
            value: cmd.value,
            confirmed: cmd.confirmed,
            cancelled: cmd.cancelled,
          });
        }
      } else if (cmd.type === "steer") {
        if (proc && cmd.message) {
          proc.steering.push(cmd.message);
        }
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "steer",
          success: true,
          data: { disposition: "queued" },
        });
        emitStdout(processId, {
          type: "queue_update",
          steering: proc?.steering ?? [],
          followUp: proc?.followUp ?? [],
        });
      } else if (cmd.type === "follow_up") {
        if (proc && cmd.message) {
          proc.followUp.push(cmd.message);
        }
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "follow_up",
          success: true,
          data: { disposition: "queued" },
        });
        emitStdout(processId, {
          type: "queue_update",
          steering: proc?.steering ?? [],
          followUp: proc?.followUp ?? [],
        });
      } else if (cmd.type === "clear_queue") {
        const steering = [...(proc?.steering ?? [])];
        const followUp = [...(proc?.followUp ?? [])];
        if (proc) {
          proc.steering = [];
          proc.followUp = [];
        }
        emitStdout(processId, {
          type: "queue_update",
          steering: [],
          followUp: [],
        });
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "clear_queue",
          success: true,
          data: { steering, followUp },
        });
      } else if (cmd.type === "abort") {
        emitStdout(processId, { id: cmd.id, type: "response", command: "abort", success: true });
        emitStdout(processId, { type: "agent_settled", aborted: true });
      } else if (cmd.type === "bash") {
        bashSeq += 1;
        const output = `out:${cmd.command ?? ""} (#${bashSeq})`;
        if (cmd.id) {
          emitStdout(processId, {
            type: "bash_execution_update",
            id: cmd.id,
            delta: output,
          });
        }
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "bash",
          success: true,
          data: {
            output,
            exitCode: 0,
            cancelled: false,
            truncated: false,
          },
        });
      } else if (cmd.type === "abort_bash") {
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "abort_bash",
          success: true,
        });
      } else if (cmd.type === "set_session_name") {
        const nextName = cmd.name ?? null;
        if (proc) {
          proc.sessionName = nextName;
        }
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "set_session_name",
          success: true,
        });
        emitStdout(processId, {
          type: "session_info_changed",
          name: nextName ?? undefined,
        });
      } else if (cmd.type === "set_auto_compaction") {
        if (proc && typeof cmd.enabled === "boolean") {
          proc.autoCompactionEnabled = cmd.enabled;
        }
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "set_auto_compaction",
          success: true,
        });
      } else if (cmd.type === "set_auto_retry") {
        if (proc && typeof cmd.enabled === "boolean") {
          proc.autoRetryEnabled = cmd.enabled;
        }
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "set_auto_retry",
          success: true,
        });
      } else if (cmd.type === "get_tree") {
        const treeData = buildDefaultTree(proc?.sessionId ?? `sess-${sessionSeq}`);
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "get_tree",
          success: true,
          data: { tree: treeData.tree, leafId: treeData.leafId },
        });
      } else if (cmd.type === "get_fork_messages") {
        const treeData = buildDefaultTree(proc?.sessionId ?? `sess-${sessionSeq}`);
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "get_fork_messages",
          success: true,
          data: { messages: treeData.forkMessages },
        });
      } else if (cmd.type === "fork") {
        branchSeq += 1;
        const treeData = buildDefaultTree(proc?.sessionId ?? `sess-${sessionSeq}`);
        const matchedFork = treeData.forkMessages.find((m) => m.entryId === cmd.entryId);
        const newPath = `C:\\sessions\\forked-${branchSeq}.jsonl`;
        const newId = `forked-${branchSeq}`;
        if (proc) {
          proc.sessionPath = newPath;
          proc.sessionId = newId;
          proc.sessionName = `Fork ${branchSeq}`;
        }
        localSessions = [
          {
            sessionId: newId,
            sessionPath: newPath,
            cwd: proc?.cwd ?? "C:\\workspace\\pi-app",
            sessionName: `Fork ${branchSeq}`,
            firstUserMessage: matchedFork?.text ?? "Forked prompt",
            updatedAtMs: 90_000 + branchSeq,
            messageCount: 1,
          },
          ...localSessions,
        ];
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "fork",
          success: true,
          data: { text: matchedFork?.text ?? "Forked prompt", cancelled: false },
        });
      } else if (cmd.type === "clone") {
        if (params.cloneCancelled) {
          emitStdout(processId, {
            id: cmd.id,
            type: "response",
            command: "clone",
            success: true,
            data: { cancelled: true },
          });
        } else {
          branchSeq += 1;
          const newPath = `C:\\sessions\\cloned-${branchSeq}.jsonl`;
          const newId = `cloned-${branchSeq}`;
          if (proc) {
            proc.sessionPath = newPath;
            proc.sessionId = newId;
            proc.sessionName = `Clone ${branchSeq}`;
          }
          localSessions = [
            {
              sessionId: newId,
              sessionPath: newPath,
              cwd: proc?.cwd ?? "C:\\workspace\\pi-app",
              sessionName: `Clone ${branchSeq}`,
              firstUserMessage: "Cloned session",
              updatedAtMs: 95_000 + branchSeq,
              messageCount: 1,
            },
            ...localSessions,
          ];
          emitStdout(processId, {
            id: cmd.id,
            type: "response",
            command: "clone",
            success: true,
            data: { cancelled: false },
          });
        }
      } else if (cmd.type === "export_html") {
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "export_html",
          success: true,
          data: { path: cmd.outputPath ?? "C:\\exports\\session.html" },
        });
      } else if (cmd.type === "new_session") {
        emitStdout(processId, {
          id: cmd.id,
          type: "response",
          command: "new_session",
          success: true,
          data: { cancelled: false },
        });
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
    async stopRpcProcess(processId: string) {
      processes.delete(processId);
      emitExit({ processId, exitCode: 0, expected: true, error: null });
    },
    async stopAllRpcProcesses() {
      const ids = Array.from(processes.keys());
      processes.clear();
      for (const processId of ids) {
        emitExit({ processId, exitCode: 0, expected: true, error: null });
      }
    },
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
    emitBgConfirmOnFirstProcess() {
      if (!firstProcessId) {
        return;
      }
      emitStdout(firstProcessId, {
        type: "extension_ui_request",
        id: "ext-bg-confirm-1",
        method: "confirm",
        title: "Approve Background Task?",
        message: "Background session needs approval",
      });
    },
    settlePendingBgPrompt() {
      const fn = pendingBgSettle;
      pendingBgSettle = null;
      fn?.();
    },
  };
}

mount(() => {
  const params = (host.params ?? {}) as HarnessParams;
  const bridge = createInMemoryBridge(params);
  return (
    <Window
      id="main"
      title="Pi Desktop Harness"
      titleBar={{ style: "hidden", controls: "app", height: 40 }}
      defaultSize={{ width: 1080, height: 760 }}
    >
      {() => (
        <View class="flex-1">
          <If when={Boolean(params.enableBgHarnessControls)}>
            <View class="flex-row gap-2 px-2 py-1 bg-muted border-b border-border">
              <Button
                testID="harness-settle-bg"
                class="px-2 py-0.5 rounded bg-secondary border border-border"
                onPress={() => bridge.settlePendingBgPrompt()}
              >
                <Text style={{ fontSize: 10 }}>Harness: Settle BG</Text>
              </Button>
              <Button
                testID="harness-emit-bg-confirm"
                class="px-2 py-0.5 rounded bg-secondary border border-border"
                onPress={() => bridge.emitBgConfirmOnFirstProcess()}
              >
                <Text style={{ fontSize: 10 }}>Harness: Emit BG Confirm</Text>
              </Button>
            </View>
          </If>
          <App bridge={bridge} />
        </View>
      )}
    </Window>
  );
});
