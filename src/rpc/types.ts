/**
 * RPC protocol and transport types for communicating with `pi --mode rpc`.
 */

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelInfo {
  id: string;
  name: string;
  api: string;
  provider: string;
  baseUrl: string;
  reasoning: boolean;
  input: readonly ("text" | "image")[];
  contextWindow: number;
  maxTokens: number;
  cost: ModelCost;
}

export interface UsageCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  totalFromProvider?: boolean;
}

export interface UsageInfo {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
  reasoning?: number;
  totalTokens: number;
  cost: UsageCost;
}

export interface TextContent {
  type: "text";
  text: string;
  textSignature?: string;
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  thinkingSignature?: string;
  redacted?: boolean;
}

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface ToolCallBlock {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  thoughtSignature?: string;
  namespace?: string;
  argumentsError?: string;
}

export type AssistantContentBlock = TextContent | ThinkingContent | ToolCallBlock;

export type StopReason = "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred";

export interface UserMessage {
  role: "user";
  content: string | (TextContent | ImageContent)[];
  timestamp: number;
}

export interface AssistantMessage {
  role: "assistant";
  content: AssistantContentBlock[];
  api?: string;
  provider?: string;
  model?: string;
  responseModel?: string;
  responseId?: string;
  providerThinkingLevel?: string;
  thinkingLevel?: string;
  usage?: UsageInfo;
  stopReason: StopReason;
  errorMessage?: string;
  timestamp: number;
  durationMs?: number;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: (TextContent | ImageContent)[];
  details?: Record<string, unknown>;
  usage?: UsageInfo;
  isError: boolean;
  timestamp: number;
  durationMs?: number;
}

export interface BashExecutionMessage {
  role: "bashExecution";
  command: string;
  output: string;
  exitCode?: number;
  cancelled: boolean;
  truncated: boolean;
  fullOutputPath?: string;
  timestamp: number;
  excludeFromContext?: boolean;
}

export interface CustomMessage {
  role: "custom";
  customType: string;
  content: string | (TextContent | ImageContent)[];
  display: boolean;
  details?: unknown;
  timestamp: number;
}

export interface BranchSummaryMessage {
  role: "branchSummary";
  summary: string;
  fromId: string | null;
  timestamp: number;
}

export interface CompactionSummaryMessage {
  role: "compactionSummary";
  summary: string;
  tokensBefore: number;
  timestamp: number;
}

export interface SystemMessage {
  role: "system";
  content: string | TextContent[];
  timestamp: number;
}

export type AgentMessage =
  | UserMessage
  | AssistantMessage
  | ToolResultMessage
  | BashExecutionMessage
  | CustomMessage
  | BranchSummaryMessage
  | CompactionSummaryMessage
  | SystemMessage;

export interface RpcSessionState {
  model?: ModelInfo;
  thinkingLevel: ThinkingLevel;
  isStreaming: boolean;
  isCompacting: boolean;
  steeringMode: "all" | "one-at-a-time";
  followUpMode: "all" | "one-at-a-time";
  sessionFile?: string;
  sessionId: string;
  sessionName?: string;
  autoCompactionEnabled: boolean;
  messageCount: number;
  pendingMessageCount: number;
}

export interface ContextUsage {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
}

export interface SessionStats {
  sessionFile?: string;
  sessionId: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  contextUsage?: ContextUsage;
}

export interface CompactionResult {
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  estimatedTokensAfter?: number;
  usage?: UsageInfo;
  details?: unknown;
}

export type PromptDisposition = "started" | "queued" | "handled";

export type RpcCommandPayload =
  | { id?: string; type: "get_state" }
  | { id?: string; type: "get_messages" }
  | {
      id?: string;
      type: "prompt";
      message: string;
      images?: ImageContent[];
      streamingBehavior?: "steer" | "followUp";
    }
  | { id?: string; type: "abort" }
  | { id?: string; type: "get_session_stats" }
  | { id?: string; type: "get_available_models" }
  | { id?: string; type: "set_model"; provider: string; modelId: string }
  | { id?: string; type: "get_available_thinking_levels" }
  | { id?: string; type: "set_thinking_level"; level: ThinkingLevel }
  | { id?: string; type: "compact"; customInstructions?: string }
  | { id?: string; type: "switch_session"; sessionPath: string };

export type RpcCommandType = RpcCommandPayload["type"];

