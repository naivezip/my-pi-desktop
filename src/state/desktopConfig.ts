import { batch, computed, signal, type Accessor } from "nsh";

export const DEFAULT_SIDEBAR_WIDTH = 260;
export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 520;
export const DEFAULT_MAX_IDLE_PROCESSES = 4;
export const MIN_IDLE_PROCESSES = 1;
export const MAX_IDLE_PROCESSES = 16;
export const DEFAULT_CONFIG_SAVE_DEBOUNCE_MS = 150;
export const DEFAULT_THEME_MODE: ThemeMode = "system";

/** Supported desktop appearance preference modes. */
export type ThemeMode = "system" | "light" | "dark";

/** Persisted desktop-only UI configuration stored in `desktop.json`. */
export interface DesktopConfigData {
  workspaces: readonly string[];
  activeWorkspace: string | null;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  customPiPath: string | null;
  extraPiArgs: readonly string[];
  themeMode: ThemeMode;
  lastSessionPath: string | null;
  maxIdleProcesses: number;
}

/** Trust-boundary shape accepted from `desktop.json` storage adapters. */
export type RawDesktopConfigData = Omit<Partial<DesktopConfigData>, "themeMode"> & {
  themeMode?: string | null;
};

/** Injectable storage adapter backing `desktop.json` persistence. */
export interface DesktopConfigStorageAdapter {
  loadDesktopConfig(): Promise<RawDesktopConfigData | null | undefined>;
  saveDesktopConfig(config: DesktopConfigData): Promise<void>;
}

/** Timer overrides for deterministic testing of debounced saves. */
export interface DesktopConfigTimerAdapter {
  setTimeout(callback: () => void, delayMs: number): number;
  clearTimeout(id: number): void;
}

export interface DesktopConfigOptions {
  storage?: DesktopConfigStorageAdapter;
  saveDebounceMs?: number;
  timers?: DesktopConfigTimerAdapter;
}

/** Reactive desktop configuration controller for workspaces, layout, and pool limits. */
export interface DesktopConfigController {
  readonly workspaces: Accessor<readonly string[]>;
  readonly activeWorkspace: Accessor<string | null>;
  readonly sidebarWidth: Accessor<number>;
  readonly sidebarCollapsed: Accessor<boolean>;
  readonly customPiPath: Accessor<string | null>;
  readonly extraPiArgs: Accessor<readonly string[]>;
  readonly themeMode: Accessor<ThemeMode>;
  readonly lastSessionPath: Accessor<string | null>;
  readonly maxIdleProcesses: Accessor<number>;
  readonly loaded: Accessor<boolean>;
  readonly snapshot: Accessor<DesktopConfigData>;

  load(): Promise<DesktopConfigData>;
  addWorkspace(cwd: string): boolean;
  hideWorkspace(cwd: string): boolean;
  setActiveWorkspace(cwd: string | null): void;
  setSidebarWidth(width: number): void;
  setSidebarCollapsed(collapsed: boolean): void;
  toggleSidebar(): boolean;
  setLastSessionPath(sessionPath: string | null): void;
  setCustomPiPath(piPath: string | null): void;
  setExtraPiArgs(args: readonly string[]): void;
  setThemeMode(mode: ThemeMode): void;
  setMaxIdleProcesses(count: number): void;
  flush(): Promise<void>;
  dispose(): void;
}

/** Clamps sidebar width to supported desktop bounds. */
export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) {
    return DEFAULT_SIDEBAR_WIDTH;
  }
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)));
}

/** Clamps the idle LRU process limit to supported bounds. */
export function clampMaxIdleProcesses(count: number): number {
  if (!Number.isFinite(count)) {
    return DEFAULT_MAX_IDLE_PROCESSES;
  }
  return Math.min(MAX_IDLE_PROCESSES, Math.max(MIN_IDLE_PROCESSES, Math.floor(count)));
}

/** Normalizes a workspace path while preserving drive/root semantics. */
export function normalizeWorkspacePath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (trimmed === "/" || /^[A-Za-z]:[\\/]?$/.test(trimmed)) {
    if (/^[A-Za-z]:$/.test(trimmed)) {
      return `${trimmed}\\`;
    }
    return trimmed;
  }
  return trimmed.replace(/[\\/]+$/, "");
}

function workspaceDedupeKey(normalized: string): string {
  if (/^[A-Za-z]:/.test(normalized)) {
    return normalized.replace(/\//g, "\\").toLowerCase();
  }
  return normalized;
}

function dedupeWorkspaces(rawList: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of rawList) {
    if (typeof entry !== "string") {
      continue;
    }
    const normalized = normalizeWorkspacePath(entry);
    if (normalized.length === 0) {
      continue;
    }
    const key = workspaceDedupeKey(normalized);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(normalized);
    }
  }
  return result;
}

function sanitizeNullableString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Sanitizes an untrusted CLI argument array from `desktop.json` or UI input. */
export function sanitizeExtraPiArgs(rawArgs: readonly string[]): string[] {
  const result: string[] = [];
  for (const item of rawArgs) {
    if (typeof item !== "string") {
      continue;
    }
    const trimmed = item.trim();
    if (trimmed.length > 0) {
      result.push(trimmed);
    }
  }
  return result;
}

