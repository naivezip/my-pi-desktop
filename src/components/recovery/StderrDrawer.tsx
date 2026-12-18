import { Clipboard, computed, Scroll, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { StderrDrawerProps } from "./types";

export function StderrDrawer(props: StderrDrawerProps) {
  const copyStatus = signal<"idle" | "copied" | "failed">("idle");
  const copyError = signal<string | null>(null);

  const hasLines = computed(() => props.lines.length > 0);

  async function handleCopy() {
    if (!hasLines()) return;
    const text = props.lines.join("\n");
    copyError.set(null);
    try {
      const result = await Clipboard.writeText(text);
      if (result === "failed") {
        copyStatus.set("failed");
        copyError.set("Clipboard refused text write.");
        return;
      }
      await props.onCopy?.(text);
      copyStatus.set("copied");
    } catch (err) {
      copyStatus.set("failed");
      copyError.set(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <If when={props.open}>
      <View
        testID="stderr-drawer"
        class="w-full h-56 bg-card border-t border-border p-3 gap-2"
      >
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <Text class="text-foreground font-semibold" style={{ fontSize: 13 }}>
              Diagnostics (stderr)
            </Text>
            <Text testID="stderr-line-count" class="text-muted-foreground" style={{ fontSize: 11 }}>
              {() => `${props.lines.length} lines`}
            </Text>
            <If when={props.processLabel}>
              {(label) => (
                <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                  {label()}
                </Text>
              )}
            </If>
            <If when={copyStatus() === "copied"}>
              <Text testID="stderr-copy-feedback" class="text-primary font-medium" style={{ fontSize: 11 }}>
                Copied
              </Text>
            </If>
            <If when={copyError()}>
              {(err) => (
                <Text testID="stderr-copy-error" class="text-destructive" style={{ fontSize: 11 }}>
                  {err()}
                </Text>
              )}
            </If>
          </View>

          <View class="flex-row items-center gap-1.5">
            <Button
              testID="stderr-copy-button"
              class="px-2.5 py-1 rounded-md bg-secondary border border-border"
              disabled={!hasLines()}
              onPress={() => {
                void handleCopy();
              }}
            >
              <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                Copy
              </Text>
            </Button>

            <If when={props.onClear}>
              {(onClear) => (
                <Button
                  testID="stderr-clear-button"
                  class="px-2.5 py-1 rounded-md bg-secondary border border-border"
                  disabled={!hasLines()}
                  onPress={() => {
                    copyStatus.set("idle");
                    onClear()();
                  }}
                >
                  <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                    Clear
                  </Text>
                </Button>
              )}
            </If>

            <Button
              testID="stderr-close-button"
              class="px-2.5 py-1 rounded-md bg-secondary border border-border"
              onPress={props.onClose}
            >
              <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                Close
              </Text>
            </Button>
          </View>
        </View>

        <Scroll
          testID="stderr-scroll"
          class="flex-1 rounded-lg bg-background border border-border p-2.5"
          contentClass="gap-0.5"
        >
          <If when={!hasLines()}>
            <Text testID="stderr-empty" class="text-muted-foreground" style={{ fontSize: 12 }}>
              No stderr output recorded.
            </Text>
          </If>
          <If when={hasLines()}>
            <View selectable class="gap-0.5">
              <Each of={props.lines} key="index">
                {(line) => (
                  <Text
                    class="text-foreground"
                    style={{ fontFamily: "monospace", fontSize: 12 }}
                  >
                    {line()}
                  </Text>
                )}
              </Each>
            </View>
          </If>
        </Scroll>
      </View>
    </If>
  );
}
