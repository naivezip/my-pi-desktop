import { computed, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { NoModelsNoticeProps } from "./types";

export function NoModelsNotice(props: NoModelsNoticeProps) {
  const localBusy = signal(false);
  const localError = signal<string | null>(null);

  const isBusy = computed(() => Boolean(props.busy) || localBusy());

  async function handleRedetect() {
    if (isBusy()) return;
    localBusy.set(true);
    localError.set(null);
    try {
      await props.onRedetect();
    } catch (err) {
      localError.set(err instanceof Error ? err.message : String(err));
    } finally {
      localBusy.set(false);
    }
  }

  return (
    <View testID="no-models-notice" class="flex-1 items-center justify-center p-6 bg-background">
      <View class="w-full max-w-lg rounded-xl bg-card border border-border p-6 gap-4">
        <View class="gap-1.5">
          <Text class="text-foreground font-semibold" style={{ fontSize: 17 }}>
            No Models Configured
          </Text>
          <Text class="text-muted-foreground" style={{ fontSize: 13 }}>
            {() =>
              props.reason === "startup_no_models"
                ? "pi exited at startup because no authenticated model providers were found."
                : "Connected to pi, but no available models were returned."
            }
          </Text>
        </View>

        <View class="p-3.5 rounded-lg bg-secondary/50 border border-border gap-2">
          <Text class="text-foreground font-medium" style={{ fontSize: 12 }}>
            How to configure a model:
          </Text>
          <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
            1. Open a terminal, run `pi`, and run `/login` to authenticate with a provider.
          </Text>
          <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
            2. Or set a provider API key environment variable (such as ANTHROPIC_API_KEY,
            OPENAI_API_KEY, or GEMINI_API_KEY) and re-detect.
          </Text>
        </View>

        <If when={props.detailMessage}>
          {(detail) => (
            <View
              testID="no-models-detail"
              class="px-3 py-2 rounded-lg bg-destructive/10 border border-destructive/30"
            >
              <Text class="text-destructive" style={{ fontSize: 12 }}>
                {detail()}
              </Text>
            </View>
          )}
        </If>

        <If when={localError()}>
          {(err) => (
            <View
              testID="no-models-error"
              class="px-3 py-2 rounded-lg bg-destructive/10 border border-destructive/30"
            >
              <Text class="text-destructive" style={{ fontSize: 12 }}>
                {err()}
              </Text>
            </View>
          )}
        </If>

        <View class="flex-row items-center gap-2">
          <Button
            testID="redetect-models-button"
            class="px-4 py-2 rounded-lg bg-primary active:opacity-90"
            disabled={isBusy()}
            onPress={() => {
              void handleRedetect();
            }}
          >
            <Text class="text-primary-foreground font-medium" style={{ fontSize: 13 }}>
              {() => (isBusy() ? "Re-detecting..." : "Re-detect")}
            </Text>
          </Button>

          <If when={props.onOpenStderr}>
            {(onOpenStderr) => (
              <Button
                testID="no-models-stderr-button"
                class="px-3.5 py-2 rounded-lg bg-secondary border border-border active:opacity-90"
                disabled={isBusy()}
                onPress={() => onOpenStderr()()}
              >
                <Text class="text-secondary-foreground font-medium" style={{ fontSize: 13 }}>
                  View stderr logs
                </Text>
              </Button>
            )}
          </If>
        </View>
      </View>
    </View>
  );
}
