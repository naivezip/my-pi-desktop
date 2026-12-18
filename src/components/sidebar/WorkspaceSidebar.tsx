import { computed, effect, List, signal, Text, View, type InputRef } from "nsh";
import { Button, Input, Tooltip } from "nsh/base";
import { DeleteSessionDialog } from "./DeleteSessionDialog";
import { SessionRow, toSidebarTestId } from "./SessionRow";
import type {
  SidebarSessionItem,
  SidebarWorkspaceGroup,
  WorkspaceSidebarProps,
} from "./types";

type SidebarListRow =
  | { kind: "workspace"; key: string; group: SidebarWorkspaceGroup }
  | { kind: "session"; key: string; session: SidebarSessionItem }
  | { kind: "empty_workspace"; key: string; cwd: string };

function sessionMatchesQuery(session: SidebarSessionItem, normalizedQuery: string): boolean {
  const fields = [
    session.title,
    session.sessionName ?? "",
    session.firstMessagePreview ?? "",
    session.sessionId ?? "",
    session.cwd,
  ];
  return fields.some((field) => field.toLowerCase().includes(normalizedQuery));
}

/**
 * Filters workspace groups and their sessions by a case-insensitive keyword query.
 */
export function filterWorkspaceGroups(
  workspaces: readonly SidebarWorkspaceGroup[],
  query: string
): SidebarWorkspaceGroup[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) {
    return [...workspaces];
  }

  const filtered: SidebarWorkspaceGroup[] = [];
  for (const group of workspaces) {
    const workspaceMatches =
      group.folderName.toLowerCase().includes(normalized) ||
      group.cwd.toLowerCase().includes(normalized);
    const matchingSessions = group.sessions.filter((session) =>
      sessionMatchesQuery(session, normalized)
    );
    if (matchingSessions.length > 0) {
      filtered.push({
        ...group,
        sessions: matchingSessions,
      });
    } else if (workspaceMatches) {
      filtered.push(group);
    }
  }
  return filtered;
}

/**
 * Left sidebar presenting workspace folder groups, instant search filtering,
 * session creation/selection, non-destructive workspace hiding, and Trash-confirmed session deletion.
 */
