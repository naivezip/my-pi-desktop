import { expect, open, test } from "nsh/test";

test("renders replayed history, collapsible thinking, edit DiffView, tool error card, and null contextUsage placeholder", async () => {
  const app = await open("./ChatHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 768,
  });

  await app.waitFor("id:edit-diff-card-tc-edit-1");

  const texts = app.texts();
  expect(texts).toContain("Inspect hello.ts");
  expect(texts).toContain("Thought process");
  expect(texts).toContain("src/hello.ts");
  expect(texts).toContain("Edited");
  expect(texts).toContain("bash");
  expect(texts).toContain("Error");
  // Null contextUsage placeholder must not show NaN
  expect(texts).toContain("Context: -- / 200.0k");
  expect(texts.some((t) => t.includes("NaN"))).toBe(false);

  // Completed thinking block starts collapsed; clicking toggle expands it.
  expect(app.shows("id:thinking-body-thinking-2")).toBe(false);
  await app.press("id:thinking-toggle-thinking-2");
  await app.waitFor("id:thinking-body-thinking-2");
  expect(app.texts().some((t) => t.includes("Step 1: check hello.ts"))).toBe(true);

  // Long failing tool output starts collapsed; clicking toggle expands full output.
  expect(app.shows("id:tool-output-full-tc-bash-1")).toBe(false);
  await app.press("id:tool-output-toggle-tc-bash-1");
  await app.waitFor("id:tool-output-full-tc-bash-1");
  expect(app.texts().some((t) => t.includes("Line 5 final-marker"))).toBe(true);

  // Edit diff compact/full toggle works.
  expect(app.texts()).toContain("Full diff");
  await app.press("id:edit-expand-toggle-tc-edit-1");
  expect(app.texts()).toContain("Compact diff");
});

test("submits prompt, guards empty input, refreshes stats on agent_settled, and supports abort while running", async () => {
  const app = await open("./ChatHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 768,
  });

  await app.waitFor("id:send-button");
  expect(app.enabled("id:send-button")).toBe(false);

  // Whitespace-only input keeps Send disabled
  await app.type("id:composer-input", "   ");
  expect(app.enabled("id:send-button")).toBe(false);

  await app.clear("id:composer-input");
  await app.type("id:composer-input", "Hello Pi");
  expect(app.enabled("id:send-button")).toBe(true);
  await app.press("id:send-button");

  await app.waitUntil(() => app.texts().some((t) => t.includes("Reply to: Hello Pi")));
  expect(app.texts()).toContain("Context: 2.4k / 200.0k (1.2%)");

  // Trigger a running turn that waits for abort
  await app.type("id:composer-input", "hang");
  await app.press("id:send-button");
  await app.waitFor("id:abort-button");

  await app.press("id:abort-button");
  await app.waitFor("id:send-button");
  expect(app.shows("id:abort-button")).toBe(false);
});
