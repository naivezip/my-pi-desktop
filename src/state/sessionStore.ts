import { batch, computed, signal, type Accessor } from "nsh";
import { RpcClient } from "../rpc/client";
import type {
  AgentMessage,
  AssistantContentBlock,
  AssistantMessage,
  AssistantMessageEvent,
  CompactionReason,
  ModelInfo,
  RpcEvent,
  RpcTransportExit,
  SessionStats,
  ThinkingLevel,
  ToolCallBlock,
  ToolResultMessage,
} from "../rpc/types";
import type {
  AssistantBlock,
  CompactionUiState,
  CrashState,
  EditData,
  EditDiffEntry,
  NoModelsState,
  ProcessConnectionStatus,
  SessionStoreSnapshot,
  TimelineItem,
  ToolCallStatus,
  ToolCallView,
} from "./types";

const MAX_STDERR_LINES = 500;
const NO_MODELS_STDERR_PATTERN = /no models available|use \/login|api key/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Extracts plain text from a string or content block array. */
export function extractMessageText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const item of content) {
    if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
      parts.push(item.text);
    }
  }
  return parts.join("\n");
}

/** Counts attached image blocks in a message content field. */
export function extractImageCount(content: unknown): number {
  if (!Array.isArray(content)) {
    return 0;
  }
  let count = 0;
  for (const item of content) {
    if (isRecord(item) && item.type === "image") {
      count += 1;
    }
  }
  return count;
}

/** Extracts readable output text from a tool execution result or `ToolResultMessage`. */
export function extractToolResultText(result: unknown): string {
  if (typeof result === "string") {
    return result;
  }
  if (!isRecord(result)) {
    return "";
  }
  if (Array.isArray(result.content)) {
    const parts: string[] = [];
    for (const block of result.content) {
      if (!isRecord(block)) continue;
      if (block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      } else if (block.type === "image" && typeof block.mimeType === "string") {
        parts.push(`[image: ${block.mimeType}]`);
      }
    }
    if (parts.length > 0) {
      return parts.join("\n");
    }
  }
  if (typeof result.text === "string") {
    return result.text;
  }
  if (typeof result.output === "string") {
    return result.output;
  }
  if (typeof result.error === "string") {
    return result.error;
  }
  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return "";
  }
}

/** Extracts `edit` tool diff metadata from arguments and `toolResult.details`. */
export function extractEditData(
  toolName: string,
  args: Record<string, unknown>,
  details: unknown,
): EditData | undefined {
  if (toolName !== "edit") {
    return undefined;
  }

  const path = typeof args.path === "string" && args.path.length > 0 ? args.path : undefined;
  const edits: EditDiffEntry[] = [];

  if (Array.isArray(args.edits)) {
    for (const rawEdit of args.edits) {
      if (
        isRecord(rawEdit) &&
        typeof rawEdit.oldText === "string" &&
        typeof rawEdit.newText === "string"
      ) {
        edits.push({ oldText: rawEdit.oldText, newText: rawEdit.newText });
      }
    }
  } else if (typeof args.oldText === "string" && typeof args.newText === "string") {
    edits.push({ oldText: args.oldText, newText: args.newText });
  }

  let patch: string | undefined;
  let diffText: string | undefined;
  let firstChangedLine: number | undefined;

  if (isRecord(details)) {
    if (typeof details.patch === "string" && details.patch.length > 0) {
      patch = details.patch;
    }
    if (typeof details.diff === "string" && details.diff.length > 0) {
      diffText = details.diff;
    }
    if (typeof details.firstChangedLine === "number" && Number.isFinite(details.firstChangedLine)) {
      firstChangedLine = details.firstChangedLine;
    }
  }

  if (!path && !patch && !diffText && edits.length === 0) {
    return undefined;
  }

  return {
    path,
    patch,
    diffText,
    edits,
    firstChangedLine,
  };
}

/** Builds a concise single-line summary of tool arguments for card headers. */
export function summarizeToolArgs(toolName: string, args: Record<string, unknown>): string {
  if (typeof args.path === "string" && args.path.length > 0) {
    return args.path;
  }
  if (typeof args.filePath === "string" && args.filePath.length > 0) {
    return args.filePath;
  }
  if (typeof args.command === "string" && args.command.length > 0) {
    const firstLine = args.command.split(/\r?\n/, 1)[0] ?? "";
    return firstLine.length > 72 ? `${firstLine.slice(0, 69)}...` : firstLine;
  }
  if (typeof args.pattern === "string" && args.pattern.length > 0) {
    return args.pattern;
  }
  if (typeof args.query === "string" && args.query.length > 0) {
    return args.query;
  }
  if (typeof args.url === "string" && args.url.length > 0) {
    return args.url;
  }

  const keys = Object.keys(args);
  if (keys.length === 0) {
    return toolName;
  }
  const serialized = JSON.stringify(args);
  return serialized.length > 72 ? `${serialized.slice(0, 69)}...` : serialized;
}

function createToolCallView(
  id: string,
  name: string,
  args: Record<string, unknown>,
  status: ToolCallStatus,
  argsText?: string,
): ToolCallView {
  return {
    id,
    name,
    status,
    argsText: argsText ?? JSON.stringify(args, null, 2),
    args,
    summary: summarizeToolArgs(name, args),
    outputText: "",
    isError: false,
    editData: extractEditData(name, args, undefined),
  };
}

function mergeEditData(
  existing: EditData | undefined,
  incoming: EditData | undefined,
): EditData | undefined {
  if (!existing) return incoming;
  if (!incoming) return existing;
  return {
    path: incoming.path ?? existing.path,
    patch: incoming.patch ?? existing.patch,
    diffText: incoming.diffText ?? existing.diffText,
    edits: incoming.edits.length > 0 ? incoming.edits : existing.edits,
    firstChangedLine: incoming.firstChangedLine ?? existing.firstChangedLine,
  };
}

