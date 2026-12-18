import { expect, open, test } from "nsh/test";

test("renders custom frameless title bar, window controls, and right slot", async () => {
  const app = await open("./LayoutHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
  });

  expect(app.shows("id:desktop-title-bar")).toBe(true);
  expect(app.shows("id:title-bar-drag-region")).toBe(true);
  expect(app.texts()).toContain("Pi Desktop");
  expect(app.texts()).toContain("pi-mono");
  expect(app.texts()).toContain("M2 Layout");
  expect(app.shows("id:titlebar-slot-button")).toBe(true);

  await app.press("id:window-minimize-button");
  expect(app.texts()).toContain("Action: minimize");

  await app.press("id:window-maximize-button");
  expect(app.texts()).toContain("Action: maximize");

  await app.press("id:window-close-button");
  expect(app.texts()).toContain("Action: close");

  await app.press("id:titlebar-slot-button");
  expect(app.texts()).toContain("Action: slot");
});

test("collapses and expands sidebar and respects split layout bounds", async () => {
  const app = await open("./LayoutHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
  });

  const initialSidebar = app.layout("id:sidebar-panel");
  const initialMain = app.layout("id:main-pane-panel");
  expect(initialSidebar).not.toBeNull();
  expect(initialMain).not.toBeNull();
  expect(initialSidebar?.width).toBe(260);
  expect((initialMain?.width ?? 0) >= 360).toBe(true);

  // Drag the split handle to resize the sidebar wider
  await app.drag("id:sidebar-resize-handle", { x: 80, y: 0 });
  const resizedSidebar = app.layout("id:sidebar-panel");
  expect((resizedSidebar?.width ?? 0) > 260).toBe(true);
  expect((resizedSidebar?.width ?? 0) <= 420).toBe(true);
  expect(app.texts()).toContain(`SidebarWidth: ${resizedSidebar?.width}`);

  // Toggle collapse via TitleBar button
  await app.press("id:sidebar-toggle-button");
  expect(app.texts()).toContain("Collapsed: true");
  expect(app.texts()).toContain("Show Sidebar");
  expect(app.shows("id:harness-sidebar-content")).toBe(false);

  const collapsedMain = app.layout("id:main-pane-panel");
  expect(collapsedMain?.width).toBe(1080);

  // Expand back
  await app.press("id:sidebar-toggle-button");
  expect(app.texts()).toContain("Collapsed: false");
  expect(app.texts()).toContain("Hide Sidebar");
  expect(app.shows("id:harness-sidebar-content")).toBe(true);
});

test("clamps initial sidebar width within configured min and max bounds", async () => {
  const tooNarrow = await open("./LayoutHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
    host: { params: { initialWidth: 80 } },
  });
  expect(tooNarrow.layout("id:sidebar-panel")?.width).toBe(200);

  const tooWide = await open("./LayoutHarness.tsx", {
    platform: "windows",
    width: 1080,
    height: 760,
    host: { params: { initialWidth: 900 } },
  });
  expect(tooWide.layout("id:sidebar-panel")?.width).toBe(420);
});
