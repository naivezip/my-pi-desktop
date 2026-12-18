export type PiCliDiscoverySource = "custom" | "path" | "dev_fallback" | "not_found";

export interface DevLocalCliInfo {
  available: boolean;
  path: string | null;
  version?: string | null;
}

export interface OnboardingViewProps {
  discoveryError?: string | null;
  initialPath?: string;
  devLocalCli?: DevLocalCliInfo | null;
  busy?: boolean;
  onBrowsePiExecutable: () => string | null | Promise<string | null>;
  onConnectWithPath: (path: string) => void | Promise<void>;
  onUseDevLocalCli: (path: string) => void | Promise<void>;
  onRetryAutoDiscovery?: () => void | Promise<void>;
}

export type NoModelsReason = "empty_models" | "startup_no_models";

export interface NoModelsNoticeProps {
  reason?: NoModelsReason;
  detailMessage?: string | null;
  busy?: boolean;
  onRedetect: () => void | Promise<void>;
  onOpenStderr?: () => void;
}

export interface CrashRecoveryBannerProps {
  visible: boolean;
  exitCode?: number | null;
  errorMessage?: string | null;
  stderrLineCount: number;
  hasSessionFile?: boolean;
  restarting?: boolean;
  onViewStderr: () => void;
  onRestartSession: () => void | Promise<void>;
  onDismiss?: () => void;
}

export interface StderrDrawerProps {
  open: boolean;
  lines: readonly string[];
  processLabel?: string | null;
  onClear?: () => void;
  onClose: () => void;
  onCopy?: (text: string) => void | Promise<void>;
}
