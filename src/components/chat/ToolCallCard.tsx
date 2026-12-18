import { computed, Text, View } from "nsh";
import { Button, Collapsible } from "nsh/base";
import type { ToolCallStatus, ToolCallView } from "../../state/types";

const LONG_OUTPUT_LINE_THRESHOLD = 4;
const LONG_OUTPUT_CHAR_THRESHOLD = 240;

export interface ToolCallCardProps {
  toolCall: ToolCallView;
  outputExpanded: boolean;
  argsExpanded?: boolean;
  onToggleOutput: (toolCallId: string) => void;
  onToggleArgs?: (toolCallId: string) => void;
}

function statusLabel(status: ToolCallStatus): string {
  switch (status) {
    case "streaming_args":
      return "Preparing...";
    case "running":
      return "Running...";
    case "success":
      return "Done";
    case "error":
      return "Error";
  }
}

function statusBadgeClass(status: ToolCallStatus): string {
  switch (status) {
    case "streaming_args":
    case "running":
      return "bg-secondary text-secondary-foreground border border-border";
    case "success":
      return "bg-secondary text-foreground border border-border";
    case "error":
      return "bg-destructive/15 text-destructive border border-destructive/40";
  }
}

export function isLongToolOutput(text: string): boolean {
  if (text.length > LONG_OUTPUT_CHAR_THRESHOLD) {
    return true;
  }
  const lines = text.split(/\r?\n/);
  return lines.length > LONG_OUTPUT_LINE_THRESHOLD;
}

function previewOutput(text: string): string {
  const lines = text.split(/\r?\n/);
  const head = lines.slice(0, LONG_OUTPUT_LINE_THRESHOLD).join("\n");
  if (head.length > LONG_OUTPUT_CHAR_THRESHOLD) {
    return `${head.slice(0, LONG_OUTPUT_CHAR_THRESHOLD - 3)}...`;
  }
  return lines.length > LONG_OUTPUT_LINE_THRESHOLD ? `${head}\n...` : head;
}

/**
 * Compact structured card rendering a tool call's arguments, lifecycle status, and output.
 */
export function ToolCallCard(props: ToolCallCardProps) {
  const isError = computed(
    () => props.toolCall.isError || props.toolCall.status === "error",
  );
  const longOutput = computed(() => isLongToolOutput(props.toolCall.outputText));
  const lineCount = computed(() =>
    props.toolCall.outputText.length === 0
      ? 0
      : props.toolCall.outputText.split(/\r?\n/).length,
  );
  const hasOutput = computed(() => props.toolCall.outputText.length > 0);
  const hasArgs = computed(() => props.toolCall.argsText.trim().length > 0);

  return (
    <View
      testID={`tool-card-${props.toolCall.id}`}
      class={
        isError()
          ? "rounded-lg border border-destructive/50 bg-destructive/5 px-3 py-2 gap-2"
          : "rounded-lg border border-border bg-card px-3 py-2 gap-2"
      }
    >
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2 flex-1">
          <Text class="text-foreground font-mono font-semibold" style={{ fontSize: 12 }}>
            {() => props.toolCall.name}
          </Text>
          <Text
            testID={`tool-summary-${props.toolCall.id}`}
            class="text-muted-foreground flex-1"
            style={{ fontSize: 12 }}
          >
            {() => props.toolCall.summary}
          </Text>
        </View>

        <View class="flex-row items-center gap-2">
          <If when={props.toolCall.durationMs !== undefined}>
            <Text class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
              {() => `${props.toolCall.durationMs}ms`}
            </Text>
          </If>
          <View
            testID={`tool-status-${props.toolCall.id}`}
            class={`px-2 py-0.5 rounded-md ${statusBadgeClass(props.toolCall.status)}`}
          >
            <Text
              class={isError() ? "text-destructive font-medium" : "text-foreground font-medium"}
              style={{ fontSize: 11 }}
            >
              {() => statusLabel(props.toolCall.status)}
            </Text>
          </View>
        </View>
      </View>

      <If when={props.toolCall.status === "streaming_args" && hasArgs()}>
        <View class="rounded bg-muted/50 px-2 py-1">
          <Text class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
            {() => props.toolCall.argsText}
          </Text>
        </View>
      </If>

      <If when={props.toolCall.status !== "streaming_args" && hasArgs() && props.onToggleArgs}>
        <Collapsible
          open={Boolean(props.argsExpanded)}
          reveal
          content={
            <View class="mt-1 rounded bg-muted/50 p-2">
              <Text class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
                {() => props.toolCall.argsText}
              </Text>
            </View>
          }
        >
          <Button
            testID={`tool-args-toggle-${props.toolCall.id}`}
            class="self-start px-1.5 py-0.5 rounded bg-secondary/60"
            onPress={() => props.onToggleArgs?.(props.toolCall.id)}
          >
            <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
              {() => (props.argsExpanded ? "Hide args" : "Show args")}
            </Text>
          </Button>
        </Collapsible>
      </If>

      <If when={hasOutput()}>
        <If
          when={longOutput()}
          else={
            <View
              testID={`tool-output-${props.toolCall.id}`}
              class={
                isError()
                  ? "rounded bg-destructive/10 px-2 py-1.5"
                  : "rounded bg-muted/40 px-2 py-1.5"
              }
            >
              <Text
                class={isError() ? "text-destructive font-mono" : "text-foreground font-mono"}
                style={{ fontSize: 12 }}
              >
                {() => props.toolCall.outputText}
              </Text>
            </View>
          }
        >
          <Collapsible
            open={props.outputExpanded}
            reveal
            content={
              <View
                testID={`tool-output-full-${props.toolCall.id}`}
                class={
                  isError()
                    ? "mt-1 rounded bg-destructive/10 p-2"
                    : "mt-1 rounded bg-muted/40 p-2"
                }
              >
                <Text
                  class={isError() ? "text-destructive font-mono" : "text-foreground font-mono"}
                  style={{ fontSize: 12 }}
                >
                  {() => props.toolCall.outputText}
                </Text>
              </View>
            }
          >
            <View class="gap-1">
              <If when={!props.outputExpanded}>
                <View
                  testID={`tool-output-preview-${props.toolCall.id}`}
                  class={
                    isError()
                      ? "rounded bg-destructive/10 px-2 py-1.5"
                      : "rounded bg-muted/40 px-2 py-1.5"
                  }
                >
                  <Text
                    class={isError() ? "text-destructive font-mono" : "text-muted-foreground font-mono"}
                    style={{ fontSize: 12 }}
                  >
                    {() => previewOutput(props.toolCall.outputText)}
                  </Text>
                </View>
              </If>
              <Button
                testID={`tool-output-toggle-${props.toolCall.id}`}
                class="self-start px-2 py-1 rounded bg-secondary border border-border"
                onPress={() => props.onToggleOutput(props.toolCall.id)}
              >
                <Text class="text-secondary-foreground font-medium" style={{ fontSize: 11 }}>
                  {() =>
                    props.outputExpanded
                      ? "Collapse output"
                      : `Show full output (${lineCount()} lines)`
                  }
                </Text>
              </Button>
            </View>
          </Collapsible>
        </If>
      </If>
    </View>
  );
}
