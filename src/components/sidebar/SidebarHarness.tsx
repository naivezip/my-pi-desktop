import { host, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import type { SidebarSessionItem, SidebarWorkspaceGroup } from "./types";
import { WorkspaceSidebar } from "./WorkspaceSidebar";

const FIXED_NOW_MS = 1_760_000_000_000;

const INITIAL_WORKSPACES: SidebarWorkspaceGroup[] = [
  {
    cwd: "C:\\repo\\pi",
    folderName: "pi",
    isActive: true,
    sessions: [
      {
        sessionKey: "C:\\sessions\\s1.jsonl",
        sessionPath: "C:\\sessions\\s1.jsonl",
        sessionId: "sess-1",
        cwd: "C:\\repo\\pi",
        title: "Implement desktop split layout",
        sessionName: "Implement desktop split layout",
        firstMessagePreview: "Build TitleBar and split layout",
        updatedAtMs: FIXED_NOW_MS - 120_000,
        status: "running",
        isHot: true,
        isActive: true,
      },
      {
        sessionKey: "C:\\sessions\\s2.jsonl",
        sessionPath: "C:\\sessions\\s2.jsonl",
        sessionId: "sess-2",
        cwd: "C:\\repo\\pi",
        title: "Fix JSONL framing edge cases",
        firstMessagePreview: "Fix JSONL framing edge cases",
        updatedAtMs: FIXED_NOW_MS - 3_600_000 * 2,
        status: "unread_done",
        isHot: true,
        isActive: false,
      },
    ],
  },
  {
    cwd: "C:\\repo\\docs",
    folderName: "docs",
    isActive: false,
    sessions: [
      {
        sessionKey: "C:\\sessions\\s3.jsonl",
        sessionPath: "C:\\sessions\\s3.jsonl",
        sessionId: "sess-3",
        cwd: "C:\\repo\\docs",
        title: "Broken RPC test run",
        firstMessagePreview: "Diagnose failing RPC test",
        updatedAtMs: FIXED_NOW_MS - 86_400_000 * 3,
        status: "error",
        isHot: false,
        isActive: false,
      },
      {
        sessionKey: "C:\\sessions\\s4.jsonl",
        sessionPath: "C:\\sessions\\s4.jsonl",
        sessionId: "sess-4",
        cwd: "C:\\repo\\docs",
        title: "Confirm rm command",
        firstMessagePreview: "Run cleanup script",
        updatedAtMs: FIXED_NOW_MS - 30_000,
        status: "running",
        isHot: true,
        isActive: false,
        hasPendingUiRequest: true,
      },
    ],
  },
];

function SidebarHarness() {
  const params = host.params as Record<string, unknown>;
  const workspaces = signal<SidebarWorkspaceGroup[]>(
    params.empty === true ? [] : INITIAL_WORKSPACES
  );
  const activeWorkspace = signal<string | null>(params.empty === true ? null : "C:\\repo\\pi");
  const searchFocusSignal = signal(0);
  const lastAction = signal("none");

  function handleSelectSession(session: SidebarSessionItem): void {
    lastAction.set(`select-session:${session.sessionId ?? session.sessionKey}`);
    activeWorkspace.set(session.cwd);
    workspaces.update((groups) =>
      groups.map((group) => ({
        ...group,
        isActive: group.cwd === session.cwd,
        sessions: group.sessions.map((item) => {
          const isMatch = item.sessionKey === session.sessionKey;
          return {
            ...item,
            isActive: isMatch,
            status: isMatch && item.status === "unread_done" ? "idle" : item.status,
          };
        }),
      }))
    );
  }

  function handleDeleteSession(session: SidebarSessionItem): void {
    lastAction.set(`delete-session:${session.sessionId ?? session.sessionKey}`);
    workspaces.update((groups) =>
      groups.map((group) => ({
        ...group,
        sessions: group.sessions.filter((item) => item.sessionKey !== session.sessionKey),
      }))
    );
  }

  return (
    <View class="flex-1 flex-row bg-background">
      <View class="w-72 h-full border-r border-border">
        <WorkspaceSidebar
          workspaces={workspaces()}
          activeWorkspaceCwd={activeWorkspace()}
          nowMs={FIXED_NOW_MS}
          searchFocusSignal={searchFocusSignal()}
          onAddWorkspace={() => {
            lastAction.set("add-workspace");
            workspaces.update((groups) => [
              ...groups,
              {
                cwd: "C:\\repo\\added",
                folderName: "added",
                isActive: false,
                sessions: [],
              },
            ]);
          }}
          onSelectWorkspace={(cwd) => {
            lastAction.set(`select-workspace:${cwd}`);
            activeWorkspace.set(cwd);
            workspaces.update((groups) =>
              groups.map((group) => ({ ...group, isActive: group.cwd === cwd }))
            );
          }}
          onHideWorkspace={(cwd) => {
            lastAction.set(`hide-workspace:${cwd}`);
            workspaces.update((groups) => groups.filter((group) => group.cwd !== cwd));
          }}
          onNewSession={(cwd) => {
            lastAction.set(`new-session:${cwd}`);
          }}
          onSelectSession={handleSelectSession}
          onDeleteSession={handleDeleteSession}
        />
      </View>

      <View class="flex-1 p-4 gap-2">
        <Text testID="sidebar-harness-action" class="text-foreground font-medium" style={{ fontSize: 13 }}>
          {() => `Action: ${lastAction()}`}
        </Text>
        <View class="flex-row gap-2">
          <Button
            testID="harness-focus-search"
            class="px-2.5 py-1 rounded bg-secondary border border-border"
            onPress={() => searchFocusSignal.update((n) => n + 1)}
          >
            <Text style={{ fontSize: 11 }}>Focus Search</Text>
          </Button>
          <Button
            testID="harness-clear-pending-ui"
            class="px-2.5 py-1 rounded bg-secondary border border-border"
            onPress={() => {
              workspaces.update((groups) =>
                groups.map((group) => ({
                  ...group,
                  sessions: group.sessions.map((item) =>
                    item.sessionId === "sess-4"
                      ? { ...item, hasPendingUiRequest: false }
                      : item
                  ),
                }))
              );
            }}
          >
            <Text style={{ fontSize: 11 }}>Clear Pending UI</Text>
          </Button>
        </View>
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Sidebar Harness" defaultSize={{ width: 920, height: 700 }}>
    {SidebarHarness}
  </Window>
));
