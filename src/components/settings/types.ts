import type { ThemeMode } from "../../theme";

export interface SaveCliConfigRequest {
  customPiPath: string | null;
  extraPiArgs: string[];
  restartCurrent: boolean;
}

export interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customPiPath: string | null;
  extraPiArgs: readonly string[];
  themeMode: ThemeMode;
  maxIdleProcesses: number;
  hasActiveSession: boolean;
  canConfigureSession: boolean;
  autoCompactionEnabled: boolean;
  autoRetryEnabled: boolean;
  updatingAutoCompaction?: boolean;
  updatingAutoRetry?: boolean;
  onBrowsePiExecutable: () => Promise<string | null>;
  onSaveCliConfig: (request: SaveCliConfigRequest) => void | Promise<void>;
  onChangeThemeMode: (mode: ThemeMode) => void | Promise<void>;
  onChangeMaxIdleProcesses: (limit: number) => void | Promise<void>;
  onToggleAutoCompaction: (enabled: boolean) => void | Promise<void>;
  onToggleAutoRetry: (enabled: boolean) => void | Promise<void>;
}
