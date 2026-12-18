import { Overlay, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { ToastItem, ToastOverlayProps } from "./types";

function toastContainerClass(toast: ToastItem): string {
  switch (toast.kind) {
    case "notify":
      switch (toast.notifyType) {
        case "error":
          return "rounded-xl border border-destructive/50 bg-card p-3 gap-1.5 shadow-sm";
        case "warning":
          return "rounded-xl border border-chart-3/50 bg-card p-3 gap-1.5 shadow-sm";
        case "info":
          return "rounded-xl border border-border bg-card p-3 gap-1.5 shadow-sm";
      }
    case "background_ui":
      return "rounded-xl border border-primary/50 bg-card p-3 gap-1.5 shadow-sm";
    case "export_html":
      return "rounded-xl border border-chart-2/50 bg-card p-3 gap-1.5 shadow-sm";
  }
}

function toastBadgeLabel(toast: ToastItem): string {
  switch (toast.kind) {
    case "notify":
      switch (toast.notifyType) {
        case "error":
          return "Error";
        case "warning":
          return "Warning";
        case "info":
          return "Info";
      }
    case "background_ui":
      return "Needs Input";
    case "export_html":
      return "Exported";
  }
}

function toastBadgeContainerClass(toast: ToastItem): string {
  switch (toast.kind) {
    case "notify":
      switch (toast.notifyType) {
        case "error":
          return "px-1.5 py-0.5 rounded bg-destructive/15 border border-destructive/40";
        case "warning":
          return "px-1.5 py-0.5 rounded bg-chart-3/15 border border-chart-3/40";
        case "info":
          return "px-1.5 py-0.5 rounded bg-primary/15 border border-primary/30";
      }
    case "background_ui":
      return "px-1.5 py-0.5 rounded bg-primary/15 border border-primary/30";
    case "export_html":
      return "px-1.5 py-0.5 rounded bg-chart-2/15 border border-chart-2/40";
  }
}

function toastBadgeTextClass(toast: ToastItem): string {
  switch (toast.kind) {
    case "notify":
      switch (toast.notifyType) {
        case "error":
          return "text-destructive font-semibold";
        case "warning":
          return "text-chart-3 font-semibold";
        case "info":
          return "text-primary font-semibold";
      }
    case "background_ui":
      return "text-primary font-semibold";
    case "export_html":
      return "text-chart-2 font-semibold";
  }
}

/**
 * Non-intrusive corner toast stack for `notify`, background Extension UI jump, and HTML export reveal.
 */
export function ToastOverlay(props: ToastOverlayProps) {
  return (
    <If when={props.toasts.length > 0}>
      <Overlay
        testID="toast-overlay"
        style={{ position: "absolute", right: 16, bottom: 16, width: 340 }}
      >
        <View class="w-full gap-2">
          <Each of={props.toasts} key={(item) => item.id}>
            {(toast) => {
              const current = () => toast();
              return (
                <View
                  testID={`toast-item-${current().id}`}
                  class={toastContainerClass(current())}
                >
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-row items-center gap-1.5 flex-1">
                      <View class={toastBadgeContainerClass(current())}>
                        <Text class={toastBadgeTextClass(current())} style={{ fontSize: 10 }}>
                          {() => toastBadgeLabel(current())}
                        </Text>
                      </View>
                      {() => {
                        const t = current();
                        switch (t.kind) {
                          case "notify":
                            return t.title ? (
                              <Text
                                class="text-card-foreground font-semibold flex-1"
                                style={{ fontSize: 12 }}
                              >
                                {t.title}
                              </Text>
                            ) : null;
                          case "background_ui":
                            return (
                              <Text
                                testID={`toast-source-${t.id}`}
                                class="text-card-foreground font-semibold flex-1"
                                style={{ fontSize: 12 }}
                              >
                                {t.workspaceName
                                  ? `${t.workspaceName} / ${t.sourceSessionTitle}`
                                  : t.sourceSessionTitle}
                              </Text>
                            );
                          case "export_html":
                            return (
                              <Text
                                class="text-card-foreground font-semibold flex-1"
                                style={{ fontSize: 12 }}
                              >
                                {t.title ?? "Session exported to HTML"}
                              </Text>
                            );
                        }
                      }}
                    </View>

                    <Button
                      testID={`toast-dismiss-${current().id}`}
                      accessibilityLabel="Dismiss notification"
                      class="px-1.5 py-0.5 rounded bg-secondary border border-border"
                      onPress={() => props.onDismiss(current().id)}
                    >
                      <Text class="text-secondary-foreground font-medium" style={{ fontSize: 11 }}>
                        Dismiss
                      </Text>
                    </Button>
                  </View>

                  {() => {
                    const t = current();
                    switch (t.kind) {
                      case "notify":
                        return (
                          <Text
                            testID={`toast-message-${t.id}`}
                            class="text-card-foreground"
                            style={{ fontSize: 12 }}
                          >
                            {t.message}
                          </Text>
                        );
                      case "background_ui":
                        return (
                          <Button
                            testID={`toast-jump-${t.id}`}
                            class="w-full rounded-lg bg-secondary/40 hover:bg-secondary/70 border border-border px-2.5 py-2 gap-1.5"
                            onPress={() => {
                              void props.onJumpToSession?.(t.sourceSessionKey, t.id);
                            }}
                          >
                            <Text
                              testID={`toast-message-${t.id}`}
                              class="text-card-foreground font-medium"
                              style={{ fontSize: 12 }}
                            >
                              {t.requestTitle}
                            </Text>
                            <Text class="text-primary font-medium" style={{ fontSize: 11 }}>
                              Click to open session
                            </Text>
                          </Button>
                        );
                      case "export_html":
                        return (
                          <View class="gap-2">
                            <Text
                              testID={`toast-message-${t.id}`}
                              class="text-muted-foreground font-mono"
                              style={{ fontSize: 11 }}
                            >
                              {t.message ?? t.filePath}
                            </Text>
                            <View class="flex-row items-center justify-end">
                              <Button
                                testID={`toast-reveal-${t.id}`}
                                class="px-2.5 py-1 rounded-md bg-secondary border border-border active:opacity-90"
                                onPress={() => {
                                  void props.onRevealFile?.(t.filePath, t.id);
                                }}
                              >
                                <Text
                                  class="text-secondary-foreground font-medium"
                                  style={{ fontSize: 11 }}
                                >
                                  Reveal in File Manager
                                </Text>
                              </Button>
                            </View>
                          </View>
                        );
                    }
                  }}
                </View>
              );
            }}
          </Each>
        </View>
      </Overlay>
    </If>
  );
}
