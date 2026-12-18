import { expect, open, test } from "nsh/test";

test("completes handshake, displays header and stats, streams chat prompt, and supports abort", async () => {
  const app = await open("./src/state/AppHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
  });

  await app.waitUntil(() => app.texts().includes("Online"));
  const texts = app.texts();
  expect(texts).toContain("C:\\workspace\\pi-app");
  expect(texts).toContain("Desktop M1 (sess-1)");
  expect(texts).toContain("anthropic / Claude Sonnet 4");
  expect(texts).toContain("Initial history prompt");
  expect(texts).toContain("Context: 1.2k / 200.0k (0.6%)");

  await app.type("id:composer-input", "Build M1");
  await app.press("id:send-button");

  await app.waitUntil(() => app.texts().some((t) => t.includes("Handled: Build M1")));
  expect(app.texts()).toContain("Context: 2.4k / 200.0k (1.2%)");

  await app.type("id:composer-input", "hang");
  await app.press("id:send-button");
  await app.waitFor("id:abort-button");
  await app.press("id:abort-button");
  await app.waitFor("id:send-button");
});

test("shows OnboardingView when pi is missing and connects via dev local CLI", async () => {
  const app = await open("./src/state/AppHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
    host: {
      params: {
        missingPi: true,
        devFallbackAvailable: true,
      },
    },
  });

  await app.waitFor("id:onboarding-view");
  await app.waitFor("id:use-dev-cli-button");
  await app.press("id:use-dev-cli-button");

  await app.waitUntil(() => app.texts().includes("Online"));
  expect(app.texts()).toContain("Initial history prompt");
});

test("preserves chat history on crash, opens stderr drawer, and restarts session cleanly", async () => {
  const app = await open("./src/state/AppHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
    host: {
      params: {
        crashAfterPrompt: true,
      },
    },
  });

  await app.waitUntil(() => app.texts().includes("Online"));
  await app.type("id:composer-input", "Trigger crash");
  await app.press("id:send-button");

  await app.waitFor("id:crash-recovery-banner");
  expect(app.texts()).toContain("Crashed");
  expect(app.texts()).toContain("Initial history prompt");
  expect(app.texts()).toContain("Trigger crash");

  await app.press("id:crash-view-stderr-button");
  await app.waitFor("id:stderr-drawer");
  expect(app.texts().some((t) => t.includes("fatal: simulated child crash"))).toBe(true);
  await app.press("id:stderr-close-button");

  await app.press("id:crash-restart-button");
  await app.waitUntil(() => app.texts().includes("Online"));
  expect(app.texts()).toContain("Initial history prompt");
  expect(app.texts()).toContain("Trigger crash");
});

test("Issues 08 & 09: title bar, collapsible sidebar, workspace add/hide, search, and inline session rename", async () => {
  const app = await open("./src/state/AppHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
    host: {
      params: {
        pickedWorkspaceDir: "C:\\workspace\\added-project",
        localSessions: [
          {
            sessionId: "hist-1",
            sessionPath: "C:\\sessions\\hist-1.jsonl",
            cwd: "C:\\workspace\\pi-app",
            sessionName: "Fix Auth",
            firstUserMessage: "Debug OAuth token flow",
            updatedAtMs: 2_000,
            messageCount: 2,
          },
        ],
        sessionMessagesByPath: {
          "C:\\sessions\\hist-1.jsonl": [
            { role: "user", content: "Debug OAuth token flow", timestamp: 10 },
          ],
        },
        initialConfig: {
          workspaces: ["C:\\workspace\\pi-app"],
          activeWorkspace: "C:\\workspace\\pi-app",
          lastSessionPath: "C:\\sessions\\hist-1.jsonl",
        },
      },
    },
  });

  await app.waitFor("id:desktop-title-bar");
  await app.waitFor("id:workspace-sidebar");
  expect(app.texts()).toContain("Debug OAuth token flow");

  // Toggle sidebar collapse and expand via TitleBar
  await app.press("id:sidebar-toggle-button");
  await app.waitUntil(() => !app.shows("id:workspace-sidebar"));
  await app.press("id:sidebar-toggle-button");
  await app.waitFor("id:workspace-sidebar");

  // Add workspace via folder picker and hide it cleanly from sidebar
  await app.press("id:add-workspace-button");
  await app.waitUntil(() => app.texts().includes("added-project"));
  await app.press("id:hide-workspace-c-workspace-added-project");
  await app.waitUntil(() => !app.texts().includes("C:\\workspace\\added-project"));

  // Filter sessions in sidebar
  await app.type("id:sidebar-search-input", "Fix Auth");
  expect(app.texts()).toContain("Fix Auth");
  await app.press("id:sidebar-search-clear");

  // Inline rename in SessionHeader updates header, title bar, and sidebar
  await app.press("id:session-rename-trigger");
  await app.waitFor("id:session-rename-input");
  await app.clear("id:session-rename-input");
  await app.type("id:session-rename-input", "Auth Fixed");
  await app.submit("id:session-rename-input");
  await app.waitUntil(() => app.texts().includes("Auth Fixed"));
});

