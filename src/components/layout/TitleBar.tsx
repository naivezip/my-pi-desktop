import { computed, platform, Text, View } from "nsh";
import { Button, TitleBar as NshTitleBar } from "nsh/base";
import { currentWindow, type WindowRef } from "nsh/desktop";
import type { TitleBarProps } from "./types";

function resolveCurrentWindow(): WindowRef | null {
  try {
    return currentWindow();
  } catch {
    return null;
  }
}

/**
 * Custom frameless window title bar with native drag region, sidebar collapse toggle,
 * workspace/session context title, optional right slot, and platform window controls.
 */
export function TitleBar(props: TitleBarProps) {
  const win = resolveCurrentWindow();
  const isMac = platform.os === "macos";
  const showControls = computed(
    () => (props.showWindowControls ?? true) && platform.desktop
  );
  const isMaximized = computed(() => win?.state()?.mode === "maximized");

  function handleMinimize(): void {
    if (props.onMinimize) {
      props.onMinimize();
      return;
    }
    win?.minimize();
  }

  function handleToggleMaximize(): void {
    if (props.onToggleMaximize) {
      props.onToggleMaximize();
      return;
    }
    if (!win) return;
    const mode = win.state()?.mode;
    win.setMode(mode === "maximized" ? "normal" : "maximized");
  }

  function handleClose(): void {
    if (props.onClose) {
      props.onClose();
      return;
    }
    win?.close();
  }

  function renderWindowControls() {
    if (isMac) {
      return (
        <View
          testID="window-controls-group"
          desktop={{ windowDrag: false }}
          class="flex-row items-center gap-1.5 mr-1"
        >
          <Button
            testID="window-close-button"
            accessibilityLabel="Close window"
            desktop={{ windowControl: "close", windowDrag: false }}
            class="w-6 h-6 rounded-full items-center justify-center bg-destructive/15 hover:bg-destructive active:opacity-80"
            onPress={handleClose}
          >
            <Text class="text-foreground font-medium" style={{ fontSize: 11 }}>
              x
            </Text>
          </Button>
          <Button
            testID="window-minimize-button"
            accessibilityLabel="Minimize window"
            desktop={{ windowControl: "minimize", windowDrag: false }}
            class="w-6 h-6 rounded-full items-center justify-center bg-secondary hover:bg-secondary/80 active:opacity-80"
            onPress={handleMinimize}
          >
            <Text class="text-foreground font-medium" style={{ fontSize: 11 }}>
              -
            </Text>
          </Button>
          <Button
            testID="window-maximize-button"
            accessibilityLabel={isMaximized() ? "Restore window" : "Maximize window"}
            desktop={{ windowControl: "maximize", windowDrag: false }}
            class="w-6 h-6 rounded-full items-center justify-center bg-secondary hover:bg-secondary/80 active:opacity-80"
            onPress={handleToggleMaximize}
          >
            <Text class="text-foreground font-medium" style={{ fontSize: 10 }}>
              {() => (isMaximized() ? "][" : "[]")}
            </Text>
          </Button>
        </View>
      );
    }

    return (
      <View
        testID="window-controls-group"
        desktop={{ windowDrag: false }}
        class="flex-row items-center gap-1"
      >
        <Button
          testID="window-minimize-button"
          accessibilityLabel="Minimize window"
          desktop={{ windowControl: "minimize", windowDrag: false }}
          class="w-8 h-7 rounded items-center justify-center hover:bg-secondary active:opacity-80"
          onPress={handleMinimize}
        >
          <Text class="text-foreground font-medium" style={{ fontSize: 12 }}>
            _
          </Text>
        </Button>
        <Button
          testID="window-maximize-button"
          accessibilityLabel={isMaximized() ? "Restore window" : "Maximize window"}
          desktop={{ windowControl: "maximize", windowDrag: false }}
          class="w-8 h-7 rounded items-center justify-center hover:bg-secondary active:opacity-80"
          onPress={handleToggleMaximize}
        >
          <Text class="text-foreground font-medium" style={{ fontSize: 11 }}>
            {() => (isMaximized() ? "][" : "[]")}
          </Text>
        </Button>
        <Button
          testID="window-close-button"
          accessibilityLabel="Close window"
          desktop={{ windowControl: "close", windowDrag: false }}
          class="w-8 h-7 rounded items-center justify-center hover:bg-destructive active:opacity-80"
          onPress={handleClose}
        >
          <Text class="text-foreground font-medium" style={{ fontSize: 12 }}>
            x
          </Text>
        </Button>
      </View>
    );
  }

  return (
    <NshTitleBar
      testID="desktop-title-bar"
      class="w-full h-10 bg-card border-b border-border px-2.5 flex-row items-center justify-between gap-2"
    >
      <View class="flex-row items-center gap-2">
        <If when={isMac && showControls()}>{renderWindowControls()}</If>

        <Button
          testID="sidebar-toggle-button"
          accessibilityLabel={props.sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          accessibilityState={{ expanded: !props.sidebarCollapsed }}
          tooltip={props.sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
          desktop={{ windowDrag: false }}
          class="px-2 py-1 rounded-md border border-border bg-secondary hover:bg-secondary/80 active:opacity-80"
          onPress={props.onToggleSidebar}
        >
          <Text class="text-secondary-foreground font-medium" style={{ fontSize: 11 }}>
            {() => (props.sidebarCollapsed ? "Show Sidebar" : "Hide Sidebar")}
          </Text>
        </Button>
      </View>

      <View
        testID="title-bar-drag-region"
        desktop={{ windowDrag: true }}
        class="flex-1 h-full flex-row items-center gap-2 min-w-0 px-2"
      >
        <Text
          testID="title-bar-app-title"
          class="text-foreground font-semibold"
          style={{ fontSize: 13, numberOfLines: 1 }}
        >
          {() => props.appTitle ?? "Pi Desktop"}
        </Text>

        <If when={props.workspaceTitle}>
          {(ws) => (
            <View class="flex-row items-center gap-1.5 min-w-0">
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                /
              </Text>
              <Text
                testID="title-bar-workspace-title"
                class="text-muted-foreground font-medium"
                style={{ fontSize: 12, numberOfLines: 1 }}
              >
                {ws()}
              </Text>
            </View>
          )}
        </If>

        <If when={props.sessionTitle}>
          {(sess) => (
            <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                -
              </Text>
              <Text
                testID="title-bar-session-title"
                class="text-muted-foreground"
                style={{ fontSize: 12, numberOfLines: 1 }}
              >
                {sess()}
              </Text>
            </View>
          )}
        </If>
      </View>

      <View class="flex-row items-center gap-2">
        <If when={props.rightSlot}>
          {(slot) => (
            <View
              testID="title-bar-right-slot"
              desktop={{ windowDrag: false }}
              class="flex-row items-center gap-1.5"
            >
              {slot()}
            </View>
          )}
        </If>

        <If when={!isMac && showControls()}>{renderWindowControls()}</If>
      </View>
    </NshTitleBar>
  );
}
