import { host, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import { applyThemeMode, type ThemeMode } from "../../theme";
import { ExtensionStatusBar } from "./ExtensionStatusBar";
import { ExtensionUiPrompt } from "./ExtensionUiPrompt";
import { ExtensionWidgetStack } from "./ExtensionWidgetStack";
import { ToastOverlay } from "./ToastOverlay";
import type {
  ExtensionUiAnswer,
  PendingExtensionUiRequest,
  ToastItem,
} from "./types";

function formatAnswer(id: string, answer: ExtensionUiAnswer): string {
  switch (answer.kind) {
    case "value":
      return `${id}:value:${answer.value}`;
    case "confirmed":
      return `${id}:confirmed:${String(answer.confirmed)}`;
    case "cancelled":
      return `${id}:cancelled`;
  }
}

function makeInitialRequest(mode: string, timeoutMs: number): PendingExtensionUiRequest | null {
  switch (mode) {
    case "select":
      return {
        method: "select",
        id: "req-select-1",
        title: "Choose deployment target",
        options: ["staging", "production", "canary"],
      };
    case "confirm":
      return {
        method: "confirm",
        id: "req-confirm-1",
        title: "Run destructive command?",
        message: "This will reset local build artifacts.",
      };
    case "input":
      return {
        method: "input",
        id: "req-input-1",
        title: "Enter release tag",
        placeholder: "v1.0.0",
      };
    case "editor":
      return {
        method: "editor",
        id: "req-editor-1",
        title: "Edit commit notes",
        prefill: "Initial notes",
      };
    case "timeout":
      return {
        method: "confirm",
        id: "req-timeout-1",
        title: "Timed approval",
        message: "Approve within timeout window",
        timeout: timeoutMs,
        expiresAtMs: Date.now() + timeoutMs,
      };
    default:
      return null;
  }
}

function ExtensionHarness() {
  const params = host.params as Record<string, unknown>;
  const theme = typeof params.theme === "string" ? (params.theme as ThemeMode) : "light";
  applyThemeMode(theme);

  const mode = typeof params.mode === "string" ? params.mode : "select";
  const timeoutMs = typeof params.timeoutMs === "number" ? params.timeoutMs : 4000;

  const request = signal<PendingExtensionUiRequest | null>(
    makeInitialRequest(mode, timeoutMs)
  );
  const statuses = signal<Record<string, string>>(
    params.withStatus === true
      ? { git: "branch: main", lint: "0 errors" }
      : {}
  );
  const widgetsAbove = signal<Record<string, readonly string[]>>(
    params.withWidgets === true
      ? { progress: ["Step 1: Indexing", "Step 2: Ready"] }
      : {}
  );
  const widgetsBelow = signal<Record<string, readonly string[]>>(
    params.withWidgets === true
      ? { hint: ["Press Ctrl+Enter in editor prompts"] }
      : {}
  );
  const toasts = signal<ToastItem[]>(
    params.withToasts === true
      ? [
          {
            kind: "notify",
            id: "t-info",
            notifyType: "info",
            message: "Extension loaded",
          },
          {
            kind: "notify",
            id: "t-warn",
            notifyType: "warning",
            message: "Rate limit approaching",
          },
          {
            kind: "notify",
            id: "t-err",
            notifyType: "error",
            message: "Extension failed",
          },
          {
            kind: "background_ui",
            id: "t-bg",
            requestId: "req-bg-1",
            sourceSessionKey: "sess-bg-2",
            sourceSessionTitle: "Backend Refactor",
            workspaceName: "pi-repo",
            requestTitle: "Allow rm -rf dist?",
            method: "confirm",
          },
          {
            kind: "export_html",
            id: "t-export",
            filePath: "C:\\exports\\session.html",
            message: "Saved to C:\\exports\\session.html",
          },
        ]
      : []
  );

  const lastAction = signal("idle");
  const responseCount = signal(0);
  const expiredLog = signal("none");

  return (
    <View class="flex-1 bg-background justify-between">
      <View class="p-3 gap-2">
        <Text testID="ext-last-action" class="text-foreground font-mono" style={{ fontSize: 12 }}>
          {lastAction()}
        </Text>
        <Text testID="ext-response-count" class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
          {() => `responses:${responseCount()}`}
        </Text>
        <Text testID="ext-expired-log" class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
          {() => `expired:${expiredLog()}`}
        </Text>

        <View class="flex-row flex-wrap items-center gap-1.5">
          <Button
            testID="harness-underneath-button"
            class="px-2.5 py-1 rounded bg-secondary border border-border"
            onPress={() => lastAction.set("underneath-clicked")}
          >
            <Text class="text-secondary-foreground" style={{ fontSize: 11 }}>
              Underneath Action
            </Text>
          </Button>
          <Button
            testID="harness-clear-status"
            class="px-2.5 py-1 rounded bg-secondary border border-border"
            onPress={() => statuses.set({})}
          >
            <Text class="text-secondary-foreground" style={{ fontSize: 11 }}>
              Clear Status
            </Text>
          </Button>
          <Button
            testID="harness-clear-widgets"
            class="px-2.5 py-1 rounded bg-secondary border border-border"
            onPress={() => {
              widgetsAbove.set({});
              widgetsBelow.set({});
            }}
          >
            <Text class="text-secondary-foreground" style={{ fontSize: 11 }}>
              Clear Widgets
            </Text>
          </Button>
        </View>
      </View>

      <View class="gap-1">
        <ExtensionWidgetStack placement="aboveEditor" widgets={widgetsAbove()} />

        <ExtensionUiPrompt
          request={request()}
          onRespond={(id, answer) => {
            responseCount.update((n) => n + 1);
            lastAction.set(formatAnswer(id, answer));
            request.set(null);
          }}
          onExpire={(id) => {
            expiredLog.set(id);
            request.set(null);
          }}
        />

        <ExtensionWidgetStack placement="belowEditor" widgets={widgetsBelow()} />
        <ExtensionStatusBar statuses={statuses()} />
      </View>

      <ToastOverlay
        toasts={toasts()}
        onDismiss={(id) => {
          toasts.update((items) => items.filter((item) => item.id !== id));
          lastAction.set(`dismiss:${id}`);
        }}
        onJumpToSession={(sessionKey, toastId) => {
          lastAction.set(`jump:${sessionKey}:${toastId}`);
        }}
        onRevealFile={(filePath, toastId) => {
          lastAction.set(`reveal:${filePath}:${toastId}`);
        }}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="Extension UI Harness" defaultSize={{ width: 960, height: 680 }}>
    {ExtensionHarness}
  </Window>
));