test("Issues 09 & 10: cold preview, concurrent sessions with unread_done badge, and delete-to-trash fallback", async () => {
  const sessionA = "C:\\sessions\\alpha.jsonl";
  const sessionB = "C:\\sessions\\beta.jsonl";

  const app = await open("./src/state/AppHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
    host: {
      params: {
        enableBgHarnessControls: true,
        localSessions: [
          {
            sessionId: "alpha-1",
            sessionPath: sessionA,
            cwd: "C:\\workspace\\alpha",
            sessionName: "Session Alpha",
            firstUserMessage: "Alpha initial prompt",
            updatedAtMs: 5_000,
            messageCount: 1,
          },
          {
            sessionId: "beta-1",
            sessionPath: sessionB,
            cwd: "C:\\workspace\\beta",
            sessionName: "Session Beta",
            firstUserMessage: "Beta initial prompt",
            updatedAtMs: 4_000,
            messageCount: 1,
          },
        ],
        sessionMessagesByPath: {
          [sessionA]: [{ role: "user", content: "Alpha initial prompt", timestamp: 1 }],
          [sessionB]: [{ role: "user", content: "Beta initial prompt", timestamp: 2 }],
        },
        initialConfig: {
          workspaces: ["C:\\workspace\\alpha", "C:\\workspace\\beta"],
          activeWorkspace: "C:\\workspace\\alpha",
          lastSessionPath: sessionA,
        },
      },
    },
  });

  // Cold preview shows Alpha history immediately while offline
  await app.waitUntil(() => app.texts().includes("Alpha initial prompt"));
  expect(app.texts()).toContain("Offline");

  // Sending on cold Session Alpha spawns lazily and starts delayed background work
  await app.type("id:composer-input", "slow-bg");
  await app.press("id:send-button");
  await app.waitUntil(() => app.texts().includes("Handled: slow-bg") || app.shows("id:abort-button"));

  // Switch to Session Beta while Alpha is running/completing in background
  await app.press("id:session-row-beta-1");
  await app.waitUntil(() => app.texts().includes("Beta initial prompt"));

  // Send prompt in Session Beta concurrently, then explicitly settle background Alpha
  await app.type("id:composer-input", "Hello Beta");
  await app.press("id:send-button");
  await app.waitUntil(() => app.texts().some((t) => t.includes("Handled: Hello Beta")));
  await app.press("id:harness-settle-bg");

  // Alpha finishes in background and shows unread Done badge; switching back clears it
  await app.waitFor("id:session-status-unread-alpha-1");
  await app.press("id:session-row-alpha-1");
  await app.waitUntil(() => !app.shows("id:session-status-unread-alpha-1"));
  expect(app.texts().some((t) => t.includes("Handled: slow-bg"))).toBe(true);

  // Delete Session Alpha via Trash dialog -> falls back smoothly to Session Beta
  await app.press("id:delete-session-alpha-1");
  await app.waitFor("id:delete-session-dialog");
  await app.press("id:delete-session-confirm");
  await app.waitUntil(() => !app.shows("id:session-row-container-alpha-1"));
  await app.waitUntil(() => app.texts().includes("Beta initial prompt"));
});

