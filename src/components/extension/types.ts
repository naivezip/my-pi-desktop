import type {
  ExtensionNotifyPayload,
  ExtensionUiAnswer,
  PendingExtensionUiRequest,
} from "../../state/types";

export type { ExtensionNotifyPayload, ExtensionUiAnswer, PendingExtensionUiRequest };

export interface ExtensionUiPromptProps {
  request: PendingExtensionUiRequest | null;
  disabled?: boolean;
  onRespond: (id: string, answer: ExtensionUiAnswer) => void | Promise<void>;
  onExpire?: (id: string) => void;
}

export interface ExtensionStatusBarProps {
  statuses: Readonly<Record<string, string>>;
}

export interface ExtensionWidgetStackProps {
  placement: "aboveEditor" | "belowEditor";
  widgets: Readonly<Record<string, readonly string[]>>;
}

export type ToastItem =
  | {
      kind: "notify";
      id: string;
      notifyType: "info" | "warning" | "error";
      title?: string;
      message: string;
    }
  | {
      kind: "background_ui";
      id: string;
      requestId: string;
      sourceSessionKey: string;
      sourceSessionTitle: string;
      workspaceName?: string;
      requestTitle: string;
      method: PendingExtensionUiRequest["method"];
    }
  | {
      kind: "export_html";
      id: string;
      filePath: string;
      title?: string;
      message?: string;
    };

export interface ToastOverlayProps {
  toasts: readonly ToastItem[];
  onDismiss: (id: string) => void;
  onJumpToSession?: (sessionKey: string, toastId: string) => void | Promise<void>;
  onRevealFile?: (filePath: string, toastId: string) => void | Promise<void>;
}
