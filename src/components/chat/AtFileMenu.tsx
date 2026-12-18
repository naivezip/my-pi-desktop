import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";

export interface AtMentionToken {
  query: string;
  start: number;
  end: number;
}

export interface AtFileMenuProps {
  open: boolean;
  query: string;
  items: readonly string[];
  loading: boolean;
  error?: string | null;
  selectedIndex: number;
  onSelect: (relativePath: string) => void;
}

/**
 * Extracts an active `@query` mention token around `caretPos` when preceded by start-of-string or whitespace.
 */
export function extractAtMentionToken(text: string, caretPos: number): AtMentionToken | null {
  const clampedCaret = Math.max(0, Math.min(caretPos, text.length));
  let start = clampedCaret;
  while (start > 0 && !/\s/.test(text[start - 1])) {
    start -= 1;
  }
  if (text[start] !== "@") {
    return null;
  }
  if (start > 0 && !/\s/.test(text[start - 1])) {
    return null;
  }
  let end = clampedCaret;
  while (end < text.length && !/\s/.test(text[end])) {
    end += 1;
  }
  return {
    query: text.slice(start + 1, clampedCaret),
    start,
    end,
  };
}

/**
 * Normalizes a workspace file path to forward slashes for prompt insertion.
 */
export function normalizeWorkspacePath(relativePath: string): string {
  return relativePath.replace(/\\/g, "/");
}

/**
 * Fuzzy workspace file picker popup triggered when typing `@` in the chat composer.
 */
export function AtFileMenu(props: AtFileMenuProps) {
  return (
    <If when={props.open}>
      <View
        testID="at-file-menu"
        class="rounded-xl border border-border bg-card p-2 gap-1.5"
      >
        <View class="flex-row items-center justify-between px-1.5 gap-2">
          <Text class="text-muted-foreground font-medium" style={{ fontSize: 11 }}>
            {() => (props.query.length > 0 ? `Files matching "@${props.query}"` : "Workspace Files")}
          </Text>
          <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
            Up/Down navigate, Enter/Tab insert, Esc close
          </Text>
        </View>

        <If when={Boolean(props.error)}>
          <View testID="at-file-error" class="px-2 py-2 rounded bg-destructive/10">
            <Text class="text-destructive" style={{ fontSize: 11 }}>
              {() => props.error ?? ""}
            </Text>
          </View>
        </If>

        <If
          when={props.loading && props.items.length === 0}
          else={
            <If
              when={props.items.length > 0}
              else={
                <View testID="at-file-empty" class="px-2 py-3 items-center">
                  <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                    No matching workspace files
                  </Text>
                </View>
              }
            >
              <Scroll class="max-h-52" contentClass="gap-1">
                <Each of={props.items} key={(path) => path}>
                  {(path, index) => {
                    const isSelected = () => index() === props.selectedIndex;
                    return (
                      <Button
                        testID={`at-file-item-${index()}`}
                        selected={isSelected()}
                        class={
                          isSelected()
                            ? "w-full px-2.5 py-1.5 rounded-lg border border-primary bg-primary/10"
                            : "w-full px-2.5 py-1.5 rounded-lg border border-transparent hover:bg-secondary/60"
                        }
                        onPress={() => props.onSelect(path())}
                      >
                        <Text class="text-foreground font-mono w-full" style={{ fontSize: 12 }}>
                          {() => normalizeWorkspacePath(path())}
                        </Text>
                      </Button>
                    );
                  }}
                </Each>
              </Scroll>
            </If>
          }
        >
          <View testID="at-file-loading" class="px-2 py-3 items-center">
            <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
              Searching workspace files...
            </Text>
          </View>
        </If>
      </View>
    </If>
  );
}
