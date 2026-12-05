import type { Theme } from "@rightplace/applet-host-compat/host-stubs";

/**
 * Adds alpha transparency to an oklch color string.
 * "oklch(0.12 0 0)" → "oklch(0.12 0 0 / 20%)"
 * "oklch(0.12 0 0 / 50%)" → "oklch(0.12 0 0 / 20%)"
 */
function withAlpha(color: string, alpha: number): string {
  const pct = `${Math.round(alpha * 100)}%`;
  if (color.includes("/")) {
    return color.replace(/\/\s*[\d.]+%?\s*\)/, `/ ${pct})`);
  }
  return color.replace(/\)$/, ` / ${pct})`);
}

/**
 * Map a RightPlace Theme to RobinPath CSS variables.
 *
 * RightPlace themes use oklch() colors; RobinPath CSS variables accept
 * any valid CSS color value, so oklch values are passed through directly.
 */
export function buildRobinPathTheme(theme: Theme): Record<string, string> {
  const c = theme.colors;
  const isDark = theme.mode === "dark";

  // Helper to get a color or fallback
  const get = (key: string, fallback: string) => c[key] ?? fallback;

  const background = get("--background", isDark ? "oklch(0.12 0 0)" : "oklch(0.98 0 0)");
  const foreground = get("--foreground", isDark ? "oklch(0.98 0 0)" : "oklch(0.15 0 0)");
  const card = get("--card", background);
  const secondary = get("--secondary", card);
  const muted = get("--muted", secondary);
  const mutedFg = get("--muted-foreground", foreground);
  const border = get("--border", isDark ? "oklch(1 0 0 / 10%)" : "oklch(0 0 0 / 30%)");
  const sidebarBorder = get("--sidebar-border", border);
  const primary = get("--primary", isDark ? "oklch(0.92 0.01 285)" : "oklch(0.2 0 0)");
  const destructive = get("--destructive", "oklch(0.704 0.191 22.216)");
  const ring = get("--ring", primary);
  const pane = get("--pane", background);
  const selection = get("--selection", withAlpha(primary, 0.25));
  const selectionBorder = get("--selection-border", withAlpha(primary, 0.5));
  const scrollThumb = get("--scrollbar-thumb", border);
  const scrollThumbHover = get("--scrollbar-thumb-hover", primary);

  // Chart colors → accent palette
  const chart1 = get("--chart-1", primary);
  const chart2 = get("--chart-2", isDark ? "oklch(0.696 0.17 162)" : "oklch(0.55 0.17 162)");
  const chart3 = get("--chart-3", isDark ? "oklch(0.769 0.188 70)" : "oklch(0.6 0.16 70)");
  const chart4 = get("--chart-4", isDark ? "oklch(0.627 0.265 304)" : "oklch(0.5 0.22 304)");
  const chart5 = get("--chart-5", isDark ? "oklch(0.645 0.246 16)" : "oklch(0.52 0.2 16)");

  return {
    // ── Typography (inherit from host) ──
    "--robinpath-font-family": "inherit",
    "--robinpath-mono-font": "inherit",
    "--robinpath-font-size": "inherit",
    "--robinpath-font-size-base": "inherit",
    "--robinpath-font-size-sm": "inherit",
    "--robinpath-font-size-s": "inherit",
    "--robinpath-font-size-xs": "inherit",
    "--robinpath-font-size-xxs": "0.925em",
    "--robinpath-font-size-xxx": "0.85em",
    "--robinpath-font-weight-normal": "normal",
    "--robinpath-font-weight-medium": "500",
    "--robinpath-font-weight-bold": "600",
    "--robinpath-letter-spacing": "0.025em",

    // ── Node Editor Sizing ──
    "--robinpath-editor-header-height": "2rem",
    "--robinpath-editor-header-px": "0.5rem",
    "--robinpath-editor-tab-height": "2rem",
    "--robinpath-editor-tab-px": "0.5rem",
    "--robinpath-editor-title-size": "inherit",
    "--robinpath-editor-content-padding": "0.75rem",
    "--robinpath-editor-section-gap": "1rem",

    // ── Spacing ──
    "--robinpath-spacing-1": "0.25rem",
    "--robinpath-spacing-2": "0.5rem",
    "--robinpath-spacing-3": "0.75rem",
    "--robinpath-spacing-4": "1rem",
    "--robinpath-spacing-5": "1.25rem",
    "--robinpath-spacing-6": "1.5rem",
    "--robinpath-spacing-8": "2rem",
    "--robinpath-spacing-3-half": "0.375rem",
    "--robinpath-padding-base": "0.5rem",
    "--robinpath-padding-large": "1rem",
    "--robinpath-padding-small": "0.25rem",
    "--robinpath-margin-base": "0.5rem",
    "--robinpath-margin-large": "1rem",
    "--robinpath-margin-small": "0.25rem",

    // ── Border Radius ──
    "--robinpath-radius-sm": "0.125rem",
    "--robinpath-radius-md": "0.25rem",
    "--robinpath-radius-lg": "0.375rem",
    "--robinpath-radius-xl": "0.5rem",
    "--robinpath-radius-full": "9999px",

    // ── Accent Colors ──
    "--robinpath-accent-cyan": primary,
    "--robinpath-accent-cyan-dim": withAlpha(primary, 0.2),
    "--robinpath-accent-blue": chart1,
    "--robinpath-accent-blue-dim": withAlpha(chart1, 0.2),
    "--robinpath-accent-orange": chart5,
    "--robinpath-accent-orange-dim": withAlpha(chart5, 0.2),
    "--robinpath-accent-green": chart2,
    "--robinpath-accent-green-dim": withAlpha(chart2, 0.2),
    "--robinpath-accent-red": destructive,
    "--robinpath-accent-red-dim": withAlpha(destructive, 0.2),
    "--robinpath-accent-indigo": chart4,
    "--robinpath-accent-indigo-dim": withAlpha(chart4, 0.2),
    "--robinpath-accent-yellow": chart3,
    "--robinpath-accent-yellow-dim": withAlpha(chart3, 0.2),

    // ── Surface Colors ──
    "--robinpath-bg-main": background,
    "--robinpath-bg-canvas": pane,
    "--robinpath-bg-card": card,
    "--robinpath-bg-active": secondary,
    "--robinpath-bg-input": `color-mix(in oklch, ${card} 50%, ${background})`,
    "--robinpath-bg-input-dim": card,
    "--robinpath-bg-section": muted,
    "--robinpath-bg-section-dim": `color-mix(in oklch, ${muted} 80%, ${background})`,
    "--robinpath-bg-section-highlight": secondary,
    "--robinpath-bg-breadcrumb": `color-mix(in oklch, ${primary} 15%, ${background})`,
    "--robinpath-text-breadcrumb-main": foreground,
    "--robinpath-text-breadcrumb-dim": mutedFg,
    "--robinpath-border-main": border,
    "--robinpath-border-dim": sidebarBorder,
    "--robinpath-border-focus": ring,
    "--robinpath-border-section": `color-mix(in oklch, ${border} 70%, transparent)`,
    "--robinpath-overlay-light": isDark ? "oklch(1 0 0 / 3%)" : "oklch(0 0 0 / 3%)",
    "--robinpath-overlay-medium": isDark ? "oklch(1 0 0 / 6%)" : "oklch(0 0 0 / 6%)",
    "--robinpath-bg-code": isDark ? "oklch(0 0 0 / 30%)" : "oklch(0 0 0 / 5%)",
    "--robinpath-resize-handle-hover": ring,

    // ── Canvas Button Colors ──
    "--robinpath-bg-button-canvas": card,
    "--robinpath-border-button-canvas": border,
    "--robinpath-text-button-canvas": foreground,
    "--robinpath-bg-button-canvas-hover": secondary,
    "--robinpath-border-button-canvas-hover": `color-mix(in oklch, ${border} 80%, ${foreground})`,
    "--robinpath-bg-button-canvas-active": `color-mix(in oklch, ${secondary} 80%, ${foreground})`,

    // ── Text Colors ──
    "--robinpath-text-main": foreground,
    "--robinpath-text-dim": `color-mix(in oklch, ${foreground} 70%, ${background})`,
    "--robinpath-text-muted": mutedFg,
    "--robinpath-text-error": destructive,
    "--robinpath-text-description": `color-mix(in oklch, ${foreground} 50%, ${background})`,

    // ── Code Syntax Highlighting ──
    "--robinpath-code-keyword": chart4,
    "--robinpath-code-function": primary,
    "--robinpath-code-variable": chart1,
    "--robinpath-code-string": chart3,
    "--robinpath-code-operator": chart5,
    "--robinpath-code-identifier": foreground,

    // ── Code Selection & Highlight ──
    "--robinpath-code-selection": selection,
    "--robinpath-code-selected-node": withAlpha(primary, 0.2),
    "--robinpath-code-selected-node-border": withAlpha(primary, 0.5),

    // ── Selection Box ──
    "--robinpath-selection-box-bg": selection,
    "--robinpath-selection-box-border": selectionBorder,

    // ── Scrollbar ──
    "--robinpath-scrollbar-width": "8px",
    "--robinpath-scrollbar-track-bg": card,
    "--robinpath-scrollbar-thumb-bg": scrollThumb,
    "--robinpath-scrollbar-thumb-hover-bg": scrollThumbHover,
    "--robinpath-scrollbar-thumb-radius": "4px",
  };
}