function applyToolResultToView(
  existing: ToolCallView,
  outputText: string,
  isError: boolean,
  details: unknown,
  durationMs?: number,
): ToolCallView {
  const editData = mergeEditData(
    existing.editData,
    extractEditData(existing.name, existing.args, details),
  );
  return {
    ...existing,
    status: isError ? "error" : "success",
    outputText,
    isError,
    durationMs: durationMs ?? existing.durationMs,
    editData,
  };
}

function mapAssistantContentBlocks(
  content: readonly AssistantContentBlock[],
  createId: (prefix: string) => string,
  isStreaming: boolean,
): AssistantBlock[] {
  const blocks: AssistantBlock[] = [];
  for (const block of content) {
    switch (block.type) {
      case "thinking":
        blocks.push({
          kind: "thinking",
          id: createId("thinking"),
          text: block.thinking,
          isStreaming,
          redacted: block.redacted,
        });
        break;
      case "text":
        blocks.push({
          kind: "text",
          id: createId("text"),
          text: block.text,
          isStreaming,
        });
        break;
      case "toolCall":
        blocks.push({
          kind: "tool_call",
          id: block.id,
          toolCall: createToolCallView(
            block.id,
            block.name,
            block.arguments,
            block.argumentsError ? "error" : "running",
          ),
        });
        break;
    }
  }
  return blocks;
}

function updateToolCallInTimeline(
  items: readonly TimelineItem[],
  toolCallId: string,
  updater: (toolCall: ToolCallView) => ToolCallView,
): { items: TimelineItem[]; found: boolean } {
  let found = false;
  const next = items.map((item) => {
    if (item.kind !== "assistant") {
      return item;
    }
    let changed = false;
    const blocks = item.blocks.map((block) => {
      if (block.kind === "tool_call" && block.toolCall.id === toolCallId) {
        found = true;
        changed = true;
        return {
          ...block,
          toolCall: updater(block.toolCall),
        };
      }
      return block;
    });
    return changed ? { ...item, blocks } : item;
  });
  return { items: next, found };
}

/**
 * Converts persisted `get_messages` history into timeline items, pairing `toolResult`
 * records onto their originating `toolCall` blocks in original order.
 */
export function replayMessagesToTimeline(
  messages: readonly AgentMessage[],
  createId: (prefix: string) => string,
): TimelineItem[] {
  let items: TimelineItem[] = [];

  for (const msg of messages) {
    switch (msg.role) {
      case "user": {
        items.push({
          kind: "user",
          id: createId("user"),
          text: extractMessageText(msg.content),
          imageCount: extractImageCount(msg.content),
          timestamp: msg.timestamp,
        });
        break;
      }
      case "assistant": {
        const blocks = mapAssistantContentBlocks(msg.content, createId, false);
        items.push({
          kind: "assistant",
          id: createId("assistant"),
          blocks,
          isStreaming: false,
          stopReason: msg.stopReason,
          errorMessage: msg.errorMessage,
          model: msg.model,
          timestamp: msg.timestamp,
        });
        break;
      }
      case "toolResult": {
        const outputText = extractToolResultText(msg);
        const updated = updateToolCallInTimeline(items, msg.toolCallId, (toolCall) =>
          applyToolResultToView(toolCall, outputText, msg.isError, msg.details, msg.durationMs),
        );
        items = updated.items;
        if (!updated.found) {
          items.push({
            kind: "notice",
            id: createId("tool-result"),
            title: `${msg.toolName} result`,
            body: outputText,
            tone: msg.isError ? "error" : "info",
            timestamp: msg.timestamp,
          });
        }
        break;
      }
      case "compactionSummary": {
        items.push({
          kind: "compaction",
          id: createId("compaction"),
          reason: "threshold",
          status: "done",
          summary: msg.summary,
          tokensBefore: msg.tokensBefore,
          timestamp: msg.timestamp,
        });
        break;
      }
      case "bashExecution": {
        items.push({
          kind: "notice",
          id: createId("bash"),
          title: `$ ${msg.command}`,
          body: msg.output || "(no output)",
          tone: msg.cancelled || (msg.exitCode !== undefined && msg.exitCode !== 0) ? "error" : "info",
          timestamp: msg.timestamp,
        });
        break;
      }
      case "branchSummary": {
        items.push({
          kind: "notice",
          id: createId("branch"),
          title: "Branch Summary",
          body: msg.summary,
          tone: "info",
          timestamp: msg.timestamp,
        });
        break;
      }
      case "custom": {
        if (msg.display) {
          items.push({
            kind: "notice",
            id: createId("custom"),
            title: msg.customType,
            body: extractMessageText(msg.content),
            tone: "info",
            timestamp: msg.timestamp,
          });
        }
        break;
      }
      case "system": {
        break;
      }
    }
  }

  return items;
}

export interface TimelineReducerState {
  items: readonly TimelineItem[];
  activeAssistantId: string | null;
  activeCompactionId: string | null;
  pendingOptimisticUserId: string | null;
  isRunning: boolean;
  isCompacting: boolean;
}

export function createEmptyReducerState(items: readonly TimelineItem[] = []): TimelineReducerState {
  return {
    items,
    activeAssistantId: null,
    activeCompactionId: null,
    pendingOptimisticUserId: null,
    isRunning: false,
    isCompacting: false,
  };
}

