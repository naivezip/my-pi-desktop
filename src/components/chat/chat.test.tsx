import { expect, open, test } from "nsh/test";

test("renders replayed history, collapsible thinking, edit DiffView, tool error card, bash replay, and null contextUsage placeholder", async () => {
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
  // Replayed bashExecution message rendered in BashExecutionCard
  expect(texts).toContain("git status -s");
  expect(texts).toContain("M src/hello.ts");
  expect(texts).toContain("In Context");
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

test("Issue 11: queues steer and follow-up while running, executes extension slash command directly, and refills queue on Esc", async () => {
  const app = await open("./ChatHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 768,
  });

  await app.waitFor("id:send-button");
  await app.type("id:composer-input", "hang");
  await app.press("id:send-button");
  await app.waitFor("id:abort-button");
  await app.waitFor("id:queue-mode-selector");

  // Default Enter while running queues as steer
  await app.type("id:composer-input", "steer-1");
  await app.submit("id:composer-input");
  await app.waitFor("id:queue-panel");
  await app.waitFor("id:queue-steer-group");
  expect(app.texts()).toContain("steer-1");

  // Alt+Enter queues as follow_up
  await app.type("id:composer-input", "followup-1");
  await app.keyboard.press("alt+enter");
  await app.waitFor("id:queue-followup-group");
  expect(app.texts()).toContain("followup-1");

  // Mode toggle switches default Enter to follow_up
  await app.press("id:queue-mode-followup");
  await app.type("id:composer-input", "followup-2");
  await app.submit("id:composer-input");
  await app.waitUntil(() => app.texts().includes("followup-2"));

  // Preserve unsent draft and refill cleared queue on Esc
  await app.type("id:composer-input", "unsent draft");
  await app.keyboard.press("escape");
  await app.waitFor("id:send-button");
  expect(app.shows("id:queue-panel")).toBe(false);
  expect(app.value("id:composer-input")).toBe("steer-1\n\nfollowup-1\n\nfollowup-2\nunsent draft");

  await app.clear("id:composer-input");

  // Extension slash command submitted while running invokes prompt directly instead of queuing
  await app.type("id:composer-input", "hang");
  await app.press("id:send-button");
  await app.waitFor("id:abort-button");

  await app.type("id:composer-input", "/compact ");
  await app.submit("id:composer-input");
  await app.waitUntil(() =>
    app.texts().some((t) => t.includes("Context compacted (1.0k -> 300 tokens)")),
  );
  expect(app.shows("id:queue-panel")).toBe(false);
});

test("Issue 12: !bash and !!bash mode badges, streaming output, context badges, and abort_bash", async () => {
  const app = await open("./ChatHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 768,
  });

  await app.waitFor("id:send-button");

  // !cmd -> In Context
  await app.type("id:composer-input", "!echo hello");
  await app.waitFor("id:bash-mode-badge");
  expect(app.texts()).toContain("! Bash (in context)");
  await app.press("id:send-button");
  await app.waitUntil(() => app.texts().some((t) => t.includes("ran: echo hello")));

  // !!cmd -> Local Only
  await app.type("id:composer-input", "!!pwd");
  await app.waitFor("id:bash-mode-badge");
  expect(app.texts()).toContain("!! Bash (local only)");
  await app.press("id:send-button");
  await app.waitUntil(() => app.texts().some((t) => t.includes("ran: pwd")));
  expect(app.texts()).toContain("Local Only");

  // Running bash command can be aborted via card Abort button
  await app.type("id:composer-input", "!slow-bash");
  await app.press("id:send-button");
  await app.waitUntil(() => app.texts().some((t) => t.includes("step 1 running...")));

  // Find and press the Abort button on the running bash card
  const abortButtons = app.texts();
  expect(abortButtons).toContain("Abort");
  await app.press("text:Abort");
  await app.waitUntil(() => app.texts().includes("Cancelled"));
});

