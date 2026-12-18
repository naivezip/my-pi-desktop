import { computed, Text, View } from "nsh";
import { Collapsible } from "nsh/base";

export interface ThinkingBlockProps {
  blockId: string;
  text: string;
  isStreaming: boolean;
  redacted?: boolean;
  open: boolean;
  onToggle: (blockId: string) => void;
}

function formatSummaryHint(text: string, isStreaming: boolean, redacted?: boolean): string {
  if (redacted) {
    return "redacted";
  }
  if (isStreaming) {
    return text.length > 0 ? `${text.length} chars` : "streaming";
  }
  const lineCount = text.length === 0 ? 0 : text.split(/\r?\n/).length;
  return lineCount === 1 ? "1 line" : `${lineCount} lines`;
}

/**
 * Collapsible reasoning block that updates live while streaming and stays compact when complete.
 */
export function ThinkingBlock(props: ThinkingBlockProps) {
  const titleText = computed(() => {
    if (props.isStreaming) {
      return "Thinking...";
    }
    if (props.redacted) {
      return "Thinking (redacted)";
    }
    return "Thought process";
  });

  const hintText = computed(() =>
    formatSummaryHint(props.text, props.isStreaming, props.redacted),
  );

  return (
    <View
      testID={`thinking-block-${props.blockId}`}
      class="rounded-lg border border-border bg-muted/40 px-3 py-2"
    >
      <Collapsible
        open={props.open}
        reveal
        content={
          <View
            testID={`thinking-body-${props.blockId}`}
            class="mt-2 border-t border-border/60 pt-2"
          >
            <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
              {() =>
                props.redacted && props.text.length === 0
                  ? "[Redacted reasoning content]"
                  : props.text || (props.isStreaming ? "..." : "(empty)")
              }
            </Text>
          </View>
        }
      >
        <View
          role="button"
          testID={`thinking-toggle-${props.blockId}`}
          accessibilityLabel={titleText()}
          accessibilityState={{ expanded: props.open }}
          class="flex-row items-center justify-between gap-2"
          onPress={() => props.onToggle(props.blockId)}
        >
          <View class="flex-row items-center gap-2">
            <Text class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
              {() => (props.open ? "[-]" : "[+]")}
            </Text>
            <Text
              class={
                props.isStreaming
                  ? "text-primary font-medium"
                  : "text-muted-foreground font-medium"
              }
              style={{ fontSize: 12 }}
            >
              {() => titleText()}
            </Text>
          </View>
          <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
            {() => hintText()}
          </Text>
        </View>
      </Collapsible>
    </View>
  );
}
