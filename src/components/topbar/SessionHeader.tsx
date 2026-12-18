import { cleanup, computed, keymap, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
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
  const isEditingName = signal(false);
  const draftName = signal("");
  const savingName = signal(false);
  const renameError = signal<string | null>(null);

  let cancellingRename = false;
  let committingRename = false;
  let stopEscBinding: (() => void) | null = null;

  function unbindEscape(): void {
    stopEscBinding?.();
    stopEscBinding = null;
  }

  cleanup(() => {
    unbindEscape();
  });

  const canRenameSession = computed(
    () => Boolean(props.onRenameSession) && props.canRename !== false && !savingName()
  );

  function cancelRename(): void {
    if (!isEditingName()) return;
    cancellingRename = true;
    unbindEscape();
    renameError.set(null);
    isEditingName.set(false);
  }

  function startRename(): void {
    if (!canRenameSession()) return;
    cancellingRename = false;
    committingRename = false;
    renameError.set(null);
    draftName.set(props.sessionName?.trim() ?? "");
    unbindEscape();
    stopEscBinding = keymap.bind("escape", () => cancelRename(), { when: "always" });
    isEditingName.set(true);
  }

  async function commitRename(rawValue: string): Promise<void> {
    if (cancellingRename || committingRename || !isEditingName()) {
      return;
    }
    committingRename = true;
    unbindEscape();

    const trimmed = rawValue.trim();
    const current = (props.sessionName ?? "").trim();
    if (trimmed.length === 0 || trimmed === current || !props.onRenameSession) {
      isEditingName.set(false);
      committingRename = false;
      return;
    }

    savingName.set(true);
    renameError.set(null);
    try {
      await props.onRenameSession(trimmed);
    } catch (err) {
      renameError.set(err instanceof Error ? err.message : String(err));
    } finally {
      isEditingName.set(false);
      savingName.set(false);
      committingRename = false;
    }
  }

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

          <If
            when={isEditingName()}
            else={
              <If
                when={canRenameSession()}
                else={
                  <Text testID="session-identity" class="text-muted-foreground" style={{ fontSize: 12 }}>
                    {() => formatSessionLabel(props.sessionId, props.sessionName)}
                  </Text>
                }
              >
                <Button
                  testID="session-rename-trigger"
                  accessibilityLabel="Rename session"
                  tooltip="Click to rename session"
                  class="px-2 py-0.5 rounded-md hover:bg-secondary/80 border border-transparent hover:border-border flex-row items-center gap-1.5"
                  onPress={startRename}
                >
                  <Text testID="session-identity" class="text-muted-foreground" style={{ fontSize: 12 }}>
                    {() => formatSessionLabel(props.sessionId, props.sessionName)}
                  </Text>
                  <Text class="text-muted-foreground" style={{ fontSize: 10 }}>
                    Edit
                  </Text>
                </Button>
              </If>
            }
          >
            <View class="flex-row items-center gap-1.5">
              <Input
                testID="session-rename-input"
                accessibilityLabel="Session name"
                autoFocus
                selectTextOnFocus
                submitBehavior="submit"
                class="w-56 px-2 py-1 rounded-md border border-input bg-background text-foreground"
                style={{ fontSize: 12 }}
                value={draftName()}
                placeholder="Session name..."
                onChange={(e) => draftName.set(e.value)}
                onSubmit={(e) => {
                  void commitRename(e.text);
                }}
                onBlur={() => {
                  void commitRename(draftName());
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    cancelRename();
                  }
                }}
              />
            </View>
          </If>

          <If when={renameError()}>
            {(err) => (
              <Text testID="session-rename-error" class="text-destructive" style={{ fontSize: 11 }}>
                {err()}
              </Text>
            )}
          </If>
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

          <If when={props.onOpenTree}>
            {(onOpenTree) => (
              <Button
                testID="session-tree-button"
                accessibilityLabel="Open session tree"
                selected={Boolean(props.treeOpen)}
                class="px-2.5 py-1.5 rounded-md border border-border bg-secondary hover:bg-secondary/80 selected:border-primary selected:bg-primary/15"
                disabled={props.canTree === false}
                onPress={() => onOpenTree()()}
              >
                <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                  Tree
                </Text>
              </Button>
            )}
          </If>

          <If when={props.onCloneSession}>
            {(onCloneSession) => (
              <Button
                testID="session-clone-button"
                accessibilityLabel="Clone current branch to new session"
                class="px-2.5 py-1.5 rounded-md border border-border bg-secondary hover:bg-secondary/80"
                disabled={props.canClone === false || Boolean(props.cloning)}
                busy={Boolean(props.cloning)}
                onPress={() => {
                  void onCloneSession()();
                }}
              >
                <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                  {() => (props.cloning ? "Cloning..." : "Clone")}
                </Text>
              </Button>
            )}
          </If>

          <If when={props.onExportHtml}>
            {(onExportHtml) => (
              <Button
                testID="session-export-html-button"
                accessibilityLabel="Export session to HTML"
                class="px-2.5 py-1.5 rounded-md border border-border bg-secondary hover:bg-secondary/80"
                disabled={props.canExportHtml === false || Boolean(props.exportingHtml)}
                busy={Boolean(props.exportingHtml)}
                onPress={() => {
                  void onExportHtml()();
                }}
              >
                <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                  {() => (props.exportingHtml ? "Exporting..." : "Export HTML")}
                </Text>
              </Button>
            )}
          </If>

          <If when={props.onOpenSettings}>
            {(onOpenSettings) => (
              <Button
                testID="open-settings-button"
                accessibilityLabel="Open settings"
                class="px-2.5 py-1.5 rounded-md border border-border bg-secondary hover:bg-secondary/80"
                onPress={() => onOpenSettings()()}
              >
                <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                  Settings
                </Text>
              </Button>
            )}
          </If>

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
