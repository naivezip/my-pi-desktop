import { expect, open, test } from "nsh/test";

test("SessionTreeDrawer renders hierarchical branches, node types, active leaf badge, and triggers Fork", async () => {
  const app = await open("./TreeHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: { params: { open: true, leafId: "e-user-2" } },
  });

  await app.waitFor("id:session-tree-drawer");
  const texts = app.texts();
  expect(texts).toContain("Session Tree");
  expect(texts).toContain("Model Change");
  expect(texts).toContain("anthropic/claude-sonnet-4-5");
  expect(texts).toContain("User");
  expect(texts).toContain("Refactor parser module");
  expect(texts).toContain("#checkpoint-1");
  expect(texts).toContain("Assistant");
  expect(texts).toContain("Compaction");
  expect(texts).toContain("Branch Summary");
  expect(texts).toContain("Alternative AST visitor design");
  expect(texts).toContain("Branch");

  // Active leaf badge only on e-user-2
  expect(app.shows("id:tree-active-leaf-badge-e-user-2")).toBe(true);
  expect(app.shows("id:tree-active-leaf-badge-e-user-1")).toBe(false);

  // Fork button only on forkable user nodes
  expect(app.shows("id:tree-fork-button-e-user-1")).toBe(true);
  expect(app.shows("id:tree-fork-button-e-user-2")).toBe(true);
  expect(app.shows("id:tree-fork-button-e-asst-1")).toBe(false);
  expect(app.shows("id:tree-fork-button-e-compact-1")).toBe(false);

  // Clicking Fork calls onFork with entryId
  await app.press("id:tree-fork-button-e-user-1");
  expect(app.texts()).toContain("fork:e-user-1");

  // Refresh & Close
  await app.press("id:tree-drawer-refresh");
  expect(app.texts()).toContain("refreshed");

  await app.press("id:tree-drawer-close");
  await app.waitFor("id:session-tree-drawer", { state: "gone" });
  expect(app.texts()).toContain("closed");
});

test("SessionTreeDrawer renders loading, error, and empty states cleanly", async () => {
  const loadingApp = await open("./TreeHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: { params: { open: true, loading: true, empty: true } },
  });
  await loadingApp.waitFor("id:tree-drawer-loading");
  expect(loadingApp.texts()).toContain("Loading session tree...");

  const errorApp = await open("./TreeHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: { params: { open: true, empty: true, error: "RPC get_tree failed" } },
  });
  await errorApp.waitFor("id:tree-drawer-error");
  expect(errorApp.texts()).toContain("RPC get_tree failed");

  const emptyApp = await open("./TreeHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: { params: { open: true, empty: true } },
  });
  await emptyApp.waitFor("id:tree-drawer-empty");
  expect(emptyApp.texts()).toContain("No entries in this session yet.");
});

test("SessionTreeDrawer preserves distinct high-contrast semantic colors across Light and Dark themes", async () => {
  const lightApp = await open("./TreeHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: { params: { open: true, theme: "light", leafId: "e-user-2" } },
  });
  await lightApp.waitFor("id:session-tree-drawer");
  const lightBg = lightApp.viewStyle("id:tree-node-e-model-1")?.backgroundColor;

  const darkApp = await open("./TreeHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: { params: { open: true, theme: "dark", leafId: "e-user-2" } },
  });
  await darkApp.waitFor("id:session-tree-drawer");
  const darkBg = darkApp.viewStyle("id:tree-node-e-model-1")?.backgroundColor;

  expect(lightBg).toBeDefined();
  expect(darkBg).toBeDefined();
  expect(lightBg).not.toBe(darkBg);
});

