import { cleanup, computed, signal, Text, View } from "nsh";
import { Application } from "nsh/desktop";
import {
  PiBridge,
  type PiDiscoveryResult,
  type RpcExitEvent,
  type RpcStderrLineEvent,
  type RpcStdoutLineEvent,
  type StartedRpcProcess,
  type StartRpcProcessOptions,
} from "pi-desktop-native";
import { ChatComposer, MessageTimeline } from "../components/chat";
import {
  CrashRecoveryBanner,
  NoModelsNotice,
  OnboardingView,
  StderrDrawer,
  type DevLocalCliInfo,
} from "../components/recovery";
import { SessionHeader } from "../components/topbar";
import { StatsBar } from "../components/StatsBar";
import { createPiBridgeTransport, RpcClient } from "../rpc/client";
import { createSessionStore, type SessionConnectorParams } from "./sessionStore";

const SHUTDOWN_TIMEOUT_MS = 3000;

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

/**
 * Root Pi Desktop M1 application shell wiring `PiBridge`, `RpcClient`, `SessionStore`, and UI panels.
 */
export function App(props: AppProps = {}) {
  const bridge = props.bridge ?? PiBridge;
  const discovery = signal<PiDiscoveryResult | null>(null);
  const discoveryBusy = signal(true);
  const devLocalCli = signal<DevLocalCliInfo | null>(null);
  const customPiPath = signal<string | null>(null);
  const stderrOpen = signal(false);

  const store = createSessionStore({
    initialCwd: ".",
  });

  const stopDiscoveryListener = bridge.onDiscovery((result) => {
    discovery.set(result);
  });
  const stopQuitListener = Application.on("quit", () => stopAllProcessesGracefully(bridge));

  cleanup(() => {
    stopDiscoveryListener();
    stopQuitListener();
    void store.dispose();
    void stopAllProcessesGracefully(bridge);
  });

  async function createBridgeClient(params: SessionConnectorParams): Promise<RpcClient> {
    const started = await bridge.startRpcProcess({
      cwd: params.cwd,
      piPath: customPiPath() ?? discovery()?.path ?? null,
      sessionPath: params.sessionPath ?? null,
    });
    return new RpcClient(createPiBridgeTransport(bridge, started.processId));
  }

  async function connectDiscovered(res: PiDiscoveryResult, preserveHistory = false): Promise<void> {
    if (res.source === "not_found" || !res.path) {
      return;
    }
    try {
      await store.connect(createBridgeClient, preserveHistory);
    } catch {
      // Handshake / startup errors are surfaced via store.crash / store.noModels.
    }
  }

  async function probeAndConnect(overridePath: string | null, preserveHistory = false): Promise<void> {
    discoveryBusy.set(true);
    customPiPath.set(overridePath);
    try {
      const [cwdResult, devResult, probeResult] = await Promise.all([
        bridge.getInitialCwd().catch(() => "."),
        bridge.detectDevLocalCli().catch(() => null),
        bridge.discoverPi(overridePath),
      ]);

      store.setCwd(cwdResult);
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

      await connectDiscovered(probeResult, preserveHistory);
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
      await probeAndConnect(picked.trim(), false);
      return picked;
    }
    return null;
  }

  async function handleConnectWithPath(path: string): Promise<void> {
    const trimmed = path.trim();
    if (trimmed.length === 0) {
      return;
    }
    await probeAndConnect(trimmed, false);
  }

  async function handleUseDevLocalCli(path: string): Promise<void> {
    await probeAndConnect(path, false);
  }

  async function handleRedetectModels(): Promise<void> {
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

  queueMicrotask(() => {
    void probeAndConnect(null, false);
  });

  const showOnboarding = computed(() => {
    const res = discovery();
    return res !== null && (res.source === "not_found" || !res.path);
  });

  const showBootSplash = computed(() => discovery() === null && discoveryBusy());

  return (
    <View testID="pi-desktop-root" class="flex-1 bg-background">
      <If
        when={showOnboarding()}
        else={
          <If
            when={showBootSplash()}
            else={
              <View class="flex-1 bg-background">
                <SessionHeader
                  cwd={store.cwd()}
                  sessionId={store.sessionId()}
                  sessionName={store.sessionName()}
                  connectionStatus={store.connectionStatus()}
                  activeModel={store.activeModel()}
                  availableModels={store.availableModels()}
                  modelsLoading={store.modelsLoading()}
                  modelsError={store.modelsError()}
                  modelSwitchError={store.modelSwitchError()}
                  thinkingLevel={store.thinkingLevel()}
                  availableThinkingLevels={store.availableThinkingLevels()}
                  thinkingSwitchError={store.thinkingSwitchError()}
                  isStreaming={store.isRunning()}
                  compactionState={store.compactionState()}
                  stderrCount={store.stderrLines().length}
                  stderrUnreadCount={store.stderrUnreadCount()}
                  stderrOpen={stderrOpen()}
                  onSelectModel={(provider, modelId) => store.selectModel(provider, modelId)}
                  onSelectThinkingLevel={(level) => store.selectThinkingLevel(level)}
                  onCompact={(instructions) => store.compact(instructions)}
                  onResetCompactionState={() => store.resetCompactionState()}
                  onToggleStderr={() => {
                    const next = !stderrOpen();
                    stderrOpen.set(next);
                    if (next) {
                      store.markStderrRead();
                    }
                  }}
                  onRefreshModels={() => store.refreshModels()}
                />

                <If when={store.crash()}>
                  {(crashInfo) => (
                    <CrashRecoveryBanner
                      visible
                      exitCode={crashInfo().exitCode}
                      errorMessage={crashInfo().errorMessage}
                      stderrLineCount={store.stderrLines().length}
                      hasSessionFile={Boolean(store.sessionFile())}
                      restarting={store.restarting()}
                      onViewStderr={() => {
                        stderrOpen.set(true);
                        store.markStderrRead();
                      }}
                      onRestartSession={() => store.restartSession()}
                      onDismiss={() => store.dismissCrash()}
                    />
                  )}
                </If>

                <If when={store.noModels()}>
                  {(noModelsInfo) => (
                    <NoModelsNotice
                      reason={noModelsInfo().reason}
                      detailMessage={noModelsInfo().detailMessage}
                      busy={store.modelsLoading() || store.restarting()}
                      onRedetect={() => handleRedetectModels()}
                      onOpenStderr={() => {
                        stderrOpen.set(true);
                        store.markStderrRead();
                      }}
                    />
                  )}
                </If>

                <MessageTimeline items={store.timeline()} isRunning={store.isRunning()} />

                <ChatComposer
                  isRunning={store.isRunning()}
                  isAborting={store.isAborting()}
                  disabled={!store.canSend() && !store.isRunning()}
                  onSend={(text) => store.sendPrompt(text)}
                  onAbort={() => store.abort()}
                />

                <StatsBar
                  stats={store.stats()}
                  isRunning={store.isRunning()}
                  isCompacting={store.isCompacting()}
                />

                <StderrDrawer
                  open={stderrOpen()}
                  lines={store.stderrLines()}
                  processLabel={formatProcessLabel(discovery())}
                  onClear={() => store.clearStderr()}
                  onClose={() => stderrOpen.set(false)}
                />
              </View>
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
          initialPath={customPiPath() ?? ""}
          devLocalCli={devLocalCli()}
          busy={discoveryBusy()}
          onBrowsePiExecutable={handleBrowsePiExecutable}
          onConnectWithPath={handleConnectWithPath}
          onUseDevLocalCli={handleUseDevLocalCli}
          onRetryAutoDiscovery={() => probeAndConnect(null, false)}
        />
      </If>
    </View>
  );
}
