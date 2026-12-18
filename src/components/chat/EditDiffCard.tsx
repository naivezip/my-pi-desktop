import { computed, Text, View } from "nsh";
import { Button, DiffView } from "nsh/base";
import type { ToolCallStatus, ToolCallView } from "../../state/types";

export interface EditDiffCardProps {
  toolCall: ToolCallView;
  expanded: boolean;
  onToggleExpand: (toolCallId: string) => void;
}

function statusLabel(status: ToolCallStatus): string {
  switch (status) {
    case "streaming_args":
      return "Preparing edit...";
    case "running":
      return "Applying edit...";
    case "success":
      return "Edited";
    case "error":
      return "Edit failed";
  }
}

/**
 * Specialized `edit` tool call card embedding `nsh/base` `DiffView` with safe fallback.
 */
export function EditDiffCard(props: EditDiffCardProps) {
  const isError = computed(
    () => props.toolCall.isError || props.toolCall.status === "error",
  );
  const editData = computed(() => props.toolCall.editData);
  const hasPatch = computed(() => {
    const patch = editData()?.patch;
    return typeof patch === "string" && patch.trim().length > 0;
  });
  const hasEdits = computed(() => (editData()?.edits.length ?? 0) > 0);
  const hasDiffViewContent = computed(() => hasPatch() || hasEdits());
  const filePath = computed(() => editData()?.path ?? props.toolCall.summary);

  return (
    <View
      testID={`edit-diff-card-${props.toolCall.id}`}
      class={
        isError()
          ? "rounded-lg border border-destructive/50 bg-destructive/5 px-3 py-2 gap-2"
          : "rounded-lg border border-border bg-card px-3 py-2 gap-2"
      }
    >
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2 flex-1">
          <View class="px-1.5 py-0.5 rounded bg-secondary border border-border">
            <Text class="text-secondary-foreground font-mono font-semibold" style={{ fontSize: 11 }}>
              edit
            </Text>
          </View>
          <Text
            testID={`edit-path-${props.toolCall.id}`}
            class="text-foreground font-mono flex-1"
            style={{ fontSize: 12 }}
          >
            {() => filePath()}
          </Text>
        </View>

        <View class="flex-row items-center gap-2">
          <If when={hasDiffViewContent()}>
            <Button
              testID={`edit-expand-toggle-${props.toolCall.id}`}
              class="px-2 py-0.5 rounded bg-secondary border border-border"
              onPress={() => props.onToggleExpand(props.toolCall.id)}
            >
              <Text class="text-secondary-foreground font-medium" style={{ fontSize: 11 }}>
                {() => (props.expanded ? "Compact diff" : "Full diff")}
              </Text>
            </Button>
          </If>
          <View
            testID={`edit-status-${props.toolCall.id}`}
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
              {() => statusLabel(props.toolCall.status)}
            </Text>
          </View>
        </View>
      </View>

      <If
        when={hasDiffViewContent()}
        else={
          <View
            testID={`edit-fallback-${props.toolCall.id}`}
            class="rounded bg-muted/40 p-2 gap-1"
          >
            <If when={props.toolCall.argsText.trim().length > 0}>
              <Text class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
                {() => props.toolCall.argsText}
              </Text>
            </If>
            <If when={props.toolCall.outputText.trim().length > 0}>
              <Text
                class={isError() ? "text-destructive font-mono" : "text-foreground font-mono"}
                style={{ fontSize: 12 }}
              >
                {() => props.toolCall.outputText}
              </Text>
            </If>
          </View>
        }
      >
        <If
          when={hasPatch()}
          else={
            <View class="gap-2">
              <Each of={editData()?.edits ?? []} key={(_edit, idx) => idx}>
                {(edit) => (
                  <View class="rounded border border-border overflow-hidden">
                    <DiffView
                      oldValue={edit().oldText}
                      newValue={edit().newText}
                      language={editData()?.path ?? null}
                      layout="unified"
                      lineNumbers
                      softWrap
                      contextLines={props.expanded ? undefined : 2}
                      expandAll={props.expanded}
                      style={{ maxHeight: props.expanded ? 520 : 220 }}
                    />
                  </View>
                )}
              </Each>
            </View>
          }
        >
          <View class="rounded border border-border overflow-hidden">
            <DiffView
              patch={editData()?.patch ?? null}
              language={editData()?.path ?? null}
              layout="unified"
              lineNumbers
              softWrap
              contextLines={props.expanded ? undefined : 2}
              expandAll={props.expanded}
              style={{ maxHeight: props.expanded ? 520 : 240 }}
            />
          </View>
        </If>
      </If>

      <If when={isError() && props.toolCall.outputText.trim().length > 0}>
        <View
          testID={`edit-error-${props.toolCall.id}`}
          class="rounded bg-destructive/10 px-2 py-1.5"
        >
          <Text class="text-destructive font-mono" style={{ fontSize: 12 }}>
            {() => props.toolCall.outputText}
          </Text>
        </View>
      </If>
    </View>
  );
}
