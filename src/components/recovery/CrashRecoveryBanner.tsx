import { computed, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { CrashRecoveryBannerProps } from "./types";

export function CrashRecoveryBanner(props: CrashRecoveryBannerProps) {
  const localRestarting = signal(false);
  const localError = signal<string | null>(null);

  const isRestarting = computed(() => Boolean(props.restarting) || localRestarting());

  const headline = computed(() => {
    if (props.exitCode !== undefined && props.exitCode !== null) {
      return `pi process exited unexpectedly (code ${props.exitCode}).`;
    }
    return "pi process encountered an error or emitted diagnostics.";
  });

  async function handleRestart() {
    if (isRestarting()) return;
    localRestarting.set(true);
    localError.set(null);
    try {
      await props.onRestartSession();
    } catch (err) {
      localError.set(err instanceof Error ? err.message : String(err));
    } finally {
      localRestarting.set(false);
    }
  }

  return (
    <If when={props.visible}>
      <View
        testID="crash-recovery-banner"
        class="w-full px-4 py-2.5 bg-destructive/10 border-b border-destructive/30 gap-2"
      >
        <View class="flex-row flex-wrap items-center justify-between gap-3">
          <View class="flex-1 gap-0.5">
            <Text class="text-destructive font-semibold" style={{ fontSize: 13 }}>
              {headline()}
            </Text>
            <If when={props.errorMessage}>
              {(msg) => (
                <Text testID="crash-banner-detail" class="text-destructive" style={{ fontSize: 12 }}>
                  {msg()}
                </Text>
              )}
            </If>
            <If when={localError()}>
              {(err) => (
                <Text class="text-destructive" style={{ fontSize: 12 }}>
                  {err()}
                </Text>
              )}
            </If>
            <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
              {() =>
                props.hasSessionFile
                  ? "Existing conversation history is preserved. Restart to re-attach to the active session."
                  : "Existing conversation history is preserved below."
              }
            </Text>
          </View>

          <View class="flex-row items-center gap-2">
            <Button
              testID="crash-view-stderr-button"
              class="px-3 py-1.5 rounded-md bg-secondary border border-border active:opacity-90"
              onPress={props.onViewStderr}
            >
              <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                {() =>
                  props.stderrLineCount > 0
                    ? `View stderr logs (${props.stderrLineCount})`
                    : "View stderr logs"
                }
              </Text>
            </Button>

            <Button
              testID="crash-restart-button"
              class="px-3 py-1.5 rounded-md bg-primary active:opacity-90"
              disabled={isRestarting()}
              onPress={() => {
                void handleRestart();
              }}
            >
              <Text class="text-primary-foreground font-medium" style={{ fontSize: 12 }}>
                {() => (isRestarting() ? "Restarting..." : "Restart session")}
              </Text>
            </Button>

            <If when={props.onDismiss}>
              {(onDismiss) => (
                <Button
                  testID="crash-dismiss-button"
                  class="px-2.5 py-1.5 rounded-md bg-secondary border border-border active:opacity-90"
                  disabled={isRestarting()}
                  onPress={() => onDismiss()()}
                >
                  <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                    Dismiss
                  </Text>
                </Button>
              )}
            </If>
          </View>
        </View>
      </View>
    </If>
  );
}
