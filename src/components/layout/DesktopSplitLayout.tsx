import { computed, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import type { DesktopSplitLayoutProps } from "./types";

export const DEFAULT_SIDEBAR_WIDTH = 260;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 480;
export const MIN_MAIN_PANE_WIDTH = 360;

/**
 * Clamps a sidebar width into `[minWidth, maxWidth]` while ignoring non-finite inputs.
 */
export function clampSidebarWidth(
  width: number,
  minWidth = MIN_SIDEBAR_WIDTH,
  maxWidth = MAX_SIDEBAR_WIDTH
): number {
  const safeMin = Number.isFinite(minWidth) ? Math.max(120, minWidth) : MIN_SIDEBAR_WIDTH;
  const safeMax = Number.isFinite(maxWidth) ? Math.max(safeMin, maxWidth) : MAX_SIDEBAR_WIDTH;
  if (!Number.isFinite(width)) {
    return clampSidebarWidth(DEFAULT_SIDEBAR_WIDTH, safeMin, safeMax);
  }
  return Math.round(Math.min(safeMax, Math.max(safeMin, width)));
}

/**
 * Two-column desktop split layout with drag-to-resize sidebar, min/max constraints,
 * and collapsible sidebar visibility.
 */
export function DesktopSplitLayout(props: DesktopSplitLayoutProps) {
  const minSidebar = computed(() => props.minSidebarWidth ?? MIN_SIDEBAR_WIDTH);
  const maxSidebar = computed(() => props.maxSidebarWidth ?? MAX_SIDEBAR_WIDTH);
  const minMain = computed(() => props.minMainWidth ?? MIN_MAIN_PANE_WIDTH);
  const clampedWidth = computed(() =>
    clampSidebarWidth(props.sidebarWidth, minSidebar(), maxSidebar())
  );

  return (
    <ResizablePanelGroup
      testID="desktop-split-layout"
      axis="horizontal"
      class="flex-1 w-full h-full min-h-0"
      handleClass="bg-border group-hover:bg-primary/50 group-active:bg-primary w-px group-hover:w-[2px]"
      handleAccessibilityLabel="Resize workspace sidebar"
      renderHandle={() => (
        <View
          testID="sidebar-resize-handle"
          class="h-6 w-[3px] rounded-full bg-muted-foreground opacity-0 group-hover:opacity-50"
        />
      )}
    >
      <ResizablePanel
        testID="sidebar-panel"
        size={clampedWidth()}
        minSize={minSidebar()}
        maxSize={maxSidebar()}
        fixed
        visible={!props.sidebarCollapsed}
        class="h-full min-h-0 bg-sidebar"
        onResize={(e) => {
          const next = clampSidebarWidth(e.size, minSidebar(), maxSidebar());
          if (next !== clampedWidth()) {
            props.onSidebarWidthChange(next);
          }
        }}
      >
        {props.sidebar}
      </ResizablePanel>

      <ResizablePanel
        testID="main-pane-panel"
        minSize={minMain()}
        class="flex-1 h-full min-h-0 min-w-0 bg-background"
      >
        {props.children}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
