import {
  computed,
  effect,
  keymap,
  linkedSignal,
  resource,
  signal,
  Text,
  untracked,
  View,
  type InputRef,
  type JSX,
  type PasteEvent,
} from "nsh";
import { Button, Input } from "nsh/base";
import type { ImageContent, SlashCommandInfo } from "../../rpc/types";
import {
  AtFileMenu,
  extractAtMentionToken,
  normalizeWorkspacePath,
} from "./AtFileMenu";
import {
  ImageAttachmentBar,
  type PendingImageAttachment,
} from "./ImageAttachmentBar";
import { QueuePanel } from "./QueuePanel";
import {
  filterSlashCommands,
  parseSlashQuery,
  SlashCommandMenu,
} from "./SlashCommandMenu";

export type QueueSendMode = "steer" | "follow_up";

export interface ComposerDroppedImage extends ImageContent {
  fileName?: string;
}

export interface ExternalDraftValue {
  version: number;
  text: string;
  sessionKey?: string;
}

export interface ChatComposerProps {
  isRunning: boolean;
  isAborting?: boolean;
  isBashRunning?: boolean;
  disabled?: boolean;
  placeholder?: string;
  workspaceCwd?: string;
  sessionKey?: string;
  draftText?: string;
  onDraftChange?: (text: string) => void;
  externalDraft?: ExternalDraftValue | null;
  aboveEditorSlot?: JSX.Element;
  belowEditorSlot?: JSX.Element;
  steeringQueue?: readonly string[];
  followUpQueue?: readonly string[];
  commands?: readonly SlashCommandInfo[];
  onSendPrompt: (
    text: string,
    images?: readonly ImageContent[],
  ) => boolean | void | Promise<boolean | void>;
  onSendSteer?: (
    text: string,
    images?: readonly ImageContent[],
  ) => boolean | void | Promise<boolean | void>;
  onSendFollowUp?: (
    text: string,
    images?: readonly ImageContent[],
  ) => boolean | void | Promise<boolean | void>;
  onEscClearAndAbort?: () => string | void | Promise<string | void>;
  onAbort: () => void | Promise<void>;
  onRunBash?: (
    command: string,
    excludeFromContext: boolean,
  ) => boolean | void | Promise<boolean | void>;
  onSearchFiles?: (query: string) => readonly string[] | Promise<readonly string[]>;
  onPickImages?: () =>
    | readonly ComposerDroppedImage[]
    | Promise<readonly ComposerDroppedImage[]>;
  onDropFilePaths?: (
    paths: readonly string[],
  ) => readonly ComposerDroppedImage[] | Promise<readonly ComposerDroppedImage[]>;
}

const IMAGE_EXTENSION_RE = /\.(png|jpe?g|gif|webp)$/i;
const AT_SEARCH_DEBOUNCE_MS = 40;

let nextAttachmentCounter = 0;

function nextAttachmentId(): string {
  nextAttachmentCounter += 1;
  return `img-${nextAttachmentCounter}`;
}

/**
 * Parses `!cmd` (`excludeFromContext: false`) or `!!cmd` (`excludeFromContext: true`) bash syntax.
 */
export function parseBashCommandInput(
  text: string,
): { command: string; excludeFromContext: boolean } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("!")) {
    return null;
  }
  const excludeFromContext = trimmed.startsWith("!!");
  const command = (excludeFromContext ? trimmed.slice(2) : trimmed.slice(1)).trim();
  return { command, excludeFromContext };
}

/**
 * Checks whether submitted text invokes a registered extension slash command.
 */
export function isKnownExtensionCommand(
  text: string,
  commands: readonly SlashCommandInfo[],
): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) {
    return false;
  }
  const name = trimmed.slice(1).split(/\s/, 1)[0] ?? "";
  if (name.length === 0) {
    return false;
  }
  return commands.some((cmd) => cmd.source === "extension" && cmd.name === name);
}

/**
 * Merges cleared queue text back into the composer draft without discarding user-typed input.
 */
