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
