import { Image, List, signal, Text, View, type ListRef } from "nsh";
import { Button, Collapsible, TextView } from "nsh/base";
import type { AssistantBlock, TimelineItem } from "../../state/types";
import { BashExecutionCard } from "./BashExecutionCard";
import { EditDiffCard } from "./EditDiffCard";
import { ThinkingBlock } from "./ThinkingBlock";
import { ToolCallCard } from "./ToolCallCard";

export interface MessageTimelineProps {
  items: readonly TimelineItem[];
  isRunning?: boolean;
  onAbortBash?: () => void | Promise<void>;
  onScrollToBottomRef?: (scrollToBottom: () => void) => void;
}

function formatTokenCount(count?: number): string {
  if (count === undefined || !Number.isFinite(count)) {
    return "--";
  }
  if (count >= 1000) {
    return `${(count / 1000).toFixed(1)}k`;
  }
  return String(count);
}

/**
 * Scrollable conversation timeline rendering user turns, inline bash executions, streaming Markdown,
 * thinking blocks, tool call cards, edit diffs, and compaction markers.
 */
export function MessageTimeline(props: MessageTimelineProps) {
  let listRef: ListRef | null = null;

  // Per-item UI state lives outside List rows because native List cells are recycled.
  const thinkingOverrides = signal<Record<string, boolean>>({});
  const toolOutputExpanded = signal<Record<string, boolean>>({});
  const toolArgsExpanded = signal<Record<string, boolean>>({});
  const editExpanded = signal<Record<string, boolean>>({});
  const compactionExpanded = signal<Record<string, boolean>>({});

  function toggleRecord(
    store: { update: (fn: (prev: Record<string, boolean>) => Record<string, boolean>) => void },
    id: string,
    defaultValue: boolean,
  ): void {
    store.update((prev) => {
      const current = prev[id] ?? defaultValue;
      return { ...prev, [id]: !current };
    });
  }

  function isThinkingOpen(blockId: string, isStreaming: boolean): boolean {
    const override = thinkingOverrides()[blockId];
    return override !== undefined ? override : isStreaming;
  }

  function renderAssistantBlock(blockAccessor: () => AssistantBlock) {
    const thinkingBlock = () => {
      const b = blockAccessor();
      return b.kind === "thinking" ? b : null;
    };
    const textBlock = () => {
      const b = blockAccessor();
      return b.kind === "text" ? b : null;
    };
    const toolCallBlock = () => {
      const b = blockAccessor();
      return b.kind === "tool_call" ? b : null;
    };

    return (
      <View>
        <If when={thinkingBlock()}>
          {(b) => (
            <ThinkingBlock
              blockId={b().id}
              text={b().text}
              isStreaming={b().isStreaming}
              redacted={b().redacted}
              open={isThinkingOpen(b().id, b().isStreaming)}
              onToggle={(id) => toggleRecord(thinkingOverrides, id, b().isStreaming)}
            />
          )}
        </If>
        <If when={textBlock()}>
          {(b) => (
            <View testID={`assistant-text-${b().id}`} class="py-0.5">
              <TextView
                markdown={b().text}
                options={{ streaming: b().isStreaming }}
                selectable
                codeBlockActions={[{ id: "copy" }]}
                class="text-foreground"
              />
            </View>
          )}
        </If>
        <If when={toolCallBlock()}>
          {(b) => (
            <If
              when={b().toolCall.name === "edit"}
              else={
                <ToolCallCard
                  toolCall={b().toolCall}
                  outputExpanded={Boolean(toolOutputExpanded()[b().toolCall.id])}
                  argsExpanded={Boolean(toolArgsExpanded()[b().toolCall.id])}
                  onToggleOutput={(id) => toggleRecord(toolOutputExpanded, id, false)}
                  onToggleArgs={(id) => toggleRecord(toolArgsExpanded, id, false)}
                />
              }
            >
              <EditDiffCard
                toolCall={b().toolCall}
                expanded={Boolean(editExpanded()[b().toolCall.id])}
                onToggleExpand={(id) => toggleRecord(editExpanded, id, false)}
              />
            </If>
          )}
        </If>
      </View>
    );
  }

  function renderTimelineRow(itemAccessor: () => TimelineItem) {
    const userItem = () => {
      const it = itemAccessor();
      return it.kind === "user" ? it : null;
    };
    const bashItem = () => {
      const it = itemAccessor();
      return it.kind === "bash" ? it : null;
    };
    const assistantItem = () => {
      const it = itemAccessor();
      return it.kind === "assistant" ? it : null;
    };
    const compactionItem = () => {
      const it = itemAccessor();
      return it.kind === "compaction" ? it : null;
    };
    const noticeItem = () => {
      const it = itemAccessor();
      return it.kind === "notice" ? it : null;
    };

    return (
      <View>
        <If when={userItem()}>
          {(u) => (
            <View testID={`timeline-user-${u().id}`} class="items-end py-1.5">
              <View class="max-w-[85%] rounded-2xl bg-primary px-4 py-2.5 gap-1.5">
                <If when={u().text.length > 0}>
                  <Text class="text-primary-foreground" style={{ fontSize: 14 }}>
                    {() => u().text}
                  </Text>
                </If>
                <If when={(u().images?.length ?? 0) > 0}>
                  <View
                    testID={`timeline-user-images-${u().id}`}
                    class="flex-row flex-wrap gap-1.5 pt-0.5"
                  >
                    <Each of={u().images ?? []} key="index">
                      {(img, idx) => (
                        <Image
                          testID={`timeline-user-image-${u().id}-${idx()}`}
                          role="image"
                          accessibilityLabel="Attached user image"
                          src={`data:${img().mimeType};base64,${img().data}`}
                          style={{ width: 64, height: 64, objectFit: "cover" }}
                          class="rounded-lg border border-primary-foreground/30 bg-background/20"
                        />
                      )}
                    </Each>
                  </View>
                </If>
                <If
                  when={(() => {
                    const imgs = u().images;
                    return u().imageCount > 0 && (!imgs || imgs.length === 0);
                  })()}
                >
                  <Text class="text-primary-foreground/80" style={{ fontSize: 11 }}>
                    {() =>
                      u().imageCount === 1
                        ? "1 image attached"
                        : `${u().imageCount} images attached`
                    }
                  </Text>
                </If>
              </View>
            </View>
          )}
        </If>

        <If when={bashItem()}>
          {(b) => <BashExecutionCard item={b()} onAbortBash={props.onAbortBash} />}
        </If>

        <If when={assistantItem()}>
          {(a) => (
            <View
              testID={`timeline-assistant-${a().id}`}
              class="rounded-xl border border-border bg-card/60 px-4 py-3 gap-2.5"
            >
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-muted-foreground font-medium" style={{ fontSize: 11 }}>
                  {() => (a().model ? `Assistant (${a().model})` : "Assistant")}
                </Text>
                <If when={a().isStreaming}>
                  <Text
                    testID={`assistant-streaming-${a().id}`}
                    class="text-primary font-medium"
                    style={{ fontSize: 11 }}
                  >
                    Streaming...
                  </Text>
                </If>
              </View>

              <View class="gap-2">
                <Each of={a().blocks} key={(block) => block.id}>
                  {(block) => renderAssistantBlock(block)}
                </Each>
              </View>

              <If when={a().isStreaming && a().blocks.length === 0}>
                <Text class="text-muted-foreground" style={{ fontSize: 13 }}>
                  Generating response...
                </Text>
              </If>

              <If when={a().stopReason === "aborted"}>
                <View class="rounded bg-secondary px-2.5 py-1.5">
                  <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                    Response aborted.
                  </Text>
                </View>
              </If>

              <If when={Boolean(a().errorMessage)}>
                <View class="rounded bg-destructive/10 border border-destructive/30 px-2.5 py-1.5">
                  <Text class="text-destructive" style={{ fontSize: 12 }}>
                    {() => a().errorMessage ?? ""}
                  </Text>
                </View>
              </If>
            </View>
          )}
        </If>

        <If when={compactionItem()}>
          {(c) => (
            <View
              testID={`timeline-compaction-${c().id}`}
              class="rounded-lg border border-border bg-secondary/40 px-3 py-2 gap-1.5"
            >
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-muted-foreground font-medium" style={{ fontSize: 12 }}>
                  {() => {
                    const row = c();
                    if (row.status === "running") {
                      return `Compacting context (${row.reason})...`;
                    }
                    if (row.status === "aborted") {
                      return "Context compaction aborted";
                    }
                    if (row.status === "error") {
                      return `Context compaction failed: ${row.errorMessage ?? "unknown error"}`;
                    }
                    return `Context compacted (${formatTokenCount(row.tokensBefore)} -> ${formatTokenCount(row.estimatedTokensAfter)} tokens)`;
                  }}
                </Text>
                <If when={Boolean(c().summary)}>
                  <Button
                    testID={`compaction-toggle-${c().id}`}
                    class="px-2 py-0.5 rounded bg-secondary border border-border"
                    onPress={() => toggleRecord(compactionExpanded, c().id, false)}
                  >
                    <Text class="text-secondary-foreground" style={{ fontSize: 11 }}>
                      {() => (compactionExpanded()[c().id] ? "Hide summary" : "Summary")}
                    </Text>
                  </Button>
                </If>
              </View>
              <If when={Boolean(c().summary)}>
                <Collapsible
                  open={Boolean(compactionExpanded()[c().id])}
                  reveal
                  content={
                    <View class="mt-1 border-t border-border/60 pt-1.5">
                      <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                        {() => c().summary ?? ""}
                      </Text>
                    </View>
                  }
                />
              </If>
            </View>
          )}
        </If>

        <If when={noticeItem()}>
          {(n) => (
            <View
              testID={`timeline-notice-${n().id}`}
              class={
                n().tone === "error"
                  ? "rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 gap-1"
                  : n().tone === "warning"
                    ? "rounded-lg border border-border bg-secondary/60 px-3 py-2 gap-1"
                    : "rounded-lg border border-border bg-muted/40 px-3 py-2 gap-1"
              }
            >
              <Text
                class={
                  n().tone === "error"
                    ? "text-destructive font-medium"
                    : "text-foreground font-medium"
                }
                style={{ fontSize: 12 }}
              >
                {() => n().title}
              </Text>
              <If when={n().body.length > 0}>
                <Text
                  class={
                    n().tone === "error"
                      ? "text-destructive font-mono"
                      : "text-muted-foreground font-mono"
                  }
                  style={{ fontSize: 12 }}
                >
                  {() => n().body}
                </Text>
              </If>
            </View>
          )}
        </If>
      </View>
    );
  }

  return (
    <List
      testID="message-timeline"
      ref={(node) => {
        listRef = node;
        props.onScrollToBottomRef?.(() => {
          listRef?.scrollToEnd({ animated: true });
        });
      }}
      class="flex-1"
      contentClass="p-4 gap-3"
      each={props.items}
      keyExtractor={(item) => item.id}
      initialScrollAtEnd
      maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 72, animated: true }}
      empty={
        <View testID="timeline-empty" class="flex-1 items-center justify-center py-12 px-6 gap-2">
          <Text class="text-foreground font-medium" style={{ fontSize: 16 }}>
            Ready for your prompt
          </Text>
          <Text class="text-muted-foreground" style={{ fontSize: 13 }}>
            Ask Pi to inspect files, explain code, or run edits in your workspace.
          </Text>
        </View>
      }
    >
      {(item) => renderTimelineRow(item)}
    </List>
  );
}
