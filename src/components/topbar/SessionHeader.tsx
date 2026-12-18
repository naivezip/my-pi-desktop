import { computed, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { CompactDialog } from "./CompactDialog";
import { ModelPicker } from "./ModelPicker";
import { ThinkingLevelPicker } from "./ThinkingLevelPicker";
import type { ProcessConnectionStatus, SessionHeaderProps } from "./types";

function formatStatusLabel(status: ProcessConnectionStatus): string {
  switch (status) {
    case "connecting":
      return "Connecting";
    case "online":
      return "Online";
    case "crashed":
      return "Crashed";
    case "offline":
      return "Offline";
  }
}

function statusBadgeClass(status: ProcessConnectionStatus): string {
  switch (status) {
    case "connecting":
      return "px-2.5 py-0.5 rounded-full bg-secondary border border-border";
    case "online":
      return "px-2.5 py-0.5 rounded-full bg-primary/15 border border-primary/40";
    case "crashed":
      return "px-2.5 py-0.5 rounded-full bg-destructive/15 border border-destructive/40";
    case "offline":
      return "px-2.5 py-0.5 rounded-full bg-secondary border border-border opacity-75";
  }
}

function statusTextClass(status: ProcessConnectionStatus): string {
  switch (status) {
    case "connecting":
      return "text-secondary-foreground font-medium";
    case "online":
      return "text-primary font-medium";
    case "crashed":
      return "text-destructive font-medium";
    case "offline":
      return "text-muted-foreground font-medium";
  }
}

function formatSessionLabel(sessionId: string | null, sessionName?: string | null): string {
  const trimmedName = sessionName?.trim();
  if (trimmedName && sessionId) {
    return `${trimmedName} (${sessionId})`;
  }
  if (trimmedName) return trimmedName;
  if (sessionId) return `Session: ${sessionId}`;
  return "No active session";
}

export function SessionHeader(props: SessionHeaderProps) {
  const modelPickerOpen = signal(false);
  const compactDialogOpen = signal(false);

  const controlsDisabled = computed(
    () => props.connectionStatus !== "online" || Boolean(props.isStreaming)
  );

  const activeModelLabel = computed(() => {
    const model = props.activeModel;
    if (!model) return "Select model";
    const name = model.name || model.id;
    return `${model.provider} / ${name}`;
  });

  const badgeCount = computed(() => props.stderrUnreadCount ?? props.stderrCount);

  return (
    <View
      testID="session-header"
      class="w-full px-4 py-2.5 bg-card border-b border-border gap-2"
    >
      <View class="flex-row flex-wrap items-center justify-between gap-3">
        <View class="flex-row flex-wrap items-center gap-2.5">
          <View
            testID="connection-status-badge"
            class={statusBadgeClass(props.connectionStatus)}
          >
            <Text class={statusTextClass(props.connectionStatus)} style={{ fontSize: 11 }}>
              {() => formatStatusLabel(props.connectionStatus)}
            </Text>
          </View>

          <Text testID="session-cwd" class="text-foreground font-medium" style={{ fontSize: 12 }}>
            {() => props.cwd || "."}
          </Text>

          <Text testID="session-identity" class="text-muted-foreground" style={{ fontSize: 12 }}>
            {() => formatSessionLabel(props.sessionId, props.sessionName)}
          </Text>
        </View>

        <View class="flex-row flex-wrap items-center gap-2">
          <Button
            testID="active-model-button"
            class="px-2.5 py-1.5 rounded-md border border-border bg-secondary hover:bg-secondary/80"
            disabled={props.connectionStatus !== "online"}
            onPress={() => modelPickerOpen.set(true)}
          >
            <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
              {activeModelLabel()}
            </Text>
          </Button>

          <ThinkingLevelPicker
            activeModel={props.activeModel}
            thinkingLevel={props.thinkingLevel}
            availableLevels={props.availableThinkingLevels}
            disabled={controlsDisabled()}
            switchError={props.thinkingSwitchError}
            onSelectLevel={props.onSelectThinkingLevel}
          />

          <Button
            testID="compact-trigger-button"
            class="px-2.5 py-1.5 rounded-md border border-border bg-secondary hover:bg-secondary/80"
            disabled={controlsDisabled()}
            onPress={() => compactDialogOpen.set(true)}
          >
            <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
              {() => (props.compactionState.kind === "compacting" ? "Compacting..." : "Compact")}
            </Text>
          </Button>

          <Button
            testID="stderr-toggle-button"
            selected={Boolean(props.stderrOpen)}
            class={
              props.connectionStatus === "crashed" || props.stderrCount > 0
                ? "px-2.5 py-1.5 rounded-md border border-destructive/40 bg-destructive/10 flex-row items-center gap-1.5"
                : "px-2.5 py-1.5 rounded-md border border-border bg-secondary flex-row items-center gap-1.5"
            }
            onPress={props.onToggleStderr}
          >
            <Text
              class={
                props.connectionStatus === "crashed" || props.stderrCount > 0
                  ? "text-destructive font-medium"
                  : "text-secondary-foreground font-medium"
              }
              style={{ fontSize: 12 }}
            >
              Logs
            </Text>
            <If when={badgeCount() > 0}>
              <View
                testID="stderr-badge"
                class="px-1.5 py-0.5 rounded-full bg-destructive"
              >
                <Text class="text-white font-semibold" style={{ fontSize: 10 }}>
                  {() => String(badgeCount())}
                </Text>
              </View>
            </If>
          </Button>
        </View>
      </View>

      <ModelPicker
        open={modelPickerOpen()}
        onOpenChange={(open) => modelPickerOpen.set(open)}
        activeModel={props.activeModel}
        models={props.availableModels}
        loading={props.modelsLoading}
        error={props.modelsError}
        switchError={props.modelSwitchError}
        disabled={controlsDisabled()}
        onSelectModel={props.onSelectModel}
        onRefresh={props.onRefreshModels}
      />

      <CompactDialog
        open={compactDialogOpen()}
        onOpenChange={(open) => compactDialogOpen.set(open)}
        compactionState={props.compactionState}
        disabled={controlsDisabled()}
        onCompact={props.onCompact}
        onResetState={props.onResetCompactionState}
      />
    </View>
  );
}
