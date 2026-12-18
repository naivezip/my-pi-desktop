import { computed, linkedSignal, Scroll, signal, Text, View } from "nsh";
import { Button, Dialog, Input, Switch } from "nsh/base";
import { THEME_MODE_OPTIONS, type ThemeMode } from "../../theme";
import type { SettingsDialogProps } from "./types";

export const MIN_IDLE_PROCESS_LIMIT = 1;
export const MAX_IDLE_PROCESS_LIMIT = 16;

/**
 * Clamps the idle LRU process pool limit into `[1, 16]`.
 */
export function clampIdleProcessLimit(value: number): number {
  if (!Number.isFinite(value)) return 4;
  return Math.round(Math.min(MAX_IDLE_PROCESS_LIMIT, Math.max(MIN_IDLE_PROCESS_LIMIT, value)));
}

/**
 * Splits a CLI extra-arguments string into argument tokens, honoring single and double quotes.
 */
export function parseExtraArgsInput(raw: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let hasToken = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (hasToken) {
    args.push(current);
  }
  return args;
}

/**
 * Formats an array of CLI arguments for display/editing in a single text input.
 */
export function formatExtraArgsInput(args: readonly string[]): string {
  return args
    .map((arg) => (/\s/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg))
    .join(" ");
}

function sameArgsList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Unified desktop Settings dialog managing custom pi CLI path, extra launch args,
 * immediate Light/Dark/System theme switching, idle LRU limit, and active session toggles.
 */