export function mergeRefilledDraft(currentDraft: string, refilledText: string): string {
  const cleanRefill = refilledText.trim();
  if (cleanRefill.length === 0) {
    return currentDraft;
  }
  if (currentDraft.trim().length === 0) {
    return cleanRefill;
  }
  return `${cleanRefill}\n${currentDraft}`;
}

/**
 * Converts a `file:` URI into a local filesystem path, handling Windows drive letters.
 */
export function fileUriToPath(uri: string): string | null {
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith("file:")) {
    return null;
  }
  const parsed = URL.parse(trimmed);
  if (!parsed || parsed.protocol !== "file:") {
    return null;
  }
  let pathname = decodeURIComponent(parsed.pathname);
  if (parsed.host && parsed.host !== "localhost") {
    return `//${parsed.host}${pathname}`;
  }
  if (/^\/[A-Za-z]:/.test(pathname)) {
    pathname = pathname.slice(1);
  }
  return pathname;
}

function isSupportedImageFile(mimeType: string, name: string): boolean {
  if (mimeType.toLowerCase().startsWith("image/")) {
    return true;
  }
  return IMAGE_EXTENSION_RE.test(name);
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function fileToAttachment(file: File): Promise<ComposerDroppedImage | null> {
  if (!isSupportedImageFile(file.type, file.name)) {
    return null;
  }
  const bytes = await file.bytes();
  const mimeType = file.type.length > 0 ? file.type : inferMimeFromName(file.name);
  return {
    type: "image",
    data: uint8ArrayToBase64(bytes),
    mimeType,
    fileName: file.name || undefined,
  };
}

function inferMimeFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  return "image/png";
}

function wrapIndex(current: number, delta: number, count: number): number {
  if (count <= 0) {
    return 0;
  }
  return (current + delta + count) % count;
}

/**
 * Rich chat composer supporting steer/follow-up queuing, Esc refill-and-abort, `!`/`!!` bash mode,
 * `/` slash command completion, `@file` fuzzy workspace picker, and image attachments.
 */
