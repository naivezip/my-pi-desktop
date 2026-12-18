import { computed, signal, Text, View } from "nsh";
import { Select, type SelectItem } from "nsh/base";
import type { ThinkingLevel, ThinkingLevelPickerProps } from "./types";

const LEVEL_LABELS: Record<ThinkingLevel, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

function isThinkingLevel(value: string): value is ThinkingLevel {
  return Object.hasOwn(LEVEL_LABELS, value);
}

export function isThinkingDisabledForModel(props: {
  activeModel: ThinkingLevelPickerProps["activeModel"];
  availableLevels: readonly ThinkingLevel[];
}): boolean {
  if (!props.activeModel) return true;
  if (!props.activeModel.reasoning) return true;
  if (props.availableLevels.length === 0) return true;
  return props.availableLevels.every((level) => level === "off");
}

export function ThinkingLevelPicker(props: ThinkingLevelPickerProps) {
  const pending = signal(false);
  const localError = signal<string | null>(null);

  const nonReasoning = computed(() =>
    isThinkingDisabledForModel({
      activeModel: props.activeModel,
      availableLevels: props.availableLevels,
    })
  );

  const items = computed<SelectItem[]>(() => {
    if (nonReasoning()) {
      return [{ value: "off", title: LEVEL_LABELS.off, disabled: true }];
    }
    return props.availableLevels.map((level) => ({
      value: level,
      title: LEVEL_LABELS[level],
    }));
  });

  const controlDisabled = computed(
    () => Boolean(props.disabled) || nonReasoning() || pending()
  );

  const displayLabel = computed(() => {
    if (nonReasoning()) return "Thinking: Off (N/A)";
    const label = LEVEL_LABELS[props.thinkingLevel];
    return pending() ? `Thinking: ${label}...` : `Thinking: ${label}`;
  });

  const effectiveError = computed(() => localError() ?? props.switchError ?? null);

  async function handleSelect(nextValue: string | null) {
    if (!nextValue || !isThinkingLevel(nextValue)) return;
    if (nextValue === props.thinkingLevel || controlDisabled()) return;

    pending.set(true);
    localError.set(null);
    try {
      await props.onSelectLevel(nextValue);
    } catch (err) {
      localError.set(err instanceof Error ? err.message : String(err));
    } finally {
      pending.set(false);
    }
  }

  return (
    <View class="gap-1">
      <Select
        testID="thinking-level-select"
        accessibilityLabel="Thinking level"
        items={items()}
        value={nonReasoning() ? "off" : props.thinkingLevel}
        disabled={controlDisabled()}
        popupClass="rounded-lg bg-card border border-border p-1 min-w-36"
        listClass="gap-0.5"
        itemClass="px-2.5 py-1.5 rounded-md text-foreground hover:bg-secondary focus:bg-secondary selected:bg-primary/15"
        onChange={(e) => {
          void handleSelect(e.value);
        }}
        trigger={
          <View
            testID="thinking-level-trigger"
            class={
              controlDisabled()
                ? "px-2.5 py-1.5 rounded-md border border-border bg-secondary/50 opacity-60"
                : "px-2.5 py-1.5 rounded-md border border-border bg-secondary hover:bg-secondary/80"
            }
          >
            <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
              {displayLabel()}
            </Text>
          </View>
        }
      />
      <If when={effectiveError()}>
        {(err) => (
          <Text testID="thinking-level-error" class="text-destructive" style={{ fontSize: 11 }}>
            {err()}
          </Text>
        )}
      </If>
    </View>
  );
}
