import { computed, Text, View } from "nsh";
import type { ExtensionWidgetStackProps } from "./types";

/**
 * Renders `setWidget` text blocks for `aboveEditor` or `belowEditor`; hidden when empty.
 */
export function ExtensionWidgetStack(props: ExtensionWidgetStackProps) {
  const entries = computed(() =>
    Object.entries(props.widgets).filter(([, lines]) => lines.length > 0)
  );

  return (
    <If when={entries().length > 0}>
      <View
        testID={`extension-widgets-${props.placement}`}
        class="px-4 py-1.5 gap-1.5 bg-background"
      >
        <Each of={entries()} key={([key]) => key}>
          {(entry) => (
            <View
              testID={`extension-widget-${props.placement}-${entry()[0]}`}
              class="rounded-lg bg-card border border-border px-3 py-2 gap-0.5"
            >
              <Each of={entry()[1]} key="index">
                {(line) => (
                  <Text class="text-card-foreground font-mono" style={{ fontSize: 12 }}>
                    {line()}
                  </Text>
                )}
              </Each>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}
