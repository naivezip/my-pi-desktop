import {
  computed,
  effect,
  keymap,
  linkedSignal,
  Scroll,
  Text,
  untracked,
  View,
} from "nsh";
import { Button, Input } from "nsh/base";
import type {
  ExtensionUiAnswer,
  ExtensionUiPromptProps,
  PendingExtensionUiRequest,
} from "./types";

function methodBadgeLabel(method: PendingExtensionUiRequest["method"]): string {
  switch (method) {
    case "select":
      return "Select";
    case "confirm":
      return "Confirm";
    case "input":
      return "Input";
    case "editor":
      return "Editor";
  }
}

function wrapIndex(current: number, delta: number, length: number): number {
  if (length <= 0) {
    return 0;
  }
  return (current + delta + length) % length;
}

/**
 * Interactive in-session prompt card for active-session blocking `extension_ui_request` dialogs.
 */
export function ExtensionUiPrompt(props: ExtensionUiPromptProps) {
  const selectedIndex = linkedSignal(() => {
    void props.request?.id;
    return 0;
  });

  const textDraft = linkedSignal(() => {
    const req = props.request;
    if (!req) {
      return "";
    }
    if (req.method === "editor") {
      return req.prefill ?? "";
    }
    return "";
  });

  const submitting = linkedSignal(() => {
    void props.request?.id;
    return false;
  });

  const localError = linkedSignal<string | null>(() => {
    void props.request?.id;
    return null;
  });

  const expiredRequestId = linkedSignal<string | null>(() => {
    void props.request?.id;
    return null;
  });

  const expiresAtMs = linkedSignal<number | null>(() => {
    const req = props.request;
    if (!req) {
      return null;
    }
    void req.id;
    if (req.expiresAtMs !== undefined) {
      return req.expiresAtMs;
    }
    if (req.method !== "editor" && req.timeout !== undefined && req.timeout > 0) {
      return untracked(() => Date.now()) + req.timeout;
    }
    return null;
  });

  const nowMs = linkedSignal(() => {
    void props.request?.id;
    return untracked(() => Date.now());
  });
  let lastExpiredReportedId: string | null = null;

  const activeRequest = computed<PendingExtensionUiRequest | null>(() => {
    const req = props.request;
    if (!req) {
      return null;
    }
    if (expiredRequestId() === req.id) {
      return null;
    }
    const deadline = expiresAtMs();
    if (deadline !== null && nowMs() >= deadline) {
      return null;
    }
    return req;
  });

  const remainingSeconds = computed<number | null>(() => {
    const req = activeRequest();
    const deadline = expiresAtMs();
    if (!req || deadline === null) {
      return null;
    }
    const remainingMs = deadline - nowMs();
    if (remainingMs <= 0) {
      return 0;
    }
    return Math.ceil(remainingMs / 1000);
  });

  async function submitAnswer(requestId: string, answer: ExtensionUiAnswer): Promise<void> {
    if (props.disabled || submitting()) {
      return;
    }
    submitting.set(true);
    localError.set(null);
    try {
      await props.onRespond(requestId, answer);
    } catch (err) {
      localError.set(err instanceof Error ? err.message : String(err));
    } finally {
      submitting.set(false);
    }
  }

  // Countdown timer: expires locally without emitting a stale conflicting RPC response.
  effect(() => {
    const req = props.request;
    const deadline = expiresAtMs();
    if (!req || deadline === null) {
      return;
    }

    const reportExpired = () => {
      expiredRequestId.set(req.id);
      if (lastExpiredReportedId !== req.id) {
        lastExpiredReportedId = req.id;
        props.onExpire?.(req.id);
      }
    };

    if (Date.now() >= deadline) {
      queueMicrotask(reportExpired);
      return;
    }

    const timer = setInterval(() => {
      const current = Date.now();
      nowMs.set(current);
      if (current >= deadline) {
        clearInterval(timer);
        reportExpired();
      }
    }, 200);

    return () => {
      clearInterval(timer);
    };
  });

  // Keyboard bindings tailored per active request method.
  effect(() => {
    const req = activeRequest();
    if (!req || props.disabled) {
      return;
    }

    switch (req.method) {
      case "select": {
        const optionCount = req.options.length;
        const unbindUp = keymap.bind(
          "up",
          () => {
            selectedIndex.update((idx) => wrapIndex(idx, -1, optionCount));
          },
          { when: "always", overFocused: true }
        );
        const unbindDown = keymap.bind(
          "down",
          () => {
            selectedIndex.update((idx) => wrapIndex(idx, 1, optionCount));
          },
          { when: "always", overFocused: true }
        );
        const unbindEnter =
          optionCount > 0
            ? keymap.bind(
                "enter",
                () => {
                  const chosen = req.options[selectedIndex()];
                  if (chosen !== undefined) {
                    void submitAnswer(req.id, { kind: "value", value: chosen });
                  }
                },
                { when: "always", overFocused: true }
              )
            : () => {};
        const unbindEsc = keymap.bind(
          "escape",
          () => {
            void submitAnswer(req.id, { kind: "cancelled" });
          },
          { when: "always", overFocused: true }
        );
        return () => {
          unbindUp();
          unbindDown();
          unbindEnter();
          unbindEsc();
        };
      }
      case "confirm": {
        const unbindEnter = keymap.bind(
          "enter",
          () => {
            void submitAnswer(req.id, { kind: "confirmed", confirmed: true });
          },
          { when: "always", overFocused: true }
        );
        const unbindEsc = keymap.bind(
          "escape",
          () => {
            void submitAnswer(req.id, { kind: "confirmed", confirmed: false });
          },
          { when: "always", overFocused: true }
        );
        return () => {
          unbindEnter();
          unbindEsc();
        };
      }
      case "input": {
        const unbindEsc = keymap.bind(
          "escape",
          () => {
            void submitAnswer(req.id, { kind: "cancelled" });
          },
          { when: "always", overFocused: true }
        );
        return () => {
          unbindEsc();
        };
      }
      case "editor": {
        const unbindSubmit = keymap.bind(
          "mod+enter",
          () => {
            void submitAnswer(req.id, { kind: "value", value: textDraft() });
          },
          { when: "always", overFocused: true }
        );
        const unbindEsc = keymap.bind(
          "escape",
          () => {
            void submitAnswer(req.id, { kind: "cancelled" });
          },
          { when: "always", overFocused: true }
        );
        return () => {
          unbindSubmit();
          unbindEsc();
        };
      }
    }
  });

  return (
    <If when={activeRequest()}>
      {(req) => (
        <View
          testID="extension-ui-prompt"
          class="mx-4 my-2 rounded-xl border border-primary/40 bg-card p-4 gap-3"
        >
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2 flex-1">
              <View class="px-2 py-0.5 rounded-md bg-primary/15 border border-primary/30">
                <Text
                  testID="extension-ui-method-badge"
                  class="text-primary font-semibold"
                  style={{ fontSize: 11 }}
                >
                  {() => methodBadgeLabel(req().method)}
                </Text>
              </View>
              <Text
                testID="extension-ui-title"
                class="text-foreground font-semibold flex-1"
                style={{ fontSize: 14 }}
              >
                {() => req().title}
              </Text>
            </View>

            <If when={remainingSeconds() !== null}>
              <View
                testID="extension-ui-countdown"
                class={
                  (remainingSeconds() ?? 0) <= 3
                    ? "px-2 py-0.5 rounded-md bg-destructive/15 border border-destructive/40"
                    : "px-2 py-0.5 rounded-md bg-secondary border border-border"
                }
              >
                <Text
                  class={
                    (remainingSeconds() ?? 0) <= 3
                      ? "text-destructive font-mono font-medium"
                      : "text-muted-foreground font-mono font-medium"
                  }
                  style={{ fontSize: 11 }}
                >
                  {() => `${remainingSeconds() ?? 0}s`}
                </Text>
              </View>
            </If>
          </View>

          <If when={localError()}>
            {(err) => (
              <View
                testID="extension-ui-error"
                class="px-3 py-2 rounded-lg bg-destructive/10 border border-destructive/30"
              >
                <Text class="text-destructive" style={{ fontSize: 12 }}>
                  {err()}
                </Text>
              </View>
            )}
          </If>

          {() => {
            const current = req();
            switch (current.method) {
              case "select":
                return (
                  <View class="gap-2">
                    <If
                      when={current.options.length > 0}
                      else={
                        <Text
                          testID="extension-ui-select-empty"
                          class="text-muted-foreground"
                          style={{ fontSize: 12 }}
                        >
                          No options provided.
                        </Text>
                      }
                    >
                      <Scroll class="max-h-56" contentClass="gap-1.5">
                        <Each of={current.options} key="index">
                          {(option, index) => {
                            const isSelected = () => index() === selectedIndex();
                            return (
                              <Button
                                testID={`extension-ui-option-${index()}`}
                                selected={isSelected()}
                                disabled={Boolean(props.disabled) || submitting()}
                                class={
                                  isSelected()
                                    ? "w-full px-3 py-2 rounded-lg border border-primary bg-primary/10 flex-row items-center justify-between gap-2"
                                    : "w-full px-3 py-2 rounded-lg border border-border bg-background hover:bg-secondary/50 flex-row items-center justify-between gap-2"
                                }
                                onPress={() => {
                                  selectedIndex.set(index());
                                  void submitAnswer(current.id, {
                                    kind: "value",
                                    value: option(),
                                  });
                                }}
                              >
                                <Text
                                  class={
                                    isSelected()
                                      ? "text-foreground font-medium flex-1"
                                      : "text-foreground flex-1"
                                  }
                                  style={{ fontSize: 13 }}
                                >
                                  {option()}
                                </Text>
                                <If when={isSelected()}>
                                  <Text class="text-primary font-medium" style={{ fontSize: 11 }}>
                                    Enter
                                  </Text>
                                </If>
                              </Button>
                            );
                          }}
                        </Each>
                      </Scroll>
                    </If>

                    <View class="flex-row items-center justify-between gap-2 pt-1">
                      <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                        Up/Down to navigate • Enter to select • Esc to cancel
                      </Text>
                      <Button
                        testID="extension-ui-cancel"
                        disabled={Boolean(props.disabled) || submitting()}
                        class="px-3 py-1.5 rounded-lg bg-secondary border border-border"
                        onPress={() => {
                          void submitAnswer(current.id, { kind: "cancelled" });
                        }}
                      >
                        <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                          Cancel
                        </Text>
                      </Button>
                    </View>
                  </View>
                );

              case "confirm":
                return (
                  <View class="gap-3">
                    <Text
                      testID="extension-ui-message"
                      class="text-foreground"
                      style={{ fontSize: 13 }}
                    >
                      {current.message}
                    </Text>

                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                        Enter to confirm • Esc to cancel
                      </Text>
                      <View class="flex-row items-center gap-2">
                        <Button
                          testID="extension-ui-cancel"
                          disabled={Boolean(props.disabled) || submitting()}
                          class="px-3 py-1.5 rounded-lg bg-secondary border border-border"
                          onPress={() => {
                            void submitAnswer(current.id, {
                              kind: "confirmed",
                              confirmed: false,
                            });
                          }}
                        >
                          <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                            Cancel
                          </Text>
                        </Button>
                        <Button
                          testID="extension-ui-confirm"
                          disabled={Boolean(props.disabled) || submitting()}
                          class="px-3.5 py-1.5 rounded-lg bg-primary active:opacity-90"
                          onPress={() => {
                            void submitAnswer(current.id, {
                              kind: "confirmed",
                              confirmed: true,
                            });
                          }}
                        >
                          <Text class="text-primary-foreground font-medium" style={{ fontSize: 12 }}>
                            Confirm
                          </Text>
                        </Button>
                      </View>
                    </View>
                  </View>
                );

              case "input":
                return (
                  <View class="gap-2.5">
                    <Input
                      testID="extension-ui-input"
                      autoFocus
                      submitBehavior="submit"
                      readonly={Boolean(props.disabled) || submitting()}
                      class="px-3 py-2 rounded-lg border border-input bg-background text-foreground"
                      value={textDraft()}
                      placeholder={current.placeholder ?? "Enter value..."}
                      onChange={(e) => textDraft.set(e.value)}
                      onSubmit={(e) => {
                        void submitAnswer(current.id, {
                          kind: "value",
                          value: e.text,
                        });
                      }}
                    />

                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                        Enter to submit • Esc to cancel
                      </Text>
                      <View class="flex-row items-center gap-2">
                        <Button
                          testID="extension-ui-cancel"
                          disabled={Boolean(props.disabled) || submitting()}
                          class="px-3 py-1.5 rounded-lg bg-secondary border border-border"
                          onPress={() => {
                            void submitAnswer(current.id, { kind: "cancelled" });
                          }}
                        >
                          <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                            Cancel
                          </Text>
                        </Button>
                        <Button
                          testID="extension-ui-submit"
                          disabled={Boolean(props.disabled) || submitting()}
                          class="px-3.5 py-1.5 rounded-lg bg-primary active:opacity-90"
                          onPress={() => {
                            void submitAnswer(current.id, {
                              kind: "value",
                              value: textDraft(),
                            });
                          }}
                        >
                          <Text class="text-primary-foreground font-medium" style={{ fontSize: 12 }}>
                            Submit
                          </Text>
                        </Button>
                      </View>
                    </View>
                  </View>
                );

              case "editor":
                return (
                  <View class="gap-2.5">
                    <Input
                      testID="extension-ui-editor"
                      multiline
                      autoFocus
                      submitBehavior="newline"
                      readonly={Boolean(props.disabled) || submitting()}
                      class="px-3 py-2 rounded-lg border border-input bg-background text-foreground font-mono"
                      style={{ minHeight: 112, maxHeight: 240, fontSize: 12 }}
                      value={textDraft()}
                      placeholder="Enter text..."
                      onChange={(e) => textDraft.set(e.value)}
                    />

                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                        Ctrl/Cmd+Enter to submit • Esc to cancel
                      </Text>
                      <View class="flex-row items-center gap-2">
                        <Button
                          testID="extension-ui-cancel"
                          disabled={Boolean(props.disabled) || submitting()}
                          class="px-3 py-1.5 rounded-lg bg-secondary border border-border"
                          onPress={() => {
                            void submitAnswer(current.id, { kind: "cancelled" });
                          }}
                        >
                          <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                            Cancel
                          </Text>
                        </Button>
                        <Button
                          testID="extension-ui-submit"
                          disabled={Boolean(props.disabled) || submitting()}
                          class="px-3.5 py-1.5 rounded-lg bg-primary active:opacity-90"
                          onPress={() => {
                            void submitAnswer(current.id, {
                              kind: "value",
                              value: textDraft(),
                            });
                          }}
                        >
                          <Text class="text-primary-foreground font-medium" style={{ fontSize: 12 }}>
                            Submit
                          </Text>
                        </Button>
                      </View>
                    </View>
                  </View>
                );
            }
          }}
        </View>
      )}
    </If>
  );
}