export function ChatComposer(props: ChatComposerProps) {
  const activeSessionKey = computed(() => props.sessionKey ?? "__default__");
  const sessionDrafts = signal<Record<string, string>>({});
  const draftOverride = linkedSignal<{ text: string; targetKey: string } | null>(() => {
    const ext = props.externalDraft;
    if (!ext) {
      return null;
    }
    const targetKey = ext.sessionKey ?? untracked(() => activeSessionKey());
    return { text: ext.text, targetKey };
  });

  const draft = computed(() => {
    if (props.draftText !== undefined) {
      return props.draftText;
    }
    const key = activeSessionKey();
    const override = draftOverride();
    if (override && override.targetKey === key) {
      return override.text;
    }
    return sessionDrafts()[key] ?? "";
  });

  function setDraft(next: string): void {
    if (props.draftText !== undefined) {
      props.onDraftChange?.(next);
      return;
    }
    const key = activeSessionKey();
    draftOverride.set(null);
    sessionDrafts.update((prev) => ({ ...prev, [key]: next }));
  }

  const rawCaretPos = linkedSignal(() => {
    void activeSessionKey();
    return untracked(() => draft().length);
  });
  const caretPos = computed(() => Math.min(rawCaretPos(), draft().length));
  const submitting = signal(false);
  const queueMode = linkedSignal<QueueSendMode>(() => {
    void props.isRunning;
    return "steer";
  });
  const pendingImagesBySession = signal<Record<string, PendingImageAttachment[]>>({});
  const pendingImages = computed(
    () => pendingImagesBySession()[activeSessionKey()] ?? [],
  );

  function setPendingImagesForSession(
    next:
      | PendingImageAttachment[]
      | ((prev: PendingImageAttachment[]) => PendingImageAttachment[]),
  ): void {
    const key = activeSessionKey();
    pendingImagesBySession.update((map) => {
      const prevList = map[key] ?? [];
      const updated = typeof next === "function" ? next(prevList) : next;
      return { ...map, [key]: updated };
    });
  }

  const isDragOver = signal(false);

  const dismissedSlashDraft = signal<string | null>(null);
  const dismissedAtKey = signal<string | null>(null);

  let inputRef: InputRef | null = null;

  const bashDraftMode = computed<"none" | "context" | "local">(() => {
    const leading = draft().trimStart();
    if (leading.startsWith("!!")) return "local";
    if (leading.startsWith("!")) return "context";
    return "none";
  });

  const slashQuery = computed(() => parseSlashQuery(draft()));

  const slashSelectedIndex = linkedSignal(() => {
    void slashQuery();
    return 0;
  });

  const slashMenuOpen = computed(() => {
    const query = slashQuery();
    return query !== null && dismissedSlashDraft() !== draft();
  });

  const filteredSlashCommands = computed(() => {
    const query = slashQuery();
    if (query === null) {
      return [];
    }
    return filterSlashCommands(props.commands ?? [], query);
  });

  const activeAtToken = computed(() => {
    if (slashMenuOpen() || bashDraftMode() !== "none") {
      return null;
    }
    return extractAtMentionToken(draft(), caretPos());
  });

  const atSelectedIndex = linkedSignal(() => {
    void activeAtToken()?.query;
    void props.workspaceCwd;
    return 0;
  });

  const atMenuOpen = computed(() => {
    const tok = activeAtToken();
    if (!tok || !props.onSearchFiles) {
      return false;
    }
    return dismissedAtKey() !== `${tok.start}:${tok.query}`;
  });

  const atSearchSource = computed(() => {
    if (!atMenuOpen() || !props.onSearchFiles) {
      return null;
    }
    const tok = activeAtToken();
    if (!tok) {
      return null;
    }
    return {
      query: tok.query,
      cwd: props.workspaceCwd ?? "",
    };
  });

  const atResultsResource = resource(
    atSearchSource,
    async (src, info) => {
      const searchFn = props.onSearchFiles;
      if (!searchFn) {
        return [] as readonly string[];
      }
      if (src.query.length > 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, AT_SEARCH_DEBOUNCE_MS);
          info.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        if (info.signal.aborted) {
          return [] as readonly string[];
        }
      }
      return await searchFn(src.query);
    },
    { initialValue: [] as readonly string[] },
  );

  const atError = computed(() => {
    const err = atResultsResource.error();
    if (!err) {
      return null;
    }
    return err instanceof Error ? err.message : String(err);
  });

  const canSend = computed(() => {
    if (props.disabled || submitting()) {
      return false;
    }
    const trimmed = draft().trim();
    const parsedBash = parseBashCommandInput(trimmed);
    if (parsedBash) {
      return !props.isBashRunning && parsedBash.command.length > 0;
    }
    return trimmed.length > 0 || pendingImages().length > 0;
  });

  function appendAttachments(items: readonly ComposerDroppedImage[]): void {
    if (items.length === 0) {
      return;
    }
    setPendingImagesForSession((prev) => [
      ...prev,
      ...items.map((item) => ({
        id: nextAttachmentId(),
        type: "image" as const,
        data: item.data,
        mimeType: item.mimeType,
        fileName: item.fileName,
      })),
    ]);
  }

  function handleRemoveImage(index: number): void {
    setPendingImagesForSession((prev) => prev.filter((_item, idx) => idx !== index));
  }

  function applySlashSelection(command: SlashCommandInfo): void {
    const next = `/${command.name} `;
    setDraft(next);
    rawCaretPos.set(next.length);
    dismissedSlashDraft.set(null);
    inputRef?.focus();
    inputRef?.setSelection(next.length);
  }

  function applyAtFileSelection(relativePath: string): void {
    const tok = activeAtToken();
    const current = draft();
    const normalized = normalizeWorkspacePath(relativePath);
    const insertion = `@${normalized} `;

    if (!tok) {
      const next = `${current}${insertion}`;
      setDraft(next);
      rawCaretPos.set(next.length);
      inputRef?.focus();
      inputRef?.setSelection(next.length);
      return;
    }

    const before = current.slice(0, tok.start);
    const after = current.slice(tok.end);
    const next = `${before}${insertion}${after}`;
    const nextCaret = before.length + insertion.length;
    setDraft(next);
    rawCaretPos.set(nextCaret);
    dismissedAtKey.set(null);
    inputRef?.focus();
    inputRef?.setSelection(nextCaret);
  }

  function dismissActiveMenu(): boolean {
    if (slashMenuOpen()) {
      dismissedSlashDraft.set(draft());
      return true;
    }
    if (atMenuOpen()) {
      const tok = activeAtToken();
      if (tok) {
        dismissedAtKey.set(`${tok.start}:${tok.query}`);
      }
      return true;
    }
    return false;
  }

  async function handleEscClearAndAbort(): Promise<void> {
    if (dismissActiveMenu()) {
      return;
    }
    if (!props.isRunning || props.isAborting) {
      return;
    }
    if (props.onEscClearAndAbort) {
      const refilled = await props.onEscClearAndAbort();
      if (refilled && refilled.trim().length > 0) {
        const merged = mergeRefilledDraft(draft(), refilled);
        setDraft(merged);
        rawCaretPos.set(merged.length);
      }
      return;
    }
    await props.onAbort();
  }

  async function submitText(rawText?: string, explicitMode?: QueueSendMode): Promise<void> {
    if (props.disabled || submitting()) {
      return;
    }
    inputRef?.commitComposition();
    const candidate = rawText ?? draft();
    const trimmed = candidate.trim();
    const attachments = pendingImages();

    const parsedBash = parseBashCommandInput(trimmed);
    if (parsedBash) {
      if (parsedBash.command.length === 0 || props.isBashRunning || !props.onRunBash) {
        return;
      }
      submitting.set(true);
      setDraft("");
      rawCaretPos.set(0);
      try {
        const ran = await props.onRunBash(parsedBash.command, parsedBash.excludeFromContext);
        if (ran === false) {
          setDraft(candidate);
          rawCaretPos.set(candidate.length);
        }
      } catch {
        setDraft(candidate);
        rawCaretPos.set(candidate.length);
      } finally {
        submitting.set(false);
      }
      return;
    }

    if (trimmed.length === 0 && attachments.length === 0) {
      return;
    }

    const imagePayload: ImageContent[] | undefined =
      attachments.length > 0
        ? attachments.map((img) => ({
            type: "image",
            data: img.data,
            mimeType: img.mimeType,
          }))
        : undefined;

    submitting.set(true);
    setDraft("");
    rawCaretPos.set(0);
    setPendingImagesForSession([]);

    try {
      let sent: boolean | void;
      if (props.isRunning) {
        if (isKnownExtensionCommand(trimmed, props.commands ?? [])) {
          sent = await props.onSendPrompt(trimmed, imagePayload);
        } else {
          const mode = explicitMode ?? queueMode();
          if (mode === "follow_up") {
            sent = props.onSendFollowUp
              ? await props.onSendFollowUp(trimmed, imagePayload)
              : await props.onSendPrompt(trimmed, imagePayload);
          } else {
            sent = props.onSendSteer
              ? await props.onSendSteer(trimmed, imagePayload)
              : await props.onSendPrompt(trimmed, imagePayload);
          }
        }
      } else {
        sent = await props.onSendPrompt(trimmed, imagePayload);
      }

      if (sent === false) {
        setDraft(candidate);
        rawCaretPos.set(candidate.length);
        setPendingImagesForSession(attachments);
      }
    } catch {
      setDraft(candidate);
      rawCaretPos.set(candidate.length);
      setPendingImagesForSession(attachments);
    } finally {
      submitting.set(false);
    }
  }

  async function handlePickImages(): Promise<void> {
    if (props.disabled || !props.onPickImages) {
      return;
    }
    const picked = await props.onPickImages();
    appendAttachments(picked);
  }

  async function handlePaste(event: PasteEvent): Promise<void> {
    if (props.disabled) {
      return;
    }
    const fromFiles: ComposerDroppedImage[] = [];
    for (const file of event.files) {
      const converted = await fileToAttachment(file);
      if (converted) {
        fromFiles.push(converted);
      }
    }
    appendAttachments(fromFiles);

    if (event.uris.length > 0 && props.onDropFilePaths) {
      const imagePaths = event.uris
        .map(fileUriToPath)
        .filter((p): p is string => p !== null && IMAGE_EXTENSION_RE.test(p));
      if (imagePaths.length > 0) {
        const readImages = await props.onDropFilePaths(imagePaths);
        appendAttachments(readImages);
      }
    }
  }

  async function handleFileDrop(event: {
    uris: string[];
    mimeTypes: string[];
    files: { file: File | null; name: string; type: string; size: number; status: "read" | "tooLarge" }[];
  }): Promise<void> {
    isDragOver.set(false);
    if (props.disabled) {
      return;
    }
    const fromFiles: ComposerDroppedImage[] = [];
    for (const entry of event.files) {
      if (!entry.file) {
        continue;
      }
      const converted = await fileToAttachment(entry.file);
      if (converted) {
        fromFiles.push(converted);
      }
    }
    appendAttachments(fromFiles);

    if (event.uris.length > 0 && props.onDropFilePaths) {
      const imagePaths = event.uris
        .map(fileUriToPath)
        .filter((p): p is string => p !== null && IMAGE_EXTENSION_RE.test(p));
      if (imagePaths.length > 0) {
        const readImages = await props.onDropFilePaths(imagePaths);
        appendAttachments(readImages);
      }
    }
  }

  // Keyboard navigation while SlashCommandMenu or AtFileMenu is open.
  effect(() => {
    const slashOpen = slashMenuOpen();
    const atOpen = atMenuOpen();
    if (!slashOpen && !atOpen) {
      return;
    }

    const itemCount = slashOpen ? filteredSlashCommands().length : atResultsResource().length;

    const unbindUp = keymap.bind(
      "up",
      () => {
        if (slashOpen) {
          slashSelectedIndex.update((idx) => wrapIndex(idx, -1, filteredSlashCommands().length));
        } else {
          atSelectedIndex.update((idx) => wrapIndex(idx, -1, atResultsResource().length));
        }
      },
      { when: "always", overFocused: true },
    );

    const unbindDown = keymap.bind(
      "down",
      () => {
        if (slashOpen) {
          slashSelectedIndex.update((idx) => wrapIndex(idx, 1, filteredSlashCommands().length));
        } else {
          atSelectedIndex.update((idx) => wrapIndex(idx, 1, atResultsResource().length));
        }
      },
      { when: "always", overFocused: true },
    );

    const acceptActive = () => {
      if (slashOpen) {
        const items = filteredSlashCommands();
        const chosen = items[slashSelectedIndex()];
        if (chosen) {
          applySlashSelection(chosen);
        }
      } else {
        const items = atResultsResource();
        const chosen = items[atSelectedIndex()];
        if (chosen) {
          applyAtFileSelection(chosen);
        }
      }
    };

    const unbindTab = keymap.bind("tab", acceptActive, {
      when: "always",
      overFocused: true,
    });

    const unbindEnter =
      itemCount > 0
        ? keymap.bind("enter", acceptActive, {
            when: "always",
            overFocused: true,
          })
        : () => {};

    const unbindEsc = keymap.bind(
      "escape",
      () => {
        dismissActiveMenu();
      },
      { when: "always", overFocused: true },
    );

    return () => {
      unbindUp();
      unbindDown();
      unbindTab();
      unbindEnter();
      unbindEsc();
    };
  });

  // Alt+Enter sends follow_up while running; Esc / Mod+. clears queue and aborts when no menu is open.
  effect(() => {
    const running = props.isRunning;
    const menuOpen = slashMenuOpen() || atMenuOpen();

    const unbindAltEnter = running
      ? keymap.bind(
          "alt+enter",
          () => {
            void submitText(undefined, "follow_up");
          },
          { when: "always", overFocused: true },
        )
      : () => {};

    const unbindEsc =
      running && !menuOpen
        ? keymap.bind(
            "escape",
            () => {
              void handleEscClearAndAbort();
            },
            { when: "always", passThrough: true },
          )
        : () => {};

    const unbindAbortShortcut = running
      ? keymap.bind(
          "mod+.",
          () => {
            void handleEscClearAndAbort();
          },
          { when: "always", passThrough: true },
        )
      : () => {};

    return () => {
      unbindAltEnter();
      unbindEsc();
      unbindAbortShortcut();
    };
  });

  const activePlaceholder = computed(() => {
    if (props.placeholder) {
      return props.placeholder;
    }
    if (props.isRunning) {
      return queueMode() === "follow_up"
        ? "Queue follow-up message... (Enter: Follow-up, Esc: Clear & Abort)"
        : "Steer agent... (Enter: Steer, Alt+Enter: Follow-up, Esc: Clear & Abort)";
    }
    return "Ask Pi something... (/ commands, @ files, ! bash)";
  });

  return (
    <View
      testID="chat-composer"
      class={
        isDragOver()
          ? "border-t-2 border-primary bg-card px-4 py-3 gap-2"
          : "border-t border-border bg-card px-4 py-3 gap-2"
      }
      onFileDragEnter={() => isDragOver.set(true)}
      onFileDragLeave={() => isDragOver.set(false)}
      onFileDrop={(e) => {
        void handleFileDrop(e);
      }}
    >
      <QueuePanel
        steeringQueue={props.steeringQueue ?? []}
        followUpQueue={props.followUpQueue ?? []}
      />

      <If when={props.aboveEditorSlot}>{(slot) => slot()}</If>

      <SlashCommandMenu
        open={slashMenuOpen()}
        commands={props.commands ?? []}
        query={slashQuery() ?? ""}
        selectedIndex={slashSelectedIndex()}
        onSelect={applySlashSelection}
      />

      <AtFileMenu
        open={atMenuOpen()}
        query={activeAtToken()?.query ?? ""}
        items={atResultsResource()}
        loading={atResultsResource.loading()}
        error={atError()}
        selectedIndex={atSelectedIndex()}
        onSelect={applyAtFileSelection}
      />

      <ImageAttachmentBar
        images={pendingImages()}
        disabled={Boolean(props.disabled)}
        onRemoveImage={handleRemoveImage}
      />

      <If when={bashDraftMode() !== "none" || props.isRunning}>
        <View class="flex-row items-center justify-between gap-2">
          <If when={bashDraftMode() !== "none"}>
            <View
              testID="bash-mode-badge"
              class={
                bashDraftMode() === "local"
                  ? "px-2 py-0.5 rounded-md bg-secondary border border-border"
                  : "px-2 py-0.5 rounded-md bg-primary/15 border border-primary/40"
              }
            >
              <Text
                class={
                  bashDraftMode() === "local"
                    ? "text-secondary-foreground font-mono font-medium"
                    : "text-primary font-mono font-medium"
                }
                style={{ fontSize: 11 }}
              >
                {() =>
                  bashDraftMode() === "local"
                    ? "!! Bash (local only)"
                    : "! Bash (in context)"
                }
              </Text>
            </View>
          </If>

          <If when={props.isRunning}>
            <View testID="queue-mode-selector" class="flex-row items-center gap-1.5">
              <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                Queue mode:
              </Text>
              <Button
                testID="queue-mode-steer"
                selected={queueMode() === "steer"}
                class={
                  queueMode() === "steer"
                    ? "px-2 py-0.5 rounded-md bg-primary border border-primary"
                    : "px-2 py-0.5 rounded-md bg-secondary border border-border"
                }
                onPress={() => queueMode.set("steer")}
              >
                <Text
                  class={
                    queueMode() === "steer"
                      ? "text-primary-foreground font-medium"
                      : "text-secondary-foreground font-medium"
                  }
                  style={{ fontSize: 11 }}
                >
                  Steer
                </Text>
              </Button>
              <Button
                testID="queue-mode-followup"
                selected={queueMode() === "follow_up"}
                class={
                  queueMode() === "follow_up"
                    ? "px-2 py-0.5 rounded-md bg-primary border border-primary"
                    : "px-2 py-0.5 rounded-md bg-secondary border border-border"
                }
                onPress={() => queueMode.set("follow_up")}
              >
                <Text
                  class={
                    queueMode() === "follow_up"
                      ? "text-primary-foreground font-medium"
                      : "text-secondary-foreground font-medium"
                  }
                  style={{ fontSize: 11 }}
                >
                  Follow-up
                </Text>
              </Button>
            </View>
          </If>
        </View>
      </If>

      <View class="flex-row items-end gap-2">
        <If when={Boolean(props.onPickImages)}>
          <Button
            testID="attach-image-button"
            accessibilityLabel="Attach image"
            disabled={Boolean(props.disabled)}
            class="px-2.5 py-2.5 rounded-xl border border-border bg-secondary active:opacity-80 disabled:opacity-40"
            onPress={() => {
              void handlePickImages();
            }}
          >
            <Text class="text-secondary-foreground font-medium" style={{ fontSize: 12 }}>
              + Image
            </Text>
          </Button>
        </If>

        <Input
          testID="composer-input"
          ref={(node) => {
            inputRef = node;
          }}
          class={
            bashDraftMode() !== "none"
              ? "flex-1 px-3 py-2 rounded-xl border border-primary bg-background text-foreground"
              : "flex-1 px-3 py-2 rounded-xl border border-input bg-background text-foreground"
          }
          style={{ minHeight: 44, maxHeight: 160 }}
          multiline
          submitBehavior="submit"
          readonly={Boolean(props.disabled)}
          value={draft()}
          placeholder={activePlaceholder()}
          onChange={(e) => {
            const prev = draft();
            const prevCaret = caretPos();
            const next = e.value;
            const delta = next.length - prev.length;
            const inferredCaret = Math.max(0, Math.min(next.length, prevCaret + delta));
            setDraft(next);
            rawCaretPos.set(inferredCaret);
            if (dismissedSlashDraft() !== next) {
              dismissedSlashDraft.set(null);
            }
          }}
          onSelectionChange={(e) => {
            rawCaretPos.set(e.start);
          }}
          onPaste={(e) => {
            void handlePaste(e);
          }}
          onSubmit={(e) => {
            void submitText(e.text);
          }}
        />

        <If
          when={props.isRunning}
          else={
            <Button
              testID="send-button"
              class="px-4 py-2.5 rounded-xl bg-primary active:opacity-90 disabled:opacity-40"
              disabled={!canSend()}
              onPress={() => {
                void submitText();
              }}
            >
              <Text class="text-primary-foreground font-medium" style={{ fontSize: 13 }}>
                {() => (bashDraftMode() !== "none" ? "Run" : "Send")}
              </Text>
            </Button>
          }
        >
          <View class="flex-row items-center gap-1.5">
            <Button
              testID="queue-send-button"
              class="px-3 py-2.5 rounded-xl bg-primary active:opacity-90 disabled:opacity-40"
              disabled={!canSend()}
              onPress={() => {
                void submitText();
              }}
            >
              <Text class="text-primary-foreground font-medium" style={{ fontSize: 13 }}>
                {() =>
                  bashDraftMode() !== "none"
                    ? "Run"
                    : queueMode() === "follow_up"
                      ? "Follow-up"
                      : "Steer"
                }
              </Text>
            </Button>
            <Button
              testID="abort-button"
              class="px-4 py-2.5 rounded-xl bg-destructive active:opacity-90 disabled:opacity-50"
              disabled={Boolean(props.isAborting)}
              busy={Boolean(props.isAborting)}
              onPress={() => {
                void props.onAbort();
              }}
            >
              <Text class="text-white font-medium" style={{ fontSize: 13 }}>
                {() => (props.isAborting ? "Stopping..." : "Abort")}
              </Text>
            </Button>
          </View>
        </If>
      </View>

      <If when={props.belowEditorSlot}>{(slot) => slot()}</If>

      <View class="flex-row items-center justify-between">
        <Text testID="composer-hints" class="text-muted-foreground" style={{ fontSize: 11 }}>
          {() =>
            props.isRunning
              ? queueMode() === "follow_up"
                ? "Enter: Follow-up | Alt+Enter: Follow-up | Esc: Clear & Abort"
                : "Enter: Steer | Alt+Enter: Follow-up | Esc: Clear & Abort"
              : "Enter to send, Shift+Enter for newline | / commands, @ files, ! bash"
          }
        </Text>
      </View>
    </View>
  );
}
