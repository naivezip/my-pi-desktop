import { Text, View } from "nsh";
import { Button, Tooltip } from "nsh/base";
import type { SessionRowProps, SidebarSessionItem, SidebarSessionStatus } from "./types";

/**
 * Sanitizes an arbitrary identifier/path into a deterministic testID suffix.
 */
export function toSidebarTestId(prefix: string, rawId: string): string {
  const sanitized = rawId
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${prefix}-${sanitized.length > 0 ? sanitized : "item"}`;
}

/**
 * Formats an epoch timestamp into a concise relative string (or YYYY-MM-DD when older than 7 days).
 */
export function formatRelativeTime(updatedAtMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) {
    return "--";
  }
  const diffMs = Math.max(0, nowMs - updatedAtMs);
  if (diffMs < 60_000) {
    return "just now";
  }
  if (diffMs < 3_600_000) {
    return `${Math.floor(diffMs / 60_000)}m ago`;
  }
  if (diffMs < 86_400_000) {
    return `${Math.floor(diffMs / 3_600_000)}h ago`;
  }
  if (diffMs < 7 * 86_400_000) {
    return `${Math.floor(diffMs / 86_400_000)}d ago`;
  }
  const date = new Date(updatedAtMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function sessionIdentity(session: SidebarSessionItem): string {
  return session.sessionId ?? session.sessionKey;
}

function renderNeedsInputBadge(id: string) {
  return (
    <View
      testID={toSidebarTestId("session-status-needs-input", id)}
      class="px-1.5 py-0.5 rounded-full bg-accent border border-primary flex-row items-center gap-1"
    >
      <View
        class="bg-primary"
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          animationName: "pulse",
          animationDuration: 1000,
          animationIterationCount: "infinite",
        }}
      />
      <Text class="text-accent-foreground font-semibold" style={{ fontSize: 10 }}>
        Needs Input
      </Text>
    </View>
  );
}

function renderStatusBadge(
  status: SidebarSessionStatus,
  isHot: boolean,
  hasPendingUiRequest: boolean | undefined,
  id: string
) {
  if (hasPendingUiRequest) {
    return renderNeedsInputBadge(id);
  }
  switch (status) {
    case "running":
      return (
        <View
          testID={toSidebarTestId("session-status-running", id)}
          class="px-1.5 py-0.5 rounded-full bg-primary/15 border border-primary/40 flex-row items-center gap-1"
        >
          <View
            class="bg-primary"
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              animationName: "pulse",
              animationDuration: 1200,
              animationIterationCount: "infinite",
            }}
          />
          <Text class="text-primary font-medium" style={{ fontSize: 10 }}>
            Running
          </Text>
        </View>
      );
    case "unread_done":
      return (
        <View
          testID={toSidebarTestId("session-status-unread", id)}
          class="px-1.5 py-0.5 rounded-full bg-accent border border-primary/40 flex-row items-center gap-1"
        >
          <View class="bg-primary" style={{ width: 6, height: 6, borderRadius: 3 }} />
          <Text class="text-accent-foreground font-medium" style={{ fontSize: 10 }}>
            Done
          </Text>
        </View>
      );
    case "error":
      return (
        <View
          testID={toSidebarTestId("session-status-error", id)}
          class="px-1.5 py-0.5 rounded-full bg-destructive/15 border border-destructive/40"
        >
          <Text class="text-destructive font-medium" style={{ fontSize: 10 }}>
            Error
          </Text>
        </View>
      );
    case "idle":
      if (!isHot) {
        return null;
      }
      return (
        <View
          testID={toSidebarTestId("session-status-hot", id)}
          tooltip={
            <Tooltip class="px-2 py-1 rounded bg-popover border border-border">
              <Text class="text-popover-foreground" style={{ fontSize: 11 }}>
                Warm RPC process active
              </Text>
            </Tooltip>
          }
          class="px-1.5 py-0.5 rounded-full bg-secondary border border-border"
        >
          <Text class="text-muted-foreground" style={{ fontSize: 10 }}>
            Warm
          </Text>
        </View>
      );
  }
}

/**
 * Single session row displaying title, relative update time, live status indicator,
 * active highlight, selection trigger, and Trash delete trigger.
 */
export function SessionRow(props: SessionRowProps) {
  const id = () => sessionIdentity(props.session);
  const displayTitle = () => props.session.title.trim() || "Untitled session";
  const hasPendingUi = () => Boolean(props.session.hasPendingUiRequest);

  return (
    <View
      testID={toSidebarTestId("session-row-container", id())}
      class={
        props.session.isActive
          ? "w-full flex-row items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2 py-1.5"
          : hasPendingUi()
            ? "w-full flex-row items-center gap-1 rounded-lg border border-primary/60 bg-accent/50 hover:bg-accent/70 px-2 py-1.5"
            : "w-full flex-row items-center gap-1 rounded-lg border border-transparent hover:bg-secondary/60 px-2 py-1.5"
      }
    >
      <Button
        testID={toSidebarTestId("session-row", id())}
        accessibilityLabel={`Open session ${displayTitle()}`}
        accessibilityState={{ selected: props.session.isActive }}
        class="flex-1 min-w-0 gap-1 items-start"
        onPress={() => {
          void props.onSelect(props.session);
        }}
      >
        <View class="w-full flex-row items-center justify-between gap-1.5">
          <Text
            testID={toSidebarTestId("session-title", id())}
            class={
              props.session.isActive
                ? "flex-1 min-w-0 text-foreground font-semibold"
                : "flex-1 min-w-0 text-foreground font-medium"
            }
            style={{ fontSize: 12, numberOfLines: 1 }}
          >
            {displayTitle()}
          </Text>
        </View>

        <View class="w-full flex-row items-center justify-between gap-1.5">
          <Text
            testID={toSidebarTestId("session-time", id())}
            class="text-muted-foreground"
            style={{ fontSize: 11 }}
          >
            {() => formatRelativeTime(props.session.updatedAtMs, props.nowMs)}
          </Text>

          {() =>
            renderStatusBadge(
              props.session.status,
              props.session.isHot,
              props.session.hasPendingUiRequest,
              id()
            )
          }
        </View>
      </Button>

      <Button
        testID={toSidebarTestId("delete-session", id())}
        accessibilityLabel={`Delete session ${displayTitle()}`}
        tooltip={
          <Tooltip class="px-2 py-1 rounded bg-popover border border-border">
            <Text class="text-popover-foreground" style={{ fontSize: 11 }}>
              Move session to Trash
            </Text>
          </Tooltip>
        }
        class="px-1.5 py-1 rounded hover:bg-destructive/15 active:opacity-80"
        onPress={() => props.onRequestDelete(props.session)}
      >
        <Text class="text-muted-foreground hover:text-destructive font-medium" style={{ fontSize: 11 }}>
          Del
        </Text>
      </Button>
    </View>
  );
}
