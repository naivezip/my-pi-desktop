import type {
  CompactionReason,
  ImageContent,
  ModelInfo,
  SessionStats,
  SlashCommandInfo,
  StopReason,
  ThinkingLevel,
} from "../rpc/types";

export type ProcessConnectionStatus = "connecting" | "online" | "crashed" | "offline";

export type CliDiscoveryStatus = "probing" | "ready" | "missing";

export type ToolCallStatus = "streaming_args" | "running" | "success" | "error";

export interface EditDiffEntry {
  oldText: string;
  newText: string;
}

export interface EditData {
  path?: string;
  patch?: string;
  diffText?: string;
  edits: readonly EditDiffEntry[];
  firstChangedLine?: number;
}

export interface ToolCallView {
  id: string;
  name: string;
  status: ToolCallStatus;
  argsText: string;
  args: Record<string, unknown>;
  summary: string;
  outputText: string;
  isError: boolean;
  durationMs?: number;
  editData?: EditData;
}

export type AssistantBlock =
  | {
      kind: "thinking";
      id: string;
      text: string;
      isStreaming: boolean;
      redacted?: boolean;
    }
  | {
      kind: "text";
      id: string;
      text: string;
      isStreaming: boolean;
    }
  | {
      kind: "tool_call";
      id: string;
      toolCall: ToolCallView;
    };

export type CompactionStatus = "running" | "done" | "aborted" | "error";

export type TimelineItem =
  | {
      kind: "user";
      id: string;
      text: string;
      imageCount: number;
      images?: readonly ImageContent[];
      timestamp: number;
    }
  | {
      kind: "bash";
      id: string;
      requestId: string;
      command: string;
      output: string;
      isRunning: boolean;
      exitCode?: number;
      cancelled: boolean;
      truncated: boolean;
      excludeFromContext: boolean;
      fullOutputPath?: string;
      timestamp: number;
    }
  | {
      kind: "assistant";
      id: string;
      blocks: readonly AssistantBlock[];
      isStreaming: boolean;
      stopReason?: StopReason;
      errorMessage?: string;
      model?: string;
      timestamp: number;
    }
  | {
      kind: "compaction";
      id: string;
      reason: CompactionReason;
      status: CompactionStatus;
      summary?: string;
      tokensBefore?: number;
      estimatedTokensAfter?: number;
      errorMessage?: string;
      timestamp: number;
    }
  | {
      kind: "notice";
      id: string;
      title: string;
      body: string;
      tone: "info" | "warning" | "error";
      timestamp: number;
    };

export type CompactionUiState =
  | { kind: "idle" }
  | { kind: "compacting"; reason: CompactionReason }
  | {
      kind: "completed";
      result: {
        tokensBefore: number;
        estimatedTokensAfter: number;
        summary?: string;
      };
    }
  | { kind: "error"; message: string };

export type NoModelsReason = "empty_models" | "startup_no_models";

export interface NoModelsState {
  reason: NoModelsReason;
  detailMessage: string | null;
}

export interface CrashState {
  exitCode: number | null;
  errorMessage: string | null;
}

export type PendingExtensionUiRequest =
  | {
      method: "select";
      id: string;
      title: string;
      options: readonly string[];
      timeout?: number;
      expiresAtMs?: number;
    }
  | {
      method: "confirm";
      id: string;
      title: string;
      message: string;
      timeout?: number;
      expiresAtMs?: number;
    }
  | {
      method: "input";
      id: string;
      title: string;
      placeholder?: string;
      timeout?: number;
      expiresAtMs?: number;
    }
  | {
      method: "editor";
      id: string;
      title: string;
      prefill?: string;
      expiresAtMs?: number;
    };

export type ExtensionUiAnswer =
  | { kind: "value"; value: string }
  | { kind: "confirmed"; confirmed: boolean }
  | { kind: "cancelled" };

export interface ExtensionNotifyPayload {
  id: string;
  message: string;
  notifyType: "info" | "warning" | "error";
}

export interface SessionStoreSnapshot {
  cwd: string;
  sessionId: string | null;
  sessionFile: string | null;
  sessionName: string | null;
  connectionStatus: ProcessConnectionStatus;
  activeModel: ModelInfo | null;
  availableModels: readonly ModelInfo[];
  modelsLoading: boolean;
  modelsError: string | null;
  modelSwitchError: string | null;
  thinkingLevel: ThinkingLevel;
  availableThinkingLevels: readonly ThinkingLevel[];
  thinkingSwitchError: string | null;
  isRunning: boolean;
  isAborting: boolean;
  isBashRunning: boolean;
  isCompacting: boolean;
  steeringQueue: readonly string[];
  followUpQueue: readonly string[];
  availableCommands: readonly SlashCommandInfo[];
  compactionState: CompactionUiState;
  stats: SessionStats | null;
  timeline: readonly TimelineItem[];
  stderrLines: readonly string[];
  stderrUnreadCount: number;
  noModels: NoModelsState | null;
  crash: CrashState | null;
  restarting: boolean;
  pendingUiRequest: PendingExtensionUiRequest | null;
  extensionStatuses: Readonly<Record<string, string>>;
  extensionWidgetsAbove: Readonly<Record<string, readonly string[]>>;
  extensionWidgetsBelow: Readonly<Record<string, readonly string[]>>;
  extensionTitle: string | null;
  autoCompactionEnabled: boolean;
  autoRetryEnabled: boolean;
}