function updateActiveAssistant(
  items: readonly TimelineItem[],
  assistantId: string,
  updater: (blocks: AssistantBlock[]) => AssistantBlock[],
): TimelineItem[] {
  return items.map((item) => {
    if (item.kind === "assistant" && item.id === assistantId) {
      return {
        ...item,
        blocks: updater([...item.blocks]),
      };
    }
    return item;
  });
}

function ensureBlockAtIndex(
  blocks: AssistantBlock[],
  contentIndex: number,
  fallback: () => AssistantBlock,
): AssistantBlock {
  const existing = blocks[contentIndex];
  if (existing) {
    return existing;
  }
  const created = fallback();
  blocks[contentIndex] = created;
  return created;
}

function applyAssistantMessageEvent(
  state: TimelineReducerState,
  event: AssistantMessageEvent,
  createId: (prefix: string) => string,
): TimelineReducerState {
  let activeId = state.activeAssistantId;
  let items = [...state.items];

  if (!activeId) {
    activeId = createId("assistant");
    items.push({
      kind: "assistant",
      id: activeId,
      blocks: [],
      isStreaming: true,
      timestamp: Date.now(),
    });
  }

  switch (event.type) {
    case "start": {
      return { ...state, items, activeAssistantId: activeId };
    }
    case "text_start": {
      items = updateActiveAssistant(items, activeId, (blocks) => {
        if (!blocks[event.contentIndex] || blocks[event.contentIndex]?.kind !== "text") {
          blocks[event.contentIndex] = {
            kind: "text",
            id: createId("text"),
            text: "",
            isStreaming: true,
          };
        }
        return blocks;
      });
      return { ...state, items, activeAssistantId: activeId };
    }
    case "text_delta": {
      items = updateActiveAssistant(items, activeId, (blocks) => {
        const block = ensureBlockAtIndex(blocks, event.contentIndex, () => ({
          kind: "text",
          id: createId("text"),
          text: "",
          isStreaming: true,
        }));
        if (block.kind === "text") {
          blocks[event.contentIndex] = {
            ...block,
            text: block.text + event.delta,
            isStreaming: true,
          };
        }
        return blocks;
      });
      return { ...state, items, activeAssistantId: activeId };
    }
    case "text_end": {
      items = updateActiveAssistant(items, activeId, (blocks) => {
        const block = ensureBlockAtIndex(blocks, event.contentIndex, () => ({
          kind: "text",
          id: createId("text"),
          text: event.content,
          isStreaming: false,
        }));
        if (block.kind === "text") {
          blocks[event.contentIndex] = {
            ...block,
            text: event.content,
            isStreaming: false,
          };
        }
        return blocks;
      });
      return { ...state, items, activeAssistantId: activeId };
    }
    case "thinking_start": {
      items = updateActiveAssistant(items, activeId, (blocks) => {
        if (!blocks[event.contentIndex] || blocks[event.contentIndex]?.kind !== "thinking") {
          blocks[event.contentIndex] = {
            kind: "thinking",
            id: createId("thinking"),
            text: "",
            isStreaming: true,
          };
        }
        return blocks;
      });
      return { ...state, items, activeAssistantId: activeId };
    }
    case "thinking_delta": {
      items = updateActiveAssistant(items, activeId, (blocks) => {
        const block = ensureBlockAtIndex(blocks, event.contentIndex, () => ({
          kind: "thinking",
          id: createId("thinking"),
          text: "",
          isStreaming: true,
        }));
        if (block.kind === "thinking") {
          blocks[event.contentIndex] = {
            ...block,
            text: block.text + event.delta,
            isStreaming: true,
          };
        }
        return blocks;
      });
      return { ...state, items, activeAssistantId: activeId };
    }
    case "thinking_end": {
      items = updateActiveAssistant(items, activeId, (blocks) => {
        const block = ensureBlockAtIndex(blocks, event.contentIndex, () => ({
          kind: "thinking",
          id: createId("thinking"),
          text: event.content,
          isStreaming: false,
        }));
        if (block.kind === "thinking") {
          blocks[event.contentIndex] = {
            ...block,
            text: event.content,
            isStreaming: false,
          };
        }
        return blocks;
      });
      return { ...state, items, activeAssistantId: activeId };
    }
    case "toolcall_start": {
      const partialBlock = event.partial?.content?.[event.contentIndex];
      const fallbackToolCall = partialBlock?.type === "toolCall" ? partialBlock : undefined;
      const toolCallId = event.id ?? fallbackToolCall?.id ?? createId("tool");
      const toolName = event.toolName ?? fallbackToolCall?.name ?? "tool";
      items = updateActiveAssistant(items, activeId, (blocks) => {
        blocks[event.contentIndex] = {
          kind: "tool_call",
          id: toolCallId,
          toolCall: {
            id: toolCallId,
            name: toolName,
            status: "streaming_args",
            argsText: "",
            args: {},
            summary: toolName,
            outputText: "",
            isError: false,
          },
        };
        return blocks;
      });
      return { ...state, items, activeAssistantId: activeId };
    }
    case "toolcall_delta": {
      items = updateActiveAssistant(items, activeId, (blocks) => {
        const block = blocks[event.contentIndex];
        if (block && block.kind === "tool_call") {
          const nextArgsText = block.toolCall.argsText + event.delta;
          blocks[event.contentIndex] = {
            ...block,
            toolCall: {
              ...block.toolCall,
              argsText: nextArgsText,
            },
          };
        }
        return blocks;
      });
      return { ...state, items, activeAssistantId: activeId };
    }
    case "toolcall_end": {
      const tc = event.toolCall;
      items = updateActiveAssistant(items, activeId, (blocks) => {
        const existing = blocks[event.contentIndex];
        const prevToolCall = existing?.kind === "tool_call" ? existing.toolCall : undefined;
        const view = createToolCallView(
          tc.id,
          tc.name,
          tc.arguments,
          tc.argumentsError ? "error" : "running",
          prevToolCall?.argsText && prevToolCall.argsText.length > 0
            ? prevToolCall.argsText
            : JSON.stringify(tc.arguments, null, 2),
        );
        if (tc.argumentsError) {
          view.isError = true;
          view.outputText = tc.argumentsError;
        }
        blocks[event.contentIndex] = {
          kind: "tool_call",
          id: tc.id,
          toolCall: prevToolCall
            ? {
                ...view,
                outputText: prevToolCall.outputText || view.outputText,
                isError: prevToolCall.isError || view.isError,
                status: prevToolCall.status === "success" || prevToolCall.status === "error"
                  ? prevToolCall.status
                  : view.status,
              }
            : view,
        };
        return blocks;
      });
      return { ...state, items, activeAssistantId: activeId };
    }
    case "done": {
      items = finalizeAssistantItem(items, activeId, event.message, createId);
      return { ...state, items, activeAssistantId: activeId };
    }
    case "error": {
      items = finalizeAssistantItem(items, activeId, event.error, createId);
      return { ...state, items, activeAssistantId: activeId };
    }
  }
}

