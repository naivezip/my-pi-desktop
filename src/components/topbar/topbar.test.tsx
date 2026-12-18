import { expect, open, test } from "nsh/test";

test("filters models by search query and switches active model", async () => {
  const app = await open("./TopbarHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
  });

  expect(app.texts()).toContain("Online");
  expect(app.texts()).toContain("C:\\repo\\pi");
  expect(app.texts()).toContain("M1 Review (sess-123)");
  expect(app.texts()).toContain("anthropic / Claude Sonnet 4");

  await app.press("id:active-model-button");
  await app.waitFor("id:model-picker-dialog");

  expect(app.shows("id:model-option-anthropic-claude-sonnet-4-20250514")).toBe(true);
  expect(app.shows("id:model-option-openai-gpt-4o")).toBe(true);

  await app.type("id:model-search-input", "gpt-4o");
  expect(app.shows("id:model-option-openai-gpt-4o")).toBe(true);
  expect(app.shows("id:model-option-anthropic-claude-sonnet-4-20250514")).toBe(false);

  await app.clear("id:model-search-input");
  await app.type("id:model-search-input", "unknown-xyz");
  expect(app.shows("id:model-picker-empty")).toBe(true);

  await app.clear("id:model-search-input");
  await app.type("id:model-search-input", "o3-mini");
  await app.press("id:model-option-openai-o3-mini");

  await app.waitFor("id:model-picker-dialog", { state: "gone" });
  expect(app.texts()).toContain("openai / o3-mini");
});

test("shows inline error and keeps active model when model switch fails", async () => {
  const app = await open("./TopbarHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: {
      params: { failModelSwitch: true },
    },
  });

  await app.press("id:active-model-button");
  await app.waitFor("id:model-picker-dialog");
  await app.press("id:model-option-openai-gpt-4o");

  await app.waitFor("id:model-picker-error");
  expect(app.texts()).toContain("RPC error: model unavailable");
  expect(app.shows("id:model-picker-dialog")).toBe(true);

  await app.press("id:model-picker-close");
  await app.waitFor("id:model-picker-dialog", { state: "gone" });
  expect(app.texts()).toContain("anthropic / Claude Sonnet 4");
});

test("disables thinking level picker for non-reasoning models and enables for reasoning models", async () => {
  const app = await open("./TopbarHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
  });

  expect(app.enabled("id:thinking-level-select")).toBe(true);
  expect(app.texts()).toContain("Thinking: Medium");

  await app.press("id:harness-set-non-reasoning");
  expect(app.enabled("id:thinking-level-select")).toBe(false);
  expect(app.texts()).toContain("Thinking: Off (N/A)");

  await app.press("id:active-model-button");
  await app.waitFor("id:model-picker-dialog");
  await app.press("id:model-option-openai-o3-mini");
  await app.waitFor("id:model-picker-dialog", { state: "gone" });

  expect(app.enabled("id:thinking-level-select")).toBe(true);
});

test("triggers manual compact with custom instructions and displays progress and summary", async () => {
  const app = await open("./TopbarHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
  });

  await app.press("id:compact-trigger-button");
  await app.waitFor("id:compact-dialog");

  await app.type("id:compact-instructions-input", "preserve RPC contracts");
  await app.press("id:compact-submit-button");

  await app.waitFor("id:compact-summary");
  expect(app.texts()).toContain("Compaction complete: 12000 -> 3200 tokens (saved 8800)");
  expect(app.texts()).toContain("Kept: preserve RPC contracts");
});

test("switches thinking level via Select and shows error on switch failure", async () => {
  const okApp = await open("./TopbarHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
  });

  await okApp.press("id:thinking-level-select");
  await okApp.waitFor("text:High");
  await okApp.press("text:High");
  expect(okApp.texts()).toContain("Thinking: High");

  const failApp = await open("./TopbarHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: {
      params: { failThinkingSwitch: true },
    },
  });

  await failApp.press("id:thinking-level-select");
  await failApp.waitFor("text:High");
  await failApp.press("text:High");
  await failApp.waitFor("id:thinking-level-error");
  expect(failApp.texts()).toContain("Failed to update thinking level");
  expect(failApp.texts()).toContain("Thinking: Medium");
});

test("supports inline session name editing with Enter, blur save, and Esc cancel", async () => {
  const app = await open("./TopbarHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
  });

  expect(app.texts()).toContain("M1 Review (sess-123)");

  // Enter saves new name
  await app.press("id:session-rename-trigger");
  await app.waitFor("id:session-rename-input");
  expect(app.value("id:session-rename-input")).toBe("M1 Review");

  await app.clear("id:session-rename-input");
  await app.type("id:session-rename-input", "M2 Desktop Shell");
  await app.submit("id:session-rename-input");
  await app.waitFor("id:session-rename-input", { state: "gone" });
  expect(app.texts()).toContain("M2 Desktop Shell (sess-123)");
  expect(app.texts()).toContain("rename:M2 Desktop Shell");

  // Esc cancels without saving
  await app.press("id:session-rename-trigger");
  await app.waitFor("id:session-rename-input");
  await app.clear("id:session-rename-input");
  await app.type("id:session-rename-input", "Should Not Save");
  await app.keyboard.press("Escape");
  await app.waitFor("id:session-rename-input", { state: "gone" });
  expect(app.texts()).toContain("M2 Desktop Shell (sess-123)");
  expect(app.texts()).toContain("rename:M2 Desktop Shell");

  // Blur saves new name
  await app.press("id:session-rename-trigger");
  await app.waitFor("id:session-rename-input");
  await app.clear("id:session-rename-input");
  await app.type("id:session-rename-input", "Blurred Name");
  await app.press("id:harness-toggle-model-fail");
  await app.waitFor("id:session-rename-input", { state: "gone" });
  expect(app.texts()).toContain("Blurred Name (sess-123)");
  expect(app.texts()).toContain("rename:Blurred Name");
});

test("triggers Tree, Clone, Export HTML, and Settings topbar actions", async () => {
  const app = await open("./TopbarHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
  });

  await app.press("id:session-tree-button");
  expect(app.texts()).toContain("open-tree");

  await app.press("id:session-clone-button");
  expect(app.texts()).toContain("clone-session");

  await app.press("id:session-export-html-button");
  expect(app.texts()).toContain("export-html");

  await app.press("id:open-settings-button");
  expect(app.texts()).toContain("open-settings");
});
