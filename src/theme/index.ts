import { colorScheme, setColorScheme, setTheme, type Accessor, type Theme } from "nsh";

export type ThemeMode = "system" | "light" | "dark";

export const THEME_MODE_OPTIONS: readonly { value: ThemeMode; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/**
 * High-contrast semantic Light and Dark palette covering all NSH design tokens
 * across TitleBar, SplitLayout, Sidebar, Topbar, Chat, DiffView, Extension UI, and Settings.
 */
export const PI_DESKTOP_THEME: Theme = {
  cssVars: {
    theme: {
      radius: 8,
    },
    light: {
      background: "#ffffff",
      foreground: "#0f172a",
      card: "#f8fafc",
      "card-foreground": "#0f172a",
      popover: "#ffffff",
      "popover-foreground": "#0f172a",
      primary: "#0f62fe",
      "primary-foreground": "#ffffff",
      secondary: "#f1f5f9",
      "secondary-foreground": "#1e293b",
      muted: "#f1f5f9",
      "muted-foreground": "#475569",
      accent: "#e0ecff",
      "accent-foreground": "#0b3b9c",
      destructive: "#dc2626",
      border: "#cbd5e1",
      input: "#cbd5e1",
      ring: "#0f62fe",
      sidebar: "#f1f5f9",
      "sidebar-foreground": "#0f172a",
      "sidebar-primary": "#0f62fe",
      "sidebar-primary-foreground": "#ffffff",
      "sidebar-accent": "#e2e8f0",
      "sidebar-accent-foreground": "#0f172a",
      "sidebar-border": "#cbd5e1",
      "sidebar-ring": "#0f62fe",
      "chart-1": "#0f62fe",
      "chart-2": "#059669",
      "chart-3": "#d97706",
      "chart-4": "#7c3aed",
      "chart-5": "#dc2626",
    },
    dark: {
      background: "#0b0f17",
      foreground: "#f1f5f9",
      card: "#111827",
      "card-foreground": "#f1f5f9",
      popover: "#151d2e",
      "popover-foreground": "#f1f5f9",
      primary: "#60a5fa",
      "primary-foreground": "#09111e",
      secondary: "#1e293b",
      "secondary-foreground": "#e2e8f0",
      muted: "#1e293b",
      "muted-foreground": "#94a3b8",
      accent: "#1e3a5f",
      "accent-foreground": "#dbeafe",
      destructive: "#dc2626",
      border: "#334155",
      input: "#334155",
      ring: "#60a5fa",
      sidebar: "#0f1522",
      "sidebar-foreground": "#f1f5f9",
      "sidebar-primary": "#60a5fa",
      "sidebar-primary-foreground": "#09111e",
      "sidebar-accent": "#1e293b",
      "sidebar-accent-foreground": "#f8fafc",
      "sidebar-border": "#263244",
      "sidebar-ring": "#60a5fa",
      "chart-1": "#60a5fa",
      "chart-2": "#34d399",
      "chart-3": "#fbbf24",
      "chart-4": "#a78bfa",
      "chart-5": "#f87171",
    },
  },
};

let themeInstalled = false;

/**
 * Normalizes persisted or untrusted theme strings to a valid `ThemeMode`.
 */
export function normalizeThemeMode(value: string | null | undefined): ThemeMode {
  switch (value) {
    case "light":
    case "dark":
    case "system":
      return value;
    default:
      return "system";
  }
}

/**
 * Installs Pi Desktop semantic theme tokens (once) and switches NSH color scheme immediately.
 */
export function applyThemeMode(mode: ThemeMode): void {
  if (!themeInstalled) {
    setTheme(PI_DESKTOP_THEME);
    themeInstalled = true;
  }
  setColorScheme(normalizeThemeMode(mode));
}

/**
 * Reactive accessor returning the resolved active appearance (`"light"` or `"dark"`).
 */
export function activeColorScheme(): Accessor<"light" | "dark"> {
  return colorScheme;
}
