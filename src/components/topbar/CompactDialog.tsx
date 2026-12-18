import { computed, linkedSignal, signal, Text, View } from "nsh";
import { Button, Dialog, Input } from "nsh/base";
import type { CompactDialogProps } from "./types";

export function CompactDialog(props: CompactDialogProps) {
  const instructions = linkedSignal(() => {
    void props.open;
    return "";
  });
  const localError = linkedSignal<string | null>(() => {
    void props.open;
    return null;
  });
  const submitting = signal(false);

  const isCompacting = computed(
    () => props.compactionState.kind === "compacting" || submitting()
  );

  function handleClose() {
    if (isCompacting()) return;
    props.onResetState?.();
    props.onOpenChange(false);
  }

  async function handleSubmit() {
    if (isCompacting() || props.disabled) return;
    localError.set(null);
    submitting.set(true);
    try {
      const trimmed = instructions().trim();
      await props.onCompact(trimmed.length > 0 ? trimmed : undefined);
    } catch (err) {
      localError.set(err instanceof Error ? err.message : String(err));
    } finally {
      submitting.set(false);
    }
  }

  return (
    <Dialog
      open={props.open}
      animation="fade"
      closeOnEscape={!isCompacting()}
      closeOnBackdropPress={!isCompacting()}
      backdropClass="bg-black/50 items-center justify-center p-4"
      class="w-full max-w-lg"
      onOpenChange={(e) => {
        if (!e.open) handleClose();
      }}
    >
      <View
        testID="compact-dialog"
        class="w-full rounded-xl bg-card border border-border p-4 gap-3"
      >
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-foreground font-semibold" style={{ fontSize: 15 }}>
            Compact Context
          </Text>
          <Button
            testID="compact-close-button"
            class="px-2.5 py-1 rounded-md bg-secondary border border-border"
            disabled={isCompacting()}
            onPress={handleClose}
          >
            <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
              Close
            </Text>
          </Button>
        </View>

        <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
          Summarize older conversation turns to free context window space. Add optional instructions
          for details to preserve.
        </Text>

        <Input
          testID="compact-instructions-input"
          multiline
          readonly={isCompacting() || Boolean(props.disabled)}
          class="px-3 py-2 rounded-lg border border-input bg-background text-foreground min-h-20"
          value={instructions()}
          placeholder="Optional retention instructions (e.g. keep file paths and API constraints)..."
          onChange={(e) => instructions.set(e.value)}
        />

        {() => {
          const state = props.compactionState;
          switch (state.kind) {
            case "idle":
              return null;
            case "compacting":
              return (
                <View
                  testID="compact-progress"
                  class="px-3 py-2 rounded-lg bg-secondary border border-border"
                >
                  <Text class="text-foreground font-medium" style={{ fontSize: 12 }}>
                    {`Compacting context (${state.reason})...`}
                  </Text>
                </View>
              );
            case "completed": {
              const saved = Math.max(0, state.result.tokensBefore - state.result.estimatedTokensAfter);
              return (
                <View
                  testID="compact-summary"
                  class="px-3 py-2 rounded-lg bg-secondary/60 border border-border gap-1"
                >
                  <Text class="text-foreground font-medium" style={{ fontSize: 12 }}>
                    {`Compaction complete: ${state.result.tokensBefore} -> ${state.result.estimatedTokensAfter} tokens (saved ${saved})`}
                  </Text>
                  <If when={state.result.summary}>
                    {(summary) => (
                      <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                        {summary()}
                      </Text>
                    )}
                  </If>
                </View>
              );
            }
            case "error":
              return (
                <View
                  testID="compact-error"
                  class="px-3 py-2 rounded-lg bg-destructive/10 border border-destructive/30"
                >
                  <Text class="text-destructive" style={{ fontSize: 12 }}>
                    {state.message}
                  </Text>
                </View>
              );
          }
        }}

        <If when={localError() && props.compactionState.kind !== "error"}>
          <View
            testID="compact-error"
            class="px-3 py-2 rounded-lg bg-destructive/10 border border-destructive/30"
          >
            <Text class="text-destructive" style={{ fontSize: 12 }}>
              {() => localError() ?? ""}
            </Text>
          </View>
        </If>

        <View class="flex-row items-center justify-end gap-2">
          <Button
            testID="compact-submit-button"
            class="px-4 py-2 rounded-lg bg-primary active:opacity-90"
            disabled={isCompacting() || Boolean(props.disabled)}
            onPress={() => {
              void handleSubmit();
            }}
          >
            <Text class="text-primary-foreground font-medium" style={{ fontSize: 13 }}>
              {() => (isCompacting() ? "Compacting..." : "Compact Now")}
            </Text>
          </Button>
        </View>
      </View>
    </Dialog>
  );
}
