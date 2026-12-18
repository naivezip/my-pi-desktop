import type {
  AgentMessage,
  CompactionResult,
  ImageContent,
  ModelInfo,
  NativeRpcBridge,
  PromptDisposition,
  RpcCommandPayload,
  RpcEvent,
  RpcExtensionUIRequest,
  RpcResponseEnvelope,
  RpcSessionState,
  RpcTransport,
  RpcTransportExit,
  SessionStats,
  ThinkingLevel,
} from "./types";

interface PendingRequest {
  command: string;
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
}

/**
 * Error returned when an RPC command receives `success: false` from `pi`.
 */
export class RpcCommandError extends Error {
  readonly command: string;

  constructor(command: string, message: string) {
    super(message);
    this.name = "RpcCommandError";
    this.command = command;
  }
}

/**
 * Error raised when the underlying RPC transport closes, exits, or fails.
 */
export class RpcTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RpcTransportError";
  }
}

/**
 * Adapts the native Rust `PiBridge` callbacks and commands to `RpcTransport` for one `processId`.
 */
export function createPiBridgeTransport(bridge: NativeRpcBridge, processId: string): RpcTransport {
  return {
    sendLine(line: string): Promise<void> {
      return bridge.sendRpcLine(processId, line);
    },
    onStdoutLine(listener: (line: string) => void): () => void {
      return bridge.onRpcStdoutLine((event) => {
        if (event.processId === processId) {
          listener(event.line);
        }
      });
    },
    onStderrLine(listener: (line: string) => void): () => void {
      return bridge.onRpcStderrLine((event) => {
        if (event.processId === processId) {
          listener(event.line);
        }
      });
    },
    onExit(listener: (event: RpcTransportExit) => void): () => void {
      return bridge.onRpcExit((event) => {
        if (event.processId === processId) {
          listener({
            exitCode: event.exitCode ?? null,
            expected: event.expected,
            error: event.error ?? null,
          });
        }
      });
    },
    stop(timeoutMs?: number): Promise<void> {
      return bridge.stopRpcProcess(processId, timeoutMs ?? null);
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const KNOWN_RPC_EVENTS: ReadonlySet<string> = new Set([
  "agent_start",
  "agent_end",
  "agent_settled",
  "turn_start",
  "turn_end",
  "message_start",
  "message_update",
  "message_end",
  "tool_execution_start",
  "tool_execution_update",
  "tool_execution_end",
  "compaction_start",
  "compaction_end",
  "thinking_level_changed",
  "session_info_changed",
  "queue_update",
  "auto_retry_start",
  "auto_retry_end",
]);

/**
 * Request/response and event client for `pi --mode rpc`.
 */
export class RpcClient {
  private readonly transport: RpcTransport;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly eventListeners = new Set<(event: RpcEvent) => void>();
  private readonly stderrListeners = new Set<(line: string) => void>();
  private readonly exitListeners = new Set<(event: RpcTransportExit) => void>();
  private readonly protocolErrorListeners = new Set<(message: string) => void>();
  private readonly extensionUiListeners = new Set<(req: RpcExtensionUIRequest) => void>();
  private readonly unsubscribers: Array<() => void> = [];
  private nextRequestSeq = 0;
  private closed = false;

  constructor(transport: RpcTransport) {
    this.transport = transport;
    this.unsubscribers.push(
      this.transport.onStdoutLine((line) => this.handleStdoutLine(line)),
      this.transport.onStderrLine((line) => this.handleStderrLine(line)),
      this.transport.onExit((event) => this.handleExit(event)),
    );
  }

  /** Subscribes to typed RPC session events streamed from `pi`. */
  onEvent(listener: (event: RpcEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  /** Subscribes to diagnostic lines emitted on `stderr`. */
  onStderr(listener: (line: string) => void): () => void {
    this.stderrListeners.add(listener);
    return () => {
      this.stderrListeners.delete(listener);
    };
  }

  /** Subscribes to child process exit notifications. */
  onExit(listener: (event: RpcTransportExit) => void): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  /** Subscribes to JSON parse or unattributed protocol errors. */
  onProtocolError(listener: (message: string) => void): () => void {
    this.protocolErrorListeners.add(listener);
    return () => {
      this.protocolErrorListeners.delete(listener);
    };
  }

  /** Subscribes to extension UI requests emitted on stdout. */
  onExtensionUIRequest(listener: (req: RpcExtensionUIRequest) => void): () => void {
    this.extensionUiListeners.add(listener);
    return () => {
      this.extensionUiListeners.delete(listener);
    };
  }

  /** Returns whether the client has exited or been disposed. */
  isClosed(): boolean {
    return this.closed;
  }

  /** Fetches the current session state (`get_state`). */
  getState(): Promise<RpcSessionState> {
    return this.sendRequest<RpcSessionState>({ type: "get_state" });
  }

  /** Fetches the full message history (`get_messages`). */
  async getMessages(): Promise<AgentMessage[]> {
    const data = await this.sendRequest<{ messages: AgentMessage[] }>({ type: "get_messages" });
    return data.messages;
  }

  /** Submits a user prompt (`prompt`). Subscribe to events before calling. */
  prompt(
    message: string,
    options?: { images?: ImageContent[]; streamingBehavior?: "steer" | "followUp" },
  ): Promise<{ disposition: PromptDisposition }> {
    return this.sendRequest<{ disposition: PromptDisposition }>({
      type: "prompt",
      message,
      images: options?.images,
      streamingBehavior: options?.streamingBehavior,
    });
  }

  /** Aborts the currently running agent turn (`abort`). */
  async abort(): Promise<void> {
    await this.sendRequest<undefined>({ type: "abort" });
  }

  /** Fetches session token, cost, and context usage stats (`get_session_stats`). */
  getSessionStats(): Promise<SessionStats> {
    return this.sendRequest<SessionStats>({ type: "get_session_stats" });
  }

  /** Lists models available for the active session (`get_available_models`). */
  async getAvailableModels(): Promise<ModelInfo[]> {
    const data = await this.sendRequest<{ models: ModelInfo[] }>({ type: "get_available_models" });
    return data.models;
  }

  /** Switches the active model (`set_model`). */
  setModel(provider: string, modelId: string): Promise<ModelInfo> {
    return this.sendRequest<ModelInfo>({
      type: "set_model",
      provider,
      modelId,
    });
  }

  /** Lists thinking levels supported by the current model (`get_available_thinking_levels`). */
  async getAvailableThinkingLevels(): Promise<ThinkingLevel[]> {
    const data = await this.sendRequest<{ levels: ThinkingLevel[] }>({
      type: "get_available_thinking_levels",
    });
    return data.levels;
  }

  /** Updates the session thinking level (`set_thinking_level`). */
  async setThinkingLevel(level: ThinkingLevel): Promise<void> {
    await this.sendRequest<undefined>({
      type: "set_thinking_level",
      level,
    });
  }

  /** Runs manual context compaction (`compact`). */
  compact(customInstructions?: string): Promise<CompactionResult> {
    return this.sendRequest<CompactionResult>({
      type: "compact",
      customInstructions,
    });
  }

  /** Switches to another persisted session file (`switch_session`). */
  switchSession(sessionPath: string): Promise<{ cancelled: boolean }> {
    return this.sendRequest<{ cancelled: boolean }>({
      type: "switch_session",
      sessionPath,
    });
  }

  /** Rejects pending requests, detaches transport listeners, and stops the transport. */
  async dispose(timeoutMs?: number): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.rejectAllPending(new RpcTransportError("RPC client disposed"));
    for (const unsubscribe of this.unsubscribers) {
      unsubscribe();
    }
    this.unsubscribers.length = 0;
    await this.transport.stop(timeoutMs);
  }

  private sendRequest<TData>(payload: RpcCommandPayload): Promise<TData> {
    if (this.closed) {
      return Promise.reject(new RpcTransportError(`Cannot send "${payload.type}": RPC client is closed`));
    }
    this.nextRequestSeq += 1;
    const id = `req-${this.nextRequestSeq}`;
    const wireCommand = { ...payload, id };
    const line = JSON.stringify(wireCommand);

    return new Promise<TData>((resolve, reject) => {
      this.pending.set(id, {
        command: payload.type,
        resolve: (data) => resolve(data as TData),
        reject,
      });

      this.transport.sendLine(line).catch((err) => {
        const entry = this.pending.get(id);
        if (!entry) {
          return;
        }
        this.pending.delete(id);
        const message = err instanceof Error ? err.message : String(err);
        entry.reject(new RpcTransportError(`Failed to send "${payload.type}": ${message}`));
      });
    });
  }

  private handleStdoutLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.emitProtocolError(`Malformed JSON line from pi stdout: ${detail}`);
      return;
    }

    if (!isRecord(parsed) || typeof parsed.type !== "string") {
      this.emitProtocolError("Unexpected non-object payload from pi stdout");
      return;
    }

    if (parsed.type === "response") {
      this.handleResponse(parsed as unknown as RpcResponseEnvelope);
      return;
    }

    if (parsed.type === "extension_ui_request") {
      const req = parsed as unknown as RpcExtensionUIRequest;
      for (const listener of this.extensionUiListeners) {
        listener(req);
      }
      return;
    }

    if (KNOWN_RPC_EVENTS.has(parsed.type)) {
      const event = parsed as unknown as RpcEvent;
      for (const listener of this.eventListeners) {
        listener(event);
      }
    }
  }

  private handleResponse(res: RpcResponseEnvelope): void {
    if (typeof res.id === "string") {
      const entry = this.pending.get(res.id);
      if (!entry) {
        return;
      }
      this.pending.delete(res.id);
      if (res.success) {
        entry.resolve(res.data);
      } else {
        entry.reject(new RpcCommandError(res.command, res.error ?? `RPC command "${res.command}" failed`));
      }
      return;
    }

    if (!res.success) {
      this.emitProtocolError(res.error ?? `RPC protocol error (${res.command})`);
    }
  }

  private handleStderrLine(line: string): void {
    for (const listener of this.stderrListeners) {
      listener(line);
    }
  }

  private handleExit(event: RpcTransportExit): void {
    if (!this.closed) {
      this.closed = true;
      const reason = event.error
        ? event.error
        : event.exitCode !== null
          ? `exit code ${event.exitCode}`
          : "process terminated";
      this.rejectAllPending(new RpcTransportError(`RPC process exited (${reason})`));
    }
    for (const listener of this.exitListeners) {
      listener(event);
    }
  }

  private rejectAllPending(error: Error): void {
    for (const entry of this.pending.values()) {
      entry.reject(error);
    }
    this.pending.clear();
  }

  private emitProtocolError(message: string): void {
    for (const listener of this.protocolErrorListeners) {
      listener(message);
    }
  }
}