export function SettingsDialog(props: SettingsDialogProps) {
  const piPathDraft = linkedSignal(() => {
    void props.open;
    return props.customPiPath ?? "";
  });
  const extraArgsDraft = linkedSignal(() => {
    void props.open;
    return formatExtraArgsInput(props.extraPiArgs);
  });
  const busyAction = signal<"none" | "browse" | "save_new" | "save_restart">("none");
  const errorMessage = linkedSignal<string | null>(() => {
    void props.open;
    return null;
  });
  const statusMessage = linkedSignal<string | null>(() => {
    void props.open;
    return null;
  });

  const isBusy = computed(() => busyAction() !== "none");

  const parsedDraftArgs = computed(() => parseExtraArgsInput(extraArgsDraft()));
  const normalizedDraftPath = computed(() => {
    const trimmed = piPathDraft().trim();
    return trimmed.length > 0 ? trimmed : null;
  });
  const cliConfigDirty = computed(
    () =>
      normalizedDraftPath() !== (props.customPiPath?.trim() || null) ||
      !sameArgsList(parsedDraftArgs(), props.extraPiArgs)
  );

  function closeDialog(): void {
    if (isBusy()) return;
    props.onOpenChange(false);
  }

  async function handleBrowse(): Promise<void> {
    if (isBusy()) return;
    busyAction.set("browse");
    errorMessage.set(null);
    statusMessage.set(null);
    try {
      const picked = await props.onBrowsePiExecutable();
      if (picked && picked.trim().length > 0) {
        piPathDraft.set(picked.trim());
      }
    } catch (err) {
      errorMessage.set(err instanceof Error ? err.message : String(err));
    } finally {
      busyAction.set("none");
    }
  }

  async function handleSaveCli(restartCurrent: boolean): Promise<void> {
    if (isBusy()) return;
    busyAction.set(restartCurrent ? "save_restart" : "save_new");
    errorMessage.set(null);
    statusMessage.set(null);
    try {
      await props.onSaveCliConfig({
        customPiPath: normalizedDraftPath(),
        extraPiArgs: parsedDraftArgs(),
        restartCurrent,
      });
      statusMessage.set(
        restartCurrent
          ? "Saved CLI settings and restarted active session."
          : "Saved CLI settings for new sessions."
      );
    } catch (err) {
      errorMessage.set(err instanceof Error ? err.message : String(err));
    } finally {
      busyAction.set("none");
    }
  }

  async function handleThemeSelect(mode: ThemeMode): Promise<void> {
    errorMessage.set(null);
    try {
      await props.onChangeThemeMode(mode);
    } catch (err) {
      errorMessage.set(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleStepIdleLimit(delta: number): Promise<void> {
    const next = clampIdleProcessLimit(props.maxIdleProcesses + delta);
    if (next === props.maxIdleProcesses) return;
    errorMessage.set(null);
    try {
      await props.onChangeMaxIdleProcesses(next);
    } catch (err) {
      errorMessage.set(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Dialog
      open={props.open}
      animation="fade"
      closeOnEscape={!isBusy()}
      closeOnBackdropPress={!isBusy()}
      backdropClass="bg-black/50 items-center justify-center p-4"
      class="w-full max-w-2xl max-h-[90%]"
      onOpenChange={(e) => {
        if (!e.open) closeDialog();
      }}
    >
      <View
        testID="settings-dialog"
        class="w-full rounded-xl bg-card border border-border overflow-hidden"
      >
        <View class="px-4 py-3 border-b border-border flex-row items-center justify-between gap-2">
          <View class="gap-0.5">
            <Text class="text-card-foreground font-semibold" style={{ fontSize: 16 }}>
              Settings
            </Text>
            <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
              Desktop preferences (desktop.json) and active session behavior
            </Text>
          </View>
          <Button
            testID="settings-close-button"
            class="px-3 py-1.5 rounded-md bg-secondary border border-border hover:bg-secondary/80"
            disabled={isBusy()}
            onPress={closeDialog}
          >
            <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
              Close
            </Text>
          </Button>
        </View>

        <Scroll class="max-h-[540px]" contentClass="p-4 gap-5">
          <If when={errorMessage()}>
            {(err) => (
              <View
                testID="settings-error"
                class="px-3 py-2 rounded-lg bg-destructive/15 border border-destructive/40"
              >
                <Text class="text-destructive" style={{ fontSize: 12 }}>
                  {err()}
                </Text>
              </View>
            )}
          </If>

          <If when={statusMessage()}>
            {(msg) => (
              <View
                testID="settings-status-message"
                class="px-3 py-2 rounded-lg bg-accent border border-primary/40"
              >
                <Text class="text-accent-foreground font-medium" style={{ fontSize: 12 }}>
                  {msg()}
                </Text>
              </View>
            )}
          </If>

          <View class="gap-3 p-3.5 rounded-lg bg-background border border-border">
            <Text class="text-foreground font-semibold" style={{ fontSize: 13 }}>
              Appearance
            </Text>
            <View class="flex-row items-center justify-between gap-3">
              <Text class="text-muted-foreground flex-1" style={{ fontSize: 12 }}>
                Theme Mode
              </Text>
              <View class="flex-row items-center gap-1.5">
                <Each of={THEME_MODE_OPTIONS} key={(opt) => opt.value}>
                  {(opt) => {
                    const isSelected = () => props.themeMode === opt().value;
                    return (
                      <Button
                        testID={`settings-theme-${opt().value}`}
                        accessibilityState={{ selected: isSelected() }}
                        class={
                          isSelected()
                            ? "px-3 py-1.5 rounded-md bg-primary border border-primary"
                            : "px-3 py-1.5 rounded-md bg-secondary border border-border hover:bg-secondary/80"
                        }
                        onPress={() => {
                          void handleThemeSelect(opt().value);
                        }}
                      >
                        <Text
                          class={
                            isSelected()
                              ? "text-primary-foreground font-semibold"
                              : "text-secondary-foreground font-medium"
                          }
                          style={{ fontSize: 12 }}
                        >
                          {() => opt().label}
                        </Text>
                      </Button>
                    );
                  }}
                </Each>
              </View>
            </View>
          </View>

          <View class="gap-3 p-3.5 rounded-lg bg-background border border-border">
            <View class="gap-0.5">
              <Text class="text-foreground font-semibold" style={{ fontSize: 13 }}>
                Pi CLI & Launch Arguments
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                Leave executable blank to auto-detect pi on PATH.
              </Text>
            </View>

            <View class="gap-1.5">
              <Text class="text-foreground font-medium" style={{ fontSize: 12 }}>
                Custom pi executable path
              </Text>
              <View class="flex-row items-center gap-2">
                <Input
                  testID="settings-pi-path-input"
                  class="flex-1 px-3 py-1.5 rounded-md border border-input bg-card text-foreground font-mono"
                  style={{ fontSize: 12 }}
                  value={piPathDraft()}
                  readonly={isBusy()}
                  placeholder="Auto-detect (PATH / dev CLI)"
                  onChange={(e) => piPathDraft.set(e.value)}
                />
                <Button
                  testID="settings-browse-pi-button"
                  class="px-3 py-1.5 rounded-md bg-secondary border border-border hover:bg-secondary/80"
                  disabled={isBusy()}
                  onPress={() => {
                    void handleBrowse();
                  }}
                >
                  <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                    {() => (busyAction() === "browse" ? "Browsing..." : "Browse...")}
                  </Text>
                </Button>
              </View>
            </View>

            <View class="gap-1.5">
              <Text class="text-foreground font-medium" style={{ fontSize: 12 }}>
                Extra CLI arguments
              </Text>
              <Input
                testID="settings-extra-args-input"
                class="w-full px-3 py-1.5 rounded-md border border-input bg-card text-foreground font-mono"
                style={{ fontSize: 12 }}
                value={extraArgsDraft()}
                readonly={isBusy()}
                placeholder="e.g. --no-extensions --provider openai"
                onChange={(e) => extraArgsDraft.set(e.value)}
              />
            </View>

            <View class="flex-row flex-wrap items-center justify-end gap-2 pt-1">
              <Button
                testID="settings-save-new-sessions-button"
                class="px-3 py-1.5 rounded-md bg-secondary border border-border hover:bg-secondary/80 disabled:opacity-50"
                disabled={isBusy() || !cliConfigDirty()}
                busy={busyAction() === "save_new"}
                onPress={() => {
                  void handleSaveCli(false);
                }}
              >
                <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
                  Save for New Sessions
                </Text>
              </Button>

              <Button
                testID="settings-save-restart-button"
                class="px-3 py-1.5 rounded-md bg-primary active:opacity-90 disabled:opacity-50"
                disabled={isBusy() || !props.hasActiveSession}
                busy={busyAction() === "save_restart"}
                onPress={() => {
                  void handleSaveCli(true);
                }}
              >
                <Text class="text-primary-foreground font-medium" style={{ fontSize: 12 }}>
                  Save & Restart Current Session
                </Text>
              </Button>
            </View>
          </View>

          <View class="gap-3 p-3.5 rounded-lg bg-background border border-border">
            <Text class="text-foreground font-semibold" style={{ fontSize: 13 }}>
              Process Pool
            </Text>
            <View class="flex-row items-center justify-between gap-3">
              <View class="flex-1 gap-0.5">
                <Text class="text-foreground font-medium" style={{ fontSize: 12 }}>
                  Max idle hot processes (LRU)
                </Text>
                <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                  Running or input-awaiting sessions are never evicted.
                </Text>
              </View>
              <View class="flex-row items-center gap-1.5">
                <Button
                  testID="settings-max-idle-dec"
                  accessibilityLabel="Decrease idle process limit"
                  class="w-7 h-7 rounded-md bg-secondary border border-border items-center justify-center disabled:opacity-40"
                  disabled={props.maxIdleProcesses <= MIN_IDLE_PROCESS_LIMIT}
                  onPress={() => {
                    void handleStepIdleLimit(-1);
                  }}
                >
                  <Text class="text-secondary-foreground font-semibold" style={{ fontSize: 13 }}>
                    -
                  </Text>
                </Button>
                <Text
                  testID="settings-max-idle-value"
                  class="w-8 text-center text-foreground font-mono font-semibold"
                  style={{ fontSize: 13 }}
                >
                  {() => String(props.maxIdleProcesses)}
                </Text>
                <Button
                  testID="settings-max-idle-inc"
                  accessibilityLabel="Increase idle process limit"
                  class="w-7 h-7 rounded-md bg-secondary border border-border items-center justify-center disabled:opacity-40"
                  disabled={props.maxIdleProcesses >= MAX_IDLE_PROCESS_LIMIT}
                  onPress={() => {
                    void handleStepIdleLimit(1);
                  }}
                >
                  <Text class="text-secondary-foreground font-semibold" style={{ fontSize: 13 }}>
                    +
                  </Text>
                </Button>
              </View>
            </View>
          </View>

          <View class="gap-3 p-3.5 rounded-lg bg-background border border-border">
            <View class="gap-0.5">
              <Text class="text-foreground font-semibold" style={{ fontSize: 13 }}>
                Active Session Behavior
              </Text>
              <If when={!props.canConfigureSession}>
                <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                  Connect or start an active session to change RPC session flags.
                </Text>
              </If>
            </View>

            <View class="flex-row items-center justify-between gap-3">
              <View class="flex-1 gap-0.5">
                <Text class="text-foreground font-medium" style={{ fontSize: 12 }}>
                  Auto Compaction
                </Text>
                <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                  Automatically summarize older turns when context nears capacity.
                </Text>
              </View>
              <Switch
                testID="settings-auto-compaction-switch"
                accessibilityLabel="Auto Compaction"
                checked={props.autoCompactionEnabled}
                disabled={!props.canConfigureSession || Boolean(props.updatingAutoCompaction)}
                class="flex-row items-center"
                trackClass="w-10 h-5 rounded-full bg-secondary border border-border p-0.5 checked:bg-primary checked:border-primary disabled:opacity-40"
                thumbClass="w-4 h-4 rounded-full bg-card checked:translate-x-5"
                onChange={(e) => {
                  void props.onToggleAutoCompaction(e.checked);
                }}
              />
            </View>

            <View class="flex-row items-center justify-between gap-3">
              <View class="flex-1 gap-0.5">
                <Text class="text-foreground font-medium" style={{ fontSize: 12 }}>
                  Auto Retry
                </Text>
                <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                  Automatically retry transient provider errors.
                </Text>
              </View>
              <Switch
                testID="settings-auto-retry-switch"
                accessibilityLabel="Auto Retry"
                checked={props.autoRetryEnabled}
                disabled={!props.canConfigureSession || Boolean(props.updatingAutoRetry)}
                class="flex-row items-center"
                trackClass="w-10 h-5 rounded-full bg-secondary border border-border p-0.5 checked:bg-primary checked:border-primary disabled:opacity-40"
                thumbClass="w-4 h-4 rounded-full bg-card checked:translate-x-5"
                onChange={(e) => {
                  void props.onToggleAutoRetry(e.checked);
                }}
              />
            </View>
          </View>
        </Scroll>
      </View>
    </Dialog>
  );
}
