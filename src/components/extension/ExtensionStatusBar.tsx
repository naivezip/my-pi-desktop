import { computed, Text, View } from "nsh";
import type { ExtensionStatusBarProps } from "./types";

/**
 * Renders the active session's `setStatus` keyed entries as compact pills; hidden when empty.
 */
export function ExtensionStatusBar(props: ExtensionStatusBarProps) {
  const entries = computed(() =>
    Object.entries(props.statuses).filter(([, value]) => value.trim().length > 0)
  );

  return (
    <If when={entries().length > 0}>
      <View
        testID="extension-status-bar"
        class="flex-row flex-wrap items-center gap-1.5 px-4 py-1.5 border-t border-border bg-muted/40"
      >
        <Each of={entries()} key={([key]) => key}>
          {(entry) => (
            <View
              testID={`extension-status-${entry()[0]}`}
              class="px-2 py-0.5 rounded-md bg-secondary border border-border"
            >
              <Text class="text-secondary-foreground font-mono" style={{ fontSize: 11 }}>
                {() => entry()[1]}
              </Text>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}