export function WorkspaceSidebar(props: WorkspaceSidebarProps) {
  const internalQuery = signal("");
  const pendingDeleteSession = signal<SidebarSessionItem | null>(null);
  const deleting = signal(false);
  const deleteError = signal<string | null>(null);
  let searchInputRef: InputRef | null = null;

  effect(() => {
    const focusVersion = props.searchFocusSignal ?? 0;
    if (focusVersion > 0) {
      searchInputRef?.focus();
    }
  });

  const activeQuery = computed(() => props.searchQuery ?? internalQuery());

  function updateQuery(next: string): void {
    if (props.onSearchQueryChange) {
      props.onSearchQueryChange(next);
    } else {
      internalQuery.set(next);
    }
  }

  const filteredWorkspaces = computed(() =>
    filterWorkspaceGroups(props.workspaces, activeQuery())
  );

  const flattenedRows = computed<SidebarListRow[]>(() => {
    const rows: SidebarListRow[] = [];
    for (const group of filteredWorkspaces()) {
      rows.push({
        kind: "workspace",
        key: `ws:${group.cwd}`,
        group,
      });
      if (group.sessions.length === 0) {
        rows.push({
          kind: "empty_workspace",
          key: `empty:${group.cwd}`,
          cwd: group.cwd,
        });
      } else {
        for (const session of group.sessions) {
          rows.push({
            kind: "session",
            key: `sess:${session.sessionKey}`,
            session,
          });
        }
      }
    }
    return rows;
  });

  async function handleConfirmDelete(session: SidebarSessionItem): Promise<void> {
    if (deleting()) return;
    deleting.set(true);
    deleteError.set(null);
    try {
      await props.onDeleteSession(session);
      pendingDeleteSession.set(null);
    } catch (err) {
      deleteError.set(err instanceof Error ? err.message : String(err));
    } finally {
      deleting.set(false);
    }
  }

  function renderRow(rowAccessor: () => SidebarListRow) {
    const workspaceRow = () => {
      const row = rowAccessor();
      return row.kind === "workspace" ? row : null;
    };
    const sessionRow = () => {
      const row = rowAccessor();
      return row.kind === "session" ? row : null;
    };
    const emptyRow = () => {
      const row = rowAccessor();
      return row.kind === "empty_workspace" ? row : null;
    };

    return (
      <View class="w-full">
        <If when={workspaceRow()}>
          {(row) => {
            const group = () => row().group;
            const isSelected = () =>
              group().isActive ||
              (props.activeWorkspaceCwd !== undefined &&
                props.activeWorkspaceCwd !== null &&
                props.activeWorkspaceCwd === group().cwd);

            return (
              <View
                testID={toSidebarTestId("workspace-group", group().cwd)}
                class={
                  isSelected()
                    ? "w-full mt-2 mb-1 px-2 py-1.5 rounded-lg bg-sidebar-accent border border-sidebar-border flex-row items-center justify-between gap-1.5"
                    : "w-full mt-2 mb-1 px-2 py-1.5 rounded-lg hover:bg-sidebar-accent/60 flex-row items-center justify-between gap-1.5"
                }
              >
                <Button
                  testID={toSidebarTestId("workspace-select", group().cwd)}
                  accessibilityLabel={`Select workspace ${group().folderName}`}
                  accessibilityState={{ selected: isSelected() }}
                  tooltip={
                    <Tooltip class="px-2 py-1 rounded bg-popover border border-border">
                      <Text class="text-popover-foreground font-mono" style={{ fontSize: 11 }}>
                        {() => group().cwd}
                      </Text>
                    </Tooltip>
                  }
                  class="flex-1 min-w-0 items-start gap-0.5"
                  onPress={() => props.onSelectWorkspace(group().cwd)}
                >
                  <Text
                    testID={toSidebarTestId("workspace-name", group().cwd)}
                    class="w-full text-sidebar-foreground font-semibold"
                    style={{ fontSize: 12, numberOfLines: 1 }}
                  >
                    {() => group().folderName || group().cwd}
                  </Text>
                  <Text
                    testID={toSidebarTestId("workspace-path", group().cwd)}
                    class="w-full text-muted-foreground font-mono"
                    style={{ fontSize: 10, numberOfLines: 1 }}
                  >
                    {() => group().cwd}
                  </Text>
                </Button>

                <View class="flex-row items-center gap-1">
                  <Button
                    testID={toSidebarTestId("new-session", group().cwd)}
                    accessibilityLabel={`New session in ${group().folderName}`}
                    tooltip={
                      <Tooltip class="px-2 py-1 rounded bg-popover border border-border">
                        <Text class="text-popover-foreground" style={{ fontSize: 11 }}>
                          New session in this folder
                        </Text>
                      </Tooltip>
                    }
                    class="px-1.5 py-1 rounded border border-sidebar-border bg-card hover:bg-secondary active:opacity-80"
                    onPress={() => {
                      void props.onNewSession(group().cwd);
                    }}
                  >
                    <Text class="text-foreground font-medium" style={{ fontSize: 10 }}>
                      + New
                    </Text>
                  </Button>

                  <Button
                    testID={toSidebarTestId("hide-workspace", group().cwd)}
                    accessibilityLabel={`Hide workspace ${group().folderName} from sidebar`}
                    accessibilityHint="Hides this folder from the sidebar without deleting files on disk"
                    tooltip={
                      <Tooltip class="px-2 py-1 rounded bg-popover border border-border">
                        <Text class="text-popover-foreground" style={{ fontSize: 11 }}>
                          Hide from sidebar (keeps files on disk)
                        </Text>
                      </Tooltip>
                    }
                    class="px-1.5 py-1 rounded hover:bg-secondary active:opacity-80"
                    onPress={() => props.onHideWorkspace(group().cwd)}
                  >
                    <Text class="text-muted-foreground font-medium" style={{ fontSize: 10 }}>
                      Hide
                    </Text>
                  </Button>
                </View>
              </View>
            );
          }}
        </If>

        <If when={sessionRow()}>
          {(row) => (
            <View class="pl-1 py-0.5">
              <SessionRow
                session={row().session}
                nowMs={props.nowMs}
                onSelect={props.onSelectSession}
                onRequestDelete={(target) => {
                  deleteError.set(null);
                  pendingDeleteSession.set(target);
                }}
              />
            </View>
          )}
        </If>

        <If when={emptyRow()}>
          {(row) => (
            <View
              testID={toSidebarTestId("workspace-empty", row().cwd)}
              class="px-3 py-1.5"
            >
              <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                No sessions yet
              </Text>
            </View>
          )}
        </If>
      </View>
    );
  }

  return (
    <View testID="workspace-sidebar" class="flex-1 w-full h-full min-h-0 bg-sidebar">
      <View class="p-2.5 gap-2 border-b border-sidebar-border">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-sidebar-foreground font-semibold" style={{ fontSize: 12 }}>
            Workspaces
          </Text>
          <Button
            testID="add-workspace-button"
            accessibilityLabel="Add workspace folder"
            class="px-2.5 py-1 rounded-md bg-primary active:opacity-90"
            onPress={() => {
              void props.onAddWorkspace();
            }}
          >
            <Text class="text-primary-foreground font-medium" style={{ fontSize: 11 }}>
              + Add Folder
            </Text>
          </Button>
        </View>

        <View class="flex-row items-center gap-1.5">
          <Input
            testID="sidebar-search-input"
            ref={(node) => {
              searchInputRef = node;
            }}
            accessibilityLabel="Filter workspaces and sessions"
            class="flex-1 px-2.5 py-1.5 rounded-md border border-input bg-background text-foreground"
            style={{ fontSize: 12 }}
            value={activeQuery()}
            placeholder="Filter workspaces or sessions..."
            onChange={(e) => updateQuery(e.value)}
          />
          <If when={activeQuery().length > 0}>
            <Button
              testID="sidebar-search-clear"
              accessibilityLabel="Clear search filter"
              class="px-2 py-1.5 rounded-md border border-border bg-secondary hover:bg-secondary/80"
              onPress={() => updateQuery("")}
            >
              <Text class="text-secondary-foreground font-medium" style={{ fontSize: 11 }}>
                Clear
              </Text>
            </Button>
          </If>
        </View>

        <If when={props.error}>
          {(err) => (
            <View
              testID="sidebar-error"
              class="px-2.5 py-1.5 rounded-md bg-destructive/10 border border-destructive/30"
            >
              <Text class="text-destructive" style={{ fontSize: 11 }}>
                {err()}
              </Text>
            </View>
          )}
        </If>
      </View>

      <If
        when={props.loading && props.workspaces.length === 0}
        else={
          <List
            testID="sidebar-session-list"
            class="flex-1"
            contentClass="px-2 pb-3"
            each={flattenedRows()}
            keyExtractor={(row) => row.key}
            empty={
              <If
                when={activeQuery().trim().length > 0}
                else={
                  <View
                    testID="sidebar-empty-state"
                    class="flex-1 items-center justify-center p-5 gap-2"
                  >
                    <Text class="text-foreground font-medium" style={{ fontSize: 13 }}>
                      No folders opened
                    </Text>
                    <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                      Add a project folder to browse or start Pi sessions.
                    </Text>
                  </View>
                }
              >
                <View
                  testID="sidebar-search-empty"
                  class="flex-1 items-center justify-center p-5 gap-2"
                >
                  <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                    {() => `No matches for "${activeQuery().trim()}"`}
                  </Text>
                  <Button
                    testID="sidebar-search-empty-clear"
                    class="px-2.5 py-1 rounded-md bg-secondary border border-border"
                    onPress={() => updateQuery("")}
                  >
                    <Text class="text-secondary-foreground" style={{ fontSize: 11 }}>
                      Reset filter
                    </Text>
                  </Button>
                </View>
              </If>
            }
          >
            {(row) => renderRow(row)}
          </List>
        }
      >
        <View testID="sidebar-loading" class="flex-1 items-center justify-center p-4">
          <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
            Scanning local sessions...
          </Text>
        </View>
      </If>

      <DeleteSessionDialog
        session={pendingDeleteSession()}
        deleting={deleting()}
        error={deleteError()}
        onCancel={() => {
          deleteError.set(null);
          pendingDeleteSession.set(null);
        }}
        onConfirm={handleConfirmDelete}
      />
    </View>
  );
}
