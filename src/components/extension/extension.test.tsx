import { expect, open, test } from "nsh/test";

test("ExtensionUiPrompt handles select keyboard Up/Down/Enter, click selection, and Esc cancel", async () => {
  const navApp = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "select" } },
  });

  await navApp.waitFor("id:extension-ui-prompt");
  expect(navApp.texts()).toContain("Choose deployment target");
  expect(navApp.shows("id:extension-ui-option-0")).toBe(true);
  expect(navApp.shows("id:extension-ui-option-2")).toBe(true);

  // Move down twice (0 -> 1 -> 2), then up once (2 -> 1 = "production"), then press Enter
  await navApp.keyboard.press("down");
  await navApp.keyboard.press("down");
  await navApp.keyboard.press("up");
  await navApp.keyboard.press("enter");

  await navApp.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(navApp.texts()).toContain("req-select-1:value:production");

  // Click selection
  const clickApp = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "select" } },
  });
  await clickApp.press("id:extension-ui-option-2");
  await clickApp.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(clickApp.texts()).toContain("req-select-1:value:canary");

  // Escape cancels select
  const cancelApp = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "select" } },
  });
  await cancelApp.keyboard.press("escape");
  await cancelApp.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(cancelApp.texts()).toContain("req-select-1:cancelled");
});

test("ExtensionUiPrompt handles confirm buttons and Enter/Esc shortcuts", async () => {
  const confirmClick = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "confirm" } },
  });
  await confirmClick.waitFor("id:extension-ui-confirm");
  expect(confirmClick.texts()).toContain("This will reset local build artifacts.");
  await confirmClick.press("id:extension-ui-confirm");
  await confirmClick.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(confirmClick.texts()).toContain("req-confirm-1:confirmed:true");

  const declineClick = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "confirm" } },
  });
  await declineClick.press("id:extension-ui-cancel");
  await declineClick.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(declineClick.texts()).toContain("req-confirm-1:confirmed:false");

  const escApp = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "confirm" } },
  });
  await escApp.keyboard.press("escape");
  await escApp.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(escApp.texts()).toContain("req-confirm-1:confirmed:false");
});

test("ExtensionUiPrompt handles single-line input submit and cancel", async () => {
  const app = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "input" } },
  });

  await app.waitFor("id:extension-ui-input");
  await app.type("id:extension-ui-input", "v2.1.0");
  await app.submit("id:extension-ui-input");
  await app.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(app.texts()).toContain("req-input-1:value:v2.1.0");

  const cancelled = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "input" } },
  });
  await cancelled.press("id:extension-ui-cancel");
  await cancelled.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(cancelled.texts()).toContain("req-input-1:cancelled");
});

test("ExtensionUiPrompt handles multiline editor prefill, mod+enter submit, and Esc cancel", async () => {
  const app = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "editor" } },
  });

  await app.waitFor("id:extension-ui-editor");
  expect(app.value("id:extension-ui-editor")).toBe("Initial notes");
  await app.type("id:extension-ui-editor", " + updated");
  await app.keyboard.press("mod+enter");
  await app.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(app.texts()).toContain("req-editor-1:value:Initial notes + updated");

  const cancelled = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "editor" } },
  });
  await cancelled.keyboard.press("escape");
  await cancelled.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(cancelled.texts()).toContain("req-editor-1:cancelled");
});

test("ExtensionUiPrompt displays countdown and expires locally without calling onRespond", async () => {
  const app = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    clock: {},
    host: { params: { mode: "timeout", timeoutMs: 3000 } },
  });

  await app.waitFor("id:extension-ui-countdown");
  expect(app.texts()).toContain("3s");

  await app.clock!.runFor(3500);
  await app.waitFor("id:extension-ui-prompt", { state: "gone" });
  expect(app.texts()).toContain("responses:0");
  expect(app.texts()).toContain("expired:req-timeout-1");
});

test("ExtensionStatusBar and ExtensionWidgetStack render entries and hide when cleared", async () => {
  const app = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "none", withStatus: true, withWidgets: true } },
  });

  await app.waitFor("id:extension-status-bar");
  expect(app.texts()).toContain("branch: main");
  expect(app.texts()).toContain("0 errors");
  expect(app.shows("id:extension-widgets-aboveEditor")).toBe(true);
  expect(app.shows("id:extension-widgets-belowEditor")).toBe(true);
  expect(app.texts()).toContain("Step 1: Indexing");
  expect(app.texts()).toContain("Press Ctrl+Enter in editor prompts");

  await app.press("id:harness-clear-status");
  await app.waitFor("id:extension-status-bar", { state: "gone" });

  await app.press("id:harness-clear-widgets");
  await app.waitFor("id:extension-widgets-aboveEditor", { state: "gone" });
  await app.waitFor("id:extension-widgets-belowEditor", { state: "gone" });
});

test("ToastOverlay renders notify, background jump, and export reveal toasts without blocking background UI", async () => {
  const app = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { mode: "none", withToasts: true } },
  });

  await app.waitFor("id:toast-overlay");
  expect(app.texts()).toContain("Extension loaded");
  expect(app.texts()).toContain("Rate limit approaching");
  expect(app.texts()).toContain("Extension failed");
  expect(app.texts()).toContain("pi-repo / Backend Refactor");
  expect(app.texts()).toContain("Allow rm -rf dist?");

  // Non-intrusive: underlying UI buttons remain interactive while toasts are open
  await app.press("id:harness-underneath-button");
  expect(app.texts()).toContain("underneath-clicked");

  // Jump toast action
  await app.press("id:toast-jump-t-bg");
  expect(app.texts()).toContain("jump:sess-bg-2:t-bg");

  // Reveal HTML export action
  await app.press("id:toast-reveal-t-export");
  expect(app.texts()).toContain("reveal:C:\\exports\\session.html:t-export");

  // Dismiss toast removes it
  await app.press("id:toast-dismiss-t-info");
  await app.waitFor("id:toast-item-t-info", { state: "gone" });
});

test("ExtensionUiPrompt and ToastOverlay preserve distinct high-contrast semantic colors across Light and Dark themes", async () => {
  const lightApp = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { theme: "light", mode: "confirm", withToasts: true } },
  });
  await lightApp.waitFor("id:extension-ui-prompt");
  const lightCardBg = lightApp.viewStyle("id:extension-ui-prompt")?.backgroundColor;
  const lightTitleColor = lightApp.spanStyle("text:Run destructive command?").color;

  const darkApp = await open("./ExtensionHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 680,
    host: { params: { theme: "dark", mode: "confirm", withToasts: true } },
  });
  await darkApp.waitFor("id:extension-ui-prompt");
  const darkCardBg = darkApp.viewStyle("id:extension-ui-prompt")?.backgroundColor;
  const darkTitleColor = darkApp.spanStyle("text:Run destructive command?").color;

  expect(lightCardBg).toBeDefined();
  expect(darkCardBg).toBeDefined();
  expect(lightCardBg).not.toBe(darkCardBg);
  expect(lightTitleColor).not.toBe(darkTitleColor);
});

