export type ProcessConnectionStatus = "connecting" | "online" | "crashed" | "offline";

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  reasoning: boolean;
  contextWindow: number;
  maxTokens?: number;
  api?: string;
}

export interface CompactionResultSummary {
  tokensBefore: number;
  estimatedTokensAfter: number;
  summary?: string;
}

export type CompactionReason = "manual" | "threshold" | "overflow";

export type CompactionUiState =
  | { kind: "idle" }
  | { kind: "compacting"; reason: CompactionReason }
  | { kind: "completed"; result: CompactionResultSummary }
  | { kind: "error"; message: string };

export interface ModelPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeModel: ModelInfo | null;
  models: readonly ModelInfo[];
  loading?: boolean;
  error?: string | null;
  switchError?: string | null;
  disabled?: boolean;
  onSelectModel: (provider: string, modelId: string) => void | Promise<void>;
  onRefresh?: () => void;
}

export interface ThinkingLevelPickerProps {
  activeModel: ModelInfo | null;
  thinkingLevel: ThinkingLevel;
  availableLevels: readonly ThinkingLevel[];
  disabled?: boolean;
  switchError?: string | null;
  onSelectLevel: (level: ThinkingLevel) => void | Promise<void>;
}

export interface CompactDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  compactionState: CompactionUiState;
  disabled?: boolean;
  onCompact: (customInstructions?: string) => void | Promise<void>;
  onResetState?: () => void;
}

export interface SessionHeaderProps {
  cwd: string;
  sessionId: string | null;
  sessionName?: string | null;
  connectionStatus: ProcessConnectionStatus;
  activeModel: ModelInfo | null;
  availableModels: readonly ModelInfo[];
  modelsLoading?: boolean;
  modelsError?: string | null;
  modelSwitchError?: string | null;
  thinkingLevel: ThinkingLevel;
  availableThinkingLevels: readonly ThinkingLevel[];
  thinkingSwitchError?: string | null;
  isStreaming?: boolean;
  compactionState: CompactionUiState;
  stderrCount: number;
  stderrUnreadCount?: number;
  stderrOpen?: boolean;
  onSelectModel: (provider: string, modelId: string) => void | Promise<void>;
  onSelectThinkingLevel: (level: ThinkingLevel) => void | Promise<void>;
  onCompact: (customInstructions?: string) => void | Promise<void>;
  onResetCompactionState?: () => void;
  onToggleStderr: () => void;
  onRefreshModels?: () => void;
  canRename?: boolean;
  onRenameSession?: (newName: string) => void | Promise<void>;
  treeOpen?: boolean;
  canTree?: boolean;
  canClone?: boolean;
  canExportHtml?: boolean;
  cloning?: boolean;
  exportingHtml?: boolean;
  onOpenTree?: () => void;
  onCloneSession?: () => void | Promise<void>;
  onExportHtml?: () => void | Promise<void>;
  onOpenSettings?: () => void;
}
