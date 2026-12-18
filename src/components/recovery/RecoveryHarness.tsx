import { host, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { CrashRecoveryBanner } from "./CrashRecoveryBanner";
import { NoModelsNotice } from "./NoModelsNotice";
import { OnboardingView } from "./OnboardingView";
import { StderrDrawer } from "./StderrDrawer";
import type { DevLocalCliInfo } from "./types";

function RecoveryHarness() {
  const params = host.params as Record<string, unknown>;
  const mode = signal(
    typeof params.mode === "string" ? params.mode : "onboarding"
  );
  const devCliAvailable = params.devCliAvailable !== false;
  const devLocalCli: DevLocalCliInfo = {
    available: devCliAvailable,
    path: devCliAvailable ? "C:\\repo\\pi\\packages\\coding-agent\\dist\\bundle\\cli.js" : null,
    version: devCliAvailable ? "1.4.0-dev" : null,
  };

  const bannerVisible = signal(params.bannerVisible !== false);
  const drawerOpen = signal(params.drawerOpen === true);
  const stderrLines = signal<string[]>(
    Array.isArray(params.stderrLines)
      ? (params.stderrLines as string[])
      : ["[stderr] line 1: fatal config parse error", "[stderr] line 2: exiting with code 1"]
  );
  const actionLog = signal("idle");

  return (
    <View class="flex-1 bg-background">
      <Text testID="recovery-action-log" class="text-muted-foreground px-3 py-1" style={{ fontSize: 11 }}>
        {actionLog()}
      </Text>

      <If when={mode() === "onboarding"}>
        <OnboardingView
          discoveryError="pi not found on PATH"
          devLocalCli={devLocalCli}
          onBrowsePiExecutable={async () => {
            actionLog.set("browse-called");
            return "C:\\custom\\bin\\pi.cmd";
          }}
          onConnectWithPath={async (path) => {
            actionLog.set(`connect:${path}`);
          }}
          onUseDevLocalCli={async (path) => {
            actionLog.set(`use-dev:${path}`);
          }}
        />
      </If>

      <If when={mode() === "no-models"}>
        <NoModelsNotice
          reason="startup_no_models"
          detailMessage="No models available. Use /login or set an API key."
          onRedetect={async () => {
            actionLog.set("redetect-called");
          }}
          onOpenStderr={() => {
            drawerOpen.set(true);
            actionLog.set("open-stderr-from-nomodels");
          }}
        />
      </If>

      <If when={mode() === "session"}>
        <View class="flex-1">
          <CrashRecoveryBanner
            visible={bannerVisible()}
            exitCode={1}
            errorMessage="RPC child exited unexpectedly"
            stderrLineCount={stderrLines().length}
            hasSessionFile
            onViewStderr={() => {
              drawerOpen.set(true);
              actionLog.set("banner-view-stderr");
            }}
            onRestartSession={async () => {
              bannerVisible.set(false);
              actionLog.set("banner-restart-session");
            }}
            onDismiss={() => {
              bannerVisible.set(false);
              actionLog.set("banner-dismiss");
            }}
          />

          <View testID="preserved-chat-history" class="flex-1 p-4">
            <Text class="text-foreground" style={{ fontSize: 13 }}>
              Preserved message history
            </Text>
          </View>
        </View>
      </If>

      <StderrDrawer
        open={drawerOpen()}
        lines={stderrLines()}
        processLabel="pid 4242"
        onClear={() => {
          stderrLines.set([]);
          actionLog.set("stderr-cleared");
        }}
        onClose={() => {
          drawerOpen.set(false);
          actionLog.set("stderr-closed");
        }}
        onCopy={() => {
          actionLog.set("stderr-copied");
        }}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="Recovery Harness" defaultSize={{ width: 1024, height: 720 }}>
    {RecoveryHarness}
  </Window>
));