test("Issue 13: / command autocomplete, @file fuzzy picker with workspace switch, and image attachments", async () => {
  const app = await open("./ChatHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 768,
  });

  await app.waitFor("id:send-button");

  // Slash command completion with source badges & keyboard navigation
  await app.type("id:composer-input", "/");
  await app.waitFor("id:slash-command-menu");
  expect(app.texts()).toContain("/compact");
  expect(app.texts()).toContain("extension");
  expect(app.texts()).toContain("/plan");
  expect(app.texts()).toContain("prompt");
  expect(app.texts()).toContain("/review");
  expect(app.texts()).toContain("skill");

  // Navigate Down to /plan and press Enter to insert "/plan "
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.value("id:composer-input") === "/plan ");
  expect(app.shows("id:slash-command-menu")).toBe(false);

  // Typing @ opens AtFileMenu and inserts selected relative path
  await app.type("id:composer-input", "@chat");
  await app.waitFor("id:at-file-menu");
  await app.waitFor("id:at-file-item-0");
  expect(app.texts()).toContain("src/components/chat/ChatComposer.tsx");
  await app.keyboard.press("enter");
  await app.waitUntil(
    () => app.value("id:composer-input") === "/plan @src/components/chat/ChatComposer.tsx ",
  );
  expect(app.shows("id:at-file-menu")).toBe(false);

  await app.clear("id:composer-input");

  // Switching workspace refreshes @file index results
  await app.press("id:harness-switch-workspace");
  await app.waitUntil(() => app.texts().includes("C:\\repo\\other"));
  await app.type("id:composer-input", "@");
  await app.waitFor("id:at-file-menu");
  await app.waitUntil(() => app.texts().includes("src/main.rs"));
  await app.keyboard.press("escape");
  expect(app.shows("id:at-file-menu")).toBe(false);

  await app.clear("id:composer-input");

  // Image picker, remove button, paste URI, and submit with image thumbnails in user bubble
  await app.press("id:attach-image-button");
  await app.waitFor("id:image-attachment-bar");
  await app.waitFor("id:attached-image-thumb-0");
  expect(app.texts()).toContain("picked.png");

  await app.press("id:remove-image-0");
  expect(app.shows("id:image-attachment-bar")).toBe(false);

  // Re-attach via picker + paste file URI
  await app.press("id:attach-image-button");
  await app.waitFor("id:attached-image-thumb-0");
  await app.paste("id:composer-input", { uris: ["file:///C:/repo/other/pasted.png"] });
  await app.waitFor("id:attached-image-thumb-1");
  expect(app.texts()).toContain("pasted.png");

  await app.type("id:composer-input", "Inspect images");
  await app.press("id:send-button");
  await app.waitUntil(() => app.texts().some((t) => t.includes("Reply to: Inspect images [images:2]")));
  expect(app.shows("id:image-attachment-bar")).toBe(false);
  expect(app.count("role:image[Attached user image]")).toBe(2);
});

test("Issue 14 & 16: isolates per-session drafts, applies targeted externalDraft without cross-session clobbering, and renders widget/status slots", async () => {
  const app = await open("./ChatHarness.tsx", {
    platform: "windows",
    width: 1024,
    height: 768,
  });

  await app.waitFor("id:send-button");
  expect(app.texts()).toContain("session-a");

  // Type draft in session-a and attach an image
  await app.type("id:composer-input", "draft in A");
  await app.press("id:attach-image-button");
  await app.waitFor("id:attached-image-thumb-0");

  // Switch to session-b: draft and image attachment in A are preserved without leaking to B
  await app.press("id:harness-toggle-session");
  await app.waitUntil(() => app.texts().includes("session-b"));
  expect(app.value("id:composer-input")).toBe("");
  expect(app.shows("id:image-attachment-bar")).toBe(false);

  // Type draft in session-b
  await app.type("id:composer-input", "draft in B");
  expect(app.value("id:composer-input")).toBe("draft in B");

  // Trigger externalDraft targeted at session-a while viewing session-b: must NOT clobber session-b
  await app.press("id:harness-prefill-session-a");
  expect(app.value("id:composer-input")).toBe("draft in B");

  // Switch back to session-a: sees targeted externalDraft and preserved image attachment
  await app.press("id:harness-toggle-session");
  await app.waitUntil(() => app.texts().includes("session-a"));
  expect(app.value("id:composer-input")).toBe("prefilled-a-1");
  expect(app.shows("id:attached-image-thumb-0")).toBe(true);

  // Switch back to session-b: session-b draft is still intact
  await app.press("id:harness-toggle-session");
  await app.waitUntil(() => app.texts().includes("session-b"));
  expect(app.value("id:composer-input")).toBe("draft in B");

  // Widget slots above/below editor and StatsBar extension status slot render cleanly
  await app.press("id:harness-toggle-widgets");
  await app.waitFor("id:harness-above-editor-widget");
  expect(app.shows("id:harness-below-editor-widget")).toBe(true);
  expect(app.shows("id:harness-ext-status-pill")).toBe(true);
});
