import { computed, linkedSignal, Scroll, Text, View } from "nsh";
import { Button, Sheet } from "nsh/base";
import type {
  AgentMessage,
  AssistantContentBlock,
  ImageContent,
  SessionEntry,
  SessionTreeNode,
  TextContent,
} from "../../rpc/types";
import type { FlattenedTreeRow, SessionTreeDrawerProps } from "./types";

function truncateLine(text: string, maxLength = 96): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLength) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxLength - 1)}…`;
}

function extractTextFromParts(
  content: string | readonly (TextContent | ImageContent)[]
): string {
  if (typeof content === "string") {
    return content;
  }
  const chunks: string[] = [];
  for (const part of content) {
    switch (part.type) {
      case "text":
        if (part.text.trim().length > 0) {
          chunks.push(part.text);
        }
        break;
      case "image":
        chunks.push("[image]");
        break;
    }
  }
  return chunks.join(" ");
}

function extractAssistantSummary(blocks: readonly AssistantContentBlock[]): string {
  const textParts: string[] = [];
  const toolNames: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case "text":
        if (block.text.trim().length > 0) {
          textParts.push(block.text);
        }
        break;
      case "toolCall":
        toolNames.push(block.name);
        break;
      case "thinking":
        break;
    }
  }
  if (textParts.length > 0) {
    return truncateLine(textParts.join(" "));
  }
  if (toolNames.length > 0) {
    return truncateLine(`Tools: ${toolNames.join(", ")}`);
  }
  return "(assistant turn)";
}

function summarizeMessage(message: AgentMessage): { typeLabel: string; summary: string } {
  switch (message.role) {
    case "user":
      return {
        typeLabel: "User",
        summary: truncateLine(extractTextFromParts(message.content)) || "(empty prompt)",
      };
    case "assistant":
      return {
        typeLabel: "Assistant",
        summary: extractAssistantSummary(message.content),
      };
    case "toolResult":
      return {
        typeLabel: message.isError ? "Tool Error" : "Tool Result",
        summary: truncateLine(
          `${message.toolName}: ${extractTextFromParts(message.content) || "(no output)"}`
        ),
      };
    case "bashExecution":
      return {
        typeLabel: "Bash",
        summary: truncateLine(`$ ${message.command}`),
      };
    case "custom":
      return {
        typeLabel: "Custom Msg",
        summary: truncateLine(
          `${message.customType}: ${extractTextFromParts(message.content)}`
        ),
      };
    case "branchSummary":
      return {
        typeLabel: "Branch Summary",
        summary: truncateLine(message.summary),
      };
    case "compactionSummary":
      return {
        typeLabel: "Compaction",
        summary: truncateLine(
          `${message.tokensBefore} tokens: ${message.summary}`
        ),
      };
    case "system":
      return {
        typeLabel: "System",
        summary: truncateLine(
          typeof message.content === "string"
            ? message.content
            : message.content.map((p) => p.text).join(" ")
        ),
      };
  }
}

function summarizeEntry(entry: SessionEntry): { typeLabel: string; summary: string } {
  switch (entry.type) {
    case "message":
      return summarizeMessage(entry.message);
    case "compaction":
      return {
        typeLabel: "Compaction",
        summary: truncateLine(`${entry.tokensBefore} tokens — ${entry.summary}`),
      };
    case "branch_summary":
      return {
        typeLabel: "Branch Summary",
        summary: truncateLine(entry.summary),
      };
    case "label":
      return {
        typeLabel: "Label",
        summary: entry.label ? truncateLine(entry.label) : "(label cleared)",
      };
    case "model_change":
      return {
        typeLabel: "Model Change",
        summary: `${entry.provider}/${entry.modelId}`,
      };
    case "thinking_level_change":
      return {
        typeLabel: "Thinking",
        summary: `Level: ${entry.thinkingLevel}`,
      };
    case "session_info":
      return {
        typeLabel: "Session Info",
        summary: entry.name ? truncateLine(entry.name) : "Session metadata",
      };
    case "usage":
      return {
        typeLabel: "Usage",
        summary: `${entry.kind}: ${entry.provider}/${entry.model}`,
      };
    case "custom":
      return {
        typeLabel: "Custom",
        summary: entry.customType,
      };
    case "custom_message":
      return {
        typeLabel: "Extension Msg",
        summary: truncateLine(
          `${entry.customType}: ${extractTextFromParts(entry.content)}`
        ),
      };
    case "context_edit":
      return {
        typeLabel: "Context Edit",
        summary: entry.replacement === null ? `Omit ${entry.targetId}` : `Edit ${entry.targetId}`,
      };
  }
}

function buildConnector(ancestorContinues: readonly boolean[], isLastSibling: boolean): string {
  if (ancestorContinues.length === 0) {
    return "•";
  }
  let prefix = "";
  for (let i = 1; i < ancestorContinues.length; i += 1) {
    prefix += ancestorContinues[i] ? "│ " : "  ";
  }
  return `${prefix}${isLastSibling ? "└─" : "├─"}`;
}

/**
 * Flattens a hierarchical `SessionTreeNode[]` tree into depth-annotated rows for display.
 */
export function flattenSessionTree(nodes: readonly SessionTreeNode[]): FlattenedTreeRow[] {
  const rows: FlattenedTreeRow[] = [];

  function visit(
    node: SessionTreeNode,
    depth: number,
    ancestorContinues: readonly boolean[],
    isLastSibling: boolean,
    isBranchChild: boolean
  ): void {
    const { typeLabel, summary } = summarizeEntry(node.entry);
    rows.push({
      id: node.entry.id,
      depth,
      connector: buildConnector(ancestorContinues, isLastSibling),
      isBranchChild,
      typeLabel,
      summary,
      label: node.label,
      timestamp: node.entry.timestamp,
      entry: node.entry,
    });

    const childCount = node.children.length;
    for (let idx = 0; idx < childCount; idx += 1) {
      const child = node.children[idx];
      if (!child) continue;
      const last = idx === childCount - 1;
      visit(
        child,
        depth + 1,
        [...ancestorContinues, !isLastSibling],
        last,
        childCount > 1
      );
    }
  }

  for (let idx = 0; idx < nodes.length; idx += 1) {
    const root = nodes[idx];
    if (!root) continue;
    visit(root, 0, [], idx === nodes.length - 1, nodes.length > 1);
  }

  return rows;
}

function badgeClassForType(typeLabel: string, isLeaf: boolean): string {
  if (isLeaf) {
    return "px-1.5 py-0.5 rounded bg-primary/20 border border-primary/40";
  }
  if (typeLabel === "User") {
    return "px-1.5 py-0.5 rounded bg-accent border border-primary/30";
  }
  if (typeLabel === "Compaction" || typeLabel === "Branch Summary") {
    return "px-1.5 py-0.5 rounded bg-chart-3/15 border border-chart-3/40";
  }
  return "px-1.5 py-0.5 rounded bg-secondary border border-border";
}

function badgeTextClassForType(typeLabel: string, isLeaf: boolean): string {
  if (isLeaf) {
    return "text-primary font-semibold";
  }
  if (typeLabel === "User") {
    return "text-accent-foreground font-medium";
  }
  if (typeLabel === "Compaction" || typeLabel === "Branch Summary") {
    return "text-chart-3 font-medium";
  }
  return "text-secondary-foreground font-medium";
}

/**
 * Slide-over drawer rendering `get_tree` branches, node summaries, active leaf badge, and Fork actions.
 */
export function SessionTreeDrawer(props: SessionTreeDrawerProps) {
  const localForkingId = linkedSignal<string | null>(() => {
    void props.open;
    return null;
  });
  const localError = linkedSignal<string | null>(() => {
    void props.open;
    return null;
  });

  const rows = computed(() => flattenSessionTree(props.tree));
  const forkableIds = computed(() => {
    const raw = props.forkableEntryIds;
    if (!raw) {
      return new Set<string>();
    }
    return raw instanceof Set ? raw : new Set<string>(raw);
  });

  const activeForkingId = computed(() => props.forkingEntryId ?? localForkingId());
  const effectiveError = computed(() => localError() ?? props.error ?? null);

  async function handleFork(entryId: string): Promise<void> {
    if (activeForkingId() !== null) {
      return;
    }
    localForkingId.set(entryId);
    localError.set(null);
    try {
      await props.onFork(entryId);
    } catch (err) {
      localError.set(err instanceof Error ? err.message : String(err));
    } finally {
      localForkingId.set(null);
    }
  }

  return (
    <Sheet
      open={props.open}
      side="right"
      closeOnEscape={activeForkingId() === null}
      closeOnBackdropPress={activeForkingId() === null}
      accessibilityLabel="Session Tree"
      backdropClass="bg-black/45"
      popupClass="w-full max-w-xl h-full bg-card border-l border-border p-4 gap-3"
      onOpenChange={(e) => {
        if (!e.open) {
          props.onClose();
        }
      }}
    >
      <View testID="session-tree-drawer" class="flex-1 gap-3">
        <View class="flex-row items-center justify-between gap-2 pb-2 border-b border-border">
          <View class="gap-0.5 flex-1">
            <Text class="text-foreground font-semibold" style={{ fontSize: 15 }}>
              Session Tree
            </Text>
            <Text testID="tree-node-count" class="text-muted-foreground" style={{ fontSize: 11 }}>
              {() =>
                `${rows().length} entries${props.leafId ? ` • leaf ${props.leafId}` : ""}`
              }
            </Text>
          </View>

          <View class="flex-row items-center gap-1.5">
            <If when={props.onRefresh}>
              {(onRefresh) => (
                <Button
                  testID="tree-drawer-refresh"
                  disabled={Boolean(props.loading) || activeForkingId() !== null}
                  class="px-2.5 py-1 rounded-md bg-secondary border border-border"
                  onPress={() => {
                    void onRefresh()();
                  }}
                >
                  <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                    {() => (props.loading ? "Refreshing..." : "Refresh")}
                  </Text>
                </Button>
              )}
            </If>

            <Button
              testID="tree-drawer-close"
              disabled={activeForkingId() !== null}
              class="px-2.5 py-1 rounded-md bg-secondary border border-border"
              onPress={props.onClose}
            >
              <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                Close
              </Text>
            </Button>
          </View>
        </View>

        <If when={effectiveError()}>
          {(err) => (
            <View
              testID="tree-drawer-error"
              class="px-3 py-2 rounded-lg bg-destructive/10 border border-destructive/30"
            >
              <Text class="text-destructive" style={{ fontSize: 12 }}>
                {err()}
              </Text>
            </View>
          )}
        </If>

        <If when={props.loading && rows().length === 0}>
          <View testID="tree-drawer-loading" class="flex-1 items-center justify-center py-8">
            <Text class="text-muted-foreground" style={{ fontSize: 13 }}>
              Loading session tree...
            </Text>
          </View>
        </If>

        <If when={!props.loading && !effectiveError() && rows().length === 0}>
          <View testID="tree-drawer-empty" class="flex-1 items-center justify-center py-8">
            <Text class="text-muted-foreground" style={{ fontSize: 13 }}>
              No entries in this session yet.
            </Text>
          </View>
        </If>

        <If when={rows().length > 0}>
          <Scroll testID="tree-drawer-scroll" class="flex-1" contentClass="gap-1.5 pr-1">
            <Each of={rows()} key={(row) => row.id}>
              {(row) => {
                const isLeaf = () => props.leafId !== null && row().id === props.leafId;
                const isForkable = () => forkableIds().has(row().id);
                const isForkingThis = () => activeForkingId() === row().id;

                return (
                  <View
                    testID={`tree-node-${row().id}`}
                    class={
                      isLeaf()
                        ? "w-full rounded-lg border border-primary bg-primary/10 px-2.5 py-2 gap-1"
                        : "w-full rounded-lg border border-border bg-background px-2.5 py-2 gap-1"
                    }
                    style={{ marginLeft: Math.min(row().depth * 14, 140) }}
                  >
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row flex-wrap items-center gap-1.5 flex-1">
                        <Text
                          class="text-muted-foreground font-mono"
                          style={{ fontSize: 11 }}
                        >
                          {() => row().connector}
                        </Text>

                        <View class={badgeClassForType(row().typeLabel, isLeaf())}>
                          <Text
                            class={badgeTextClassForType(row().typeLabel, isLeaf())}
                            style={{ fontSize: 10 }}
                          >
                            {() => row().typeLabel}
                          </Text>
                        </View>

                        <If when={row().isBranchChild}>
                          <View class="px-1.5 py-0.5 rounded bg-muted border border-border">
                            <Text class="text-muted-foreground" style={{ fontSize: 10 }}>
                              Branch
                            </Text>
                          </View>
                        </If>

                        <If when={isLeaf()}>
                          <View
                            testID={`tree-active-leaf-badge-${row().id}`}
                            class="px-1.5 py-0.5 rounded bg-primary"
                          >
                            <Text class="text-primary-foreground font-semibold" style={{ fontSize: 10 }}>
                              Active Leaf
                            </Text>
                          </View>
                        </If>

                        <If when={row().label}>
                          {(lbl) => (
                            <View
                              testID={`tree-node-label-${row().id}`}
                              class="px-1.5 py-0.5 rounded bg-secondary border border-border"
                            >
                              <Text class="text-secondary-foreground" style={{ fontSize: 10 }}>
                                {() => `#${lbl()}`}
                              </Text>
                            </View>
                          )}
                        </If>
                      </View>

                      <If when={isForkable()}>
                        <Button
                          testID={`tree-fork-button-${row().id}`}
                          disabled={activeForkingId() !== null}
                          class="px-2 py-1 rounded-md bg-secondary border border-border hover:bg-accent"
                          onPress={() => {
                            void handleFork(row().id);
                          }}
                        >
                          <Text class="text-secondary-foreground font-medium" style={{ fontSize: 11 }}>
                            {() => (isForkingThis() ? "Forking..." : "Fork")}
                          </Text>
                        </Button>
                      </If>
                    </View>

                    <Text
                      class={
                        isLeaf() ? "text-foreground font-medium" : "text-muted-foreground"
                      }
                      style={{ fontSize: 12 }}
                    >
                      {() => row().summary}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </Scroll>
        </If>
      </View>
    </Sheet>
  );
}