function finalizeAssistantItem(
  items: readonly TimelineItem[],
  assistantId: string,
  message: AssistantMessage,
  createId: (prefix: string) => string,
): TimelineItem[] {
  return items.map((item) => {
    if (item.kind !== "assistant" || item.id !== assistantId) {
      return item;
    }

    const existingBlocks = item.blocks;
    const existingByToolId = new Map<string, ToolCallView>();
    for (const block of existingBlocks) {
      if (block.kind === "tool_call") {
        existingByToolId.set(block.toolCall.id, block.toolCall);
      }
    }

    const reconciled: AssistantBlock[] = [];
    for (let i = 0; i < message.content.length; i += 1) {
      const content = message.content[i]!;
      const prev = existingBlocks[i];
      switch (content.type) {
        case "thinking":
          reconciled.push({
            kind: "thinking",
            id: prev?.kind === "thinking" ? prev.id : createId("thinking"),
            text: content.thinking,
            isStreaming: false,
            redacted: content.redacted,
          });
          break;
        case "text":
          reconciled.push({
            kind: "text",
            id: prev?.kind === "text" ? prev.id : createId("text"),
            text: content.text,
            isStreaming: false,
          });
          break;
        case "toolCall": {
          const prior = existingByToolId.get(content.id);
          if (prior) {
            const editData = mergeEditData(
              prior.editData,
              extractEditData(content.name, content.arguments, undefined),
            );
            reconciled.push({
              kind: "tool_call",
              id: content.id,
              toolCall: {
                ...prior,
                name: content.name,
                args: content.arguments,
                summary: summarizeToolArgs(content.name, content.arguments),
                editData,
              },
            });
          } else {
            reconciled.push({
              kind: "tool_call",
              id: content.id,
              toolCall: createToolCallView(
                content.id,
                content.name,
                content.arguments,
                content.argumentsError ? "error" : "running",
              ),
            });
          }
          break;
        }
      }
    }

    return {
      ...item,
      blocks: reconciled.filter((b): b is AssistantBlock => Boolean(b)),
      isStreaming: false,
      stopReason: message.stopReason,
      errorMessage: message.errorMessage,
      model: message.model ?? item.model,
    };
  });
}

function finalizeStreamingBlocks(items: readonly TimelineItem[]): TimelineItem[] {
  return items.map((item) => {
    if (item.kind !== "assistant" || !item.isStreaming) {
      return item;
    }
    return {
      ...item,
      isStreaming: false,
      blocks: item.blocks.map((block) => {
        switch (block.kind) {
          case "text":
          case "thinking":
            return block.isStreaming ? { ...block, isStreaming: false } : block;
          case "tool_call":
            return block;
        }
      }),
    };
  });
}

/**
 * Pure event reducer applying one `RpcEvent` to the timeline state.
 */
