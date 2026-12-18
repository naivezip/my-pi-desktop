import { computed, linkedSignal, Scroll, Text, View } from "nsh";
import { Button, Dialog, Input } from "nsh/base";
import type { ModelInfo, ModelPickerProps } from "./types";

function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return Number.isInteger(millions) ? `${millions}M ctx` : `${millions.toFixed(1)}M ctx`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K ctx`;
  }
  return `${tokens} ctx`;
}

function modelMatchesQuery(model: ModelInfo, normalizedQuery: string): boolean {
  if (normalizedQuery.length === 0) return true;
  const haystacks = [model.provider, model.id, model.name, `${model.provider}/${model.id}`];
  return haystacks.some((value) => value.toLowerCase().includes(normalizedQuery));
}

function modelKey(model: Pick<ModelInfo, "provider" | "id">): string {
  return `${model.provider}::${model.id}`;
}

export function ModelPicker(props: ModelPickerProps) {
  const query = linkedSignal(() => {
    void props.open;
    return "";
  });
  const pendingKey = linkedSignal<string | null>(() => {
    void props.open;
    return null;
  });
  const localError = linkedSignal<string | null>(() => {
    void props.open;
    return null;
  });

  const filteredModels = computed(() => {
    const q = query().trim().toLowerCase();
    return props.models.filter((model) => modelMatchesQuery(model, q));
  });

  const effectiveError = computed(() => localError() ?? props.switchError ?? props.error ?? null);

  function closeDialog() {
    if (pendingKey() !== null) return;
    props.onOpenChange(false);
  }

  async function handleSelect(model: ModelInfo) {
    if (props.disabled || pendingKey() !== null) return;
    const key = modelKey(model);
    pendingKey.set(key);
    localError.set(null);
    try {
      await props.onSelectModel(model.provider, model.id);
      if (!props.switchError) {
        props.onOpenChange(false);
      }
    } catch (err) {
      localError.set(err instanceof Error ? err.message : String(err));
    } finally {
      pendingKey.set(null);
    }
  }

  return (
    <Dialog
      open={props.open}
      animation="fade"
      closeOnEscape={pendingKey() === null}
      closeOnBackdropPress={pendingKey() === null}
      backdropClass="bg-black/50 items-center justify-center p-4"
      class="w-full max-w-xl"
      onOpenChange={(e) => {
        if (!e.open) closeDialog();
      }}
    >
      <View
        testID="model-picker-dialog"
        class="w-full rounded-xl bg-card border border-border p-4 gap-3"
      >
        <View class="flex-row items-center justify-between gap-2">
          <View class="gap-0.5">
            <Text class="text-foreground font-semibold" style={{ fontSize: 15 }}>
              Select Model
            </Text>
            <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
              {() => `${filteredModels().length} of ${props.models.length} models`}
            </Text>
          </View>
          <View class="flex-row items-center gap-2">
            <If when={props.onRefresh}>
              {(onRefresh) => (
                <Button
                  testID="model-picker-refresh"
                  class="px-2.5 py-1 rounded-md bg-secondary border border-border"
                  disabled={Boolean(props.loading) || pendingKey() !== null}
                  onPress={() => onRefresh()()}
                >
                  <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                    {() => (props.loading ? "Refreshing..." : "Refresh")}
                  </Text>
                </Button>
              )}
            </If>
            <Button
              testID="model-picker-close"
              class="px-2.5 py-1 rounded-md bg-secondary border border-border"
              disabled={pendingKey() !== null}
              onPress={closeDialog}
            >
              <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                Close
              </Text>
            </Button>
          </View>
        </View>

        <Input
          testID="model-search-input"
          autoFocus
          class="px-3 py-2 rounded-lg border border-input bg-background text-foreground"
          value={query()}
          placeholder="Search by provider, name, or model id..."
          onChange={(e) => query.set(e.value)}
        />

        <If when={effectiveError()}>
          {(err) => (
            <View
              testID="model-picker-error"
              class="px-3 py-2 rounded-lg bg-destructive/10 border border-destructive/30"
            >
              <Text class="text-destructive" style={{ fontSize: 12 }}>
                {err()}
              </Text>
            </View>
          )}
        </If>

        <If when={props.loading && props.models.length === 0}>
          <View testID="model-picker-loading" class="py-6 items-center justify-center">
            <Text class="text-muted-foreground" style={{ fontSize: 13 }}>
              Loading available models...
            </Text>
          </View>
        </If>

        <If when={!props.loading && filteredModels().length === 0}>
          <View testID="model-picker-empty" class="py-6 items-center justify-center">
            <Text class="text-muted-foreground" style={{ fontSize: 13 }}>
              {() =>
                props.models.length === 0
                  ? "No models available for this session."
                  : "No models match your search."
              }
            </Text>
          </View>
        </If>

        <If when={filteredModels().length > 0}>
          <Scroll class="max-h-72" contentClass="gap-1.5">
            <Each of={filteredModels()} key={(item) => modelKey(item)}>
              {(model) => {
                const isActive = () =>
                  props.activeModel !== null &&
                  props.activeModel.provider === model().provider &&
                  props.activeModel.id === model().id;
                const isPending = () => pendingKey() === modelKey(model());

                return (
                  <Button
                    testID={`model-option-${model().provider}-${model().id}`}
                    class={
                      isActive()
                        ? "w-full px-3 py-2 rounded-lg border border-primary bg-primary/10"
                        : "w-full px-3 py-2 rounded-lg border border-border bg-background hover:bg-secondary/50"
                    }
                    disabled={Boolean(props.disabled) || pendingKey() !== null}
                    onPress={() => {
                      void handleSelect(model());
                    }}
                  >
                    <View class="w-full flex-row items-center justify-between gap-2">
                      <View class="flex-1 gap-0.5">
                        <View class="flex-row items-center gap-2">
                          <Text class="text-foreground font-medium" style={{ fontSize: 13 }}>
                            {() => model().name || model().id}
                          </Text>
                          <If when={model().reasoning}>
                            <View class="px-1.5 py-0.5 rounded bg-secondary border border-border">
                              <Text class="text-secondary-foreground" style={{ fontSize: 10 }}>
                                Reasoning
                              </Text>
                            </View>
                          </If>
                        </View>
                        <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                          {() => `${model().provider} / ${model().id}`}
                        </Text>
                      </View>
                      <View class="items-end gap-0.5">
                        <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                          {() => formatContextWindow(model().contextWindow)}
                        </Text>
                        <If when={isPending()}>
                          <Text class="text-primary font-medium" style={{ fontSize: 11 }}>
                            Switching...
                          </Text>
                        </If>
                        <If when={!isPending() && isActive()}>
                          <Text class="text-primary font-medium" style={{ fontSize: 11 }}>
                            Active
                          </Text>
                        </If>
                      </View>
                    </View>
                  </Button>
                );
              }}
            </Each>
          </Scroll>
        </If>
      </View>
    </Dialog>
  );
}
