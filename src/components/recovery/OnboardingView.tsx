import { computed, linkedSignal, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import type { OnboardingViewProps } from "./types";

export function OnboardingView(props: OnboardingViewProps) {
  const pathInput = linkedSignal(() => props.initialPath ?? "");
  const localBusy = signal(false);
  const localError = signal<string | null>(null);

  const isBusy = computed(() => Boolean(props.busy) || localBusy());
  const effectiveError = computed(() => localError() ?? props.discoveryError ?? null);
  const trimmedPath = computed(() => pathInput().trim());

  async function runAction(action: () => void | Promise<void>) {
    if (isBusy()) return;
    localBusy.set(true);
    localError.set(null);
    try {
      await action();
    } catch (err) {
      localError.set(err instanceof Error ? err.message : String(err));
    } finally {
      localBusy.set(false);
    }
  }

  async function handleBrowse() {
    if (isBusy()) return;
    localBusy.set(true);
    localError.set(null);
    try {
      const picked = await props.onBrowsePiExecutable();
      const next = picked?.trim() ?? "";
      if (next.length > 0) {
        pathInput.set(next);
        await props.onConnectWithPath(next);
      }
    } catch (err) {
      localError.set(err instanceof Error ? err.message : String(err));
    } finally {
      localBusy.set(false);
    }
  }

  return (
    <Scroll testID="onboarding-view" class="flex-1 bg-background" contentClass="flex-1 items-center justify-center p-6">
      <View class="w-full max-w-xl rounded-xl bg-card border border-border p-6 gap-5">
        <View class="gap-1.5">
          <Text class="text-foreground font-semibold" style={{ fontSize: 18 }}>
            Configure pi CLI
          </Text>
          <Text class="text-muted-foreground" style={{ fontSize: 13 }}>
            Pi Desktop runs a local pi process in RPC mode. No pi executable was found on your PATH.
            Install pi globally or select an existing executable below to connect.
          </Text>
        </View>

        <If when={effectiveError()}>
          {(err) => (
            <View
              testID="onboarding-error"
              class="px-3 py-2.5 rounded-lg bg-destructive/10 border border-destructive/30"
            >
              <Text class="text-destructive" style={{ fontSize: 12 }}>
                {err()}
              </Text>
            </View>
          )}
        </If>

        <If when={props.devLocalCli?.available && props.devLocalCli.path ? props.devLocalCli : null}>
          {(devCli) => (
            <View
              testID="dev-local-cli-section"
              class="p-4 rounded-lg bg-primary/10 border border-primary/30 gap-2.5"
            >
              <View class="gap-1">
                <Text class="text-foreground font-semibold" style={{ fontSize: 13 }}>
                  Local Dev CLI Detected
                </Text>
                <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                  {() =>
                    devCli().version
                      ? `${devCli().path ?? ""} (${devCli().version})`
                      : (devCli().path ?? "")
                  }
                </Text>
              </View>
              <View class="flex-row items-center gap-2">
                <Button
                  testID="use-dev-cli-button"
                  class="px-4 py-2 rounded-lg bg-primary active:opacity-90"
                  disabled={isBusy()}
                  onPress={() => {
                    const target = devCli().path;
                    if (target) {
                      void runAction(() => props.onUseDevLocalCli(target));
                    }
                  }}
                >
                  <Text class="text-primary-foreground font-medium" style={{ fontSize: 13 }}>
                    {() => (isBusy() ? "Connecting..." : "Use Local Dev CLI")}
                  </Text>
                </Button>
              </View>
            </View>
          )}
        </If>

        <View class="gap-3">
          <Text class="text-foreground font-medium" style={{ fontSize: 13 }}>
            Select or enter pi executable path
          </Text>
          <View class="flex-row items-center gap-2">
            <Input
              testID="onboarding-path-input"
              class="flex-1 px-3 py-2 rounded-lg border border-input bg-background text-foreground"
              value={pathInput()}
              readonly={isBusy()}
              placeholder="Path to pi executable or dist/bundle/cli.js"
              onChange={(e) => pathInput.set(e.value)}
              onSubmit={() => {
                if (trimmedPath().length > 0) {
                  void runAction(() => props.onConnectWithPath(trimmedPath()));
                }
              }}
            />
            <Button
              testID="browse-pi-button"
              class="px-3.5 py-2 rounded-lg bg-secondary border border-border active:opacity-90"
              disabled={isBusy()}
              onPress={() => {
                void handleBrowse();
              }}
            >
              <Text class="text-secondary-foreground font-medium" style={{ fontSize: 13 }}>
                Browse...
              </Text>
            </Button>
          </View>

          <View class="flex-row items-center gap-2">
            <Button
              testID="connect-pi-button"
              class="px-4 py-2 rounded-lg bg-primary active:opacity-90"
              disabled={isBusy() || trimmedPath().length === 0}
              onPress={() => {
                void runAction(() => props.onConnectWithPath(trimmedPath()));
              }}
            >
              <Text class="text-primary-foreground font-medium" style={{ fontSize: 13 }}>
                {() => (isBusy() ? "Connecting..." : "Connect")}
              </Text>
            </Button>

            <If when={props.onRetryAutoDiscovery}>
              {(onRetry) => (
                <Button
                  testID="retry-discovery-button"
                  class="px-3.5 py-2 rounded-lg bg-secondary border border-border active:opacity-90"
                  disabled={isBusy()}
                  onPress={() => {
                    void runAction(() => onRetry()());
                  }}
                >
                  <Text class="text-secondary-foreground font-medium" style={{ fontSize: 13 }}>
                    Retry Auto-Detect
                  </Text>
                </Button>
              )}
            </If>
          </View>
        </View>
      </View>
    </Scroll>
  );
}
