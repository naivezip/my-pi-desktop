import { computed, Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import type { SlashCommandInfo, SlashCommandSource } from "../../rpc/types";

export interface SlashCommandMenuProps {
  open: boolean;
  commands: readonly SlashCommandInfo[];
  query: string;
  selectedIndex: number;
  onSelect: (command: SlashCommandInfo) => void;
}

/**
 * Extracts the active `/command` token if the draft begins with `/` and has no whitespace yet.
 */
export function parseSlashQuery(text: string): string | null {
  const match = /^\/([^\s]*)$/.exec(text);
  return match ? match[1] : null;
}

/**
 * Filters and ranks slash commands matching the query by prefix first, then substring.
 */
export function filterSlashCommands(
  commands: readonly SlashCommandInfo[],
  query: string,
): SlashCommandInfo[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) {
    return [...commands];
  }
  const prefixMatches: SlashCommandInfo[] = [];
  const otherMatches: SlashCommandInfo[] = [];
  for (const cmd of commands) {
    const nameLower = cmd.name.toLowerCase();
    const descLower = (cmd.description ?? "").toLowerCase();
    if (nameLower.startsWith(normalized)) {
      prefixMatches.push(cmd);
    } else if (nameLower.includes(normalized) || descLower.includes(normalized)) {
      otherMatches.push(cmd);
    }
  }
  return [...prefixMatches, ...otherMatches];
}

function sourceBadgeClass(source: SlashCommandSource): string {
  switch (source) {
    case "extension":
      return "px-1.5 py-0.5 rounded bg-primary/15 border border-primary/40";
    case "prompt":
      return "px-1.5 py-0.5 rounded bg-secondary border border-border";
    case "skill":
      return "px-1.5 py-0.5 rounded bg-muted border border-border";
  }
}

function sourceTextClass(source: SlashCommandSource): string {
  switch (source) {
    case "extension":
      return "text-primary font-medium";
    case "prompt":
      return "text-secondary-foreground font-medium";
    case "skill":
      return "text-muted-foreground font-medium";
  }
}

/**
 * Searchable autocomplete menu for `/command` invocations with source badges and keyboard selection.
 */
export function SlashCommandMenu(props: SlashCommandMenuProps) {
  const filtered = computed(() => filterSlashCommands(props.commands, props.query));

  return (
    <If when={props.open}>
      <View
        testID="slash-command-menu"
        class="rounded-xl border border-border bg-card p-2 gap-1.5"
      >
        <View class="flex-row items-center justify-between px-1.5">
          <Text class="text-muted-foreground font-medium" style={{ fontSize: 11 }}>
            Slash Commands
          </Text>
          <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
            Up/Down navigate, Enter/Tab select, Esc close
          </Text>
        </View>

        <If
          when={filtered().length > 0}
          else={
            <View testID="slash-command-empty" class="px-2 py-3 items-center">
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                No matching commands
              </Text>
            </View>
          }
        >
          <Scroll class="max-h-52" contentClass="gap-1">
            <Each of={filtered()} key={(cmd) => cmd.name}>
              {(cmd, index) => {
                const isSelected = () => index() === props.selectedIndex;
                return (
                  <Button
                    testID={`slash-command-item-${cmd().name}`}
                    selected={isSelected()}
                    class={
                      isSelected()
                        ? "w-full px-2.5 py-1.5 rounded-lg border border-primary bg-primary/10"
                        : "w-full px-2.5 py-1.5 rounded-lg border border-transparent hover:bg-secondary/60"
                    }
                    onPress={() => props.onSelect(cmd())}
                  >
                    <View class="w-full flex-row items-center justify-between gap-2">
                      <View class="flex-1 gap-0.5">
                        <Text class="text-foreground font-mono font-medium" style={{ fontSize: 12 }}>
                          {() => `/${cmd().name}`}
                        </Text>
                        <If when={Boolean(cmd().description)}>
                          <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                            {() => cmd().description ?? ""}
                          </Text>
                        </If>
                      </View>
                      <View
                        testID={`slash-command-source-${cmd().name}`}
                        class={sourceBadgeClass(cmd().source)}
                      >
                        <Text class={sourceTextClass(cmd().source)} style={{ fontSize: 10 }}>
                          {() => cmd().source}
                        </Text>
                      </View>
                    </View>
                  </Button>
                );
              }}
            </Each>
          </Scroll>
        </If>
      </View>
    </If>
  );
}
