import { batch, computed, signal, type Accessor } from "nsh";
import { RpcClient } from "../rpc/client";
import type {
  AgentMessage,
  AssistantContentBlock,
  AssistantMessage,
  AssistantMessageEvent,
  CompactionReason,
  ForkMessageItem,
  ImageContent,
  ModelInfo,
  RpcEvent,
  RpcExtensionUIRequest,
  RpcExtensionUIResponse,
  RpcTransportExit,
  SessionStats,
  SessionTreeNode,
  SlashCommandInfo,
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
  ExtensionNotifyPayload,
  ExtensionUiAnswer,
  NoModelsState,
  PendingExtensionUiRequest,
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

/** Extracts image content blocks from a message content field. */
export function extractImages(content: unknown): ImageContent[] {
  if (!Array.isArray(content)) {
    return [];
  }
  const images: ImageContent[] = [];
  for (const item of content) {
    if (
      isRecord(item) &&
      item.type === "image" &&
      typeof item.data === "string" &&
      typeof item.mimeType === "string"
    ) {
      images.push({ type: "image", data: item.data, mimeType: item.mimeType });
    }
  }
  return images;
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
        const images = extractImages(msg.content);
        const imageCount = Math.max(images.length, extractImageCount(msg.content));
        items.push({
          kind: "user",
          id: createId("user"),
          text: extractMessageText(msg.content),
          imageCount,
          images: images.length > 0 ? images : undefined,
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
        const id = createId("bash");
        items.push({
          kind: "bash",
          id,
          requestId: id,
          command: msg.command,
          output: msg.output,
          isRunning: false,
          exitCode: msg.exitCode,
          cancelled: msg.cancelled,
          truncated: msg.truncated,
          excludeFromContext: Boolean(msg.excludeFromContext),
          fullOutputPath: msg.fullOutputPath,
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
    if (item.kind === "bash" && item.isRunning) {
      return {
        ...item,
        isRunning: false,
        cancelled: true,
      };
    }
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

function applyBashDelta(
  items: readonly TimelineItem[],
  requestId: string | undefined,
  delta: string,
): TimelineItem[] {
  let targetIndex = -1;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]!;
    if (item.kind === "bash" && item.isRunning) {
      if (requestId === undefined || item.requestId === requestId) {
        targetIndex = i;
        break;
      }
    }
  }
  if (targetIndex === -1) {
    return items as TimelineItem[];
  }
  return items.map((item, idx) => {
    if (idx !== targetIndex || item.kind !== "bash") {
      return item;
    }
    return {
      ...item,
      output: item.output + delta,
    };
  });
}

function updateBashItem(
  items: readonly TimelineItem[],
  requestId: string,
  updater: (item: Extract<TimelineItem, { kind: "bash" }>) => Extract<TimelineItem, { kind: "bash" }>,
): TimelineItem[] {
  return items.map((item) =>
    item.kind === "bash" && item.requestId === requestId ? updater(item) : item,
  );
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
        const images = extractImages(msg.content);
        const imageCount = Math.max(images.length, extractImageCount(msg.content));
        const userItem: TimelineItem = {
          kind: "user",
          id: createId("user"),
          text: extractMessageText(msg.content),
          imageCount,
          images: images.length > 0 ? images : undefined,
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
    case "bash_execution_update": {
      const items = applyBashDelta(state.items, event.id, event.delta);
      return items === state.items ? state : { ...state, items };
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
  onStreamingFinished?: (info: { aborted: boolean }) => void;
  onCrash?: (crash: CrashState) => void;
  onSessionInfoChanged?: (name: string | null) => void;
  onActivity?: () => void;
  onExtensionNotify?: (notice: ExtensionNotifyPayload) => void;
  onPendingUiRequestChange?: (request: PendingExtensionUiRequest | null) => void;
  onExtensionSetEditorText?: (text: string) => void;
  onExtensionTitleChange?: (title: string | null) => void;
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
  readonly isBashRunning: Accessor<boolean>;
  readonly isCompacting: Accessor<boolean>;
  readonly steeringQueue: Accessor<readonly string[]>;
  readonly followUpQueue: Accessor<readonly string[]>;
  readonly availableCommands: Accessor<readonly SlashCommandInfo[]>;
  readonly compactionState: Accessor<CompactionUiState>;
  readonly stats: Accessor<SessionStats | null>;
  readonly timeline: Accessor<readonly TimelineItem[]>;
  readonly stderrLines: Accessor<readonly string[]>;
  readonly stderrUnreadCount: Accessor<number>;
  readonly noModels: Accessor<NoModelsState | null>;
  readonly crash: Accessor<CrashState | null>;
  readonly restarting: Accessor<boolean>;
  readonly pendingUiRequest: Accessor<PendingExtensionUiRequest | null>;
  readonly extensionStatuses: Accessor<Readonly<Record<string, string>>>;
  readonly extensionWidgetsAbove: Accessor<Readonly<Record<string, readonly string[]>>>;
  readonly extensionWidgetsBelow: Accessor<Readonly<Record<string, readonly string[]>>>;
  readonly extensionTitle: Accessor<string | null>;
  readonly autoCompactionEnabled: Accessor<boolean>;
  readonly autoRetryEnabled: Accessor<boolean>;
  readonly canSend: Accessor<boolean>;
  readonly snapshot: Accessor<SessionStoreSnapshot>;

  connect(clientOrFactory?: RpcClient | RpcClientFactory, preserveHistory?: boolean): Promise<void>;
  setCwd(nextCwd: string): void;
  restartSession(): Promise<void>;
  sendPrompt(text: string, images?: readonly ImageContent[]): Promise<boolean>;
  sendSteer(text: string, images?: readonly ImageContent[]): Promise<boolean>;
  sendFollowUp(text: string, images?: readonly ImageContent[]): Promise<boolean>;
  clearQueueAndAbort(): Promise<string>;
  abort(): Promise<void>;
  runBash(command: string, excludeFromContext?: boolean): Promise<boolean>;
  abortBash(): Promise<void>;
  refreshCommands(): Promise<void>;
  setSessionName(name: string): Promise<void>;
  newSession(parentSession?: string): Promise<{ cancelled: boolean }>;
  switchSession(sessionPath: string): Promise<{ cancelled: boolean }>;
  getTree(): Promise<{ tree: SessionTreeNode[]; leafId: string | null }>;
  getForkMessages(): Promise<ForkMessageItem[]>;
  fork(entryId: string): Promise<{ text: string; cancelled: boolean }>;
  clone(): Promise<{ cancelled: boolean }>;
  exportHtml(outputPath?: string): Promise<{ path: string }>;
  respondExtensionUi(id: string, answer: ExtensionUiAnswer): Promise<boolean>;
  cancelExtensionUi(id: string): Promise<boolean>;
  setAutoCompaction(enabled: boolean): Promise<void>;
  setAutoRetry(enabled: boolean): Promise<void>;
  hydrateColdMessages(
    messages: readonly AgentMessage[],
    meta?: {
      sessionId?: string | null;
      sessionFile?: string | null;
      sessionName?: string | null;
    },
  ): void;
  isBusy(): boolean;
  canEvictIdle(): boolean;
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
  let pendingUiTimer: ReturnType<typeof setTimeout> | null = null;
  let activeUiSwitchTracker: {
    statuses: Set<string>;
    widgets: Set<string>;
    title: boolean;
  } | null = null;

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
  const isBashRunning = signal(false);
  const isCompacting = signal(false);
  const steeringQueue = signal<readonly string[]>([]);
  const followUpQueue = signal<readonly string[]>([]);
  const availableCommands = signal<readonly SlashCommandInfo[]>([]);
  const compactionState = signal<CompactionUiState>({ kind: "idle" });
  const stats = signal<SessionStats | null>(null);
  const timeline = signal<readonly TimelineItem[]>([]);
  const stderrLines = signal<readonly string[]>([]);
  const stderrUnreadCount = signal(0);
  const noModels = signal<NoModelsState | null>(null);
  const crash = signal<CrashState | null>(null);
  const restarting = signal(false);
  const pendingUiRequest = signal<PendingExtensionUiRequest | null>(null);
  const extensionStatuses = signal<Readonly<Record<string, string>>>({});
  const extensionWidgetsAbove = signal<Readonly<Record<string, readonly string[]>>>({});
  const extensionWidgetsBelow = signal<Readonly<Record<string, readonly string[]>>>({});
  const extensionTitle = signal<string | null>(null);
  const autoCompactionEnabled = signal(true);
  const autoRetryEnabled = signal(true);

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
    isBashRunning: isBashRunning(),
    isCompacting: isCompacting(),
    steeringQueue: steeringQueue(),
    followUpQueue: followUpQueue(),
    availableCommands: availableCommands(),
    compactionState: compactionState(),
    stats: stats(),
    timeline: timeline(),
    stderrLines: stderrLines(),
    stderrUnreadCount: stderrUnreadCount(),
    noModels: noModels(),
    crash: crash(),
    restarting: restarting(),
    pendingUiRequest: pendingUiRequest(),
    extensionStatuses: extensionStatuses(),
    extensionWidgetsAbove: extensionWidgetsAbove(),
    extensionWidgetsBelow: extensionWidgetsBelow(),
    extensionTitle: extensionTitle(),
    autoCompactionEnabled: autoCompactionEnabled(),
    autoRetryEnabled: autoRetryEnabled(),
  }));

  function clearPendingUiTimer(): void {
    if (pendingUiTimer !== null) {
      clearTimeout(pendingUiTimer);
      pendingUiTimer = null;
    }
  }

  function clearPendingUiState(): void {
    clearPendingUiTimer();
    if (pendingUiRequest() !== null) {
      pendingUiRequest.set(null);
      options.onPendingUiRequestChange?.(null);
    }
  }

  function resetExtensionUiMetadata(): void {
    const hadTitle = extensionTitle() !== null;
    batch(() => {
      extensionStatuses.set({});
      extensionWidgetsAbove.set({});
      extensionWidgetsBelow.set({});
      extensionTitle.set(null);
    });
    if (hadTitle) {
      options.onExtensionTitleChange?.(null);
    }
  }

  function setPendingUiRequest(request: PendingExtensionUiRequest): void {
    clearPendingUiTimer();
    pendingUiRequest.set(request);
    options.onPendingUiRequestChange?.(request);

    if (request.method !== "editor" && request.timeout !== undefined && request.timeout > 0) {
      const targetId = request.id;
      pendingUiTimer = setTimeout(() => {
        pendingUiTimer = null;
        if (pendingUiRequest()?.id === targetId) {
          pendingUiRequest.set(null);
          options.onPendingUiRequestChange?.(null);
        }
      }, request.timeout);
    }
  }

  function handleExtensionUiRequest(req: RpcExtensionUIRequest): void {
    switch (req.method) {
      case "select": {
        const expiresAtMs =
          req.timeout !== undefined && req.timeout > 0 ? Date.now() + req.timeout : undefined;
        setPendingUiRequest({
          method: "select",
          id: req.id,
          title: req.title,
          options: req.options,
          timeout: req.timeout,
          expiresAtMs,
        });
        break;
      }
      case "confirm": {
        const expiresAtMs =
          req.timeout !== undefined && req.timeout > 0 ? Date.now() + req.timeout : undefined;
        setPendingUiRequest({
          method: "confirm",
          id: req.id,
          title: req.title,
          message: req.message,
          timeout: req.timeout,
          expiresAtMs,
        });
        break;
      }
      case "input": {
        const expiresAtMs =
          req.timeout !== undefined && req.timeout > 0 ? Date.now() + req.timeout : undefined;
        setPendingUiRequest({
          method: "input",
          id: req.id,
          title: req.title,
          placeholder: req.placeholder,
          timeout: req.timeout,
          expiresAtMs,
        });
        break;
      }
      case "editor": {
        setPendingUiRequest({
          method: "editor",
          id: req.id,
          title: req.title,
          prefill: req.prefill,
        });
        break;
      }
      case "notify": {
        options.onExtensionNotify?.({
          id: req.id,
          message: req.message,
          notifyType: req.notifyType ?? "info",
        });
        break;
      }
      case "setStatus": {
        if (req.statusText === undefined) {
          activeUiSwitchTracker?.statuses.delete(req.statusKey);
          extensionStatuses.update((prev) => {
            if (!(req.statusKey in prev)) {
              return prev;
            }
            const next = { ...prev };
            delete next[req.statusKey];
            return next;
          });
        } else {
          activeUiSwitchTracker?.statuses.add(req.statusKey);
          extensionStatuses.update((prev) => ({
            ...prev,
            [req.statusKey]: req.statusText!,
          }));
        }
        break;
      }
      case "setWidget": {
        const key = req.widgetKey;
        if (req.widgetLines === undefined) {
          activeUiSwitchTracker?.widgets.delete(key);
          batch(() => {
            extensionWidgetsAbove.update((prev) => {
              if (!(key in prev)) return prev;
              const next = { ...prev };
              delete next[key];
              return next;
            });
            extensionWidgetsBelow.update((prev) => {
              if (!(key in prev)) return prev;
              const next = { ...prev };
              delete next[key];
              return next;
            });
          });
        } else {
          activeUiSwitchTracker?.widgets.add(key);
          const placement = req.widgetPlacement ?? "aboveEditor";
          const lines = [...req.widgetLines];
          batch(() => {
            if (placement === "belowEditor") {
              extensionWidgetsAbove.update((prev) => {
                if (!(key in prev)) return prev;
                const next = { ...prev };
                delete next[key];
                return next;
              });
              extensionWidgetsBelow.update((prev) => ({
                ...prev,
                [key]: lines,
              }));
            } else {
              extensionWidgetsBelow.update((prev) => {
                if (!(key in prev)) return prev;
                const next = { ...prev };
                delete next[key];
                return next;
              });
              extensionWidgetsAbove.update((prev) => ({
                ...prev,
                [key]: lines,
              }));
            }
          });
        }
        break;
      }
      case "setTitle": {
        if (activeUiSwitchTracker) {
          activeUiSwitchTracker.title = true;
        }
        extensionTitle.set(req.title);
        options.onExtensionTitleChange?.(req.title);
        break;
      }
      case "set_editor_text": {
        options.onExtensionSetEditorText?.(req.text);
        break;
      }
    }
  }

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
        const nextName = event.name ?? null;
        sessionName.set(nextName);
        options.onSessionInfoChanged?.(nextName);
      } else if (event.type === "queue_update") {
        steeringQueue.set(event.steering);
        followUpQueue.set(event.followUp);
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
        options.onStreamingFinished?.({ aborted: event.aborted });
        options.onActivity?.();
      }
    });
  }

  function handleExit(event: RpcTransportExit): void {
    clearPendingUiState();
    if (event.expected) {
      batch(() => {
        connectionStatus.set("offline");
        isRunning.set(false);
        isAborting.set(false);
        isBashRunning.set(false);
        isCompacting.set(false);
        steeringQueue.set([]);
        followUpQueue.set([]);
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

    const crashInfo: CrashState = {
      exitCode: event.exitCode,
      errorMessage,
    };

    batch(() => {
      timeline.set(reducerState.items);
      connectionStatus.set("crashed");
      isRunning.set(false);
      isAborting.set(false);
      isBashRunning.set(false);
      isCompacting.set(false);
      steeringQueue.set([]);
      followUpQueue.set([]);
      crash.set(crashInfo);
      if (startupNoModels) {
        noModels.set({
          reason: "startup_no_models",
          detailMessage: joinedStderr.trim() || errorMessage,
        });
      }
    });
    options.onCrash?.(crashInfo);
  }

  async function runHandshake(client: RpcClient, preserveHistory: boolean): Promise<void> {
    handshakeInProgress = true;
    try {
      let commandsReady = false;
      let loadedCommands: SlashCommandInfo[] = [];
      void client
        .getCommands()
        .then((cmds) => {
          commandsReady = true;
          loadedCommands = cmds;
          if (activeClient === client) {
            availableCommands.set(cmds);
          }
        })
        .catch(() => {
          commandsReady = true;
        });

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
        autoCompactionEnabled.set(state.autoCompactionEnabled);
        if (state.autoRetryEnabled !== undefined) {
          autoRetryEnabled.set(state.autoRetryEnabled);
        }
        isRunning.set(state.isStreaming);
        isBashRunning.set(false);
        isCompacting.set(state.isCompacting);
        steeringQueue.set([]);
        followUpQueue.set([]);
        if (commandsReady) {
          availableCommands.set(loadedCommands);
        }
        availableModels.set(models);
        availableThinkingLevels.set(thinkingLevels);
        stats.set(sessionStats);
        if (messages !== null) {
          timeline.set(reducerState.items);
        }
        if (!preserveHistory && !state.isCompacting) {
          compactionState.set({ kind: "idle" });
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
      options.onActivity?.();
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

    clearPendingUiState();
    if (!preserveHistory) {
      resetExtensionUiMetadata();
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
      client.onExtensionUIRequest(handleExtensionUiRequest),
      client.onStderr(appendStderr),
      client.onExit(handleExit),
      client.onProtocolError((msg) => appendStderr(`[rpc] ${msg}`)),
    ];

    try {
      await runHandshake(client, preserveHistory);
    } catch (err) {
      if (connectionStatus() !== "crashed") {
        const message = err instanceof Error ? err.message : String(err);
        const crashInfo: CrashState = {
          exitCode: null,
          errorMessage: message,
        };
        appendStderr(`[handshake] ${message}`);
        connectionStatus.set("crashed");
        crash.set(crashInfo);
        options.onCrash?.(crashInfo);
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
            autoCompactionEnabled.set(state.autoCompactionEnabled);
            if (state.autoRetryEnabled !== undefined) {
              autoRetryEnabled.set(state.autoRetryEnabled);
            }
            availableThinkingLevels.set(levels);
            stats.set(nextStats);
          });
        }
      }
    } finally {
      restarting.set(false);
    }
  }

  function isExtensionSlashCommand(text: string): boolean {
    if (!text.startsWith("/")) {
      return false;
    }
    const spaceIndex = text.indexOf(" ");
    const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
    if (commandName.length === 0) {
      return false;
    }
    return availableCommands().some(
      (cmd) => cmd.source === "extension" && cmd.name === commandName,
    );
  }

  async function sendPrompt(text: string, images?: readonly ImageContent[]): Promise<boolean> {
    const trimmed = text.trim();
    const imageList = images && images.length > 0 ? [...images] : undefined;
    if (
      (trimmed.length === 0 && !imageList) ||
      !activeClient ||
      connectionStatus() !== "online" ||
      noModels() !== null
    ) {
      return false;
    }

    const wasRunning = isRunning();
    const extensionCmd = isExtensionSlashCommand(trimmed);
    if (wasRunning && !extensionCmd) {
      return false;
    }

    options.onActivity?.();

    if (wasRunning && extensionCmd) {
      try {
        await activeClient.prompt(
          trimmed,
          imageList ? { images: imageList } : undefined,
        );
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
              title: "Command failed",
              body: message,
              tone: "error",
              timestamp: Date.now(),
            },
          ],
        };
        timeline.set(reducerState.items);
        return false;
      }
    }

    const optimisticId = createId("user");
    const userItem: TimelineItem = {
      kind: "user",
      id: optimisticId,
      text: trimmed,
      imageCount: imageList?.length ?? 0,
      images: imageList,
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
      const result = await activeClient.prompt(
        trimmed,
        imageList ? { images: imageList } : undefined,
      );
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

  async function sendQueuedInput(
    mode: "steer" | "followUp",
    text: string,
    images?: readonly ImageContent[],
  ): Promise<boolean> {
    const trimmed = text.trim();
    const imageList = images && images.length > 0 ? [...images] : undefined;
    if (
      (trimmed.length === 0 && !imageList) ||
      !activeClient ||
      connectionStatus() !== "online" ||
      noModels() !== null
    ) {
      return false;
    }

    if (!isRunning() || isExtensionSlashCommand(trimmed)) {
      return sendPrompt(trimmed, imageList);
    }

    options.onActivity?.();
    try {
      if (mode === "steer") {
        await activeClient.steer(trimmed, imageList);
      } else {
        await activeClient.followUp(trimmed, imageList);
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
            id: createId("queue-error"),
            title: mode === "steer" ? "Steer failed" : "Follow-up failed",
            body: message,
            tone: "error",
            timestamp: Date.now(),
          },
        ],
      };
      timeline.set(reducerState.items);
      return false;
    }
  }

  function sendSteer(text: string, images?: readonly ImageContent[]): Promise<boolean> {
    return sendQueuedInput("steer", text, images);
  }

  function sendFollowUp(text: string, images?: readonly ImageContent[]): Promise<boolean> {
    return sendQueuedInput("followUp", text, images);
  }

  async function abort(): Promise<void> {
    if (!activeClient || !isRunning() || isAborting()) {
      return;
    }
    options.onActivity?.();
    isAborting.set(true);
    try {
      await activeClient.abort();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendStderr(`[abort] ${message}`);
      isAborting.set(false);
    }
  }

  async function clearQueueAndAbort(): Promise<string> {
    if (!activeClient) {
      return "";
    }
    options.onActivity?.();
    let mergedText = "";
    try {
      const cleared = await activeClient.clearQueue();
      steeringQueue.set([]);
      followUpQueue.set([]);
      mergedText = [...cleared.steering, ...cleared.followUp]
        .filter((entry) => entry.trim().length > 0)
        .join("\n\n");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendStderr(`[clear_queue] ${message}`);
    }

    if (isRunning() && !isAborting()) {
      await abort();
    }
    return mergedText;
  }

  async function runBash(command: string, excludeFromContext = false): Promise<boolean> {
    const trimmed = command.trim();
    if (
      trimmed.length === 0 ||
      !activeClient ||
      connectionStatus() !== "online" ||
      isBashRunning()
    ) {
      return false;
    }

    options.onActivity?.();
    const client = activeClient;
    let capturedRequestId = "";

    try {
      const result = await client.bash(trimmed, {
        excludeFromContext,
        onRequestId: (requestId) => {
          capturedRequestId = requestId;
          const bashItem: TimelineItem = {
            kind: "bash",
            id: createId("bash"),
            requestId,
            command: trimmed,
            output: "",
            isRunning: true,
            cancelled: false,
            truncated: false,
            excludeFromContext,
            timestamp: Date.now(),
          };
          reducerState = {
            ...reducerState,
            items: [...reducerState.items, bashItem],
          };
          batch(() => {
            timeline.set(reducerState.items);
            isBashRunning.set(true);
          });
        },
      });

      if (activeClient !== client) {
        isBashRunning.set(false);
        return false;
      }

      reducerState = {
        ...reducerState,
        items: updateBashItem(reducerState.items, capturedRequestId, (item) => ({
          ...item,
          output: result.output || item.output,
          isRunning: false,
          exitCode: result.exitCode,
          cancelled: result.cancelled,
          truncated: result.truncated,
          fullOutputPath: result.fullOutputPath,
        })),
      };
      batch(() => {
        timeline.set(reducerState.items);
        isBashRunning.set(false);
      });
      options.onActivity?.();
      void refreshStats();
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (capturedRequestId) {
        reducerState = {
          ...reducerState,
          items: updateBashItem(reducerState.items, capturedRequestId, (item) => ({
            ...item,
            output: item.output ? `${item.output}\n${message}` : message,
            isRunning: false,
            exitCode: item.exitCode ?? 1,
          })),
        };
      }
      batch(() => {
        timeline.set(reducerState.items);
        isBashRunning.set(false);
      });
      return false;
    }
  }

  async function abortBash(): Promise<void> {
    if (!activeClient || !isBashRunning()) {
      return;
    }
    options.onActivity?.();
    try {
      await activeClient.abortBash();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendStderr(`[abort_bash] ${message}`);
    }
  }

  async function refreshCommands(): Promise<void> {
    if (!activeClient || activeClient.isClosed()) {
      return;
    }
    try {
      const commands = await activeClient.getCommands();
      availableCommands.set(commands);
    } catch {
      // Ignore transient command fetch errors.
    }
  }

  async function setSessionName(name: string): Promise<void> {
    const trimmed = name.trim();
    if (trimmed.length === 0 || !activeClient) {
      return;
    }
    const previousName = sessionName();
    sessionName.set(trimmed);
    options.onActivity?.();
    try {
      await activeClient.setSessionName(trimmed);
      options.onSessionInfoChanged?.(trimmed);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sessionName.set(previousName);
      appendStderr(`[set_session_name] ${message}`);
    }
  }

  async function runSessionReplacement<T extends { cancelled: boolean }>(
    action: () => Promise<T>,
  ): Promise<T> {
    const tracker = {
      statuses: new Set<string>(),
      widgets: new Set<string>(),
      title: false,
    };
    activeUiSwitchTracker = tracker;
    try {
      const res = await action();
      if (!res.cancelled && activeClient) {
        clearPendingUiState();
        batch(() => {
          extensionStatuses.update((prev) => {
            const next: Record<string, string> = {};
            for (const key of tracker.statuses) {
              if (key in prev) {
                next[key] = prev[key]!;
              }
            }
            return next;
          });
          extensionWidgetsAbove.update((prev) => {
            const next: Record<string, readonly string[]> = {};
            for (const key of tracker.widgets) {
              if (key in prev) {
                next[key] = prev[key]!;
              }
            }
            return next;
          });
          extensionWidgetsBelow.update((prev) => {
            const next: Record<string, readonly string[]> = {};
            for (const key of tracker.widgets) {
              if (key in prev) {
                next[key] = prev[key]!;
              }
            }
            return next;
          });
          if (!tracker.title && extensionTitle() !== null) {
            extensionTitle.set(null);
            options.onExtensionTitleChange?.(null);
          }
        });
        await runHandshake(activeClient, false);
      }
      return res;
    } finally {
      if (activeUiSwitchTracker === tracker) {
        activeUiSwitchTracker = null;
      }
    }
  }

  async function newSession(parentSession?: string): Promise<{ cancelled: boolean }> {
    options.onActivity?.();
    if (!activeClient) {
      clearPendingUiState();
      resetExtensionUiMetadata();
      reducerState = createEmptyReducerState();
      batch(() => {
        sessionId.set(null);
        sessionFile.set(null);
        sessionName.set(null);
        timeline.set([]);
        isRunning.set(false);
        isAborting.set(false);
        isBashRunning.set(false);
        isCompacting.set(false);
        steeringQueue.set([]);
        followUpQueue.set([]);
        compactionState.set({ kind: "idle" });
        stats.set(null);
      });
      return { cancelled: false };
    }
    const client = activeClient;
    return runSessionReplacement(() => client.newSession(parentSession));
  }

  async function switchSession(sessionPath: string): Promise<{ cancelled: boolean }> {
    options.onActivity?.();
    if (!activeClient) {
      return { cancelled: true };
    }
    const client = activeClient;
    return runSessionReplacement(() => client.switchSession(sessionPath));
  }

  async function getTree(): Promise<{ tree: SessionTreeNode[]; leafId: string | null }> {
    if (!activeClient) {
      return { tree: [], leafId: null };
    }
    options.onActivity?.();
    return activeClient.getTree();
  }

  async function getForkMessages(): Promise<ForkMessageItem[]> {
    if (!activeClient) {
      return [];
    }
    options.onActivity?.();
    return activeClient.getForkMessages();
  }

  async function fork(entryId: string): Promise<{ text: string; cancelled: boolean }> {
    options.onActivity?.();
    if (!activeClient) {
      return { text: "", cancelled: true };
    }
    const client = activeClient;
    return runSessionReplacement(() => client.fork(entryId));
  }

  async function clone(): Promise<{ cancelled: boolean }> {
    options.onActivity?.();
    if (!activeClient) {
      return { cancelled: true };
    }
    const client = activeClient;
    return runSessionReplacement(() => client.clone());
  }

  async function exportHtml(outputPath?: string): Promise<{ path: string }> {
    if (!activeClient) {
      throw new Error("Cannot export HTML: session is not connected");
    }
    options.onActivity?.();
    return activeClient.exportHtml(outputPath);
  }

  async function respondExtensionUi(id: string, answer: ExtensionUiAnswer): Promise<boolean> {
    const current = pendingUiRequest();
    if (!current || current.id !== id || !activeClient) {
      return false;
    }
    clearPendingUiState();
    options.onActivity?.();

    let wireResponse: RpcExtensionUIResponse;
    switch (answer.kind) {
      case "value":
        wireResponse = { type: "extension_ui_response", id, value: answer.value };
        break;
      case "confirmed":
        wireResponse = { type: "extension_ui_response", id, confirmed: answer.confirmed };
        break;
      case "cancelled":
        wireResponse = { type: "extension_ui_response", id, cancelled: true };
        break;
    }

    try {
      await activeClient.sendExtensionUiResponse(wireResponse);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      appendStderr(`[extension_ui_response] ${message}`);
      return false;
    }
  }

  function cancelExtensionUi(id: string): Promise<boolean> {
    return respondExtensionUi(id, { kind: "cancelled" });
  }

  async function setAutoCompaction(enabled: boolean): Promise<void> {
    if (!activeClient) {
      return;
    }
    const previous = autoCompactionEnabled();
    autoCompactionEnabled.set(enabled);
    options.onActivity?.();
    try {
      await activeClient.setAutoCompaction(enabled);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      autoCompactionEnabled.set(previous);
      appendStderr(`[set_auto_compaction] ${message}`);
    }
  }

  async function setAutoRetry(enabled: boolean): Promise<void> {
    if (!activeClient) {
      return;
    }
    const previous = autoRetryEnabled();
    autoRetryEnabled.set(enabled);
    options.onActivity?.();
    try {
      await activeClient.setAutoRetry(enabled);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      autoRetryEnabled.set(previous);
      appendStderr(`[set_auto_retry] ${message}`);
    }
  }

  function hydrateColdMessages(
    messages: readonly AgentMessage[],
    meta?: {
      sessionId?: string | null;
      sessionFile?: string | null;
      sessionName?: string | null;
    },
  ): void {
    const replayed = replayMessagesToTimeline(messages, createId);
    reducerState = createEmptyReducerState(replayed);
    batch(() => {
      timeline.set(reducerState.items);
      isRunning.set(false);
      isAborting.set(false);
      isBashRunning.set(false);
      isCompacting.set(false);
      steeringQueue.set([]);
      followUpQueue.set([]);
      compactionState.set({ kind: "idle" });
      if (meta?.sessionId !== undefined) {
        sessionId.set(meta.sessionId);
      }
      if (meta?.sessionFile !== undefined) {
        sessionFile.set(meta.sessionFile);
      }
      if (meta?.sessionName !== undefined) {
        sessionName.set(meta.sessionName);
      }
    });
  }

  function isBusy(): boolean {
    return (
      isRunning() ||
      isBashRunning() ||
      isCompacting() ||
      connectionStatus() === "connecting" ||
      restarting() ||
      steeringQueue().length > 0 ||
      followUpQueue().length > 0 ||
      pendingUiRequest() !== null
    );
  }

  function canEvictIdle(): boolean {
    return !isBusy();
  }

  async function selectModel(provider: string, modelId: string): Promise<void> {
    if (!activeClient) {
      return;
    }
    options.onActivity?.();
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
    options.onActivity?.();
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
    options.onActivity?.();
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
    clearPendingUiState();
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
    isBashRunning,
    isCompacting,
    steeringQueue,
    followUpQueue,
    availableCommands,
    compactionState,
    stats,
    timeline,
    stderrLines,
    stderrUnreadCount,
    noModels,
    crash,
    restarting,
    pendingUiRequest,
    extensionStatuses,
    extensionWidgetsAbove,
    extensionWidgetsBelow,
    extensionTitle,
    autoCompactionEnabled,
    autoRetryEnabled,
    canSend,
    snapshot,
    connect,
    setCwd,
    restartSession,
    sendPrompt,
    sendSteer,
    sendFollowUp,
    clearQueueAndAbort,
    abort,
    runBash,
    abortBash,
    refreshCommands,
    setSessionName,
    newSession,
    switchSession,
    getTree,
    getForkMessages,
    fork,
    clone,
    exportHtml,
    respondExtensionUi,
    cancelExtensionUi,
    setAutoCompaction,
    setAutoRetry,
    hydrateColdMessages,
    isBusy,
    canEvictIdle,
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
