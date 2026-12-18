import type { JSX } from "nsh";

export interface TitleBarProps {
  /** Application title shown in the custom title bar (defaults to "Pi Desktop"). */
  appTitle?: string;
  /** Optional active workspace display label. */
  workspaceTitle?: string | null;
  /** Optional active session display label. */
  sessionTitle?: string | null;
  /** Whether the sidebar pane is currently collapsed. */
  sidebarCollapsed: boolean;
  /** Invoked when the user toggles sidebar visibility. */
  onToggleSidebar: () => void;
  /** Optional custom actions rendered on the right side before window controls. */
  rightSlot?: JSX.Element;
  /** Whether to display app-managed window control buttons (default: true on desktop). */
  showWindowControls?: boolean;
  /** Optional overrides for window controls (defaults to currentWindow() actions). */
  onMinimize?: () => void;
  onToggleMaximize?: () => void;
  onClose?: () => void;
}

export interface DesktopSplitLayoutProps {
  /** Current sidebar width in points. */
  sidebarWidth: number;
  /** Minimum allowed sidebar width in points (default: 200). */
  minSidebarWidth?: number;
  /** Maximum allowed sidebar width in points (default: 480). */
  maxSidebarWidth?: number;
  /** Minimum allowed main pane width in points (default: 360). */
  minMainWidth?: number;
  /** Whether the sidebar is collapsed. */
  sidebarCollapsed: boolean;
  /** Invoked when the user drags the split handle to resize the sidebar. */
  onSidebarWidthChange: (width: number) => void;
  /** Left sidebar pane content. */
  sidebar: JSX.Element;
  /** Right main workspace/chat pane content. */
  children: JSX.Element;
}