export interface RpcResponseEnvelope {
  id?: string;
  type: "response";
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export interface PartialAssistantSnapshot {
  content?: AssistantContentBlock[];
}

export type AssistantMessageEvent =
  | { type: "start"; partial?: PartialAssistantSnapshot }
  | { type: "text_start"; contentIndex: number; partial?: PartialAssistantSnapshot }
  | { type: "text_delta"; contentIndex: number; delta: string; partial?: PartialAssistantSnapshot }
  | { type: "text_end"; contentIndex: number; content: string; partial?: PartialAssistantSnapshot }
  | { type: "thinking_start"; contentIndex: number; partial?: PartialAssistantSnapshot }
  | { type: "thinking_delta"; contentIndex: number; delta: string; partial?: PartialAssistantSnapshot }
  | { type: "thinking_end"; contentIndex: number; content: string; partial?: PartialAssistantSnapshot }
  | {
      type: "toolcall_start";
      contentIndex: number;
      id?: string;
      toolName?: string;
      partial?: PartialAssistantSnapshot;
    }
  | { type: "toolcall_delta"; contentIndex: number; delta: string; partial?: PartialAssistantSnapshot }
  | { type: "toolcall_end"; contentIndex: number; toolCall: ToolCallBlock; partial?: PartialAssistantSnapshot }
  | {
      type: "done";
      reason: "stop" | "length" | "toolUse" | "deferred";
      message: AssistantMessage;
    }
  | {
      type: "error";
      reason: "aborted" | "error";
      error: AssistantMessage;
    };

export type CompactionReason = "manual" | "threshold" | "overflow";

export type RpcEvent =
  | { type: "agent_start"; parentToolCallId?: string }
  | { type: "agent_end"; messages: AgentMessage[]; willRetry: boolean; parentToolCallId?: string }
  | { type: "agent_settled"; aborted: boolean; parentToolCallId?: string }
  | { type: "turn_start"; parentToolCallId?: string }
  | { type: "turn_end"; message: AgentMessage; toolResults: ToolResultMessage[]; parentToolCallId?: string }
  | { type: "message_start"; message: AgentMessage; parentToolCallId?: string }
  | {
      type: "message_update";
      usage?: UsageInfo;
      assistantMessageEvent: AssistantMessageEvent;
      parentToolCallId?: string;
    }
  | { type: "message_end"; message: AgentMessage; parentToolCallId?: string }
  | {
      type: "tool_execution_start";
      toolCallId: string;
      toolName: string;
      args: unknown;
      parentToolCallId?: string;
    }
  | {
      type: "tool_execution_update";
      toolCallId: string;
      toolName: string;
      args: unknown;
      partialResult: unknown;
      parentToolCallId?: string;
    }
  | {
      type: "tool_execution_end";
      toolCallId: string;
      toolName: string;
      result: unknown;
      isError: boolean;
      durationMs?: number;
      parentToolCallId?: string;
    }
  | { type: "compaction_start"; reason: CompactionReason; parentToolCallId?: string }
  | {
      type: "compaction_end";
      reason: CompactionReason;
      result?: CompactionResult;
      aborted: boolean;
      willRetry: boolean;
      errorMessage?: string;
      parentToolCallId?: string;
    }
  | { type: "thinking_level_changed"; level: ThinkingLevel; parentToolCallId?: string }
  | { type: "session_info_changed"; name: string | undefined; parentToolCallId?: string }
  | { type: "queue_update"; steering: readonly string[]; followUp: readonly string[]; parentToolCallId?: string }
  | {
      type: "auto_retry_start";
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      errorMessage: string;
      parentToolCallId?: string;
    }
  | {
      type: "auto_retry_end";
      success: boolean;
      attempt: number;
      finalError?: string;
      parentToolCallId?: string;
    };

export interface RpcExtensionUIRequest {
  type: "extension_ui_request";
  id: string;
  method: string;
  title?: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  notifyType?: "info" | "warning" | "error";
  statusKey?: string;
  statusText?: string;
  widgetKey?: string;
  widgetLines?: string[];
  widgetPlacement?: "aboveEditor" | "belowEditor";
  text?: string;
  timeout?: number;
}

export interface RpcTransportExit {
  exitCode: number | null;
  expected: boolean;
  error?: string | null;
}

/**
 * Line-oriented bidirectional transport abstraction for `pi --mode rpc`.
 */
export interface RpcTransport {
  sendLine(line: string): Promise<void>;
  onStdoutLine(listener: (line: string) => void): () => void;
  onStderrLine(listener: (line: string) => void): () => void;
  onExit(listener: (event: RpcTransportExit) => void): () => void;
  stop(timeoutMs?: number): Promise<void>;
}

/**
 * Structural contract matching the native Rust `PiBridge` transport methods.
 */
export interface NativeRpcBridge {
  sendRpcLine(processId: string, line: string): Promise<void>;
  stopRpcProcess(processId: string, timeoutMs?: number | null): Promise<void>;
  onRpcStdoutLine(listener: (event: { processId: string; line: string }) => void): () => void;
  onRpcStderrLine(listener: (event: { processId: string; line: string }) => void): () => void;
  onRpcExit(
    listener: (event: {
      processId: string;
      exitCode?: number | null;
      expected: boolean;
      error?: string | null;
    }) => void,
  ): () => void;
}
