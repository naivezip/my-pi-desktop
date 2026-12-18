import { host, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import { activeColorScheme, applyThemeMode, type ThemeMode } from "../../theme";
import { SettingsDialog } from "./SettingsDialog";

function SettingsHarness() {
  const params = host.params as Record<string, unknown>;
  const open = signal(true);
  const customPiPath = signal<string | null>(
    typeof params.initialPiPath === "string" ? params.initialPiPath : "C:\\tools\\pi.exe"
  );
  const extraPiArgs = signal<string[]>(["--no-telemetry"]);
  const themeMode = signal<ThemeMode>("system");
  const maxIdleProcesses = signal(4);
  const autoCompactionEnabled = signal(true);
  const autoRetryEnabled = signal(false);
  const lastAction = signal("ready");

  applyThemeMode(themeMode());

  return (
    <View class="flex-1 bg-background p-4 gap-3">
      <Text testID="settings-harness-scheme" class="text-foreground" style={{ fontSize: 12 }}>
        {() => `Scheme: ${activeColorScheme()()}`}
      </Text>
      <Text testID="settings-harness-action" class="text-foreground" style={{ fontSize: 12 }}>
        {() => `Action: ${lastAction()}`}
      </Text>
      <Button
        testID="settings-harness-open"
        class="px-3 py-1.5 rounded bg-secondary border border-border self-start"
        onPress={() => open.set(true)}
      >
        <Text style={{ fontSize: 12 }}>Open Settings</Text>
      </Button>

      <SettingsDialog
        open={open()}
        onOpenChange={(next) => open.set(next)}
        customPiPath={customPiPath()}
        extraPiArgs={extraPiArgs()}
        themeMode={themeMode()}
        maxIdleProcesses={maxIdleProcesses()}
        hasActiveSession={params.hasActiveSession !== false}
        canConfigureSession={params.canConfigureSession !== false}
        autoCompactionEnabled={autoCompactionEnabled()}
        autoRetryEnabled={autoRetryEnabled()}
        onBrowsePiExecutable={async () => "D:\\bin\\pi.cmd"}
        onSaveCliConfig={(req) => {
          customPiPath.set(req.customPiPath);
          extraPiArgs.set(req.extraPiArgs);
          lastAction.set(
            `save-cli:${req.restartCurrent ? "restart" : "new"}:${req.customPiPath ?? ""}:${req.extraPiArgs.join(",")}`
          );
        }}
        onChangeThemeMode={(mode) => {
          themeMode.set(mode);
          applyThemeMode(mode);
          lastAction.set(`theme:${mode}`);
        }}
        onChangeMaxIdleProcesses={(limit) => {
          maxIdleProcesses.set(limit);
          lastAction.set(`idle:${limit}`);
        }}
        onToggleAutoCompaction={(enabled) => {
          autoCompactionEnabled.set(enabled);
          lastAction.set(`auto-compaction:${String(enabled)}`);
        }}
        onToggleAutoRetry={(enabled) => {
          autoRetryEnabled.set(enabled);
          lastAction.set(`auto-retry:${String(enabled)}`);
        }}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="Settings Harness" defaultSize={{ width: 960, height: 760 }}>
    {SettingsHarness}
  </Window>
));
