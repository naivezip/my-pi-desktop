import { host, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import { DesktopSplitLayout } from "./DesktopSplitLayout";
import { TitleBar } from "./TitleBar";

function LayoutHarness() {
  const params = host.params as Record<string, unknown>;
  const sidebarCollapsed = signal(params.initialCollapsed === true);
  const sidebarWidth = signal(
    typeof params.initialWidth === "number" ? params.initialWidth : 260
  );
  const lastWindowAction = signal("none");

  return (
    <View testID="layout-harness-root" class="flex-1 bg-background">
      <TitleBar
        appTitle="Pi Desktop"
        workspaceTitle="pi-mono"
        sessionTitle="M2 Layout"
        sidebarCollapsed={sidebarCollapsed()}
        onToggleSidebar={() => sidebarCollapsed.update((prev) => !prev)}
        onMinimize={() => lastWindowAction.set("minimize")}
        onToggleMaximize={() => lastWindowAction.set("maximize")}
        onClose={() => lastWindowAction.set("close")}
        rightSlot={
          <Button
            testID="titlebar-slot-button"
            class="px-2 py-0.5 rounded bg-secondary border border-border"
            onPress={() => lastWindowAction.set("slot")}
          >
            <Text class="text-secondary-foreground" style={{ fontSize: 11 }}>
              Settings
            </Text>
          </Button>
        }
      />

      <DesktopSplitLayout
        sidebarWidth={sidebarWidth()}
        minSidebarWidth={200}
        maxSidebarWidth={420}
        minMainWidth={360}
        sidebarCollapsed={sidebarCollapsed()}
        onSidebarWidthChange={(next) => sidebarWidth.set(next)}
        sidebar={
          <View testID="harness-sidebar-content" class="flex-1 p-3 gap-2">
            <Text class="text-sidebar-foreground font-semibold" style={{ fontSize: 13 }}>
              Workspaces
            </Text>
            <Text testID="harness-sidebar-width" class="text-muted-foreground" style={{ fontSize: 12 }}>
              {() => `Width: ${sidebarWidth()}`}
            </Text>
          </View>
        }
      >
        <View testID="harness-main-content" class="flex-1 p-4 gap-2">
          <Text testID="harness-main-title" class="text-foreground font-semibold" style={{ fontSize: 15 }}>
            Main Chat Pane
          </Text>
          <Text testID="harness-collapsed-state" class="text-muted-foreground" style={{ fontSize: 12 }}>
            {() => `Collapsed: ${String(sidebarCollapsed())}`}
          </Text>
          <Text testID="harness-window-action" class="text-muted-foreground" style={{ fontSize: 12 }}>
            {() => `Action: ${lastWindowAction()}`}
          </Text>
          <Text testID="harness-main-width" class="text-muted-foreground" style={{ fontSize: 12 }}>
            {() => `SidebarWidth: ${sidebarWidth()}`}
          </Text>
        </View>
      </DesktopSplitLayout>
    </View>
  );
}

mount(() => (
  <Window
    id="main"
    title="Layout Harness"
    titleBar={{ style: "hidden", controls: "app", height: 40 }}
    defaultSize={{ width: 1080, height: 760 }}
    minSize={{ width: 720, height: 520 }}
  >
    {LayoutHarness}
  </Window>
));
