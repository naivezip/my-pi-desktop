import { Text, View } from "nsh";
import { Button, Dialog } from "nsh/base";
import type { DeleteSessionDialogProps } from "./types";

/**
 * Confirmation dialog requiring explicit user approval before moving a session file
 * to the system Recycle Bin / Trash.
 */
export function DeleteSessionDialog(props: DeleteSessionDialogProps) {
  const isOpen = () => props.session !== null;
  const isDeleting = () => Boolean(props.deleting);

  return (
    <Dialog
      open={isOpen()}
      animation="fade"
      closeOnEscape={!isDeleting()}
      closeOnBackdropPress={!isDeleting()}
      backdropClass="bg-black/50 items-center justify-center p-4"
      class="w-full max-w-md"
      onOpenChange={(e) => {
        if (!e.open && !isDeleting()) {
          props.onCancel();
        }
      }}
    >
      <View
        testID="delete-session-dialog"
        class="w-full rounded-xl bg-card border border-border p-4 gap-3"
      >
        <Text class="text-foreground font-semibold" style={{ fontSize: 15 }}>
          Move Session to Trash?
        </Text>

        <If when={props.session}>
          {(session) => (
            <View class="gap-2">
              <Text class="text-foreground font-medium" style={{ fontSize: 13 }}>
                {() => session().title.trim() || "Untitled session"}
              </Text>
              <If when={session().sessionPath}>
                {(path) => (
                  <Text
                    testID="delete-session-path"
                    class="text-muted-foreground font-mono"
                    style={{ fontSize: 11, numberOfLines: 2 }}
                  >
                    {path()}
                  </Text>
                )}
              </If>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                This session will be moved to your system Recycle Bin / Trash instead of being
                permanently erased. You can restore it from Trash later if needed.
              </Text>
            </View>
          )}
        </If>

        <If when={props.error}>
          {(err) => (
            <View
              testID="delete-session-error"
              class="px-3 py-2 rounded-lg bg-destructive/10 border border-destructive/30"
            >
              <Text class="text-destructive" style={{ fontSize: 12 }}>
                {err()}
              </Text>
            </View>
          )}
        </If>

        <View class="flex-row items-center justify-end gap-2 pt-1">
          <Button
            testID="delete-session-cancel"
            class="px-3 py-1.5 rounded-lg bg-secondary border border-border hover:bg-secondary/80"
            disabled={isDeleting()}
            onPress={props.onCancel}
          >
            <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
              Cancel
            </Text>
          </Button>

          <Button
            testID="delete-session-confirm"
            class="px-3.5 py-1.5 rounded-lg bg-destructive active:opacity-90 disabled:opacity-50"
            disabled={isDeleting()}
            busy={isDeleting()}
            onPress={() => {
              const target = props.session;
              if (target && !isDeleting()) {
                void props.onConfirm(target);
              }
            }}
          >
            <Text class="text-white font-medium" style={{ fontSize: 12 }}>
              {() => (isDeleting() ? "Moving..." : "Move to Trash")}
            </Text>
          </Button>
        </View>
      </View>
    </Dialog>
  );
}
