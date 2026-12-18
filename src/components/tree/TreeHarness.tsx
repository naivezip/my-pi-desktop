import { host, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import type { SessionTreeNode } from "../../rpc/types";
import { applyThemeMode, type ThemeMode } from "../../theme";
import { SessionTreeDrawer } from "./SessionTreeDrawer";

const SAMPLE_TREE: SessionTreeNode[] = [
  {
    entry: {
      type: "model_change",
      id: "e-model-1",
      parentId: null,
      timestamp: "2026-12-18T10:00:00Z",
      provider: "anthropic",
      modelId: "claude-sonnet-4-5",
    },
    children: [
      {
        entry: {
          type: "message",
          id: "e-user-1",
          parentId: "e-model-1",
          timestamp: "2026-12-18T10:00:05Z",
          message: {
            role: "user",
            content: "Refactor parser module",
            timestamp: 1700000005000,
          },
        },
        label: "checkpoint-1",
        children: [
          {
            entry: {
              type: "message",
              id: "e-asst-1",
              parentId: "e-user-1",
              timestamp: "2026-12-18T10:00:10Z",
              message: {
                role: "assistant",
                content: [{ type: "text", text: "Extracting tokenizer helper first." }],
                stopReason: "stop",
                timestamp: 1700000010000,
              },
            },
            children: [
              {
                entry: {
                  type: "compaction",
                  id: "e-compact-1",
                  parentId: "e-asst-1",
                  timestamp: "2026-12-18T10:01:00Z",
                  summary: "Summarized parser discussion",
                  firstKeptEntryId: "e-user-1",
                  tokensBefore: 18400,
                },
                children: [],
              },
            ],
          },
          {
            entry: {
              type: "branch_summary",
              id: "e-branch-1",
              parentId: "e-user-1",
              timestamp: "2026-12-18T10:02:00Z",
              fromId: "e-asst-1",
              summary: "Alternative AST visitor design",
            },
            children: [
              {
                entry: {
                  type: "message",
                  id: "e-user-2",
                  parentId: "e-branch-1",
                  timestamp: "2026-12-18T10:02:15Z",
                  message: {
                    role: "user",
                    content: "Implement visitor branch",
                    timestamp: 1700000135000,
                  },
                },
                children: [],
              },
            ],
          },
        ],
      },
    ],
  },
];

function TreeHarness() {
  const params = host.params as Record<string, unknown>;
  const theme = typeof params.theme === "string" ? (params.theme as ThemeMode) : "light";
  applyThemeMode(theme);

  const open = signal(params.open !== false);
  const loading = signal(params.loading === true);
  const error = signal<string | null>(
    typeof params.error === "string" ? params.error : null
  );
  const empty = params.empty === true;
  const tree = signal<SessionTreeNode[]>(empty ? [] : SAMPLE_TREE);
  const leafId = signal<string | null>(
    typeof params.leafId === "string" ? params.leafId : "e-user-2"
  );
  const forkableEntryIds = signal<string[]>(
    Array.isArray(params.forkableEntryIds)
      ? (params.forkableEntryIds as string[])
      : ["e-user-1", "e-user-2"]
  );
  const actionLog = signal("idle");

  return (
    <View class="flex-1 bg-background p-4 gap-3">
      <Text testID="tree-harness-log" class="text-foreground font-mono" style={{ fontSize: 12 }}>
        {actionLog()}
      </Text>
      <Button
        testID="tree-harness-open-button"
        class="px-3 py-1.5 rounded-md bg-secondary border border-border self-start"
        onPress={() => open.set(true)}
      >
        <Text class="text-secondary-foreground" style={{ fontSize: 12 }}>
          Open Tree
        </Text>
      </Button>

      <SessionTreeDrawer
        open={open()}
        tree={tree()}
        leafId={leafId()}
        forkableEntryIds={forkableEntryIds()}
        loading={loading()}
        error={error()}
        onClose={() => {
          open.set(false);
          actionLog.set("closed");
        }}
        onRefresh={() => {
          actionLog.set("refreshed");
        }}
        onFork={(entryId) => {
          actionLog.set(`fork:${entryId}`);
        }}
      />
    </View>
  );
}

mount(() => (
  <Window id="main" title="Session Tree Harness" defaultSize={{ width: 1024, height: 720 }}>
    {TreeHarness}
  </Window>
));
