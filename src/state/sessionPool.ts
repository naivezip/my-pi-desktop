import { batch, computed, signal, type Accessor, type Signal } from "nsh";
import type { RpcClient } from "../rpc/client";
import type {
  AgentMessage,
  ForkMessageItem,
  ImageContent,
  RpcEvent,
  RpcTransportExit,
  SessionTreeNode,
} from "../rpc/types";
import {
  createSessionStore,
  extractMessageText,
  replayMessagesToTimeline,
  type SessionConnectorParams,
  type SessionStore,
  type SessionStoreOptions,
} from "./sessionStore";
import type {
  ExtensionNotifyPayload,
  ExtensionUiAnswer,
  PendingExtensionUiRequest,
  TimelineItem,
} from "./types";

export const DEFAULT_NEW_SESSION_TITLE = "New Session";

/** Live status badge state shown per session in the sidebar. */
export type SessionLiveStatus = "idle" | "running" | "unread_done" | "error";

/** Summary metadata for a local session file discovered on disk. */
export interface LocalSessionSummary {
  sessionPath: string;
  sessionId?: string | null;
  cwd: string;
  title: string;
  sessionName?: string | null;
  updatedAt: number;
  messageCount?: number;
}

/** Versioned external draft prefill (`set_editor_text` or `fork`) for a session. */
export interface SessionExternalDraft {
  readonly version: number;
  readonly text: string;
}

/** Unified non-intrusive toast item managed at the desktop pool level. */
export type PoolToastItem =
  | {
      kind: "notify";
      id: string;
      message: string;
      notifyType: "info" | "warning" | "error";
      sourceSessionKey?: string;
      sourceSessionTitle?: string;
      createdAtMs: number;
    }
  | {
      kind: "background_ui_request";
      id: string;
      requestId: string;
      sourceSessionKey: string;
      sourceSessionTitle: string;
      workspaceName: string;
      title: string;
      method: "select" | "confirm" | "input" | "editor";
      expiresAtMs?: number;
      createdAtMs: number;
    }
  | {
      kind: "export_html";
      id: string;
      filePath: string;
      createdAtMs: number;
    };

/** Read-only reactive snapshot of a session managed by `SessionPool`. */
export interface SessionEntryView {
  readonly sessionKey: string;
  readonly sessionPath: string | null;
  readonly sessionId: string | null;
  readonly cwd: string;
  readonly title: string;
  readonly sessionName: string | null;
  readonly extensionTitle: string | null;
  readonly updatedAt: number;
  readonly isHot: boolean;
  readonly isActive: boolean;
  readonly status: SessionLiveStatus;
  readonly unreadDone: boolean;
  readonly hasError: boolean;
  readonly hasPendingUiRequest: boolean;
  readonly pendingUiRequest: PendingExtensionUiRequest | null;
  readonly coldLoading: boolean;
  readonly coldError: string | null;
  readonly draftText: string;
  readonly externalDraft: SessionExternalDraft | null;
  readonly timeline: readonly TimelineItem[];
  readonly store: SessionStore | null;
}

export interface CreateNewSessionOptions {
  spawn?: boolean;
}

export interface SessionPoolOptions {
  createClient: (params: SessionConnectorParams) => Promise<RpcClient>;
  readSessionMessages?: (sessionPath: string) => Promise<readonly AgentMessage[]>;
  trashSession?: (sessionPath: string) => Promise<void>;
  createStore?: (options: SessionStoreOptions) => SessionStore;
  maxIdleProcesses?: number;
  now?: () => number;
}

/** Multi-session pool with cold previews, lazy RPC spawning, extension UI routing, and idle LRU eviction. */
export interface SessionPool {
  readonly activeSessionKey: Accessor<string | null>;
  readonly activeEntry: Accessor<SessionEntryView | null>;
  readonly activeStore: Accessor<SessionStore | null>;
  readonly activeTimeline: Accessor<readonly TimelineItem[]>;
  readonly activeDraft: Accessor<string>;
  readonly activeExternalDraft: Accessor<SessionExternalDraft | null>;
  readonly entries: Accessor<readonly SessionEntryView[]>;
  readonly toasts: Accessor<readonly PoolToastItem[]>;
  readonly hotCount: Accessor<number>;
  readonly idleHotCount: Accessor<number>;
  readonly maxIdleProcesses: Accessor<number>;

  getEntry(sessionKey: string): SessionEntryView | null;
  getStatus(sessionKey: string): SessionLiveStatus;
  getDraft(sessionKey: string): string;
  setDraft(sessionKey: string, text: string): void;
  applyExternalDraft(sessionKey: string, text: string): void;
  pushNotifyToast(message: string, notifyType?: "info" | "warning" | "error"): string;
  pushExportHtmlToast(filePath: string): string;
  dismissToast(toastId: string): void;
  setDiscoveredSessions(sessions: readonly LocalSessionSummary[]): void;
  selectSession(target: string | LocalSessionSummary): Promise<SessionEntryView>;
  createNewSession(cwd: string, options?: CreateNewSessionOptions): Promise<SessionEntryView>;
  ensureHot(sessionKey: string): Promise<SessionStore>;
  restartSession(sessionKey: string): Promise<void>;
  sendPrompt(sessionKey: string, text: string, images?: readonly ImageContent[]): Promise<boolean>;
  sendSteer(sessionKey: string, text: string, images?: readonly ImageContent[]): Promise<boolean>;
  sendFollowUp(sessionKey: string, text: string, images?: readonly ImageContent[]): Promise<boolean>;
  runBash(sessionKey: string, command: string, excludeFromContext?: boolean): Promise<boolean>;
  respondExtensionUi(sessionKey: string, id: string, answer: ExtensionUiAnswer): Promise<boolean>;
  cancelExtensionUi(sessionKey: string, id: string): Promise<boolean>;
  getTree(sessionKey: string): Promise<{ tree: SessionTreeNode[]; leafId: string | null }>;
  getForkMessages(sessionKey: string): Promise<ForkMessageItem[]>;
  forkSession(
    sessionKey: string,
    entryId: string,
  ): Promise<{ text: string; cancelled: boolean; newSessionKey: string }>;
  cloneSession(sessionKey: string): Promise<{ cancelled: boolean; newSessionKey: string }>;
  exportSessionHtml(sessionKey: string, outputPath?: string): Promise<{ path: string }>;
  touchSession(sessionKey: string): void;
  setAwaitingInteraction(sessionKey: string, awaiting: boolean): void;
  setMaxIdleProcesses(limit: number): Promise<void>;
  evictIdleProcesses(): Promise<readonly string[]>;
  deleteSession(sessionKey: string, orderedKeys?: readonly string[]): Promise<string | null>;
  disposeSession(sessionKey: string): Promise<void>;
  disposeAll(): Promise<void>;
}