test("Issues 11, 12, & 13: steer/follow-up + Esc refill, !bash/!!bash, slash commands, @file refresh, and images", async () => {
  const app = await open("./src/state/AppHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
    host: {
      params: {
        slashCommands: [
          { name: "compact", description: "Compact context", source: "extension" },
          { name: "plan", description: "Create plan", source: "prompt" },
        ],
        workspaceFilesByCwd: {
          "C:\\workspace\\pi-app": ["src/App.tsx", "src/state/sessionPool.ts"],
          "C:\\workspace\\extra-repo": ["crates/core/lib.rs"],
        },
        pickedWorkspaceDir: "C:\\workspace\\extra-repo",
        pickedImages: [
          {
            path: "C:\\tmp\\shot.png",
            fileName: "shot.png",
            mimeType: "image/png",
            dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          },
        ],
      },
    },
  });

  await app.waitUntil(() => app.texts().includes("Online"));

  // Issue 11: Steer / follow-up queue while running + Esc clear & refill
  await app.type("id:composer-input", "hang");
  await app.press("id:send-button");
  await app.waitFor("id:abort-button");

  await app.type("id:composer-input", "steer-note");
  await app.submit("id:composer-input");
  await app.waitFor("id:queue-panel");
  expect(app.texts()).toContain("steer-note");

  await app.keyboard.press("escape");
  await app.waitFor("id:send-button");
  expect(app.value("id:composer-input")).toBe("steer-note");
  await app.clear("id:composer-input");

  // Issue 12: !bash and !!bash
  await app.type("id:composer-input", "!echo ok");
  await app.waitFor("id:bash-mode-badge");
  await app.press("id:send-button");
  await app.waitUntil(() => app.texts().some((t) => t.includes("out:echo ok")));

  await app.type("id:composer-input", "!!pwd");
  await app.press("id:send-button");
  await app.waitUntil(() => app.texts().some((t) => t.includes("out:pwd")));
  expect(app.texts()).toContain("Local Only");

  // Issue 13: / command autocomplete + @file workspace search refreshing on workspace switch + images
  await app.type("id:composer-input", "/");
  await app.waitFor("id:slash-command-menu");
  expect(app.texts()).toContain("/compact");
  await app.keyboard.press("escape");
  await app.clear("id:composer-input");

  await app.type("id:composer-input", "@session");
  await app.waitFor("id:at-file-menu");
  await app.waitUntil(() => app.texts().includes("src/state/sessionPool.ts"));
  await app.keyboard.press("escape");
  await app.clear("id:composer-input");

  // Switch workspace and start new session there -> @file refreshes to new workspace files
  await app.press("id:add-workspace-button");
  await app.waitUntil(() => app.texts().includes("extra-repo"));
  await app.press("id:new-session-c-workspace-extra-repo");
  await app.waitUntil(() => app.texts().includes("C:\\workspace\\extra-repo"));

  await app.type("id:composer-input", "@");
  await app.waitFor("id:at-file-menu");
  await app.waitUntil(() => app.texts().includes("crates/core/lib.rs"));
  await app.keyboard.press("escape");
  await app.clear("id:composer-input");

  // Image attachment picker + submission
  await app.press("id:attach-image-button");
  await app.waitFor("id:image-attachment-bar");
  expect(app.texts()).toContain("shot.png");
  await app.type("id:composer-input", "Check screenshot");
  await app.press("id:send-button");
  await app.waitUntil(() => app.texts().some((t) => t.includes("Handled: Check screenshot")));
  expect(app.count("role:image[Attached user image]")).toBe(1);
});

