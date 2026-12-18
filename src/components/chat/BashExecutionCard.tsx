import { computed, Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { TimelineItem } from "../../state/types";

export type BashTimelineItem = Extract<TimelineItem, { kind: "bash" }>;

export interface BashExecutionCardProps {
  item: Pick<
    BashTimelineItem,
    | "id"
    | "command"
    | "output"
    | "isRunning"
    | "exitCode"
    | "cancelled"
    | "truncated"
    | "excludeFromContext"
    | "fullOutputPath"
  >;
  onAbortBash?: () => void | Promise<void>;
}

function resolveStatusLabel(item: BashExecutionCardProps["item"]): string {
  if (item.isRunning) {
    return "Running...";
  }
  if (item.cancelled) {
    return "Cancelled";
  }
  return `Exit ${item.exitCode ?? 0}`;
}

/**
 * Timeline card for `!bash` and `!!bash` inline local shell executions, supporting live streaming and history replay.
 */
export function BashExecutionCard(props: BashExecutionCardProps) {
  const isError = computed(
    () =>
      !props.item.isRunning &&
      (props.item.cancelled || (props.item.exitCode !== undefined && props.item.exitCode !== 0)),
  );

  const statusLabel = computed(() => resolveStatusLabel(props.item));

  const contextLabel = computed(() =>
    props.item.excludeFromContext ? "Local Only" : "In Context",
  );

  return (
    <View
      testID={`bash-card-${props.item.id}`}
      class={
        isError()
          ? "rounded-xl border border-destructive/50 bg-destructive/5 px-3.5 py-2.5 gap-2"
          : "rounded-xl border border-border bg-card px-3.5 py-2.5 gap-2"
      }
    >
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2 flex-1">
          <View class="px-1.5 py-0.5 rounded bg-secondary border border-border">
            <Text class="text-secondary-foreground font-mono font-semibold" style={{ fontSize: 11 }}>
              {() => (props.item.excludeFromContext ? "!! bash" : "! bash")}
            </Text>
          </View>
          <Text
            testID={`bash-command-${props.item.id}`}
            class="text-foreground font-mono flex-1"
            style={{ fontSize: 12 }}
          >
            {() => props.item.command}
          </Text>
        </View>

        <View class="flex-row items-center gap-1.5">
          <View
            testID={`bash-context-badge-${props.item.id}`}
            class={
              props.item.excludeFromContext
                ? "px-2 py-0.5 rounded-md bg-muted border border-border"
                : "px-2 py-0.5 rounded-md bg-primary/15 border border-primary/40"
            }
          >
            <Text
              class={
                props.item.excludeFromContext
                  ? "text-muted-foreground font-medium"
                  : "text-primary font-medium"
              }
              style={{ fontSize: 11 }}
            >
              {() => contextLabel()}
            </Text>
          </View>

          <View
            testID={`bash-status-${props.item.id}`}
            class={
              isError()
                ? "px-2 py-0.5 rounded-md bg-destructive/15 border border-destructive/40"
                : "px-2 py-0.5 rounded-md bg-secondary border border-border"
            }
          >
            <Text
              class={isError() ? "text-destructive font-medium" : "text-foreground font-medium"}
              style={{ fontSize: 11 }}
            >
              {() => statusLabel()}
            </Text>
          </View>

          <If when={props.item.isRunning && Boolean(props.onAbortBash)}>
            <Button
              testID={`bash-abort-${props.item.id}`}
              class="px-2 py-0.5 rounded-md bg-destructive active:opacity-90"
              onPress={() => {
                void props.onAbortBash?.();
              }}
            >
              <Text class="text-white font-medium" style={{ fontSize: 11 }}>
                Abort
              </Text>
            </Button>
          </If>
        </View>
      </View>

      <If
        when={props.item.output.length > 0}
        else={
          <If when={props.item.isRunning}>
            <View
              testID={`bash-output-pending-${props.item.id}`}
              class="rounded bg-muted/40 px-2.5 py-1.5"
            >
              <Text class="text-muted-foreground font-mono" style={{ fontSize: 12 }}>
                Running command...
              </Text>
            </View>
          </If>
        }
      >
        <Scroll
          class="max-h-72 rounded bg-muted/40"
          contentClass="px-2.5 py-2"
        >
          <Text
            testID={`bash-output-${props.item.id}`}
            class={isError() ? "text-destructive font-mono" : "text-foreground font-mono"}
            style={{ fontSize: 12 }}
          >
            {() => props.item.output}
          </Text>
        </Scroll>
      </If>

      <If when={props.item.truncated}>
        <View
          testID={`bash-truncated-${props.item.id}`}
          class="flex-row flex-wrap items-center gap-2 rounded bg-secondary/50 px-2 py-1"
        >
          <Text class="text-muted-foreground font-medium" style={{ fontSize: 11 }}>
            Output truncated.
          </Text>
          <If when={Boolean(props.item.fullOutputPath)}>
            <Text class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
              {() => `Full log: ${props.item.fullOutputPath ?? ""}`}
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}