interface InternalSessionEntry {
  readonly sessionKey: string;
  readonly cwd: string;
  readonly isTransient: boolean;
  readonly sessionPath: Signal<string | null>;
  readonly sessionId: Signal<string | null>;
  readonly sessionName: Signal<string | null>;
  readonly extensionTitle: Signal<string | null>;
  readonly title: Signal<string>;
  readonly updatedAt: Signal<number>;
  readonly store: Signal<SessionStore | null>;
  readonly coldTimeline: Signal<readonly TimelineItem[]>;
  readonly coldLoading: Signal<boolean>;
  readonly coldError: Signal<string | null>;
  readonly unreadDone: Signal<boolean>;
  readonly hasError: Signal<boolean>;
  readonly awaitingInteraction: Signal<boolean>;
  readonly pendingUiRequest: Signal<PendingExtensionUiRequest | null>;
  readonly draftText: Signal<string>;
  readonly externalDraft: Signal<SessionExternalDraft | null>;
  coldMessages: readonly AgentMessage[] | null;
  externalDraftSeq: number;
  lastUsedAt: number;
  coldLoadSeq: number;
  lastTurnErrored: boolean;
  connectPromise: Promise<SessionStore> | null;
  clientUnsubscribers: Array<() => void>;
}

function summarizePromptTitle(text: string): string {
  const firstLine = text.trim().split(/\r?\n/, 1)[0] ?? "";
  if (firstLine.length === 0) {
    return DEFAULT_NEW_SESSION_TITLE;
  }
  return firstLine.length > 64 ? `${firstLine.slice(0, 61)}...` : firstLine;
}

function workspaceFolderLabel(cwd: string): string {
  const trimmed = cwd.trim().replace(/[\\/]+$/, "");
  if (trimmed.length === 0 || trimmed === ".") {
    return "Workspace";
  }
  const parts = trimmed.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? trimmed;
}

function isStoreBusy(entry: InternalSessionEntry, store: SessionStore): boolean {
  return store.isBusy() || entry.awaitingInteraction() || entry.pendingUiRequest() !== null;
}

function computeEntryStatus(entry: InternalSessionEntry): SessionLiveStatus {
  const store = entry.store();
  if (store) {
    const conn = store.connectionStatus();
    if (conn === "crashed" || store.crash() !== null || entry.hasError()) {
      return "error";
    }
    if (
      conn === "connecting" ||
      store.isRunning() ||
      store.isAborting() ||
      store.isBashRunning() ||
      store.isCompacting() ||
      store.restarting()
    ) {
      return "running";
    }
  } else if (entry.hasError() || entry.coldError() !== null) {
    return "error";
  }

  if (entry.unreadDone()) {
    return "unread_done";
  }
  return "idle";
}

function resolveEntryTimeline(entry: InternalSessionEntry): readonly TimelineItem[] {
  const store = entry.store();
  if (!store) {
    return entry.coldTimeline();
  }
  const liveItems = store.timeline();
  if (store.connectionStatus() === "connecting" && liveItems.length === 0) {
    return entry.coldTimeline();
  }
  return liveItems;
}

