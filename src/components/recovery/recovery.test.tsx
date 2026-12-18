import { expect, open, test } from "nsh/test";

test("shows dev local CLI one-click button when detected and hides it when absent", async () => {
  const withDev = await open("./RecoveryHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: {
      params: { mode: "onboarding", devCliAvailable: true },
    },
  });

  expect(withDev.shows("id:dev-local-cli-section")).toBe(true);
  expect(withDev.shows("id:use-dev-cli-button")).toBe(true);

  await withDev.press("id:use-dev-cli-button");
  expect(withDev.texts()).toContain(
    "use-dev:C:\\repo\\pi\\packages\\coding-agent\\dist\\bundle\\cli.js"
  );

  const withoutDev = await open("./RecoveryHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: {
      params: { mode: "onboarding", devCliAvailable: false },
    },
  });

  expect(withoutDev.shows("id:dev-local-cli-section")).toBe(false);
  expect(withoutDev.shows("id:use-dev-cli-button")).toBe(false);
});

test("supports native browse picker and manual path connect in onboarding", async () => {
  const app = await open("./RecoveryHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: {
      params: { mode: "onboarding", devCliAvailable: false },
    },
  });

  expect(app.enabled("id:connect-pi-button")).toBe(false);
  await app.type("id:onboarding-path-input", "D:\\tools\\pi.exe");
  expect(app.enabled("id:connect-pi-button")).toBe(true);

  await app.press("id:connect-pi-button");
  expect(app.texts()).toContain("connect:D:\\tools\\pi.exe");

  await app.press("id:browse-pi-button");
  expect(app.texts()).toContain("connect:C:\\custom\\bin\\pi.cmd");
});

test("invokes onRedetect and onOpenStderr from NoModelsNotice", async () => {
  const app = await open("./RecoveryHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: {
      params: { mode: "no-models" },
    },
  });

  expect(app.shows("id:no-models-notice")).toBe(true);
  expect(app.texts()).toContain("No Models Configured");

  await app.press("id:redetect-models-button");
  expect(app.texts()).toContain("redetect-called");

  await app.press("id:no-models-stderr-button");
  await app.waitFor("id:stderr-drawer");
  expect(app.texts()).toContain("open-stderr-from-nomodels");
});

test("displays crash banner preserving chat history and triggers stderr drawer and restart", async () => {
  const app = await open("./RecoveryHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: {
      params: { mode: "session", bannerVisible: true, drawerOpen: false },
    },
  });

  expect(app.shows("id:crash-recovery-banner")).toBe(true);
  expect(app.shows("id:preserved-chat-history")).toBe(true);
  expect(app.texts()).toContain("pi process exited unexpectedly (code 1).");

  await app.press("id:crash-view-stderr-button");
  await app.waitFor("id:stderr-drawer");
  expect(app.texts()).toContain("[stderr] line 1: fatal config parse error");

  await app.press("id:crash-restart-button");
  await app.waitFor("id:crash-recovery-banner", { state: "gone" });
  expect(app.texts()).toContain("banner-restart-session");
  expect(app.shows("id:preserved-chat-history")).toBe(true);
});

test("copies stderr lines via Clipboard.writeText, clears, and closes drawer", async () => {
  const app = await open("./RecoveryHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 720,
    host: {
      params: { mode: "session", bannerVisible: false, drawerOpen: true },
    },
  });

  await app.waitFor("id:stderr-drawer");
  expect(app.texts()).toContain("[stderr] line 1: fatal config parse error");
  expect(app.texts()).toContain("[stderr] line 2: exiting with code 1");

  await app.press("id:stderr-copy-button");
  await app.waitFor("id:stderr-copy-feedback");
  expect(app.clipboard()).toBe(
    "[stderr] line 1: fatal config parse error\n[stderr] line 2: exiting with code 1"
  );

  await app.press("id:stderr-clear-button");
  await app.waitFor("id:stderr-empty");
  expect(app.enabled("id:stderr-copy-button")).toBe(false);

  await app.press("id:stderr-close-button");
  await app.waitFor("id:stderr-drawer", { state: "gone" });
});
