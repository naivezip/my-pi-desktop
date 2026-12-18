export type SidebarSessionStatus = "idle" | "running" | "unread_done" | "error";

export interface SidebarSessionItem {
  /** Stable list key (sessionPath when saved, or transient key for unsaved sessions). */
  sessionKey: string;
  /** Absolute session JSONL path on disk, or null for an unsaved session. */
  sessionPath: string | null;
  /** Session identifier from header/RPC, or null if not yet assigned. */
  sessionId: string | null;
  /** Workspace directory path this session belongs to. */
  cwd: string;
  /** Display title (custom session name or first user message fallback). */
  title: string;
  /** Optional explicit custom session name. */
  sessionName?: string | null;
  /** Optional first user message preview for search and display fallback. */
  firstMessagePreview?: string | null;
  /** Last modified timestamp in epoch milliseconds. */
  updatedAtMs: number;
  /** Live execution status for sidebar indicator rendering. */
  status: SidebarSessionStatus;
  /** Whether a live `pi --mode rpc` subprocess is currently warm in the pool. */
  isHot: boolean;
  /** Whether this session is currently active in the main pane. */
  isActive: boolean;
  /** Whether a background Extension UI request is awaiting user confirmation. */
  hasPendingUiRequest?: boolean;
  /** Optional message count metadata. */
  messageCount?: number;
}

export interface SidebarWorkspaceGroup {
  /** Canonical workspace folder path. */
  cwd: string;
  /** Short folder display name (e.g., basename of cwd). */
  folderName: string;
  /** Whether this workspace is the currently selected workspace. */
  isActive: boolean;
  /** Sessions in this workspace, ordered newest-first. */
  sessions: readonly SidebarSessionItem[];
}

export interface SessionRowProps {
  session: SidebarSessionItem;
  nowMs?: number;
  onSelect: (session: SidebarSessionItem) => void | Promise<void>;
  onRequestDelete: (session: SidebarSessionItem) => void;
}

export interface DeleteSessionDialogProps {
  session: SidebarSessionItem | null;
  deleting?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: (session: SidebarSessionItem) => void | Promise<void>;
}

export interface WorkspaceSidebarProps {
  workspaces: readonly SidebarWorkspaceGroup[];
  activeWorkspaceCwd?: string | null;
  loading?: boolean;
  error?: string | null;
  /** Optional clock override (ms) for deterministic relative timestamp rendering in tests. */
  nowMs?: number;
  /** Optional controlled search query. */
  searchQuery?: string;
  /** Monotonic counter; incrementing focuses the sidebar search input (e.g. Ctrl/Cmd+K). */
  searchFocusSignal?: number;
  onSearchQueryChange?: (query: string) => void;
  onAddWorkspace: () => void | Promise<void>;
  onSelectWorkspace: (cwd: string) => void;
  onHideWorkspace: (cwd: string) => void;
  onNewSession: (cwd: string) => void | Promise<void>;
  onSelectSession: (session: SidebarSessionItem) => void | Promise<void>;
  onDeleteSession: (session: SidebarSessionItem) => void | Promise<void>;
}
