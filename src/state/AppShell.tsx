import { cleanup, computed, keymap, signal, Text, View } from "nsh";
import { Application, Menu } from "nsh/desktop";
import {
  PiBridge,
  type DesktopConfig,
  type LocalSessionScanResult,
  type LocalSessionSummary as NativeLocalSessionSummary,
  type PickedImageFile,
  type PiDiscoveryResult,
  type RpcExitEvent,
  type RpcStderrLineEvent,
  type RpcStdoutLineEvent,
  type StartedRpcProcess,
  type StartRpcProcessOptions,
  type ThemeMode,
} from "pi-desktop-native";
import {
  ChatComposer,
  MessageTimeline,
  type ComposerDroppedImage,
} from "../components/chat";
import {
  ExtensionStatusBar,
  ExtensionUiPrompt,
  ExtensionWidgetStack,
  ToastOverlay,
  type ToastItem,
} from "../components/extension";
import { DesktopSplitLayout, TitleBar } from "../components/layout";
import {
  CrashRecoveryBanner,
  NoModelsNotice,
  OnboardingView,
  StderrDrawer,
  type DevLocalCliInfo,
} from "../components/recovery";
import { SettingsDialog, type SaveCliConfigRequest } from "../components/settings";
import {
  WorkspaceSidebar,
  type SidebarSessionItem,
  type SidebarWorkspaceGroup,
} from "../components/sidebar";
import { StatsBar } from "../components/StatsBar";
import { SessionHeader } from "../components/topbar";
import { SessionTreeDrawer } from "../components/tree";
import { createPiBridgeTransport, RpcClient } from "../rpc/client";
import type {
  AgentMessage,
  ImageContent,
  SessionTreeNode,
  ThinkingLevel,
} from "../rpc/types";
import { applyThemeMode } from "../theme";
import {
  createDesktopConfig,
  normalizeWorkspacePath,
} from "./desktopConfig";
import {
  createSessionPool,
  type LocalSessionSummary,
  type PoolToastItem,
  type SessionEntryView,
} from "./sessionPool";
import type { ExtensionUiAnswer } from "./types";

const SHUTDOWN_TIMEOUT_MS = 3000;
const WORKSPACE_FILE_SEARCH_LIMIT = 50;

/**
 * Native bridge surface consumed by `App`, satisfied by `PiBridge` and injectable in tests.
 */
export interface AppNativeBridge {
  onDiscovery(listener: (result: PiDiscoveryResult) => void): () => void;
  discoverPi(customPath?: string | null): Promise<PiDiscoveryResult>;
  getInitialCwd(): Promise<string>;
  detectDevLocalCli(): Promise<PiDiscoveryResult>;
  pickPiExecutable(): Promise<string | null>;
  startRpcProcess(options: StartRpcProcessOptions): Promise<StartedRpcProcess>;
  sendRpcLine(processId: string, line: string): Promise<void>;
  stopRpcProcess(processId: string, timeoutMs?: number | null): Promise<void>;
  stopAllRpcProcesses(timeoutMs?: number | null): Promise<void>;
  onRpcStdoutLine(listener: (event: RpcStdoutLineEvent) => void): () => void;
  onRpcStderrLine(listener: (event: RpcStderrLineEvent) => void): () => void;
  onRpcExit(listener: (event: RpcExitEvent) => void): () => void;
  loadDesktopConfig(): Promise<DesktopConfig>;
  saveDesktopConfig(config: DesktopConfig): Promise<void>;
  pickWorkspaceDirectory(): Promise<string | null>;
  scanLocalSessions(): Promise<LocalSessionScanResult>;
  readSessionMessages(sessionPath: string): Promise<string>;
  deleteSessionToTrash(sessionPath: string): Promise<void>;
  listWorkspaceFiles(cwd: string, query?: string | null, limit?: number | null): Promise<string[]>;
  pickImageFiles(): Promise<PickedImageFile[]>;
  readImageFile(path: string): Promise<PickedImageFile>;
  pickExportHtmlPath(defaultFileName?: string | null): Promise<string | null>;
  revealInFileManager(path: string): Promise<void>;
}

export interface AppProps {
  bridge?: AppNativeBridge;
}

/**
 * Gracefully stops all active `pi --mode rpc` subprocesses with bounded timeout.
 */
export function stopAllProcessesGracefully(bridge: AppNativeBridge = PiBridge): Promise<void> {
  return bridge.stopAllRpcProcesses(SHUTDOWN_TIMEOUT_MS).catch(() => {});
}

function formatProcessLabel(res: PiDiscoveryResult | null): string {
  if (!res || !res.path) {
    return "pi --mode rpc";
  }
  const versionPart = res.version ? `v${res.version}` : "unknown version";
  return `${res.path} (${versionPart}, ${res.source})`;
}

