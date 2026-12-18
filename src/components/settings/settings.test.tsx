import { expect, open, test } from "nsh/test";

test("updates CLI path/args with Save for New Sessions and Save & Restart", async () => {
  const app = await open("./SettingsHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 760,
  });

  await app.waitFor("id:settings-dialog");
  expect(app.value("id:settings-pi-path-input")).toBe("C:\\tools\\pi.exe");
  expect(app.value("id:settings-extra-args-input")).toBe("--no-telemetry");
  expect(app.enabled("id:settings-save-new-sessions-button")).toBe(false);

  await app.press("id:settings-browse-pi-button");
  expect(app.value("id:settings-pi-path-input")).toBe("D:\\bin\\pi.cmd");
  expect(app.enabled("id:settings-save-new-sessions-button")).toBe(true);

  await app.clear("id:settings-extra-args-input");
  await app.type("id:settings-extra-args-input", '--model "claude sonnet" --verbose');

  await app.press("id:settings-save-new-sessions-button");
  await app.waitFor("id:settings-status-message");
  expect(app.texts()).toContain("Saved CLI settings for new sessions.");

  await app.press("id:settings-save-restart-button");
  expect(app.texts()).toContain("Saved CLI settings and restarted active session.");
  await app.press("id:settings-close-button");
  await app.waitFor("id:settings-dialog", { state: "gone" });
  expect(app.texts()).toContain(
    "Action: save-cli:restart:D:\\bin\\pi.cmd:--model,claude sonnet,--verbose"
  );
});

test("switches theme mode immediately, adjusts LRU limit, and toggles auto compaction/retry", async () => {
  const app = await open("./SettingsHarness.tsx", {
    platform: "windows",
    width: 960,
    height: 760,
  });

  await app.waitFor("id:settings-dialog");

  await app.press("id:settings-theme-dark");
  await app.press("id:settings-max-idle-inc");
  expect(app.texts()).toContain("5");

  await app.press("id:settings-auto-compaction-switch");
  await app.press("id:settings-auto-retry-switch");

  await app.press("id:settings-close-button");
  await app.waitFor("id:settings-dialog", { state: "gone" });
  expect(app.texts()).toContain("Scheme: dark");
  expect(app.texts()).toContain("Action: auto-retry:true");
});
