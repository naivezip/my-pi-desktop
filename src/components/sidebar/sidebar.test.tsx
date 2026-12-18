import { expect, open, test } from "nsh/test";

test("renders workspaces, session statuses, instant search filter, and add/hide/new actions", async () => {
  const app = await open("./SidebarHarness.tsx", {
    platform: "windows",
    width: 920,
    height: 700,
  });

  await app.waitFor("id:workspace-group-c-repo-pi");
  expect(app.texts()).toContain("pi");
  expect(app.texts()).toContain("docs");
  expect(app.texts()).toContain("Implement desktop split layout");
  expect(app.texts()).toContain("2m ago");
  expect(app.texts()).toContain("Running");
  expect(app.texts()).toContain("Done");
  expect(app.texts()).toContain("Error");

  // Filter by keyword
  await app.type("id:sidebar-search-input", "JSONL");
  expect(app.shows("id:session-row-sess-2")).toBe(true);
  expect(app.shows("id:session-row-sess-1")).toBe(false);
  expect(app.shows("id:workspace-group-c-repo-docs")).toBe(false);

  // Filter with no matches shows empty state and resets
  await app.clear("id:sidebar-search-input");
  await app.type("id:sidebar-search-input", "nonexistent-xyz");
  expect(app.shows("id:sidebar-search-empty")).toBe(true);
  await app.press("id:sidebar-search-empty-clear");
  expect(app.shows("id:session-row-sess-1")).toBe(true);

  // Add folder + New session + Hide workspace
  await app.press("id:add-workspace-button");
  expect(app.texts()).toContain("Action: add-workspace");
  await app.waitFor("id:workspace-group-c-repo-added");

  await app.press("id:new-session-c-repo-pi");
  expect(app.texts()).toContain("Action: new-session:C:\\repo\\pi");

  await app.press("id:hide-workspace-c-repo-docs");
  expect(app.texts()).toContain("Action: hide-workspace:C:\\repo\\docs");
  expect(app.shows("id:workspace-group-c-repo-docs")).toBe(false);
});

test("selects session clearing unread_done badge and requires Trash confirmation before deleting", async () => {
  const app = await open("./SidebarHarness.tsx", {
    platform: "windows",
    width: 920,
    height: 700,
  });

  await app.waitFor("id:session-row-sess-2");
  expect(app.shows("id:session-status-unread-sess-2")).toBe(true);

  await app.press("id:session-row-sess-2");
  expect(app.texts()).toContain("Action: select-session:sess-2");
  expect(app.shows("id:session-status-unread-sess-2")).toBe(false);

  // Pressing delete opens explicit Trash confirmation dialog first
  await app.press("id:delete-session-sess-2");
  await app.waitFor("id:delete-session-dialog");
  expect(app.texts().some((t) => t.includes("Recycle Bin / Trash"))).toBe(true);

  // Cancelling keeps the session
  await app.press("id:delete-session-cancel");
  await app.waitFor("id:delete-session-dialog", { state: "gone" });
  expect(app.shows("id:session-row-sess-2")).toBe(true);

  // Confirming deletes the session
  await app.press("id:delete-session-sess-2");
  await app.waitFor("id:delete-session-dialog");
  await app.press("id:delete-session-confirm");
  await app.waitFor("id:delete-session-dialog", { state: "gone" });
  expect(app.texts()).toContain("Action: delete-session:sess-2");
  expect(app.shows("id:session-row-sess-2")).toBe(false);
});

test("renders Needs Input badge for pending background Extension UI and focuses search via signal", async () => {
  const app = await open("./SidebarHarness.tsx", {
    platform: "windows",
    width: 920,
    height: 700,
  });

  await app.waitFor("id:session-status-needs-input-sess-4");
  expect(app.texts()).toContain("Needs Input");

  await app.press("id:harness-clear-pending-ui");
  expect(app.shows("id:session-status-needs-input-sess-4")).toBe(false);
  expect(app.shows("id:session-status-running-sess-4")).toBe(true);

  await app.press("id:harness-focus-search");
  expect(app.shows("id:sidebar-search-input")).toBe(true);
});