/** Creates an isolated multi-session pool with cold history hydration and idle LRU eviction. */
export function createSessionPool(options: SessionPoolOptions): SessionPool {
  const storeFactory = options.createStore ?? createSessionStore;
  const now = options.now ?? (() => Date.now());

  let idSeq = 0;
  let transientSeq = 0;
  let toastSeq = 0;
  let disposed = false;

  const createId = (prefix: string): string => {
    idSeq += 1;
    return `pool-${prefix}-${idSeq}`;
  };

  const entryMap = new Map<string, InternalSessionEntry>();
  const storeOwnerMap = new WeakMap<SessionStore, { current: InternalSessionEntry }>();
  const entryOrder = signal<readonly string[]>([]);
  const activeSessionKey = signal<string | null>(null);
  const maxIdleProcesses = signal<number>(Math.max(1, Math.floor(options.maxIdleProcesses ?? 4)));
  const toasts = signal<readonly PoolToastItem[]>([]);

  function findEntryByKeyOrPath(keyOrPath: string): InternalSessionEntry | undefined {
    const direct = entryMap.get(keyOrPath);
    if (direct) {
      return direct;
    }
    for (const candidate of entryMap.values()) {
      const livePath = candidate.store()?.sessionFile() ?? candidate.sessionPath();
      if (livePath === keyOrPath) {
        return candidate;
      }
    }
    return undefined;
  }

  function buildEntryView(entry: InternalSessionEntry): SessionEntryView {
    const store = entry.store();
    const sessionPath = store?.sessionFile() ?? entry.sessionPath();
    const sessionId = store?.sessionId() ?? entry.sessionId();
    const sessionName = store?.sessionName() ?? entry.sessionName();
    const extensionTitle = store?.extensionTitle() ?? entry.extensionTitle();
    const pendingUiRequest = store?.pendingUiRequest() ?? entry.pendingUiRequest();
    return {
      sessionKey: entry.sessionKey,
      sessionPath,
      sessionId,
      cwd: entry.cwd,
      title: sessionName ?? entry.title(),
      sessionName,
      extensionTitle,
      updatedAt: entry.updatedAt(),
      isHot: store !== null && store.connectionStatus() !== "offline",
      isActive: activeSessionKey() === entry.sessionKey,
      status: computeEntryStatus(entry),
      unreadDone: entry.unreadDone(),
      hasError: entry.hasError() || store?.crash() !== null,
      hasPendingUiRequest: pendingUiRequest !== null,
      pendingUiRequest,
      coldLoading: entry.coldLoading(),
      coldError: entry.coldError(),
      draftText: entry.draftText(),
      externalDraft: entry.externalDraft(),
      timeline: resolveEntryTimeline(entry),
      store,
    };
  }

  const entries = computed<readonly SessionEntryView[]>(() => {
    const keys = entryOrder();
    const views: SessionEntryView[] = [];
    for (const key of keys) {
      const entry = entryMap.get(key);
      if (entry) {
        views.push(buildEntryView(entry));
      }
    }
    return views;
  });

  const activeEntry = computed<SessionEntryView | null>(() => {
    const key = activeSessionKey();
    if (!key) {
      return null;
    }
    const entry = entryMap.get(key);
    return entry ? buildEntryView(entry) : null;
  });

  const activeStore = computed<SessionStore | null>(() => {
    const key = activeSessionKey();
    if (!key) {
      return null;
    }
    return entryMap.get(key)?.store() ?? null;
  });

  const activeTimeline = computed<readonly TimelineItem[]>(() => {
    const key = activeSessionKey();
    if (!key) {
      return [];
    }
    const entry = entryMap.get(key);
    return entry ? resolveEntryTimeline(entry) : [];
  });

  const activeDraft = computed<string>(() => {
    const key = activeSessionKey();
    if (!key) {
      return "";
    }
    return entryMap.get(key)?.draftText() ?? "";
  });

  const activeExternalDraft = computed<SessionExternalDraft | null>(() => {
    const key = activeSessionKey();
    if (!key) {
      return null;
    }
    return entryMap.get(key)?.externalDraft() ?? null;
  });

  const hotCount = computed<number>(() => {
    let count = 0;
    for (const key of entryOrder()) {
      const store = entryMap.get(key)?.store();
      if (store && (store.connectionStatus() === "online" || store.connectionStatus() === "connecting")) {
        count += 1;
      }
    }
    return count;
  });

  const idleHotCount = computed<number>(() => {
    let count = 0;
    for (const key of entryOrder()) {
      const entry = entryMap.get(key);
      const store = entry?.store();
      if (entry && store && store.connectionStatus() === "online" && !isStoreBusy(entry, store)) {
        count += 1;
      }
    }
    return count;
  });

  function clearBackgroundUiToastsForSession(sessionKey: string): void {
    toasts.update((prev) =>
      prev.filter(
        (item) => !(item.kind === "background_ui_request" && item.sourceSessionKey === sessionKey),
      ),
    );
  }

  function pushToastItem(item: PoolToastItem): string {
    toasts.update((prev) => [...prev, item]);
    return item.id;
  }

  function pushNotifyToast(
    message: string,
    notifyType: "info" | "warning" | "error" = "info",
  ): string {
    toastSeq += 1;
    return pushToastItem({
      kind: "notify",
      id: `toast-notify-${toastSeq}`,
      message,
      notifyType,
      createdAtMs: now(),
    });
  }

  function pushExportHtmlToast(filePath: string): string {
    toastSeq += 1;
    return pushToastItem({
      kind: "export_html",
      id: `toast-export-${toastSeq}`,
      filePath,
      createdAtMs: now(),
    });
  }

  function dismissToast(toastId: string): void {
    toasts.update((prev) => prev.filter((item) => item.id !== toastId));
  }

  function detachEntryClientListeners(entry: InternalSessionEntry): void {
    for (const unsub of entry.clientUnsubscribers) {
      unsub();
    }
    entry.clientUnsubscribers = [];
  }

  function snapshotStoreOntoEntry(entry: InternalSessionEntry, store: SessionStore): void {
    const items = store.timeline();
    if (items.length > 0) {
      entry.coldTimeline.set(items);
    }
    const file = store.sessionFile();
    if (file) {
      entry.sessionPath.set(file);
    }
    const id = store.sessionId();
    if (id) {
      entry.sessionId.set(id);
    }
    const name = store.sessionName();
    if (name !== null) {
      entry.sessionName.set(name);
    }
    entry.extensionTitle.set(store.extensionTitle());
  }

  function attachEntryClientListeners(
    ownerRef: { current: InternalSessionEntry },
    client: RpcClient,
  ): void {
    const entry = ownerRef.current;
    detachEntryClientListeners(entry);

    const handleEvent = (event: RpcEvent): void => {
      const target = ownerRef.current;
      switch (event.type) {
        case "agent_start": {
          target.lastUsedAt = now();
          target.lastTurnErrored = false;
          batch(() => {
            target.hasError.set(false);
            target.unreadDone.set(false);
          });
          break;
        }
        case "message_start": {
          if (
            event.message.role === "user" &&
            target.sessionName() === null &&
            target.title() === DEFAULT_NEW_SESSION_TITLE
          ) {
            const firstText = extractMessageText(event.message.content);
            if (firstText.trim().length > 0) {
              target.title.set(summarizePromptTitle(firstText));
            }
          }
          break;
        }
        case "message_end": {
          if (event.message.role === "assistant") {
            target.lastTurnErrored = event.message.stopReason === "error";
          }
          break;
        }
        case "compaction_end": {
          target.lastUsedAt = now();
          void evictIdleProcesses();
          break;
        }
        default:
          break;
      }
    };

    const handleExit = (exit: RpcTransportExit): void => {
      const target = ownerRef.current;
      clearBackgroundUiToastsForSession(target.sessionKey);
      batch(() => {
        target.pendingUiRequest.set(null);
        if (!exit.expected) {
          target.hasError.set(true);
          target.unreadDone.set(false);
        }
      });
    };

    entry.clientUnsubscribers = [client.onEvent(handleEvent), client.onExit(handleExit)];
  }

  function createInternalEntry(params: {
    sessionKey: string;
    cwd: string;
    isTransient: boolean;
    sessionPath: string | null;
    sessionId: string | null;
    sessionName: string | null;
    title: string;
    updatedAt: number;
  }): InternalSessionEntry {
    return {
      sessionKey: params.sessionKey,
      cwd: params.cwd,
      isTransient: params.isTransient,
      sessionPath: signal<string | null>(params.sessionPath),
      sessionId: signal<string | null>(params.sessionId),
      sessionName: signal<string | null>(params.sessionName),
      extensionTitle: signal<string | null>(null),
      title: signal<string>(params.title),
      updatedAt: signal<number>(params.updatedAt),
      store: signal<SessionStore | null>(null),
      coldTimeline: signal<readonly TimelineItem[]>([]),
      coldLoading: signal<boolean>(false),
      coldError: signal<string | null>(null),
      unreadDone: signal<boolean>(false),
      hasError: signal<boolean>(false),
      awaitingInteraction: signal<boolean>(false),
      pendingUiRequest: signal<PendingExtensionUiRequest | null>(null),
      draftText: signal<string>(""),
      externalDraft: signal<SessionExternalDraft | null>(null),
      coldMessages: null,
      externalDraftSeq: 0,
      lastUsedAt: 0,
      coldLoadSeq: 0,
      lastTurnErrored: false,
      connectPromise: null,
      clientUnsubscribers: [],
    };
  }

  function upsertDiscoveredEntry(summary: LocalSessionSummary): InternalSessionEntry {
    const existing = findEntryByKeyOrPath(summary.sessionPath);
    if (existing) {
      batch(() => {
        existing.sessionPath.set(summary.sessionPath);
        if (summary.sessionId !== undefined) {
          existing.sessionId.set(summary.sessionId ?? null);
        }
        if (summary.sessionName !== undefined) {
          existing.sessionName.set(summary.sessionName ?? null);
        }
        existing.title.set(summary.title);
        existing.updatedAt.set(summary.updatedAt);
      });
      return existing;
    }

    const created = createInternalEntry({
      sessionKey: summary.sessionPath,
      cwd: summary.cwd,
      isTransient: false,
      sessionPath: summary.sessionPath,
      sessionId: summary.sessionId ?? null,
      sessionName: summary.sessionName ?? null,
      title: summary.title,
      updatedAt: summary.updatedAt,
    });
    entryMap.set(created.sessionKey, created);
    return created;
  }

  function setDiscoveredSessions(sessions: readonly LocalSessionSummary[]): void {
    const scannedPaths = new Set(sessions.map((s) => s.sessionPath));
    const orderedKeys: string[] = [];
    const seenKeys = new Set<string>();

    // Preserve active transient or still-hot entries not yet represented on disk.
    for (const key of entryOrder()) {
      const entry = entryMap.get(key);
      if (!entry) {
        continue;
      }
      const entryPath = entry.store()?.sessionFile() ?? entry.sessionPath();
      const stillOnDisk = entryPath !== null && scannedPaths.has(entryPath);
      const keepWithoutDisk =
        entry.isTransient || entry.store() !== null || activeSessionKey() === entry.sessionKey;

      if (!stillOnDisk && !keepWithoutDisk) {
        detachEntryClientListeners(entry);
        clearBackgroundUiToastsForSession(entry.sessionKey);
        entryMap.delete(key);
        continue;
      }

      if (!stillOnDisk) {
        orderedKeys.push(entry.sessionKey);
        seenKeys.add(entry.sessionKey);
      }
    }

    for (const summary of sessions) {
      const entry = upsertDiscoveredEntry(summary);
      if (!seenKeys.has(entry.sessionKey)) {
        orderedKeys.push(entry.sessionKey);
        seenKeys.add(entry.sessionKey);
      }
    }

    for (const entry of entryMap.values()) {
      if (!seenKeys.has(entry.sessionKey)) {
        orderedKeys.push(entry.sessionKey);
        seenKeys.add(entry.sessionKey);
      }
    }

    entryOrder.set(orderedKeys);
  }

  async function hydrateColdHistory(entry: InternalSessionEntry): Promise<void> {
    const path = entry.sessionPath();
    if (!path || !options.readSessionMessages || entry.store() !== null) {
      return;
    }

    entry.coldLoadSeq += 1;
    const seq = entry.coldLoadSeq;
    batch(() => {
      entry.coldLoading.set(true);
      entry.coldError.set(null);
    });

    try {
      const messages = await options.readSessionMessages(path);
      if (disposed || seq !== entry.coldLoadSeq || entry.store() !== null) {
        return;
      }
      entry.coldMessages = messages;
      const replayed = replayMessagesToTimeline(messages, createId);
      entry.coldTimeline.set(replayed);
    } catch (err) {
      if (disposed || seq !== entry.coldLoadSeq || entry.store() !== null) {
        return;
      }
      entry.coldError.set(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === entry.coldLoadSeq) {
        entry.coldLoading.set(false);
      }
    }
  }

  async function selectSession(target: string | LocalSessionSummary): Promise<SessionEntryView> {
    let entry: InternalSessionEntry | undefined;
    if (typeof target === "string") {
      entry = findEntryByKeyOrPath(target);
      if (!entry) {
        throw new Error(`Unknown session: ${target}`);
      }
    } else {
      entry = upsertDiscoveredEntry(target);
      if (!entryOrder().includes(entry.sessionKey)) {
        entryOrder.update((prev) => [...prev, entry!.sessionKey]);
      }
    }

    entry.lastUsedAt = now();
    clearBackgroundUiToastsForSession(entry.sessionKey);
    batch(() => {
      activeSessionKey.set(entry.sessionKey);
      entry.unreadDone.set(false);
      const store = entry.store();
      if (!store || (store.connectionStatus() !== "crashed" && store.crash() === null)) {
        entry.hasError.set(false);
      }
    });

    if (entry.store() === null) {
      await hydrateColdHistory(entry);
    }

    return buildEntryView(entry);
  }

  function handleOwnerPendingUiChange(
    owner: InternalSessionEntry,
    request: PendingExtensionUiRequest | null,
  ): void {
    clearBackgroundUiToastsForSession(owner.sessionKey);
    owner.pendingUiRequest.set(request);

    if (request === null) {
      owner.lastUsedAt = now();
      void evictIdleProcesses();
      return;
    }

    if (activeSessionKey() !== owner.sessionKey) {
      toastSeq += 1;
      const sourceTitle = owner.store()?.sessionName() ?? owner.sessionName() ?? owner.title();
      pushToastItem({
        kind: "background_ui_request",
        id: `toast-bg-ui-${toastSeq}`,
        requestId: request.id,
        sourceSessionKey: owner.sessionKey,
        sourceSessionTitle: sourceTitle,
        workspaceName: workspaceFolderLabel(owner.cwd),
        title: request.title,
        method: request.method,
        expiresAtMs: request.expiresAtMs,
        createdAtMs: now(),
      });
    }
  }

  async function ensureHot(sessionKey: string): Promise<SessionStore> {
    if (disposed) {
      throw new Error("SessionPool has been disposed");
    }

    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      throw new Error(`Unknown session: ${sessionKey}`);
    }

    entry.lastUsedAt = now();
    entry.unreadDone.set(false);

    if (entry.connectPromise) {
      return entry.connectPromise;
    }

    const existingStore = entry.store();
    if (existingStore) {
      const status = existingStore.connectionStatus();
      if (status === "online" || status === "connecting" || status === "crashed") {
        return existingStore;
      }
    }

    const ownerRef: { current: InternalSessionEntry } = { current: entry };

    const wrappedFactory = async (params: SessionConnectorParams): Promise<RpcClient> => {
      const target = ownerRef.current;
      const client = await options.createClient({
        cwd: params.cwd,
        sessionPath: params.sessionPath ?? target.sessionPath(),
      });
      attachEntryClientListeners(ownerRef, client);
      return client;
    };

    const store = existingStore ?? storeFactory({
      initialCwd: entry.cwd,
      clientFactory: wrappedFactory,
      onActivity: () => {
        ownerRef.current.lastUsedAt = now();
      },
      onSessionInfoChanged: (name) => {
        ownerRef.current.sessionName.set(name);
      },
      onExtensionNotify: (notice: ExtensionNotifyPayload) => {
        const target = ownerRef.current;
        pushToastItem({
          kind: "notify",
          id: notice.id,
          message: notice.message,
          notifyType: notice.notifyType,
          sourceSessionKey: target.sessionKey,
          sourceSessionTitle: target.store()?.sessionName() ?? target.sessionName() ?? target.title(),
          createdAtMs: now(),
        });
      },
      onPendingUiRequestChange: (request) => {
        handleOwnerPendingUiChange(ownerRef.current, request);
      },
      onExtensionSetEditorText: (text) => {
        applyExternalDraft(ownerRef.current.sessionKey, text);
      },
      onExtensionTitleChange: (title) => {
        ownerRef.current.extensionTitle.set(title);
      },
      onCrash: () => {
        const target = ownerRef.current;
        clearBackgroundUiToastsForSession(target.sessionKey);
        batch(() => {
          target.pendingUiRequest.set(null);
          target.hasError.set(true);
          target.unreadDone.set(false);
        });
      },
      onStreamingFinished: (info) => {
        const target = ownerRef.current;
        const ts = now();
        target.lastUsedAt = ts;
        target.updatedAt.set(ts);
        if (target.lastTurnErrored) {
          target.hasError.set(true);
          target.unreadDone.set(false);
        } else if (!info.aborted && activeSessionKey() !== target.sessionKey) {
          target.unreadDone.set(true);
        }
        void evictIdleProcesses();
      },
    });

    storeOwnerMap.set(store, ownerRef);

    if (!existingStore && entry.coldMessages) {
      store.hydrateColdMessages(entry.coldMessages, {
        sessionId: entry.sessionId(),
        sessionFile: entry.sessionPath(),
        sessionName: entry.sessionName(),
      });
    }

    batch(() => {
      entry.store.set(store);
      entry.hasError.set(false);
      entry.coldError.set(null);
    });

    let connectTask: Promise<SessionStore> | null = null;
    connectTask = (async (): Promise<SessionStore> => {
      try {
        await store.connect(wrappedFactory, false);
        const target = ownerRef.current;
        if (disposed) {
          detachEntryClientListeners(target);
          await store.dispose().catch(() => {});
          throw new Error("SessionPool disposed during connect");
        }
        batch(() => {
          if (store.sessionId()) {
            target.sessionId.set(store.sessionId());
          }
          if (store.sessionFile()) {
            target.sessionPath.set(store.sessionFile());
          }
          if (store.sessionName() !== null) {
            target.sessionName.set(store.sessionName());
          }
          target.extensionTitle.set(store.extensionTitle());
          target.pendingUiRequest.set(store.pendingUiRequest());
          target.lastUsedAt = now();
        });
        await evictIdleProcesses();
        return store;
      } catch (err) {
        ownerRef.current.hasError.set(true);
        throw err;
      } finally {
        if (connectTask && ownerRef.current.connectPromise === connectTask) {
          ownerRef.current.connectPromise = null;
        }
      }
    })();

    entry.connectPromise = connectTask;
    return connectTask;
  }

  async function restartSession(sessionKey: string): Promise<void> {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      throw new Error(`Unknown session: ${sessionKey}`);
    }
    const existing = entry.store();
    if (existing) {
      await existing.restartSession();
      return;
    }
    await ensureHot(entry.sessionKey);
  }

  async function createNewSession(
    cwd: string,
    newOptions: CreateNewSessionOptions = {},
  ): Promise<SessionEntryView> {
    const trimmedCwd = cwd.trim();
    if (trimmedCwd.length === 0) {
      throw new Error("Cannot create session with empty cwd");
    }

    transientSeq += 1;
    const sessionKey = `transient:${transientSeq}`;
    const ts = now();
    const entry = createInternalEntry({
      sessionKey,
      cwd: trimmedCwd,
      isTransient: true,
      sessionPath: null,
      sessionId: null,
      sessionName: null,
      title: DEFAULT_NEW_SESSION_TITLE,
      updatedAt: ts,
    });
    entry.lastUsedAt = ts;

    entryMap.set(sessionKey, entry);
    batch(() => {
      entryOrder.update((prev) => [sessionKey, ...prev]);
      activeSessionKey.set(sessionKey);
    });

    if (newOptions.spawn !== false) {
      await ensureHot(sessionKey);
    }

    return buildEntryView(entry);
  }

  function prepareForSubmission(entry: InternalSessionEntry, text: string): void {
    entry.lastUsedAt = now();
    entry.lastTurnErrored = false;
    batch(() => {
      entry.unreadDone.set(false);
      entry.hasError.set(false);
      if (
        text.length > 0 &&
        entry.sessionName() === null &&
        entry.title() === DEFAULT_NEW_SESSION_TITLE
      ) {
        entry.title.set(summarizePromptTitle(text));
      }
    });
  }

  function clearDraftIfUnchanged(entry: InternalSessionEntry, externalSeqBefore: number): void {
    if (entry.externalDraftSeq === externalSeqBefore) {
      entry.draftText.set("");
    }
  }

  async function sendPrompt(
    sessionKey: string,
    text: string,
    images?: readonly ImageContent[],
  ): Promise<boolean> {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      throw new Error(`Unknown session: ${sessionKey}`);
    }
    const trimmed = text.trim();
    if (trimmed.length === 0 && (!images || images.length === 0)) {
      return false;
    }

    const externalSeqBefore = entry.externalDraftSeq;
    const store = await ensureHot(entry.sessionKey);
    prepareForSubmission(entry, trimmed);
    const ok = await store.sendPrompt(trimmed, images);
    if (ok) {
      clearDraftIfUnchanged(entry, externalSeqBefore);
    }
    return ok;
  }

  async function sendSteer(
    sessionKey: string,
    text: string,
    images?: readonly ImageContent[],
  ): Promise<boolean> {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      throw new Error(`Unknown session: ${sessionKey}`);
    }
    const trimmed = text.trim();
    if (trimmed.length === 0 && (!images || images.length === 0)) {
      return false;
    }

    const externalSeqBefore = entry.externalDraftSeq;
    const store = await ensureHot(entry.sessionKey);
    prepareForSubmission(entry, trimmed);
    const ok = await store.sendSteer(trimmed, images);
    if (ok) {
      clearDraftIfUnchanged(entry, externalSeqBefore);
    }
    return ok;
  }

  async function sendFollowUp(
    sessionKey: string,
    text: string,
    images?: readonly ImageContent[],
  ): Promise<boolean> {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      throw new Error(`Unknown session: ${sessionKey}`);
    }
    const trimmed = text.trim();
    if (trimmed.length === 0 && (!images || images.length === 0)) {
      return false;
    }

    const externalSeqBefore = entry.externalDraftSeq;
    const store = await ensureHot(entry.sessionKey);
    prepareForSubmission(entry, trimmed);
    const ok = await store.sendFollowUp(trimmed, images);
    if (ok) {
      clearDraftIfUnchanged(entry, externalSeqBefore);
    }
    return ok;
  }

  async function runBash(
    sessionKey: string,
    command: string,
    excludeFromContext = false,
  ): Promise<boolean> {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      throw new Error(`Unknown session: ${sessionKey}`);
    }
    const trimmed = command.trim();
    if (trimmed.length === 0) {
      return false;
    }

    const externalSeqBefore = entry.externalDraftSeq;
    const store = await ensureHot(entry.sessionKey);
    entry.lastUsedAt = now();
    entry.unreadDone.set(false);
    const ok = await store.runBash(trimmed, excludeFromContext);
    if (ok) {
      clearDraftIfUnchanged(entry, externalSeqBefore);
    }
    return ok;
  }

  async function respondExtensionUi(
    sessionKey: string,
    id: string,
    answer: ExtensionUiAnswer,
  ): Promise<boolean> {
    const entry = findEntryByKeyOrPath(sessionKey);
    const store = entry?.store();
    if (!entry || !store) {
      return false;
    }
    const ok = await store.respondExtensionUi(id, answer);
    if (ok) {
      clearBackgroundUiToastsForSession(entry.sessionKey);
      entry.pendingUiRequest.set(store.pendingUiRequest());
    }
    return ok;
  }

  function cancelExtensionUi(sessionKey: string, id: string): Promise<boolean> {
    return respondExtensionUi(sessionKey, id, { kind: "cancelled" });
  }

  async function getTree(
    sessionKey: string,
  ): Promise<{ tree: SessionTreeNode[]; leafId: string | null }> {
    const store = await ensureHot(sessionKey);
    return store.getTree();
  }

  async function getForkMessages(sessionKey: string): Promise<ForkMessageItem[]> {
    const store = await ensureHot(sessionKey);
    return store.getForkMessages();
  }

  function promoteReplacedSession(
    previousEntry: InternalSessionEntry,
    store: SessionStore,
    oldSessionPath: string | null,
    oldSnapshot: {
      timeline: readonly TimelineItem[];
      sessionId: string | null;
      sessionName: string | null;
      title: string;
      updatedAt: number;
    },
  ): InternalSessionEntry {
    const newPath = store.sessionFile();
    const newId = store.sessionId();
    const newName = store.sessionName();
    const ts = now();

    // If the replacement landed in a distinct session file, keep the original session in the sidebar as cold.
    if (oldSessionPath && newPath !== oldSessionPath) {
      transientSeq += 1;
      const nextKey = newPath ?? `transient:${transientSeq}`;
      const existingTarget = entryMap.get(nextKey);
      const nextEntry =
        existingTarget ??
        createInternalEntry({
          sessionKey: nextKey,
          cwd: previousEntry.cwd,
          isTransient: newPath === null,
          sessionPath: newPath,
          sessionId: newId,
          sessionName: newName,
          title: newName ?? oldSnapshot.title,
          updatedAt: ts,
        });

      const ownerRef = storeOwnerMap.get(store);
      if (ownerRef) {
        ownerRef.current = nextEntry;
      }

      batch(() => {
        previousEntry.store.set(null);
        previousEntry.sessionPath.set(oldSessionPath);
        previousEntry.sessionId.set(oldSnapshot.sessionId);
        previousEntry.sessionName.set(oldSnapshot.sessionName);
        previousEntry.title.set(oldSnapshot.title);
        previousEntry.updatedAt.set(oldSnapshot.updatedAt);
        if (oldSnapshot.timeline.length > 0) {
          previousEntry.coldTimeline.set(oldSnapshot.timeline);
        }
        previousEntry.clientUnsubscribers = [];
        previousEntry.pendingUiRequest.set(null);

        nextEntry.sessionPath.set(newPath);
        nextEntry.sessionId.set(newId);
        nextEntry.sessionName.set(newName);
        nextEntry.title.set(newName ?? oldSnapshot.title);
        nextEntry.updatedAt.set(ts);
        nextEntry.lastUsedAt = ts;
        nextEntry.unreadDone.set(false);
        nextEntry.hasError.set(false);
        nextEntry.store.set(store);
        entryMap.set(nextKey, nextEntry);
        if (!entryOrder().includes(nextKey)) {
          entryOrder.update((prev) => [nextKey, ...prev]);
        }
        activeSessionKey.set(nextKey);
      });

      return nextEntry;
    }

    batch(() => {
      if (newPath) {
        previousEntry.sessionPath.set(newPath);
      }
      if (newId) {
        previousEntry.sessionId.set(newId);
      }
      previousEntry.sessionName.set(newName);
      previousEntry.updatedAt.set(ts);
      previousEntry.lastUsedAt = ts;
    });
    return previousEntry;
  }

  async function forkSession(
    sessionKey: string,
    entryId: string,
  ): Promise<{ text: string; cancelled: boolean; newSessionKey: string }> {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      throw new Error(`Unknown session: ${sessionKey}`);
    }
    const store = await ensureHot(entry.sessionKey);
    const oldSessionPath = store.sessionFile() ?? entry.sessionPath();
    const oldSnapshot = {
      timeline: store.timeline(),
      sessionId: store.sessionId() ?? entry.sessionId(),
      sessionName: store.sessionName() ?? entry.sessionName(),
      title: entry.title(),
      updatedAt: entry.updatedAt(),
    };

    const res = await store.fork(entryId);
    if (res.cancelled) {
      return { text: res.text, cancelled: true, newSessionKey: entry.sessionKey };
    }

    const activeAfter = promoteReplacedSession(entry, store, oldSessionPath, oldSnapshot);
    if (res.text.length > 0) {
      applyExternalDraft(activeAfter.sessionKey, res.text);
    }
    return { text: res.text, cancelled: false, newSessionKey: activeAfter.sessionKey };
  }

  async function cloneSession(
    sessionKey: string,
  ): Promise<{ cancelled: boolean; newSessionKey: string }> {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      throw new Error(`Unknown session: ${sessionKey}`);
    }
    const store = await ensureHot(entry.sessionKey);
    const oldSessionPath = store.sessionFile() ?? entry.sessionPath();
    const oldSnapshot = {
      timeline: store.timeline(),
      sessionId: store.sessionId() ?? entry.sessionId(),
      sessionName: store.sessionName() ?? entry.sessionName(),
      title: entry.title(),
      updatedAt: entry.updatedAt(),
    };

    const res = await store.clone();
    if (res.cancelled) {
      return { cancelled: true, newSessionKey: entry.sessionKey };
    }

    const activeAfter = promoteReplacedSession(entry, store, oldSessionPath, oldSnapshot);
    return { cancelled: false, newSessionKey: activeAfter.sessionKey };
  }

  async function exportSessionHtml(
    sessionKey: string,
    outputPath?: string,
  ): Promise<{ path: string }> {
    const store = await ensureHot(sessionKey);
    return store.exportHtml(outputPath);
  }

  function touchSession(sessionKey: string): void {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      return;
    }
    entry.lastUsedAt = now();
  }

  function getDraft(sessionKey: string): string {
    return findEntryByKeyOrPath(sessionKey)?.draftText() ?? "";
  }

  function setDraft(sessionKey: string, text: string): void {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry || entry.draftText() === text) {
      return;
    }
    entry.draftText.set(text);
  }

  function applyExternalDraft(sessionKey: string, text: string): void {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      return;
    }
    entry.externalDraftSeq += 1;
    const seq = entry.externalDraftSeq;
    batch(() => {
      entry.draftText.set(text);
      entry.externalDraft.set({ version: seq, text });
    });
  }

  function setAwaitingInteraction(sessionKey: string, awaiting: boolean): void {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      return;
    }
    entry.awaitingInteraction.set(awaiting);
    if (!awaiting) {
      entry.lastUsedAt = now();
      void evictIdleProcesses();
    }
  }

  async function evictIdleProcesses(): Promise<readonly string[]> {
    const limit = maxIdleProcesses();
    const idleEntries: InternalSessionEntry[] = [];

    for (const key of entryOrder()) {
      const entry = entryMap.get(key);
      const store = entry?.store();
      if (entry && store && store.connectionStatus() === "online" && !isStoreBusy(entry, store)) {
        idleEntries.push(entry);
      }
    }

    if (idleEntries.length <= limit) {
      return [];
    }

    const activeKey = activeSessionKey();
    // Sort oldest lastUsedAt first; keep the active session out of eviction ahead of peers.
    idleEntries.sort((a, b) => {
      if (a.sessionKey === activeKey && b.sessionKey !== activeKey) return 1;
      if (b.sessionKey === activeKey && a.sessionKey !== activeKey) return -1;
      return a.lastUsedAt - b.lastUsedAt;
    });

    const toEvictCount = idleEntries.length - limit;
    const victims = idleEntries.slice(0, toEvictCount);
    const evictedKeys: string[] = [];

    await Promise.all(
      victims.map(async (victim) => {
        if (victim.sessionKey === activeKey && idleEntries.length > victims.length) {
          return;
        }
        const store = victim.store();
        if (!store) {
          return;
        }
        snapshotStoreOntoEntry(victim, store);
        detachEntryClientListeners(victim);
        clearBackgroundUiToastsForSession(victim.sessionKey);
        victim.store.set(null);
        evictedKeys.push(victim.sessionKey);
        await store.dispose().catch(() => {});
      }),
    );

    return evictedKeys;
  }

  async function setMaxIdleProcesses(limit: number): Promise<void> {
    const clamped = Math.max(1, Math.floor(limit));
    maxIdleProcesses.set(clamped);
    await evictIdleProcesses();
  }

  function pickFallbackKey(deletedKey: string, orderedKeys?: readonly string[]): string | null {
    const list = orderedKeys ? [...orderedKeys] : [...entryOrder()];
    const idx = list.indexOf(deletedKey);
    if (idx !== -1) {
      if (idx + 1 < list.length) {
        return list[idx + 1] ?? null;
      }
      if (idx - 1 >= 0) {
        return list[idx - 1] ?? null;
      }
    }
    for (const key of entryOrder()) {
      if (key !== deletedKey && entryMap.has(key)) {
        return key;
      }
    }
    return null;
  }

  async function deleteSession(
    sessionKey: string,
    orderedKeys?: readonly string[],
  ): Promise<string | null> {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      return activeSessionKey();
    }

    const wasActive = activeSessionKey() === entry.sessionKey;
    const fallbackKey = wasActive ? pickFallbackKey(entry.sessionKey, orderedKeys) : activeSessionKey();

    const diskPath = entry.store()?.sessionFile() ?? entry.sessionPath();
    if (diskPath && options.trashSession) {
      await options.trashSession(diskPath);
    }

    const store = entry.store();
    detachEntryClientListeners(entry);
    clearBackgroundUiToastsForSession(entry.sessionKey);
    entry.store.set(null);
    entryMap.delete(entry.sessionKey);
    entryOrder.update((prev) => prev.filter((k) => k !== entry.sessionKey));

    if (store) {
      await store.dispose().catch(() => {});
    }

    if (!wasActive) {
      return activeSessionKey();
    }

    if (fallbackKey && entryMap.has(fallbackKey)) {
      await selectSession(fallbackKey);
      return fallbackKey;
    }

    activeSessionKey.set(null);
    return null;
  }

  async function disposeSession(sessionKey: string): Promise<void> {
    const entry = findEntryByKeyOrPath(sessionKey);
    if (!entry) {
      return;
    }
    const store = entry.store();
    if (!store) {
      return;
    }
    snapshotStoreOntoEntry(entry, store);
    detachEntryClientListeners(entry);
    clearBackgroundUiToastsForSession(entry.sessionKey);
    entry.store.set(null);
    await store.dispose().catch(() => {});
  }

  async function disposeAll(): Promise<void> {
    disposed = true;
    const stores: SessionStore[] = [];
    for (const entry of entryMap.values()) {
      const store = entry.store();
      detachEntryClientListeners(entry);
      clearBackgroundUiToastsForSession(entry.sessionKey);
      entry.pendingUiRequest.set(null);
      if (store) {
        snapshotStoreOntoEntry(entry, store);
        entry.store.set(null);
        stores.push(store);
      }
    }
    await Promise.all(stores.map((s) => s.dispose().catch(() => {})));
  }

  return {
    activeSessionKey,
    activeEntry,
    activeStore,
    activeTimeline,
    activeDraft,
    activeExternalDraft,
    entries,
    toasts,
    hotCount,
    idleHotCount,
    maxIdleProcesses,
    getEntry(sessionKey: string): SessionEntryView | null {
      const entry = findEntryByKeyOrPath(sessionKey);
      return entry ? buildEntryView(entry) : null;
    },
    getStatus(sessionKey: string): SessionLiveStatus {
      const entry = findEntryByKeyOrPath(sessionKey);
      return entry ? computeEntryStatus(entry) : "idle";
    },
    getDraft,
    setDraft,
    applyExternalDraft,
    pushNotifyToast,
    pushExportHtmlToast,
    dismissToast,
    setDiscoveredSessions,
    selectSession,
    createNewSession,
    ensureHot,
    restartSession,
    sendPrompt,
    sendSteer,
    sendFollowUp,
    runBash,
    respondExtensionUi,
    cancelExtensionUi,
    getTree,
    getForkMessages,
    forkSession,
    cloneSession,
    exportSessionHtml,
    touchSession,
    setAwaitingInteraction,
    setMaxIdleProcesses,
    evictIdleProcesses,
    deleteSession,
    disposeSession,
    disposeAll,
  };
}