export function reduceRpcEvent(
  state: TimelineReducerState,
  event: RpcEvent,
  createId: (prefix: string) => string,
): TimelineReducerState {
  switch (event.type) {
    case "agent_start": {
      return {
        ...state,
        isRunning: true,
      };
    }
    case "message_start": {
      const msg = event.message;
      if (msg.role === "user") {
        if (state.pendingOptimisticUserId) {
          return {
            ...state,
            pendingOptimisticUserId: null,
          };
        }
        const userItem: TimelineItem = {
          kind: "user",
          id: createId("user"),
          text: extractMessageText(msg.content),
          imageCount: extractImageCount(msg.content),
          timestamp: msg.timestamp,
        };
        return {
          ...state,
          items: [...state.items, userItem],
        };
      }
      if (msg.role === "assistant") {
        const id = createId("assistant");
        const initialBlocks = mapAssistantContentBlocks(msg.content, createId, true);
        const assistantItem: TimelineItem = {
          kind: "assistant",
          id,
          blocks: initialBlocks,
          isStreaming: true,
          model: msg.model,
          timestamp: msg.timestamp,
        };
        return {
          ...state,
          items: [...state.items, assistantItem],
          activeAssistantId: id,
        };
      }
      return state;
    }
    case "message_update": {
      return applyAssistantMessageEvent(state, event.assistantMessageEvent, createId);
    }
    case "message_end": {
      const msg = event.message;
      if (msg.role === "assistant") {
        if (!state.activeAssistantId) {
          const id = createId("assistant");
          const blocks = mapAssistantContentBlocks(msg.content, createId, false);
          return {
            ...state,
            items: [
              ...state.items,
              {
                kind: "assistant",
                id,
                blocks,
                isStreaming: false,
                stopReason: msg.stopReason,
                errorMessage: msg.errorMessage,
                model: msg.model,
                timestamp: msg.timestamp,
              },
            ],
            activeAssistantId: null,
          };
        }
        return {
          ...state,
          items: finalizeAssistantItem(state.items, state.activeAssistantId, msg, createId),
          activeAssistantId: null,
        };
      }
      if (msg.role === "toolResult") {
        const outputText = extractToolResultText(msg);
        const updated = updateToolCallInTimeline(state.items, msg.toolCallId, (toolCall) =>
          applyToolResultToView(toolCall, outputText, msg.isError, msg.details, msg.durationMs),
        );
        return updated.found ? { ...state, items: updated.items } : state;
      }
      return state;
    }
    case "tool_execution_start": {
      const args = isRecord(event.args) ? event.args : {};
      const updated = updateToolCallInTimeline(state.items, event.toolCallId, (toolCall) => ({
        ...toolCall,
        name: event.toolName,
        args,
        argsText: toolCall.argsText || JSON.stringify(args, null, 2),
        summary: summarizeToolArgs(event.toolName, args),
        status: "running",
        editData: extractEditData(event.toolName, args, undefined) ?? toolCall.editData,
      }));
      return { ...state, items: updated.items };
    }
    case "tool_execution_update": {
      const partialText = extractToolResultText(event.partialResult);
      const partialDetails = isRecord(event.partialResult) ? event.partialResult.details : undefined;
      const updated = updateToolCallInTimeline(state.items, event.toolCallId, (toolCall) => ({
        ...toolCall,
        outputText: partialText || toolCall.outputText,
        editData:
          extractEditData(toolCall.name, toolCall.args, partialDetails) ?? toolCall.editData,
      }));
      return { ...state, items: updated.items };
    }
    case "tool_execution_end": {
      const outputText = extractToolResultText(event.result);
      const details = isRecord(event.result) ? event.result.details : undefined;
      const updated = updateToolCallInTimeline(state.items, event.toolCallId, (toolCall) =>
        applyToolResultToView(toolCall, outputText, event.isError, details, event.durationMs),
      );
      return { ...state, items: updated.items };
    }
    case "compaction_start": {
      const compactionId = createId("compaction");
      const marker: TimelineItem = {
        kind: "compaction",
        id: compactionId,
        reason: event.reason,
        status: "running",
        timestamp: Date.now(),
      };
      return {
        ...state,
        items: [...state.items, marker],
        activeCompactionId: compactionId,
        isCompacting: true,
      };
    }
    case "compaction_end": {
      const targetId = state.activeCompactionId;
      const status = event.aborted
        ? "aborted"
        : event.errorMessage
          ? "error"
          : "done";
      let items: TimelineItem[];
      if (targetId) {
        items = state.items.map((item) => {
          if (item.kind !== "compaction" || item.id !== targetId) {
            return item;
          }
          return {
            ...item,
            status,
            summary: event.result?.summary,
            tokensBefore: event.result?.tokensBefore,
            estimatedTokensAfter: event.result?.estimatedTokensAfter,
            errorMessage: event.errorMessage,
          };
        });
      } else {
        items = [
          ...state.items,
          {
            kind: "compaction",
            id: createId("compaction"),
            reason: event.reason,
            status,
            summary: event.result?.summary,
            tokensBefore: event.result?.tokensBefore,
            estimatedTokensAfter: event.result?.estimatedTokensAfter,
            errorMessage: event.errorMessage,
            timestamp: Date.now(),
          },
        ];
      }
      return {
        ...state,
        items,
        activeCompactionId: null,
        isCompacting: false,
      };
    }
    case "agent_settled": {
      return {
        ...state,
        items: finalizeStreamingBlocks(state.items),
        activeAssistantId: null,
        pendingOptimisticUserId: null,
        isRunning: false,
      };
    }
    case "agent_end":
    case "turn_start":
    case "turn_end":
    case "thinking_level_changed":
    case "session_info_changed":
    case "queue_update":
    case "auto_retry_start":
    case "auto_retry_end": {
      return state;
    }
  }
}

export interface SessionConnectorParams {
  cwd: string;
  sessionPath?: string | null;
}

export type RpcClientFactory = (params: SessionConnectorParams) => Promise<RpcClient>;

export interface SessionStoreOptions {
  initialCwd: string;
  clientFactory?: RpcClientFactory;
}

/**
 * Reactive NSH signal store driving the single-session Pi Desktop workspace.
 */
export interface SessionStore {
  readonly cwd: Accessor<string>;
  readonly sessionId: Accessor<string | null>;
  readonly sessionFile: Accessor<string | null>;
  readonly sessionName: Accessor<string | null>;
  readonly connectionStatus: Accessor<ProcessConnectionStatus>;
  readonly activeModel: Accessor<ModelInfo | null>;
  readonly availableModels: Accessor<readonly ModelInfo[]>;
  readonly modelsLoading: Accessor<boolean>;
  readonly modelsError: Accessor<string | null>;
  readonly modelSwitchError: Accessor<string | null>;
  readonly thinkingLevel: Accessor<ThinkingLevel>;
  readonly availableThinkingLevels: Accessor<readonly ThinkingLevel[]>;
  readonly thinkingSwitchError: Accessor<string | null>;
  readonly isRunning: Accessor<boolean>;
  readonly isAborting: Accessor<boolean>;
  readonly isCompacting: Accessor<boolean>;
  readonly compactionState: Accessor<CompactionUiState>;
  readonly stats: Accessor<SessionStats | null>;
  readonly timeline: Accessor<readonly TimelineItem[]>;
  readonly stderrLines: Accessor<readonly string[]>;
  readonly stderrUnreadCount: Accessor<number>;
  readonly noModels: Accessor<NoModelsState | null>;
  readonly crash: Accessor<CrashState | null>;
  readonly restarting: Accessor<boolean>;
  readonly canSend: Accessor<boolean>;
  readonly snapshot: Accessor<SessionStoreSnapshot>;