test("Issues 14 & 15: active Extension UI, per-session draft isolation, and non-stealing background UI jump toast", async () => {
  const sessionA = "C:\\sessions\\ext-alpha.jsonl";
  const sessionB = "C:\\sessions\\ext-beta.jsonl";

  const app = await open("./src/state/AppHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
    host: {
      params: {
        enableBgHarnessControls: true,
        localSessions: [
          {
            sessionId: "alpha-1",
            sessionPath: sessionA,
            cwd: "C:\\workspace\\alpha",
            sessionName: "Alpha Ext",
            firstUserMessage: "Alpha prompt",
            updatedAtMs: 5_000,
            messageCount: 1,
          },
          {
            sessionId: "beta-1",
            sessionPath: sessionB,
            cwd: "C:\\workspace\\beta",
            sessionName: "Beta Ext",
            firstUserMessage: "Beta prompt",
            updatedAtMs: 4_000,
            messageCount: 1,
          },
        ],
        sessionMessagesByPath: {
          [sessionA]: [{ role: "user", content: "Alpha prompt", timestamp: 1 }],
          [sessionB]: [{ role: "user", content: "Beta prompt", timestamp: 2 }],
        },
        initialConfig: {
          workspaces: ["C:\\workspace\\alpha", "C:\\workspace\\beta"],
          activeWorkspace: "C:\\workspace\\alpha",
          lastSessionPath: sessionA,
        },
      },
    },
  });

  await app.waitUntil(() => app.texts().includes("Alpha prompt"));

  // Active session Extension UI: status bar, widget, notify toast, and inline confirm dialog
  await app.type("id:composer-input", "trigger-active-confirm");
  await app.press("id:send-button");

  await app.waitFor("id:extension-status-bar");
  expect(app.texts()).toContain("Build: OK");
  await app.waitFor("id:extension-widgets-aboveEditor");
  expect(app.texts()).toContain("Extension tip above editor");
  await app.waitFor("id:toast-overlay");
  expect(app.texts()).toContain("Extension ready");

  await app.waitFor("id:extension-ui-prompt");
  expect(app.texts()).toContain("Run dangerous step?");
  await app.press("id:extension-ui-confirm");
  await app.waitFor("id:extension-ui-prompt", { state: "gone" });

  // setTitle & set_editor_text update active session without touching Beta's draft
  await app.type("id:composer-input", "trigger-set-editor");
  await app.press("id:send-button");
  await app.waitUntil(() => app.value("id:composer-input") === "Prefilled from extension");
  expect(app.texts()).toContain("Pi Desktop [Ext]");

  // Switch to Beta, type an unsent draft, then trigger background confirm on Alpha
  await app.press("id:session-row-beta-1");
  await app.waitUntil(() => app.texts().includes("Beta prompt"));
  await app.type("id:composer-input", "Beta unsent draft");
  expect(app.value("id:composer-input")).toBe("Beta unsent draft");

  await app.press("id:harness-emit-bg-confirm");

  // Background request arrives: Beta keeps focus & draft (NO modal!), Alpha shows Needs Input + jump toast
  await app.waitFor("id:session-status-needs-input-alpha-1");
  expect(app.shows("id:extension-ui-prompt")).toBe(false);
  expect(app.value("id:composer-input")).toBe("Beta unsent draft");
  await app.waitUntil(() => app.texts().includes("Approve Background Task?"));

  // Click jump toast -> switches to Alpha and renders ExtensionUiPrompt in-place
  await app.press("text:Approve Background Task?");
  await app.waitFor("id:extension-ui-prompt");
  await app.press("id:extension-ui-confirm");
  await app.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(app.shows("id:session-status-needs-input-alpha-1")).toBe(false);

  // Beta's draft is still intact when switching back
  await app.press("id:session-row-beta-1");
  await app.waitUntil(() => app.value("id:composer-input") === "Beta unsent draft");
});

