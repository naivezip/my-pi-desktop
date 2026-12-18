import { cleanup, computed, keymap, signal, Text, View, type InputRef } from "nsh";
import { Button, Input } from "nsh/base";

export interface ChatComposerProps {
  isRunning: boolean;
  isAborting?: boolean;
  disabled?: boolean;
  placeholder?: string;
  onSend: (text: string) => boolean | void | Promise<boolean | void>;
  onAbort: () => void | Promise<void>;
}

/**
 * Bottom multiline prompt composer with Enter-to-send, Shift+Enter newline, and abort controls.
 */
export function ChatComposer(props: ChatComposerProps) {
  const draft = signal("");
  const submitting = signal(false);
  let inputRef: InputRef | null = null;

  const canSend = computed(
    () =>
      !props.disabled &&
      !props.isRunning &&
      !submitting() &&
      draft().trim().length > 0,
  );

  const stopEsc = keymap.bind(
    "escape",
    () => {
      if (props.isRunning && !props.isAborting) {
        void props.onAbort();
      }
    },
    { when: "always", passThrough: true },
  );
  const stopAbortShortcut = keymap.bind(
    "mod+.",
    () => {
      if (props.isRunning && !props.isAborting) {
        void props.onAbort();
      }
    },
    { when: "always", passThrough: true },
  );
  cleanup(() => {
    stopEsc();
    stopAbortShortcut();
  });

  async function submitText(rawText?: string): Promise<void> {
    if (props.disabled || props.isRunning || submitting()) {
      return;
    }
    inputRef?.commitComposition();
    const candidate = rawText ?? draft();
    const trimmed = candidate.trim();
    if (trimmed.length === 0) {
      return;
    }

    submitting.set(true);
    draft.set("");
    try {
      const sent = await props.onSend(trimmed);
      if (sent === false) {
        draft.set(candidate);
      }
    } catch {
      draft.set(candidate);
    } finally {
      submitting.set(false);
    }
  }

  return (
    <View
      testID="chat-composer"
      class="border-t border-border bg-card px-4 py-3 gap-2"
    >
      <View class="flex-row items-end gap-2">
        <Input
          testID="composer-input"
          ref={(node) => {
            inputRef = node;
          }}
          class="flex-1 px-3 py-2 rounded-xl border border-input bg-background text-foreground"
          style={{ minHeight: 44, maxHeight: 160 }}
          multiline
          submitBehavior="submit"
          readonly={Boolean(props.disabled)}
          value={draft()}
          placeholder={
            props.placeholder ??
            "Ask Pi something... (Enter to send, Shift+Enter for newline)"
          }
          onChange={(e) => draft.set(e.value)}
          onSubmit={(e) => {
            void submitText(e.text);
          }}
        />

        <If
          when={props.isRunning}
          else={
            <Button
              testID="send-button"
              class="px-4 py-2.5 rounded-xl bg-primary active:opacity-90 disabled:opacity-40"
              disabled={!canSend()}
              onPress={() => {
                void submitText();
              }}
            >
              <Text class="text-primary-foreground font-medium" style={{ fontSize: 13 }}>
                Send
              </Text>
            </Button>
          }
        >
          <Button
            testID="abort-button"
            class="px-4 py-2.5 rounded-xl bg-destructive active:opacity-90 disabled:opacity-50"
            disabled={Boolean(props.isAborting)}
            busy={Boolean(props.isAborting)}
            onPress={() => {
              void props.onAbort();
            }}
          >
            <Text class="text-white font-medium" style={{ fontSize: 13 }}>
              {() => (props.isAborting ? "Stopping..." : "Abort")}
            </Text>
          </Button>
        </If>
      </View>

      <View class="flex-row items-center justify-between">
        <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
          {() =>
            props.isRunning
              ? "Agent is running. Press Abort or Esc to stop."
              : "Enter to send, Shift+Enter for newline"
          }
        </Text>
      </View>
    </View>
  );
}