  connect(clientOrFactory?: RpcClient | RpcClientFactory, preserveHistory?: boolean): Promise<void>;
  setCwd(nextCwd: string): void;
  restartSession(): Promise<void>;
  sendPrompt(text: string): Promise<boolean>;
  abort(): Promise<void>;
  selectModel(provider: string, modelId: string): Promise<void>;
  refreshModels(): Promise<void>;
  selectThinkingLevel(level: ThinkingLevel): Promise<void>;
  compact(customInstructions?: string): Promise<void>;
  resetCompactionState(): void;
  refreshStats(): Promise<void>;
  markStderrRead(): void;
  clearStderr(): void;
  dismissCrash(): void;
  dispose(): Promise<void>;
}

/**
 * Creates a reactive NSH session store for Pi Desktop.
 */
export function createSessionStore(options: SessionStoreOptions): SessionStore {
  let idCounter = 0;
  const createId = (prefix: string): string => {
    idCounter += 1;
    return `${prefix}-${idCounter}`;
  };

  let activeClient: RpcClient | null = null;
  let activeFactory: RpcClientFactory | undefined = options.clientFactory;
  let unsubscribers: Array<() => void> = [];
  let reducerState: TimelineReducerState = createEmptyReducerState();
  let handshakeInProgress = false;

  const cwd = signal(options.initialCwd);
  const sessionId = signal<string | null>(null);
  const sessionFile = signal<string | null>(null);
  const sessionName = signal<string | null>(null);
  const connectionStatus = signal<ProcessConnectionStatus>("offline");
  const activeModel = signal<ModelInfo | null>(null);
  const availableModels = signal<readonly ModelInfo[]>([]);
  const modelsLoading = signal(false);
  const modelsError = signal<string | null>(null);
  const modelSwitchError = signal<string | null>(null);
  const thinkingLevel = signal<ThinkingLevel>("off");
  const availableThinkingLevels = signal<readonly ThinkingLevel[]>(["off"]);
  const thinkingSwitchError = signal<string | null>(null);
  const isRunning = signal(false);
  const isAborting = signal(false);
  const isCompacting = signal(false);
  const compactionState = signal<CompactionUiState>({ kind: "idle" });
  const stats = signal<SessionStats | null>(null);
  const timeline = signal<readonly TimelineItem[]>([]);
  const stderrLines = signal<readonly string[]>([]);
  const stderrUnreadCount = signal(0);
  const noModels = signal<NoModelsState | null>(null);
  const crash = signal<CrashState | null>(null);
  const restarting = signal(false);

  const canSend = computed(
    () => connectionStatus() === "online" && !isRunning() && noModels() === null,
  );

  const snapshot = computed<SessionStoreSnapshot>(() => ({
    cwd: cwd(),
    sessionId: sessionId(),
    sessionFile: sessionFile(),
    sessionName: sessionName(),
    connectionStatus: connectionStatus(),
    activeModel: activeModel(),
    availableModels: availableModels(),
    modelsLoading: modelsLoading(),
    modelsError: modelsError(),
    modelSwitchError: modelSwitchError(),
    thinkingLevel: thinkingLevel(),
    availableThinkingLevels: availableThinkingLevels(),
    thinkingSwitchError: thinkingSwitchError(),
    isRunning: isRunning(),
    isAborting: isAborting(),
    isCompacting: isCompacting(),
    compactionState: compactionState(),
    stats: stats(),
    timeline: timeline(),
    stderrLines: stderrLines(),
    stderrUnreadCount: stderrUnreadCount(),
    noModels: noModels(),
    crash: crash(),
    restarting: restarting(),
  }));

  function detachClientListeners(): void {
    for (const unsub of unsubscribers) {
      unsub();
    }
    unsubscribers = [];
  }

  function appendStderr(line: string): void {
    stderrLines.update((prev) => {
      const next = [...prev, line];
      return next.length > MAX_STDERR_LINES ? next.slice(next.length - MAX_STDERR_LINES) : next;
    });
    stderrUnreadCount.update((n) => n + 1);
  }

  function handleRpcEvent(event: RpcEvent): void {
    reducerState = reduceRpcEvent(reducerState, event, createId);
    batch(() => {
      timeline.set(reducerState.items);
      isRunning.set(reducerState.isRunning);
      isCompacting.set(reducerState.isCompacting);

      if (event.type === "thinking_level_changed") {
        thinkingLevel.set(event.level);
      } else if (event.type === "session_info_changed") {
        sessionName.set(event.name ?? null);
      } else if (event.type === "compaction_start") {
        compactionState.set({ kind: "compacting", reason: event.reason });
      } else if (event.type === "compaction_end") {
        if (event.aborted) {
          compactionState.set({ kind: "error", message: "Compaction was aborted." });
        } else if (event.errorMessage) {
          compactionState.set({ kind: "error", message: event.errorMessage });
        } else if (event.result) {
          compactionState.set({
            kind: "completed",
            result: {
              tokensBefore: event.result.tokensBefore,
              estimatedTokensAfter:
                event.result.estimatedTokensAfter ?? event.result.tokensBefore,
              summary: event.result.summary,
            },
          });
        }
        void refreshStats();
      } else if (event.type === "agent_settled") {
        isAborting.set(false);
        void refreshStats();
      }
    });
  }

  function handleExit(event: RpcTransportExit): void {
    if (event.expected) {
      batch(() => {
        connectionStatus.set("offline");
        isRunning.set(false);
        isAborting.set(false);
        isCompacting.set(false);
      });
      return;
    }

    const joinedStderr = stderrLines().join("\n");
    const startupNoModels = handshakeInProgress && NO_MODELS_STDERR_PATTERN.test(joinedStderr);
    const errorMessage =
      event.error ??
      (event.exitCode !== null
        ? `pi process exited unexpectedly (code ${event.exitCode})`
        : "pi process exited unexpectedly");

    reducerState = {
      ...reducerState,
      items: finalizeStreamingBlocks(reducerState.items),
      activeAssistantId: null,
      pendingOptimisticUserId: null,
      isRunning: false,
      isCompacting: false,
    };

    batch(() => {
      timeline.set(reducerState.items);
      connectionStatus.set("crashed");
      isRunning.set(false);
      isAborting.set(false);
      isCompacting.set(false);
      crash.set({
        exitCode: event.exitCode,
        errorMessage,
      });
      if (startupNoModels) {
        noModels.set({
          reason: "startup_no_models",
          detailMessage: joinedStderr.trim() || errorMessage,
        });
      }
    });
  }

  async function runHandshake(client: RpcClient, preserveHistory: boolean): Promise<void> {
    handshakeInProgress = true;
    try {
      const [state, messages, models, thinkingLevels, sessionStats] = await Promise.all([
        client.getState(),
        preserveHistory ? Promise.resolve<AgentMessage[] | null>(null) : client.getMessages(),
        client.getAvailableModels(),
        client.getAvailableThinkingLevels(),
        client.getSessionStats(),
      ]);

      if (activeClient !== client) {
        return;
      }

      if (messages !== null) {
        const replayed = replayMessagesToTimeline(messages, createId);
        reducerState = createEmptyReducerState(replayed);
        reducerState.isRunning = state.isStreaming;
        reducerState.isCompacting = state.isCompacting;
      }

      batch(() => {
        sessionId.set(state.sessionId);
        sessionFile.set(state.sessionFile ?? null);
        sessionName.set(state.sessionName ?? null);
        activeModel.set(state.model ?? null);
        thinkingLevel.set(state.thinkingLevel);
        isRunning.set(state.isStreaming);
        isCompacting.set(state.isCompacting);
        availableModels.set(models);
        availableThinkingLevels.set(thinkingLevels);
        stats.set(sessionStats);
        if (messages !== null) {
          timeline.set(reducerState.items);
        }
        connectionStatus.set("online");
        crash.set(null);
        noModels.set(
          models.length === 0
            ? {
                reason: "empty_models",
                detailMessage: null,
              }
            : null,
        );
      });
    } finally {
      handshakeInProgress = false;
    }
  }

  async function connect(
    clientOrFactory?: RpcClient | RpcClientFactory,
    preserveHistory = false,
  ): Promise<void> {
    if (typeof clientOrFactory === "function") {
      activeFactory = clientOrFactory;
    }
    const previousClient = activeClient;
    detachClientListeners();
    activeClient = null;
    if (previousClient) {
      await previousClient.dispose().catch(() => {});
    }

    batch(() => {
      connectionStatus.set("connecting");
      crash.set(null);
      modelSwitchError.set(null);
      thinkingSwitchError.set(null);
    });

    let client: RpcClient;
    if (clientOrFactory && typeof clientOrFactory !== "function") {
      client = clientOrFactory;
    } else {
      const factory = activeFactory;
      if (!factory) {
        connectionStatus.set("offline");
        throw new Error("No RPC client factory configured");
      }
      client = await factory({
        cwd: cwd(),
        sessionPath: sessionFile(),
      });
    }

    activeClient = client;
    unsubscribers = [
      client.onEvent(handleRpcEvent),
      client.onStderr(appendStderr),
      client.onExit(handleExit),
      client.onProtocolError((msg) => appendStderr(`[rpc] ${msg}`)),
    ];

    try {
      await runHandshake(client, preserveHistory);
    } catch (err) {
      if (connectionStatus() !== "crashed") {
        const message = err instanceof Error ? err.message : String(err);
        appendStderr(`[handshake] ${message}`);
        connectionStatus.set("crashed");
        crash.set({
          exitCode: null,
          errorMessage: message,
        });
      }
      throw err;
    }
  }

  function setCwd(nextCwd: string): void {
    const trimmed = nextCwd.trim();
    if (trimmed.length > 0) {
      cwd.set(trimmed);
    }
  }

  async function restartSession(): Promise<void> {
    if (!activeFactory || restarting()) {
      return;
    }
    restarting.set(true);
    const previousSessionFile = sessionFile();
    try {
      await connect(activeFactory, true);
      if (previousSessionFile && activeClient && sessionFile() !== previousSessionFile) {
        const res = await activeClient.switchSession(previousSessionFile);
        if (!res.cancelled) {
          const [state, levels, nextStats] = await Promise.all([
            activeClient.getState(),
            activeClient.getAvailableThinkingLevels(),
            activeClient.getSessionStats(),
          ]);
          batch(() => {
            sessionId.set(state.sessionId);
            sessionFile.set(state.sessionFile ?? previousSessionFile);
            sessionName.set(state.sessionName ?? null);
            activeModel.set(state.model ?? null);
            thinkingLevel.set(state.thinkingLevel);
            availableThinkingLevels.set(levels);
            stats.set(nextStats);
          });
        }
      }
    } finally {
      restarting.set(false);
    }
  }

  async function sendPrompt(text: string): Promise<boolean> {
    const trimmed = text.trim();
    if (trimmed.length === 0 || !activeClient || !canSend()) {
      return false;
    }

    const optimisticId = createId("user");
    const userItem: TimelineItem = {
      kind: "user",
      id: optimisticId,
      text: trimmed,
      imageCount: 0,
      timestamp: Date.now(),
    };

    reducerState = {
      ...reducerState,
      items: [...reducerState.items, userItem],
      pendingOptimisticUserId: optimisticId,
      isRunning: true,
    };

    batch(() => {
      timeline.set(reducerState.items);
      isRunning.set(true);
      isAborting.set(false);
    });

    try {
      const result = await activeClient.prompt(trimmed);
      if (result.disposition === "handled") {
        reducerState = {
          ...reducerState,
          pendingOptimisticUserId: null,
          isRunning: false,
        };
        isRunning.set(false);
      }
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      reducerState = {
        ...reducerState,
        items: [
          ...reducerState.items,
          {
            kind: "notice",
            id: createId("prompt-error"),
            title: "Prompt failed",
            body: message,
            tone: "error",
            timestamp: Date.now(),
          },
        ],
        pendingOptimisticUserId: null,
        isRunning: false,
      };
      batch(() => {
        timeline.set(reducerState.items);
        isRunning.set(false);
      });
      return false;
    }
  }

  async function abort(): Promise<void> {
    if (!activeClient || !isRunning() || isAborting()) {
      return;
    }
    isAborting.set(true);
    try {
      await activeClient.abort();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendStderr(`[abort] ${message}`);
      isAborting.set(false);
    }
  }

  async function selectModel(provider: string, modelId: string): Promise<void> {
    if (!activeClient) {
      return;
    }
    const previousModel = activeModel();
    const candidate = availableModels().find(
      (m) => m.provider === provider && m.id === modelId,
    );
    modelSwitchError.set(null);
    if (candidate) {
      activeModel.set(candidate);
    }

    try {
      const updated = await activeClient.setModel(provider, modelId);
      const levels = await activeClient.getAvailableThinkingLevels();
      const state = await activeClient.getState();
      batch(() => {
        activeModel.set(updated);
        availableThinkingLevels.set(levels);
        thinkingLevel.set(state.thinkingLevel);
        modelSwitchError.set(null);
      });
      await refreshStats();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      batch(() => {
        activeModel.set(previousModel);
        modelSwitchError.set(message);
      });
    }
  }

  async function refreshModels(): Promise<void> {
    if (!activeClient) {
      return;
    }
    modelsLoading.set(true);
    modelsError.set(null);
    try {
      const models = await activeClient.getAvailableModels();
      batch(() => {
        availableModels.set(models);
        noModels.set(
          models.length === 0
            ? { reason: "empty_models", detailMessage: null }
            : null,
        );
      });
    } catch (err) {
      modelsError.set(err instanceof Error ? err.message : String(err));
    } finally {
      modelsLoading.set(false);
    }
  }

  async function selectThinkingLevel(level: ThinkingLevel): Promise<void> {
    if (!activeClient) {
      return;
    }
    const previousLevel = thinkingLevel();
    batch(() => {
      thinkingLevel.set(level);
      thinkingSwitchError.set(null);
    });
    try {
      await activeClient.setThinkingLevel(level);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      batch(() => {
        thinkingLevel.set(previousLevel);
        thinkingSwitchError.set(message);
      });
    }
  }

  async function compact(customInstructions?: string): Promise<void> {
    if (!activeClient) {
      return;
    }
    batch(() => {
      isCompacting.set(true);
      compactionState.set({ kind: "compacting", reason: "manual" });
    });
    try {
      const result = await activeClient.compact(customInstructions);
      batch(() => {
        isCompacting.set(false);
        compactionState.set({
          kind: "completed",
          result: {
            tokensBefore: result.tokensBefore,
            estimatedTokensAfter: result.estimatedTokensAfter ?? result.tokensBefore,
            summary: result.summary,
          },
        });
      });
      await refreshStats();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      batch(() => {
        isCompacting.set(false);
        compactionState.set({ kind: "error", message });
      });
    }
  }

  function resetCompactionState(): void {
    if (!isCompacting()) {
      compactionState.set({ kind: "idle" });
    }
  }

  async function refreshStats(): Promise<void> {
    if (!activeClient || activeClient.isClosed()) {
      return;
    }
    try {
      const nextStats = await activeClient.getSessionStats();
      stats.set(nextStats);
    } catch {
      // Ignore transient stats refresh errors during shutdown.
    }
  }

  function markStderrRead(): void {
    stderrUnreadCount.set(0);
  }

  function clearStderr(): void {
    batch(() => {
      stderrLines.set([]);
      stderrUnreadCount.set(0);
    });
  }

  function dismissCrash(): void {
    crash.set(null);
  }

  async function dispose(): Promise<void> {
    detachClientListeners();
    const client = activeClient;
    activeClient = null;
    if (client) {
      await client.dispose().catch(() => {});
    }
  }

  return {
    cwd,
    sessionId,
    sessionFile,
    sessionName,
    connectionStatus,
    activeModel,
    availableModels,
    modelsLoading,
    modelsError,
    modelSwitchError,
    thinkingLevel,
    availableThinkingLevels,
    thinkingSwitchError,
    isRunning,
    isAborting,
    isCompacting,
    compactionState,
    stats,
    timeline,
    stderrLines,
    stderrUnreadCount,
    noModels,
    crash,
    restarting,
    canSend,
    snapshot,
    connect,
    setCwd,
    restartSession,
    sendPrompt,
    abort,
    selectModel,
    refreshModels,
    selectThinkingLevel,
    compact,
    resetCompactionState,
    refreshStats,
    markStderrRead,
    clearStderr,
    dismissCrash,
    dispose,
  };
}