/** Sanitizes an untrusted theme mode value, falling back to `"system"`. */
export function sanitizeThemeMode(value: unknown): ThemeMode {
  if (value === "system" || value === "light" || value === "dark") {
    return value;
  }
  return DEFAULT_THEME_MODE;
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/** Creates a reactive desktop config controller with debounced width persistence. */
export function createDesktopConfig(options: DesktopConfigOptions = {}): DesktopConfigController {
  const storage = options.storage;
  const saveDebounceMs = Math.max(0, options.saveDebounceMs ?? DEFAULT_CONFIG_SAVE_DEBOUNCE_MS);
  const timers: DesktopConfigTimerAdapter = options.timers ?? {
    setTimeout: (cb, ms) => setTimeout(cb, ms),
    clearTimeout: (id) => clearTimeout(id),
  };

  const workspaces = signal<readonly string[]>([]);
  const activeWorkspace = signal<string | null>(null);
  const sidebarWidth = signal<number>(DEFAULT_SIDEBAR_WIDTH);
  const sidebarCollapsed = signal<boolean>(false);
  const customPiPath = signal<string | null>(null);
  const extraPiArgs = signal<readonly string[]>([]);
  const themeMode = signal<ThemeMode>(DEFAULT_THEME_MODE);
  const lastSessionPath = signal<string | null>(null);
  const maxIdleProcesses = signal<number>(DEFAULT_MAX_IDLE_PROCESSES);
  const loaded = signal<boolean>(false);

  let debounceTimerId: number | null = null;
  let saveQueue: Promise<void> = Promise.resolve();
  let disposed = false;

  const snapshot = computed<DesktopConfigData>(() => ({
    workspaces: workspaces(),
    activeWorkspace: activeWorkspace(),
    sidebarWidth: sidebarWidth(),
    sidebarCollapsed: sidebarCollapsed(),
    customPiPath: customPiPath(),
    extraPiArgs: extraPiArgs(),
    themeMode: themeMode(),
    lastSessionPath: lastSessionPath(),
    maxIdleProcesses: maxIdleProcesses(),
  }));

  function clearPendingDebounce(): void {
    if (debounceTimerId !== null) {
      timers.clearTimeout(debounceTimerId);
      debounceTimerId = null;
    }
  }

  function enqueueSave(data: DesktopConfigData): Promise<void> {
    if (!storage || disposed) {
      return Promise.resolve();
    }
    const copy: DesktopConfigData = {
      ...data,
      workspaces: [...data.workspaces],
      extraPiArgs: [...data.extraPiArgs],
    };
    saveQueue = saveQueue
      .catch(() => {})
      .then(() => storage.saveDesktopConfig(copy))
      .catch(() => {});
    return saveQueue;
  }

  function persistImmediate(): void {
    clearPendingDebounce();
    void enqueueSave(snapshot());
  }

  function scheduleDebouncedSave(): void {
    if (!storage || disposed) {
      return;
    }
    clearPendingDebounce();
    if (saveDebounceMs === 0) {
      void enqueueSave(snapshot());
      return;
    }
    debounceTimerId = timers.setTimeout(() => {
      debounceTimerId = null;
      void enqueueSave(snapshot());
    }, saveDebounceMs);
  }

  async function load(): Promise<DesktopConfigData> {
    if (!storage) {
      loaded.set(true);
      return snapshot();
    }

    let raw: RawDesktopConfigData | null | undefined;
    try {
      raw = await storage.loadDesktopConfig();
    } catch {
      loaded.set(true);
      return snapshot();
    }

    // Validate trust-boundary payload read from desktop.json.
    if (raw && typeof raw === "object") {
      const nextWorkspaces = Array.isArray(raw.workspaces) ? dedupeWorkspaces(raw.workspaces) : [];
      const rawActive = sanitizeNullableString(raw.activeWorkspace);
      const nextActive = rawActive ? normalizeWorkspacePath(rawActive) : null;
      const nextWidth =
        typeof raw.sidebarWidth === "number"
          ? clampSidebarWidth(raw.sidebarWidth)
          : DEFAULT_SIDEBAR_WIDTH;
      const nextCollapsed = typeof raw.sidebarCollapsed === "boolean" ? raw.sidebarCollapsed : false;
      const nextCustomPi = sanitizeNullableString(raw.customPiPath);
      const nextExtraPiArgs = Array.isArray(raw.extraPiArgs)
        ? sanitizeExtraPiArgs(raw.extraPiArgs)
        : [];
      const nextThemeMode = sanitizeThemeMode(raw.themeMode);
      const nextLastSession = sanitizeNullableString(raw.lastSessionPath);
      const nextMaxIdle =
        typeof raw.maxIdleProcesses === "number"
          ? clampMaxIdleProcesses(raw.maxIdleProcesses)
          : DEFAULT_MAX_IDLE_PROCESSES;

      batch(() => {
        workspaces.set(nextWorkspaces);
        activeWorkspace.set(nextActive);
        sidebarWidth.set(nextWidth);
        sidebarCollapsed.set(nextCollapsed);
        customPiPath.set(nextCustomPi);
        extraPiArgs.set(nextExtraPiArgs);
        themeMode.set(nextThemeMode);
        lastSessionPath.set(nextLastSession);
        maxIdleProcesses.set(nextMaxIdle);
        loaded.set(true);
      });
    } else {
      loaded.set(true);
    }

    return snapshot();
  }

  function addWorkspace(cwd: string): boolean {
    const normalized = normalizeWorkspacePath(cwd);
    if (normalized.length === 0) {
      return false;
    }
    const targetKey = workspaceDedupeKey(normalized);
    const current = workspaces();
    if (current.some((item) => workspaceDedupeKey(item) === targetKey)) {
      return false;
    }
    batch(() => {
      workspaces.set([...current, normalized]);
      if (activeWorkspace() === null) {
        activeWorkspace.set(normalized);
      }
    });
    persistImmediate();
    return true;
  }

  function hideWorkspace(cwd: string): boolean {
    const normalized = normalizeWorkspacePath(cwd);
    if (normalized.length === 0) {
      return false;
    }
    const targetKey = workspaceDedupeKey(normalized);
    const current = workspaces();
    const filtered = current.filter((item) => workspaceDedupeKey(item) !== targetKey);
    if (filtered.length === current.length) {
      return false;
    }
    batch(() => {
      workspaces.set(filtered);
      const active = activeWorkspace();
      if (active !== null && workspaceDedupeKey(active) === targetKey) {
        activeWorkspace.set(filtered[0] ?? null);
      }
    });
    persistImmediate();
    return true;
  }

  function setActiveWorkspace(cwd: string | null): void {
    if (cwd === null) {
      if (activeWorkspace() !== null) {
        activeWorkspace.set(null);
        persistImmediate();
      }
      return;
    }
    const normalized = normalizeWorkspacePath(cwd);
    if (normalized.length === 0) {
      return;
    }
    const currentActive = activeWorkspace();
    if (currentActive !== null && workspaceDedupeKey(currentActive) === workspaceDedupeKey(normalized)) {
      return;
    }
    activeWorkspace.set(normalized);
    persistImmediate();
  }

  function setSidebarWidth(width: number): void {
    const clamped = clampSidebarWidth(width);
    if (clamped === sidebarWidth()) {
      return;
    }
    sidebarWidth.set(clamped);
    scheduleDebouncedSave();
  }

  function setSidebarCollapsed(collapsed: boolean): void {
    if (collapsed === sidebarCollapsed()) {
      return;
    }
    sidebarCollapsed.set(collapsed);
    persistImmediate();
  }

  function toggleSidebar(): boolean {
    const next = !sidebarCollapsed();
    sidebarCollapsed.set(next);
    persistImmediate();
    return next;
  }

  function setLastSessionPath(sessionPath: string | null): void {
    const next = sanitizeNullableString(sessionPath);
    if (next === lastSessionPath()) {
      return;
    }
    lastSessionPath.set(next);
    persistImmediate();
  }

  function setCustomPiPath(piPath: string | null): void {
    const next = sanitizeNullableString(piPath);
    if (next === customPiPath()) {
      return;
    }
    customPiPath.set(next);
    persistImmediate();
  }

  function setExtraPiArgs(args: readonly string[]): void {
    const sanitized = sanitizeExtraPiArgs(args);
    if (stringArraysEqual(sanitized, extraPiArgs())) {
      return;
    }
    extraPiArgs.set(sanitized);
    persistImmediate();
  }

  function setThemeMode(mode: ThemeMode): void {
    const sanitized = sanitizeThemeMode(mode);
    if (sanitized === themeMode()) {
      return;
    }
    themeMode.set(sanitized);
    persistImmediate();
  }

  function setMaxIdleProcesses(count: number): void {
    const clamped = clampMaxIdleProcesses(count);
    if (clamped === maxIdleProcesses()) {
      return;
    }
    maxIdleProcesses.set(clamped);
    persistImmediate();
  }

  async function flush(): Promise<void> {
    if (debounceTimerId !== null) {
      clearPendingDebounce();
      await enqueueSave(snapshot());
      return;
    }
    await saveQueue;
  }

  function dispose(): void {
    clearPendingDebounce();
    disposed = true;
  }

  return {
    workspaces,
    activeWorkspace,
    sidebarWidth,
    sidebarCollapsed,
    customPiPath,
    extraPiArgs,
    themeMode,
    lastSessionPath,
    maxIdleProcesses,
    loaded,
    snapshot,
    load,
    addWorkspace,
    hideWorkspace,
    setActiveWorkspace,
    setSidebarWidth,
    setSidebarCollapsed,
    toggleSidebar,
    setLastSessionPath,
    setCustomPiPath,
    setExtraPiArgs,
    setThemeMode,
    setMaxIdleProcesses,
    flush,
    dispose,
  };
}