test("Issue 16: session tree drawer, fork prompt refill, clone (cancelled & success), and HTML export with reveal", async () => {
  const baseApp = await open("./src/state/AppHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
    host: {
      params: {
        cloneCancelled: true,
        exportHtmlSavePath: "C:\\exports\\demo-session.html",
      },
    },
  });

  await baseApp.waitUntil(() => baseApp.texts().includes("Online"));

  // Open Session Tree drawer & fork on user-1
  await baseApp.press("id:session-tree-button");
  await baseApp.waitFor("id:session-tree-drawer");
  await baseApp.waitUntil(() => baseApp.texts().includes("Initial tree prompt"));
  await baseApp.waitFor("id:tree-active-leaf-badge-sess-1-user-2");

  await baseApp.press("id:tree-fork-button-sess-1-user-1");
  await baseApp.waitFor("id:session-tree-drawer", { state: "gone" });
  await baseApp.waitUntil(() => baseApp.value("id:composer-input") === "Initial tree prompt");
  expect(baseApp.texts()).toContain("Fork 1");

  // Cancelled clone keeps current session and shows clear toast
  await baseApp.press("id:session-clone-button");
  await baseApp.waitUntil(() => baseApp.texts().includes("Clone cancelled by extension."));
  expect(baseApp.texts()).toContain("Fork 1");

  // Export HTML opens save path, writes HTML, shows toast with Reveal button
  await baseApp.press("id:session-export-html-button");
  await baseApp.waitUntil(() => baseApp.texts().includes("Session exported to HTML"));
  expect(baseApp.texts()).toContain("C:\\exports\\demo-session.html");
  await baseApp.press("text:Reveal in File Manager");
  await baseApp.waitUntil(() => !baseApp.texts().includes("C:\\exports\\demo-session.html"));
  expect(baseApp.texts().some((t) => t.includes("Failed to reveal file"))).toBe(false);

  // Successful clone creates Clone session and updates sidebar
  const cloneApp = await open("./src/state/AppHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
    host: {
      params: {
        cloneCancelled: false,
      },
    },
  });
  await cloneApp.waitUntil(() => cloneApp.texts().includes("Online"));
  await cloneApp.press("id:session-clone-button");
  await cloneApp.waitUntil(() => cloneApp.texts().includes("Clone 1"));
});

test("Issue 17: settings dialog, live light/dark theme switching, auto compaction/retry toggles, and keyboard shortcuts", async () => {
  const app = await open("./src/state/AppHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
    host: {
      params: {
        pickedPiExecutable: "D:\\tools\\pi-custom.cmd",
      },
    },
  });

  await app.waitUntil(() => app.texts().includes("Online"));
  const initialBg = app.viewStyle("id:pi-desktop-root")?.backgroundColor;

  // Open Settings via shortcut Mod+,
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-dialog");

  // Switch theme to Dark and verify live visual change
  await app.press("id:settings-theme-dark");
  await app.waitUntil(() => {
    const nextBg = app.viewStyle("id:pi-desktop-root")?.backgroundColor;
    return nextBg !== undefined && nextBg !== initialBg;
  });

  // Switch theme to Light and verify contrast changes back cleanly
  await app.press("id:settings-theme-light");
  const lightBg = app.viewStyle("id:pi-desktop-root")?.backgroundColor;
  expect(lightBg).toBeDefined();

  // Adjust LRU limit & toggle Auto Compaction / Auto Retry
  await app.press("id:settings-max-idle-inc");
  expect(app.texts()).toContain("5");
  await app.press("id:settings-auto-compaction-switch");
  await app.press("id:settings-auto-retry-switch");

  // Browse custom pi path + extra args + Save & Restart
  await app.press("id:settings-browse-pi-button");
  await app.waitUntil(() => app.value("id:settings-pi-path-input") === "D:\\tools\\pi-custom.cmd");
  await app.type("id:settings-extra-args-input", "--no-telemetry");
  await app.press("id:settings-save-restart-button");
  await app.waitFor("id:settings-status-message");

  await app.press("id:settings-close-button");
  await app.waitFor("id:settings-dialog", { state: "gone" });

  // Keyboard shortcuts: Mod+B collapses/expands sidebar, Mod+K uncollapses & focuses search, Mod+N creates new session
  await app.keyboard.press("mod+b");
  await app.waitUntil(() => !app.shows("id:workspace-sidebar"));
  await app.keyboard.press("mod+k");
  await app.waitFor("id:workspace-sidebar");
  await app.keyboard.press("a");
  expect(app.value("id:sidebar-search-input")).toBe("a");
  await app.clear("id:sidebar-search-input");

  await app.keyboard.press("mod+n");
  await app.waitUntil(() => app.texts().includes("Desktop M1 (sess-3)"));
});

test("boots real App.tsx shell with native PiBridge without crashing", async () => {
  const app = await open("./App.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
  });

  await app.waitFor("id:pi-desktop-root");
  await app.waitUntil(() =>
    app.shows("id:session-header") || app.shows("id:onboarding-view"),
  );
});