function workspaceComparisonKey(cwd: string): string {
  const normalized = normalizeWorkspacePath(cwd);
  if (/^[A-Za-z]:/.test(normalized)) {
    return normalized.replace(/\//g, "\\").toLowerCase();
  }
  return normalized;
}

function folderNameFromPath(cwd: string): string {
  const normalized = normalizeWorkspacePath(cwd);
  if (normalized.length === 0 || normalized === ".") {
    return "Workspace";
  }
  const trimmed = normalized.replace(/[\\/]+$/, "");
  if (trimmed.length === 0) {
    return normalized;
  }
  const segments = trimmed.split(/[\\/]/).filter((part) => part.length > 0);
  return segments[segments.length - 1] ?? normalized;
}

function toPoolSessionSummary(nativeItem: NativeLocalSessionSummary): LocalSessionSummary {
  const customName = nativeItem.sessionName?.trim() ?? "";
  const preview = nativeItem.firstUserMessage?.trim() ?? "";
  const title =
    customName.length > 0
      ? customName
      : preview.length > 0
        ? preview
        : `Session ${nativeItem.sessionId.slice(0, 8)}`;

  return {
    sessionPath: nativeItem.sessionPath,
    sessionId: nativeItem.sessionId,
    cwd: nativeItem.cwd,
    title,
    sessionName: customName.length > 0 ? customName : null,
    updatedAt: nativeItem.updatedAtMs,
    messageCount: nativeItem.messageCount,
  };
}

function toComposerImage(file: PickedImageFile): ComposerDroppedImage {
  return {
    type: "image",
    data: file.dataBase64,
    mimeType: file.mimeType,
    fileName: file.fileName,
  };
}

function toUiToastItem(item: PoolToastItem): ToastItem {
  switch (item.kind) {
    case "notify":
      return {
        kind: "notify",
        id: item.id,
        notifyType: item.notifyType,
        title: item.sourceSessionTitle,
        message: item.message,
      };
    case "background_ui_request":
      return {
        kind: "background_ui",
        id: item.id,
        requestId: item.requestId,
        sourceSessionKey: item.sourceSessionKey,
        sourceSessionTitle: item.sourceSessionTitle,
        workspaceName: item.workspaceName,
        requestTitle: item.title,
        method: item.method,
      };
    case "export_html":
      return {
        kind: "export_html",
        id: item.id,
        filePath: item.filePath,
      };
  }
}

/**
 * Root Pi Desktop M3 application shell wiring `PiBridge`, `DesktopConfig`, `SessionPool`,
 * split layout, workspace sidebar, rich chat composer/timeline, extension UI, tree/fork/export,
 * settings/themes, and native menus/shortcuts.
 */
export function App(props: AppProps = {}) {
  const bridge = props.bridge ?? PiBridge;
  const discovery = signal<PiDiscoveryResult | null>(null);
  const discoveryBusy = signal(true);
  const devLocalCli = signal<DevLocalCliInfo | null>(null);
  const initialCwd = signal<string>(".");
  const stderrOpen = signal(false);
  const sessionsLoading = signal(false);
  const sessionsScanError = signal<string | null>(null);
  const scannedPreviewByPath = signal<Record<string, string>>({});
  const hiddenWorkspaceKeys = signal<readonly string[]>([]);
  const sidebarSearchFocusSignal = signal(0);
  const blankDraftText = signal("");

  const settingsOpen = signal(false);
  const treeDrawerOpen = signal(false);
  const treeNodes = signal<readonly SessionTreeNode[]>([]);
  const treeLeafId = signal<string | null>(null);
  const treeForkableIds = signal<readonly string[]>([]);
  const treeLoading = signal(false);
  const treeError = signal<string | null>(null);
  const forkingEntryId = signal<string | null>(null);
  const cloningSession = signal(false);
  const exportingHtml = signal(false);

  applyThemeMode("system");

  const desktopConfig = createDesktopConfig({
    storage: {
      loadDesktopConfig: () => bridge.loadDesktopConfig(),
      saveDesktopConfig: (data) =>
        bridge.saveDesktopConfig({
          workspaces: [...data.workspaces],
          activeWorkspace: data.activeWorkspace,
          sidebarWidth: data.sidebarWidth,
          sidebarCollapsed: data.sidebarCollapsed,
          customPiPath: data.customPiPath,
          extraPiArgs: [...data.extraPiArgs],
          themeMode: data.themeMode,
          lastSessionPath: data.lastSessionPath,
          maxIdleProcesses: data.maxIdleProcesses,
        }),
    },
  });

  const sessionPool = createSessionPool({
    maxIdleProcesses: desktopConfig.maxIdleProcesses(),
    async readSessionMessages(sessionPath) {
      const raw = await bridge.readSessionMessages(sessionPath);
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as AgentMessage[]) : [];
    },
    trashSession: (sessionPath) => bridge.deleteSessionToTrash(sessionPath),
    async createClient(params) {
      const extraArgs = desktopConfig.extraPiArgs();
      const started = await bridge.startRpcProcess({
        cwd: params.cwd,
        piPath: desktopConfig.customPiPath() ?? discovery()?.path ?? null,
        sessionPath: params.sessionPath ?? null,
        extraArgs: extraArgs.length > 0 ? [...extraArgs] : null,
      });
      return new RpcClient(createPiBridgeTransport(bridge, started.processId));
    },
  });

  const stopDiscoveryListener = bridge.onDiscovery((result) => {
    discovery.set(result);
  });

  const shutdownAll = async (): Promise<void> => {
    await desktopConfig.flush().catch(() => {});
    await sessionPool.disposeAll().catch(() => {});
    await stopAllProcessesGracefully(bridge);
  };

  const stopQuitListener = Application.on("quit", shutdownAll);

  const activeStore = computed(() => sessionPool.activeStore());
  const activeEntry = computed(() => sessionPool.activeEntry());

  const activeWorkspaceCwd = computed<string | null>(() => {
    const active = desktopConfig.activeWorkspace();
    if (active) {
      return active;
    }
    const entry = activeEntry();
    if (entry && entry.cwd.trim().length > 0) {
      return entry.cwd;
    }
    const fallback = desktopConfig.workspaces()[0];
    if (fallback) {
      return fallback;
    }
    const cwd = initialCwd();
    return cwd && cwd !== "." ? cwd : null;
  });

  const sidebarWorkspaces = computed<readonly SidebarWorkspaceGroup[]>(() => {
    const hidden = new Set(hiddenWorkspaceKeys());
    const orderedCwds: string[] = [];
    const seenKeys = new Set<string>();

    const registerWorkspace = (rawCwd: string) => {
      const normalized = normalizeWorkspacePath(rawCwd);
      if (normalized.length === 0) {
        return;
      }
      const key = workspaceComparisonKey(normalized);
      if (hidden.has(key) || seenKeys.has(key)) {
        return;
      }
      seenKeys.add(key);
      orderedCwds.push(normalized);
    };

    for (const pinned of desktopConfig.workspaces()) {
      registerWorkspace(pinned);
    }
    for (const entry of sessionPool.entries()) {
      if (entry.cwd.trim().length > 0) {
        registerWorkspace(entry.cwd);
      }
    }
    if (orderedCwds.length === 0) {
      const fallback = activeWorkspaceCwd() ?? initialCwd();
      if (fallback && fallback.trim().length > 0) {
        registerWorkspace(fallback);
      }
    }

    const previews = scannedPreviewByPath();
    const sessionsByWorkspace = new Map<string, SidebarSessionItem[]>();
    for (const entry of sessionPool.entries()) {
      const wsKey = workspaceComparisonKey(entry.cwd || initialCwd());
      const list = sessionsByWorkspace.get(wsKey) ?? [];
      list.push({
        sessionKey: entry.sessionKey,
        sessionPath: entry.sessionPath,
        sessionId: entry.sessionId,
        cwd: entry.cwd,
        title: entry.title,
        sessionName: entry.sessionName,
        firstMessagePreview: entry.sessionPath ? previews[entry.sessionPath] ?? null : null,
        updatedAtMs: entry.updatedAt,
        status: entry.status,
        isHot: entry.isHot,
        isActive: entry.isActive,
        hasPendingUiRequest: entry.hasPendingUiRequest,
      });
      sessionsByWorkspace.set(wsKey, list);
    }

    const activeKey = activeWorkspaceCwd()
      ? workspaceComparisonKey(activeWorkspaceCwd()!)
      : null;

    return orderedCwds.map((cwd) => {
      const wsKey = workspaceComparisonKey(cwd);
      const sessions = [...(sessionsByWorkspace.get(wsKey) ?? [])].sort(
        (a, b) => b.updatedAtMs - a.updatedAtMs,
      );
      return {
        cwd,
        folderName: folderNameFromPath(cwd),
        isActive: activeKey !== null && wsKey === activeKey,
        sessions,
      };
    });
  });

  function syncLastSessionFromEntry(entry: SessionEntryView | null): void {
    desktopConfig.setLastSessionPath(entry?.sessionPath ?? null);
  }

  async function refreshLocalSessions(): Promise<void> {
    sessionsLoading.set(true);
    sessionsScanError.set(null);
    try {
      const scanResult = await bridge.scanLocalSessions();
      const previewMap: Record<string, string> = {};
      const summaries: LocalSessionSummary[] = [];

      for (const item of scanResult.sessions) {
        if (item.firstUserMessage && item.firstUserMessage.trim().length > 0) {
          previewMap[item.sessionPath] = item.firstUserMessage.trim();
        }
        summaries.push(toPoolSessionSummary(item));
      }

      scannedPreviewByPath.set(previewMap);
      sessionPool.setDiscoveredSessions(summaries);
    } catch (err) {
      sessionsScanError.set(err instanceof Error ? err.message : String(err));
    } finally {
      sessionsLoading.set(false);
    }
  }

  function isPiReady(res: PiDiscoveryResult | null): boolean {
    return res !== null && res.source !== "not_found" && Boolean(res.path);
  }

  async function bootInitialSession(
    probeResult: PiDiscoveryResult,
    cwdFallback: string,
  ): Promise<void> {
    const rememberedSession = desktopConfig.lastSessionPath();
    if (rememberedSession) {
      const found = sessionPool
        .entries()
        .find((entry) => entry.sessionPath === rememberedSession);
      if (found) {
        desktopConfig.setActiveWorkspace(found.cwd);
        await sessionPool.selectSession(found.sessionKey);
        return;
      }
    }

    const targetCwd = activeWorkspaceCwd() ?? cwdFallback;
    if (targetCwd && targetCwd.trim().length > 0) {
      desktopConfig.addWorkspace(targetCwd);
      desktopConfig.setActiveWorkspace(targetCwd);
    }

    if (isPiReady(probeResult) && !sessionPool.activeEntry()) {
      try {
        await sessionPool.createNewSession(targetCwd || ".", { spawn: true });
        syncLastSessionFromEntry(sessionPool.activeEntry());
      } catch {
        // Handshake/startup errors are surfaced through activeStore().crash() / noModels().
      }
    }
  }

  async function probeAndConnect(
    overridePath: string | null,
    explicitOverride = false,
  ): Promise<void> {
    discoveryBusy.set(true);
    if (explicitOverride) {
      desktopConfig.setCustomPiPath(overridePath);
    }

    try {
      if (!desktopConfig.loaded()) {
        await desktopConfig.load();
        applyThemeMode(desktopConfig.themeMode());
        await sessionPool.setMaxIdleProcesses(desktopConfig.maxIdleProcesses());
      }

      const effectiveOverride = explicitOverride
        ? overridePath
        : (overridePath ?? desktopConfig.customPiPath());

      const [cwdResult, devResult, probeResult] = await Promise.all([
        bridge.getInitialCwd().catch(() => "."),
        bridge.detectDevLocalCli().catch(() => null),
        bridge.discoverPi(effectiveOverride),
      ]);

      initialCwd.set(cwdResult);
      discovery.set(probeResult);

      if (devResult && devResult.source === "dev_fallback" && devResult.path) {
        devLocalCli.set({
          available: true,
          path: devResult.path,
          version: devResult.version ?? null,
        });
      } else {
        devLocalCli.set({
          available: false,
          path: null,
          version: null,
        });
      }

      await refreshLocalSessions();

      const existingActive = sessionPool.activeEntry();
      if (!existingActive) {
        await bootInitialSession(probeResult, cwdResult);
      } else if (isPiReady(probeResult) && existingActive.store === null && existingActive.isHot === false) {
        if (existingActive.sessionPath === null) {
          try {
            await sessionPool.ensureHot(existingActive.sessionKey);
          } catch {
            // Startup crash surfaced via CrashRecoveryBanner.
          }
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      discovery.set({
        path: overridePath,
        version: null,
        source: "not_found",
        error: message,
      });
    } finally {
      discoveryBusy.set(false);
    }
  }

  async function handleBrowsePiExecutable(): Promise<string | null> {
    const picked = await bridge.pickPiExecutable();
    if (picked && picked.trim().length > 0) {
      await probeAndConnect(picked.trim(), true);
      return picked;
    }
    return null;
  }

  async function handleConnectWithPath(path: string): Promise<void> {
    const trimmed = path.trim();
    if (trimmed.length === 0) {
      return;
    }
    await probeAndConnect(trimmed, true);
  }

  async function handleUseDevLocalCli(path: string): Promise<void> {
    await probeAndConnect(path, true);
  }

  async function handleRedetectModels(): Promise<void> {
    const store = activeStore();
    if (!store) {
      return;
    }
    const currentNoModels = store.noModels();
    if (
      currentNoModels?.reason === "startup_no_models" ||
      store.connectionStatus() === "crashed"
    ) {
      await store.restartSession();
      return;
    }
    await store.refreshModels();
  }

  async function handleAddWorkspace(): Promise<void> {
    const picked = await bridge.pickWorkspaceDirectory();
    if (!picked || picked.trim().length === 0) {
      return;
    }
    const normalized = normalizeWorkspacePath(picked);
    const key = workspaceComparisonKey(normalized);
    hiddenWorkspaceKeys.update((prev) => prev.filter((item) => item !== key));
    desktopConfig.addWorkspace(normalized);
    desktopConfig.setActiveWorkspace(normalized);
  }

  function handleSelectWorkspace(cwd: string): void {
    desktopConfig.setActiveWorkspace(cwd);
  }

  function handleHideWorkspace(cwd: string): void {
    const key = workspaceComparisonKey(cwd);
    hiddenWorkspaceKeys.update((prev) => (prev.includes(key) ? prev : [...prev, key]));
    desktopConfig.hideWorkspace(cwd);
  }

  async function handleNewSession(cwd: string): Promise<void> {
    const normalized = normalizeWorkspacePath(cwd);
    desktopConfig.setActiveWorkspace(normalized);
    try {
      const created = await sessionPool.createNewSession(normalized, {
        spawn: isPiReady(discovery()),
      });
      syncLastSessionFromEntry(created);
    } catch {
      // Startup errors surface on activeStore().crash().
    }
  }

  async function handleSelectSession(item: SidebarSessionItem): Promise<void> {
    if (item.cwd.trim().length > 0) {
      desktopConfig.setActiveWorkspace(item.cwd);
    }
    const selected = await sessionPool.selectSession(item.sessionKey);
    syncLastSessionFromEntry(selected);
  }

  async function handleDeleteSession(item: SidebarSessionItem): Promise<void> {
    const workspaceKey = workspaceComparisonKey(item.cwd);
    const orderedKeys = sessionPool
      .entries()
      .filter((entry) => workspaceComparisonKey(entry.cwd) === workspaceKey)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((entry) => entry.sessionKey);

    await sessionPool.deleteSession(item.sessionKey, orderedKeys);
    syncLastSessionFromEntry(sessionPool.activeEntry());
  }

  async function handleRenameActiveSession(newName: string): Promise<void> {
    const entry = activeEntry();
    if (!entry) {
      return;
    }
    const store = await sessionPool.ensureHot(entry.sessionKey);
    await store.setSessionName(newName);
    syncLastSessionFromEntry(sessionPool.activeEntry());
  }

  async function ensureActiveEntryKey(): Promise<string | null> {
    const existing = activeEntry();
    if (existing) {
      return existing.sessionKey;
    }
    const cwd = activeWorkspaceCwd() ?? initialCwd();
    if (!cwd || cwd.trim().length === 0) {
      return null;
    }
    const created = await sessionPool.createNewSession(cwd, { spawn: false });
    const pendingDraft = blankDraftText();
    if (pendingDraft.length > 0) {
      sessionPool.setDraft(created.sessionKey, pendingDraft);
      blankDraftText.set("");
    }
    return created.sessionKey;
  }

  async function handleSendPrompt(
    text: string,
    images?: readonly ImageContent[],
  ): Promise<boolean> {
    const key = await ensureActiveEntryKey();
    if (!key) {
      return false;
    }
    const ok = await sessionPool.sendPrompt(key, text, images);
    syncLastSessionFromEntry(sessionPool.activeEntry());
    return ok;
  }

  async function handleSendSteer(
    text: string,
    images?: readonly ImageContent[],
  ): Promise<boolean> {
    const key = await ensureActiveEntryKey();
    if (!key) {
      return false;
    }
    const ok = await sessionPool.sendSteer(key, text, images);
    syncLastSessionFromEntry(sessionPool.activeEntry());
    return ok;
  }

  async function handleSendFollowUp(
    text: string,
    images?: readonly ImageContent[],
  ): Promise<boolean> {
    const key = await ensureActiveEntryKey();
    if (!key) {
      return false;
    }
    const ok = await sessionPool.sendFollowUp(key, text, images);
    syncLastSessionFromEntry(sessionPool.activeEntry());
    return ok;
  }

  async function handleEscClearAndAbort(): Promise<string> {
    const store = activeStore();
    if (!store) {
      return "";
    }
    return store.clearQueueAndAbort();
  }

  async function handleRunBash(
    command: string,
    excludeFromContext: boolean,
  ): Promise<boolean> {
    const key = await ensureActiveEntryKey();
    if (!key) {
      return false;
    }
    const ok = await sessionPool.runBash(key, command, excludeFromContext);
    syncLastSessionFromEntry(sessionPool.activeEntry());
    return ok;
  }

  async function handleSearchFiles(query: string): Promise<readonly string[]> {
    const cwd = activeEntry()?.cwd ?? activeWorkspaceCwd();
    if (!cwd || cwd.trim().length === 0 || cwd === ".") {
      return [];
    }
    try {
      return await bridge.listWorkspaceFiles(cwd, query, WORKSPACE_FILE_SEARCH_LIMIT);
    } catch {
      return [];
    }
  }

  async function handlePickImages(): Promise<readonly ComposerDroppedImage[]> {
    const picked = await bridge.pickImageFiles();
    return picked.map(toComposerImage);
  }

  async function handleDropFilePaths(
    paths: readonly string[],
  ): Promise<readonly ComposerDroppedImage[]> {
    const loaded = await Promise.all(
      paths.map((filePath) => bridge.readImageFile(filePath).catch(() => null)),
    );
    const images: ComposerDroppedImage[] = [];
    for (const file of loaded) {
      if (file) {
        images.push(toComposerImage(file));
      }
    }
    return images;
  }

  async function handleRespondExtensionUi(
    id: string,
    answer: ExtensionUiAnswer,
  ): Promise<void> {
    const entry = activeEntry();
    if (!entry) {
      return;
    }
    await sessionPool.respondExtensionUi(entry.sessionKey, id, answer);
  }

  async function handleJumpToSessionFromToast(
    sessionKey: string,
    toastId: string,
  ): Promise<void> {
    sessionPool.dismissToast(toastId);
    const target = sessionPool.getEntry(sessionKey);
    if (!target) {
      return;
    }
    if (target.cwd.trim().length > 0) {
      desktopConfig.setActiveWorkspace(target.cwd);
    }
    const selected = await sessionPool.selectSession(target.sessionKey);
    syncLastSessionFromEntry(selected);
  }

  async function handleRevealExportedFile(
    filePath: string,
    toastId: string,
  ): Promise<void> {
    try {
      await bridge.revealInFileManager(filePath);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sessionPool.pushNotifyToast(`Failed to reveal file: ${message}`, "error");
    }
    sessionPool.dismissToast(toastId);
  }

  async function refreshTreeData(): Promise<void> {
    const entry = activeEntry();
    if (!entry) {
      treeNodes.set([]);
      treeLeafId.set(null);
      treeForkableIds.set([]);
      return;
    }
    treeLoading.set(true);
    treeError.set(null);
    try {
      const [treeRes, forkMsgs] = await Promise.all([
        sessionPool.getTree(entry.sessionKey),
        sessionPool.getForkMessages(entry.sessionKey),
      ]);
      treeNodes.set(treeRes.tree);
      treeLeafId.set(treeRes.leafId);
      treeForkableIds.set(forkMsgs.map((msg) => msg.entryId));
    } catch (err) {
      treeError.set(err instanceof Error ? err.message : String(err));
    } finally {
      treeLoading.set(false);
    }
  }

  function handleOpenTree(): void {
    treeDrawerOpen.set(true);
    void refreshTreeData();
  }

  async function handleForkEntry(entryId: string): Promise<void> {
    const entry = activeEntry();
    if (!entry || forkingEntryId() !== null) {
      return;
    }
    forkingEntryId.set(entryId);
    try {
      const res = await sessionPool.forkSession(entry.sessionKey, entryId);
      if (res.cancelled) {
        sessionPool.pushNotifyToast("Fork cancelled by extension.", "info");
        return;
      }
      treeDrawerOpen.set(false);
      syncLastSessionFromEntry(sessionPool.activeEntry());
      await refreshLocalSessions();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      treeError.set(message);
    } finally {
      forkingEntryId.set(null);
    }
  }

  async function handleCloneSession(): Promise<void> {
    const entry = activeEntry();
    if (!entry || cloningSession()) {
      return;
    }
    cloningSession.set(true);
    try {
      const res = await sessionPool.cloneSession(entry.sessionKey);
      if (res.cancelled) {
        sessionPool.pushNotifyToast("Clone cancelled by extension.", "info");
        return;
      }
      syncLastSessionFromEntry(sessionPool.activeEntry());
      await refreshLocalSessions();
      sessionPool.pushNotifyToast("Cloned branch into a new session.", "info");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sessionPool.pushNotifyToast(`Clone failed: ${message}`, "error");
    } finally {
      cloningSession.set(false);
    }
  }

  async function handleExportHtml(): Promise<void> {
    const entry = activeEntry();
    if (!entry || exportingHtml()) {
      return;
    }
    exportingHtml.set(true);
    try {
      const base = folderNameFromPath(entry.cwd)
        .replace(/[^a-zA-Z0-9_-]+/g, "-")
        .toLowerCase();
      const suffix = (entry.sessionId ?? "session").slice(0, 8);
      const chosenPath = await bridge.pickExportHtmlPath(`${base}-${suffix}.html`);
      if (!chosenPath) {
        return;
      }
      const res = await sessionPool.exportSessionHtml(entry.sessionKey, chosenPath);
      sessionPool.pushExportHtmlToast(res.path || chosenPath);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sessionPool.pushNotifyToast(`Export HTML failed: ${message}`, "error");
    } finally {
      exportingHtml.set(false);
    }
  }

  async function handleSaveCliConfig(request: SaveCliConfigRequest): Promise<void> {
    desktopConfig.setCustomPiPath(request.customPiPath);
    desktopConfig.setExtraPiArgs(request.extraPiArgs);
    await desktopConfig.flush();

    if (request.restartCurrent) {
      const entry = activeEntry();
      if (entry) {
        await sessionPool.restartSession(entry.sessionKey);
      } else {
        await probeAndConnect(request.customPiPath, false);
      }
    }
  }

  function handleChangeThemeMode(mode: ThemeMode): void {
    desktopConfig.setThemeMode(mode);
    applyThemeMode(mode);
  }

  async function handleChangeMaxIdleProcesses(limit: number): Promise<void> {
    desktopConfig.setMaxIdleProcesses(limit);
    await sessionPool.setMaxIdleProcesses(limit);
  }

  function handleFocusSidebarSearch(): void {
    if (desktopConfig.sidebarCollapsed()) {
      desktopConfig.setSidebarCollapsed(false);
    }
    sidebarSearchFocusSignal.update((n) => n + 1);
  }

  function handleNewSessionShortcut(): void {
    const targetCwd = activeWorkspaceCwd() ?? initialCwd();
    if (targetCwd && targetCwd.trim().length > 0) {
      void handleNewSession(targetCwd);
    }
  }

  const unbindShortcuts = [
    keymap.bind("mod+n", handleNewSessionShortcut, { when: "always" }),
    keymap.bind("mod+b", () => {
      desktopConfig.toggleSidebar();
    }, { when: "always" }),
    keymap.bind("mod+k", handleFocusSidebarSearch, { when: "always" }),
    keymap.bind("mod+,", () => {
      settingsOpen.set(true);
    }, { when: "always" }),
  ];

  try {
    Menu.setApplicationMenu([
      {
        label: "File",
        submenu: [
          {
            label: "New Session",
            shortcut: "mod+n",
            when: "always",
            onSelect: handleNewSessionShortcut,
          },
          {
            label: "Export Session HTML...",
            onSelect: () => {
              void handleExportHtml();
            },
          },
          { type: "separator" },
          {
            label: "Settings...",
            shortcut: "mod+,",
            when: "always",
            onSelect: () => {
              settingsOpen.set(true);
            },
          },
          { type: "separator" },
          { role: "close" },
          { role: "quit" },
        ],
      },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      {
        label: "View",
        submenu: [
          {
            label: "Toggle Sidebar",
            shortcut: "mod+b",
            when: "always",
            onSelect: () => {
              desktopConfig.toggleSidebar();
            },
          },
          {
            label: "Search Sessions",
            shortcut: "mod+k",
            when: "always",
            onSelect: handleFocusSidebarSearch,
          },
          {
            label: "Session Tree",
            onSelect: handleOpenTree,
          },
        ],
      },
      {
        label: "Window",
        submenu: [
          { role: "minimize" },
          { role: "zoom" },
        ],
      },
    ]);
  } catch {
    // Non-desktop hosts may not support native application menus.
  }

  cleanup(() => {
    stopDiscoveryListener();
    stopQuitListener();
    for (const unbind of unbindShortcuts) {
      unbind();
    }
    try {
      Menu.setApplicationMenu(null);
    } catch {
      // Ignore menu cleanup failures on unsupported hosts.
    }
    void desktopConfig.flush().catch(() => {});
    desktopConfig.dispose();
    void sessionPool.disposeAll().catch(() => {});
    void stopAllProcessesGracefully(bridge);
  });

  queueMicrotask(() => {
    void probeAndConnect(null, false);
  });

  const showOnboarding = computed(() => {
    const res = discovery();
    return res !== null && (res.source === "not_found" || !res.path);
  });

  const showBootSplash = computed(() => discovery() === null && discoveryBusy());

  const composerDisabled = computed(() => {
    if (showOnboarding() || showBootSplash()) {
      return true;
    }
    const store = activeStore();
    if (!store) {
      return !activeEntry() && !activeWorkspaceCwd();
    }
    const conn = store.connectionStatus();
    if (conn === "connecting" || conn === "crashed" || store.noModels() !== null) {
      return true;
    }
    return false;
  });

  const workspaceDisplayTitle = computed(() => {
    const cwd = activeEntry()?.cwd ?? activeWorkspaceCwd();
    return cwd ? folderNameFromPath(cwd) : null;
  });

  const currentDraftText = computed(() =>
    activeEntry() ? sessionPool.activeDraft() : blankDraftText(),
  );

  const mappedToasts = computed<readonly ToastItem[]>(() =>
    sessionPool.toasts().map(toUiToastItem),
  );

  return (
    <View testID="pi-desktop-root" class="flex-1 bg-background">
      <TitleBar
        appTitle={activeEntry()?.extensionTitle ?? "Pi Desktop"}
        workspaceTitle={workspaceDisplayTitle()}
        sessionTitle={activeEntry()?.title ?? null}
        sidebarCollapsed={desktopConfig.sidebarCollapsed()}
        onToggleSidebar={() => desktopConfig.toggleSidebar()}
      />

      <If
        when={showOnboarding()}
        else={
          <If
            when={showBootSplash()}
            else={
              <DesktopSplitLayout
                sidebarWidth={desktopConfig.sidebarWidth()}
                minSidebarWidth={200}
                maxSidebarWidth={480}
                minMainWidth={360}
                sidebarCollapsed={desktopConfig.sidebarCollapsed()}
                onSidebarWidthChange={(width) => desktopConfig.setSidebarWidth(width)}
                sidebar={
                  <WorkspaceSidebar
                    workspaces={sidebarWorkspaces()}
                    activeWorkspaceCwd={activeWorkspaceCwd()}
                    loading={sessionsLoading()}
                    error={sessionsScanError()}
                    searchFocusSignal={sidebarSearchFocusSignal()}
                    onAddWorkspace={handleAddWorkspace}
                    onSelectWorkspace={handleSelectWorkspace}
                    onHideWorkspace={handleHideWorkspace}
                    onNewSession={handleNewSession}
                    onSelectSession={handleSelectSession}
                    onDeleteSession={handleDeleteSession}
                  />
                }
              >
                <View class="flex-1 bg-background min-h-0">
                  <SessionHeader
                    cwd={activeStore()?.cwd() ?? activeEntry()?.cwd ?? activeWorkspaceCwd() ?? "."}
                    sessionId={activeStore()?.sessionId() ?? activeEntry()?.sessionId ?? null}
                    sessionName={activeStore()?.sessionName() ?? activeEntry()?.sessionName ?? null}
                    connectionStatus={activeStore()?.connectionStatus() ?? "offline"}
                    activeModel={activeStore()?.activeModel() ?? null}
                    availableModels={activeStore()?.availableModels() ?? []}
                    modelsLoading={activeStore()?.modelsLoading() ?? false}
                    modelsError={activeStore()?.modelsError() ?? null}
                    modelSwitchError={activeStore()?.modelSwitchError() ?? null}
                    thinkingLevel={activeStore()?.thinkingLevel() ?? "off"}
                    availableThinkingLevels={activeStore()?.availableThinkingLevels() ?? ["off"]}
                    thinkingSwitchError={activeStore()?.thinkingSwitchError() ?? null}
                    isStreaming={activeStore()?.isRunning() ?? false}
                    compactionState={activeStore()?.compactionState() ?? { kind: "idle" }}
                    stderrCount={activeStore()?.stderrLines().length ?? 0}
                    stderrUnreadCount={activeStore()?.stderrUnreadCount() ?? 0}
                    stderrOpen={stderrOpen()}
                    canRename={Boolean(activeEntry()) && isPiReady(discovery())}
                    treeOpen={treeDrawerOpen()}
                    canTree={Boolean(activeEntry()) && isPiReady(discovery())}
                    canClone={
                      Boolean(activeEntry()) &&
                      isPiReady(discovery()) &&
                      !(activeStore()?.isRunning() ?? false)
                    }
                    canExportHtml={Boolean(activeEntry()) && isPiReady(discovery())}
                    cloning={cloningSession()}
                    exportingHtml={exportingHtml()}
                    onOpenTree={handleOpenTree}
                    onCloneSession={handleCloneSession}
                    onExportHtml={handleExportHtml}
                    onOpenSettings={() => settingsOpen.set(true)}
                    onRenameSession={handleRenameActiveSession}
                    onSelectModel={(provider, modelId) =>
                      activeStore()?.selectModel(provider, modelId)
                    }
                    onSelectThinkingLevel={(level: ThinkingLevel) =>
                      activeStore()?.selectThinkingLevel(level)
                    }
                    onCompact={(instructions) => activeStore()?.compact(instructions)}
                    onResetCompactionState={() => activeStore()?.resetCompactionState()}
                    onToggleStderr={() => {
                      const next = !stderrOpen();
                      stderrOpen.set(next);
                      if (next) {
                        activeStore()?.markStderrRead();
                      }
                    }}
                    onRefreshModels={() => activeStore()?.refreshModels()}
                  />

                  <If when={activeStore()?.crash()}>
                    {(crashInfo) => (
                      <CrashRecoveryBanner
                        visible
                        exitCode={crashInfo().exitCode}
                        errorMessage={crashInfo().errorMessage}
                        stderrLineCount={activeStore()?.stderrLines().length ?? 0}
                        hasSessionFile={Boolean(activeStore()?.sessionFile())}
                        restarting={activeStore()?.restarting() ?? false}
                        onViewStderr={() => {
                          stderrOpen.set(true);
                          activeStore()?.markStderrRead();
                        }}
                        onRestartSession={() => activeStore()?.restartSession()}
                        onDismiss={() => activeStore()?.dismissCrash()}
                      />
                    )}
                  </If>

                  <If when={activeStore()?.noModels()}>
                    {(noModelsInfo) => (
                      <NoModelsNotice
                        reason={noModelsInfo().reason}
                        detailMessage={noModelsInfo().detailMessage}
                        busy={
                          (activeStore()?.modelsLoading() ?? false) ||
                          (activeStore()?.restarting() ?? false)
                        }
                        onRedetect={handleRedetectModels}
                        onOpenStderr={() => {
                          stderrOpen.set(true);
                          activeStore()?.markStderrRead();
                        }}
                      />
                    )}
                  </If>

                  <If
                    when={activeEntry()}
                    else={
                      <View
                        testID="empty-session-state"
                        class="flex-1 items-center justify-center p-6 gap-2"
                      >
                        <Text class="text-foreground font-semibold" style={{ fontSize: 15 }}>
                          No active session
                        </Text>
                        <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                          Select a session from the sidebar or start typing below to begin.
                        </Text>
                      </View>
                    }
                  >
                    <MessageTimeline
                      items={sessionPool.activeTimeline()}
                      isRunning={activeStore()?.isRunning() ?? false}
                      onAbortBash={() => activeStore()?.abortBash()}
                    />
                  </If>

                  <ExtensionUiPrompt
                    request={activeEntry()?.pendingUiRequest ?? null}
                    onRespond={handleRespondExtensionUi}
                  />

                  <ChatComposer
                    isRunning={activeStore()?.isRunning() ?? false}
                    isAborting={activeStore()?.isAborting() ?? false}
                    isBashRunning={activeStore()?.isBashRunning() ?? false}
                    disabled={composerDisabled()}
                    workspaceCwd={activeEntry()?.cwd ?? activeWorkspaceCwd() ?? undefined}
                    sessionKey={activeEntry()?.sessionKey}
                    draftText={currentDraftText()}
                    onDraftChange={(nextText) => {
                      const key = activeEntry()?.sessionKey;
                      if (key) {
                        sessionPool.setDraft(key, nextText);
                      } else {
                        blankDraftText.set(nextText);
                      }
                    }}
                    aboveEditorSlot={
                      <ExtensionWidgetStack
                        placement="aboveEditor"
                        widgets={activeStore()?.extensionWidgetsAbove() ?? {}}
                      />
                    }
                    belowEditorSlot={
                      <ExtensionWidgetStack
                        placement="belowEditor"
                        widgets={activeStore()?.extensionWidgetsBelow() ?? {}}
                      />
                    }
                    steeringQueue={activeStore()?.steeringQueue() ?? []}
                    followUpQueue={activeStore()?.followUpQueue() ?? []}
                    commands={activeStore()?.availableCommands() ?? []}
                    onSendPrompt={handleSendPrompt}
                    onSendSteer={handleSendSteer}
                    onSendFollowUp={handleSendFollowUp}
                    onEscClearAndAbort={handleEscClearAndAbort}
                    onAbort={() => activeStore()?.abort()}
                    onRunBash={handleRunBash}
                    onSearchFiles={handleSearchFiles}
                    onPickImages={handlePickImages}
                    onDropFilePaths={handleDropFilePaths}
                  />

                  <StatsBar
                    stats={activeStore()?.stats() ?? null}
                    isRunning={activeStore()?.isRunning() ?? false}
                    isCompacting={activeStore()?.isCompacting() ?? false}
                    extensionStatusSlot={
                      <ExtensionStatusBar
                        statuses={activeStore()?.extensionStatuses() ?? {}}
                      />
                    }
                  />

                  <StderrDrawer
                    open={stderrOpen()}
                    lines={activeStore()?.stderrLines() ?? []}
                    processLabel={formatProcessLabel(discovery())}
                    onClear={() => activeStore()?.clearStderr()}
                    onClose={() => stderrOpen.set(false)}
                  />

                  <SessionTreeDrawer
                    open={treeDrawerOpen()}
                    onClose={() => treeDrawerOpen.set(false)}
                    tree={treeNodes()}
                    leafId={treeLeafId()}
                    forkableEntryIds={treeForkableIds()}
                    loading={treeLoading()}
                    error={treeError()}
                    forkingEntryId={forkingEntryId()}
                    onRefresh={refreshTreeData}
                    onFork={handleForkEntry}
                  />
                </View>
              </DesktopSplitLayout>
            }
          >
            <View testID="boot-splash" class="flex-1 items-center justify-center p-6 gap-2">
              <Text class="text-foreground font-semibold" style={{ fontSize: 18 }}>
                Pi Desktop
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 13 }}>
                Discovering pi CLI and starting session...
              </Text>
            </View>
          </If>
        }
      >
        <OnboardingView
          discoveryError={discovery()?.error ?? null}
          initialPath={desktopConfig.customPiPath() ?? ""}
          devLocalCli={devLocalCli()}
          busy={discoveryBusy()}
          onBrowsePiExecutable={handleBrowsePiExecutable}
          onConnectWithPath={handleConnectWithPath}
          onUseDevLocalCli={handleUseDevLocalCli}
          onRetryAutoDiscovery={() => probeAndConnect(null, false)}
        />
      </If>

      <SettingsDialog
        open={settingsOpen()}
        onOpenChange={(open) => settingsOpen.set(open)}
        customPiPath={desktopConfig.customPiPath()}
        extraPiArgs={desktopConfig.extraPiArgs()}
        themeMode={desktopConfig.themeMode()}
        maxIdleProcesses={desktopConfig.maxIdleProcesses()}
        hasActiveSession={Boolean(activeEntry())}
        canConfigureSession={activeStore()?.connectionStatus() === "online"}
        autoCompactionEnabled={activeStore()?.autoCompactionEnabled() ?? true}
        autoRetryEnabled={activeStore()?.autoRetryEnabled() ?? true}
        onBrowsePiExecutable={() => bridge.pickPiExecutable()}
        onSaveCliConfig={handleSaveCliConfig}
        onChangeThemeMode={handleChangeThemeMode}
        onChangeMaxIdleProcesses={handleChangeMaxIdleProcesses}
        onToggleAutoCompaction={(enabled) => activeStore()?.setAutoCompaction(enabled)}
        onToggleAutoRetry={(enabled) => activeStore()?.setAutoRetry(enabled)}
      />

      <ToastOverlay
        toasts={mappedToasts()}
        onDismiss={(id) => sessionPool.dismissToast(id)}
        onJumpToSession={handleJumpToSessionFromToast}
        onRevealFile={handleRevealExportedFile}
      />
    </View>
  );
}
