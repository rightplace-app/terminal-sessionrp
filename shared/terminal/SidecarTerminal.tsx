import { useState, useEffect, useRef, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { DOMCutout } from "./native-overlay/DOMCutout";
import { ClickThrough } from "./native-overlay/ClickThrough";
import { useAtomValue } from "jotai";
import { getDefaultStore } from "jotai";
import { ContextMenu, type ContextMenuState } from "@rightplace/ui";
import { Copy, ClipboardPaste, ChevronUp, ChevronDown, X, Trash2, ArrowDownToLine } from "lucide-react";
import { useIsTabActive, useTabId, usePaneId, usePaneTransparency } from "@rightplace/applet-host-compat/host-stubs";
import { focusedPaneIdAtom } from "@rightplace/applet-host-compat/host-stubs";
import { activeThemeAtom, terminalThemingAtom } from "@rightplace/applet-host-compat/host-stubs";
import { keybindingsAtom } from "@rightplace/applet-host-compat/host-stubs";
import { navigatorClipboardAtom } from "@rightplace/applet-host-compat/host-stubs";
import { readFilesFromClipboard } from "./host/clipboardFiles";
import { SHORTCUT_DEFS, getEffectiveCombo, eventMatchesCombo } from "./host/shortcutDefs";
import { useCommonPaneMenu } from "@rightplace/applet-host-compat/host-stubs";
import { useNativeOverlayObserver } from "./native-overlay/useNativeOverlayObserver";
import { usePaneActions } from "@rightplace/applet-host-compat/host-stubs";
import { useTabParams } from "@rightplace/applet-host-compat/compat/useTabParams";
// uiStore removed — tab_seed writes now use invoke("cmd_appcache_set", ...) directly.

/** Keys requiring escape-sequence encoding via key_to_bytes (sent through cmd_wgpu_term_input). */
const TERMINAL_SPECIAL_KEYS = new Set([
  "Enter", "Backspace", "Tab", "Escape", "Delete",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Home", "End", "PageUp", "PageDown", "Insert",
  "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12",
]);

/** Modifier-only / dead keys that produce no PTY output. */
const MODIFIER_ONLY_KEYS = new Set([
  "Shift", "Control", "Alt", "Meta", "CapsLock", "NumLock", "ScrollLock", "Dead",
]);

/** Convert OKLCH values directly to a hex string (#rrggbb). */
function oklchToHex(l: number, c: number, h: number): string {
  const hRad = (h * Math.PI) / 180;
  const labA = c * Math.cos(hRad);
  const labB = c * Math.sin(hRad);
  const l_ = l + 0.3963377774 * labA + 0.2158037573 * labB;
  const m_ = l - 0.1055613458 * labA - 0.0638541728 * labB;
  const s_ = l - 0.0894841775 * labA - 1.2914855480 * labB;
  const ll = l_ * l_ * l_;
  const mm = m_ * m_ * m_;
  const ss = s_ * s_ * s_;

  const toSrgb = (x: number) => x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  const clamp = (v: number) => Math.min(255, Math.max(0, Math.round(v * 255)));

  const r = clamp(toSrgb(+4.0767416621 * ll - 3.3077115913 * mm + 0.2309699292 * ss));
  const g = clamp(toSrgb(-1.2684380046 * ll + 2.6097574011 * mm - 0.3413193965 * ss));
  const b = clamp(toSrgb(-0.0041960863 * ll - 0.7034186147 * mm + 1.7076147010 * ss));

  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

/** Parse a CSS variable's oklch value into {l, c, h} or null (ignores alpha). */
function parseOklchVar(varName: string): { l: number; c: number; h: number } | null {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  const m = raw.match(/oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
  if (!m) return null;
  return { l: parseFloat(m[1]), c: parseFloat(m[2]), h: parseFloat(m[3]) };
}

/** Resolve a CSS variable containing an OKLCH value to a hex string (#rrggbb or #rrggbbaa).
 *  Parses the raw OKLCH value directly instead of relying on browser getComputedStyle
 *  color format (which varies across engines — WebKit may return oklch/color-srgb, not rgb). */
function cssVarToHex(varName: string): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  if (!raw) return "#000000";

  const m = raw.match(
    /oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+)%?)?\s*\)/
  );
  if (!m) return "#000000";

  const l = parseFloat(m[1]);
  const c = parseFloat(m[2]);
  const h = parseFloat(m[3]);
  const alpha = m[4] != null ? parseFloat(m[4]) / 100 : 1;

  const hex = oklchToHex(l, c, h);
  if (alpha < 1) {
    const ah = Math.round(alpha * 255).toString(16).padStart(2, "0");
    return `${hex}${ah}`;
  }
  return hex;
}

/** Compute the terminal background color from the current app theme.
 *  Dark mode: theme --background. Light mode: near-black tinted with primary hue. */
function getTerminalBg(): string {
  const isDark = !document.documentElement.classList.contains("light");
  if (isDark) return cssVarToHex("--background");
  const primary = parseOklchVar("--primary");
  return primary && primary.c > 0.005
    ? oklchToHex(0.15, 0.04, primary.h)
    : oklchToHex(0.15, 0, 0);
}

/** Quote a file path for shell insertion (wraps in single quotes if it contains special chars). */
function shellQuote(path: string): string {
  if (/[^a-zA-Z0-9_./:@~=-]/.test(path)) {
    return `'${path.replace(/'/g, "'\\''")}'`;
  }
  return path;
}

interface OverlayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface CellSize {
  width: number;
  height: number;
  padding: number;
}

/** Sidecar debug info for footer display. */
export interface SidecarInfo {
  /** Lifecycle: init → creating → ready */
  phase: "init" | "creating" | "ready";
  /** Whether the GPU surface is showing through (not behind webview) */
  focused: boolean;
}

interface SidecarTerminalProps {
  id: string;
  sessionId: string;
  visible?: boolean;
  /** Called when the shell reports a CWD change (OSC 7). */
  onCwdChange?: (cwd: string) => void;
  /** Called when sidecar debug info changes. */
  onSidecarInfo?: (info: SidecarInfo) => void;
}

// ═══════════════════════════════════════════════════════════════════
// NATIVE OVERLAY LIFECYCLE — READ BEFORE MODIFYING
// See: docs/design/features/native-overlays/README.md
//
// This component renders a native wgpu NSView behind the transparent
// main webview. The lifecycle has subtle timing requirements.
// Common pitfalls:
//
// 1. Event listeners must be registered BEFORE creating the native
//    view (race condition — the view can emit events within ~1ms)
// 2. Delayed hide is required on unmount so the React opaque
//    background paints before the native view disappears
// 3. Mouse position must be checked after sendToBack — mouseenter
//    doesn't fire if the mouse is already over the placeholder
// ═══════════════════════════════════════════════════════════════════
export default function SidecarTerminal({
  id,
  sessionId,
  visible = true,
  onCwdChange,
  onSidecarInfo,
}: SidecarTerminalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lastBoundsRef = useRef("");
  const lastVisibleRef = useRef<boolean | null>(null);
  const createdRef = useRef(false);
  const cellSizeRef = useRef<CellSize | null>(null);
  const isDraggingRef = useRef(false);
  const isScrollbarDraggingRef = useRef(false);
  const selectionStartRef = useRef<{ row: number; col: number } | null>(null);
  const selectedTextRef = useRef("");
  const autoScrollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastMouseXRef = useRef(0);
  const lastMouseYRef = useRef(0);
  const dragStartPixelRef = useRef<{ x: number; y: number } | null>(null);
  const selectionActiveRef = useRef(false);
  const composingRef = useRef(false);
  const [compositionText, setCompositionText] = useState("");
  const [compositionPos, setCompositionPos] = useState<{ x: number; y: number } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const isTabActive = useIsTabActive();
  const tabId = useTabId();
  const paneId = usePaneId();
  const focusedPaneId = useAtomValue(focusedPaneIdAtom);
  const { buildMenu } = useCommonPaneMenu();
  const activeTheme = useAtomValue(activeThemeAtom);
  const terminalTheming = useAtomValue(terminalThemingAtom);
  const keybindingOverrides = useAtomValue(keybindingsAtom);
  const [gpuReady, setGpuReady] = useState(false);
  const setPaneTransparent = usePaneTransparency();
  const { newTab, focusPane } = usePaneActions();
  const handleTerminalHover = useCallback(() => {
    invoke("cmd_set_front_layer", { layer: "terminal" }).catch(() => {});
  }, []);

  // Lift pane opacity when the GPU terminal overlay is ready and visible.
  useEffect(() => {
    setPaneTransparent(gpuReady && visible);
  }, [gpuReady, visible, setPaneTransparent]);
  const tabParams = useTabParams<{ projectId?: string; resourceId?: string }>();


  // ── Link hover (cmd/alt + mousemove) ──
  const linkModHeldRef = useRef(false);
  const linkHoverUrlRef = useRef<string | null>(null);
  const lastLinkCellRef = useRef("");

  // ── Search ──
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchTotal, setSearchTotal] = useState(0);
  const [searchCurrent, setSearchCurrent] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Track phase for debug info
  const phaseRef = useRef<SidecarInfo["phase"]>("init");

  // Report sidecar info whenever phase or focus state changes
  useEffect(() => {
    const focused = gpuReady && visible;
    onSidecarInfo?.({ phase: phaseRef.current, focused });
  }, [gpuReady, visible, onSidecarInfo]);

  // The wgpu-term-ready listener is registered inside tryCreate() (below)
  // to guarantee it's active BEFORE the viewport is created, avoiding a
  // race where the render thread emits the event before listen() resolves.
  const unlistenReadyRef = useRef<(() => void) | null>(null);

  // ── Listen for CWD changes (OSC 7) from the render thread ──
  useEffect(() => {
    if (!onCwdChange) return;
    const unlistenPromise = listen<string>(`wgpu-term-cwd:${id}`, (event) => {
      onCwdChange(event.payload);
    });
    return () => {
      unlistenPromise
        .then((fn) => { try { fn(); } catch { /* stale eventId */ } })
        .catch(() => {});
    };
  }, [id, onCwdChange]);

  // ── Sync app theme → GPU terminal colors ──
  // Uses gpuReady (state) instead of createdRef so the effect re-runs
  // when the overlay finishes initialising on first mount.
  useEffect(() => {
    if (!gpuReady) return;
    // Always sync bg to match the app theme
    const isDark = !document.documentElement.classList.contains("light");
    const bg = getTerminalBg();

    if (terminalTheming) {
      // Full theming: bg + monochromatic fg/cursor/selection
      const fg = isDark ? cssVarToHex("--foreground") : cssVarToHex("--background");
      const cursor = fg;
      const selection = cssVarToHex("--selection");
      invoke("cmd_wgpu_term_set_theme", { id, bg, fg, cursor, selection }).catch(
        (e) => console.warn("[SidecarTerminal] set_theme:", e)
      );
    } else {
      // Standard colorful ANSI palette with theme-matched bg
      invoke("cmd_wgpu_term_set_bg", { id, bg }).catch(
        (e) => console.warn("[SidecarTerminal] set_bg:", e)
      );
    }
  }, [id, activeTheme, terminalTheming, gpuReady]);

  // ── Clipboard helpers ──
  // Fetch selected text from the render thread and cache it.
  const fetchSelectedText = useCallback(async (): Promise<string> => {
    try {
      const text = await invoke<string>("cmd_wgpu_term_copy", { id });
      if (text) selectedTextRef.current = text;
      return text || "";
    } catch {
      return "";
    }
  }, [id]);

  const copyToClipboard = useCallback(async (text: string): Promise<boolean> => {
    if (!text) return false;
    try {
      await invoke("cmd_clipboard_copy_text", { text });
      window.dispatchEvent(new CustomEvent("rp:clipboard-copy", { detail: text }));
      return true;
    } catch {
      return false;
    }
  }, []);

  const pasteFromClipboard = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        invoke("cmd_wgpu_term_input", {
          id,
          key: text,
          code: "Paste",
          mods: { ctrl: false, alt: false, shift: false, meta: false },
        }).catch(() => {});
      }
    } catch {}
  }, [id]);

  // ── Focus helper: always focus the hidden textarea ──
  const focusInput = useCallback(() => {
    textareaRef.current?.focus();
  }, []);

  // ── IME composition handlers ──
  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
    // Query cursor position from the render thread to position the overlay
    invoke<{ row: number; col: number }>("cmd_wgpu_term_get_cursor_pos", { id })
      .then((cursor) => {
        const cs = cellSizeRef.current;
        if (!cs) return;
        // Cell sizes are already in CSS pixels
        setCompositionPos({
          x: cs.padding + cursor.col * cs.width,
          y: cs.padding + cursor.row * cs.height,
        });
      })
      .catch(() => {
        // Fallback: bottom-left
        setCompositionPos(null);
      });
  }, [id]);

  const handleCompositionUpdate = useCallback(
    (e: React.CompositionEvent) => {
      setCompositionText(e.data || "");
    },
    []
  );

  const handleCompositionEnd = useCallback(
    (e: React.CompositionEvent) => {
      composingRef.current = false;
      setCompositionText("");
      setCompositionPos(null);
      const text = e.data;
      if (text && createdRef.current) {
        invoke("cmd_wgpu_term_commit_text", { id, text }).catch(() => {});
      }
      // Clear textarea so it doesn't accumulate composed text
      if (textareaRef.current) {
        textareaRef.current.value = "";
      }
    },
    [id]
  );

  // Forward regular (non-IME) text from the hidden textarea to the PTY.
  // Regular printable characters are NOT sent via handleKeyDown — they enter
  // the textarea naturally, and this handler forwards them.  This ensures IME
  // works: compositionstart fires BEFORE the input event, so composingRef is
  // already true and we skip sending intermediate composition text.
  const handleTextareaInput = useCallback(() => {
    if (composingRef.current) return;
    if (!textareaRef.current) return;
    const text = textareaRef.current.value;
    textareaRef.current.value = "";
    if (text && createdRef.current) {
      invoke("cmd_wgpu_term_commit_text", { id, text }).catch(() => {});
    }
  }, [id]);

  // ── Search handlers ──
  const doSearch = useCallback((query: string) => {
    if (!createdRef.current) return;
    if (!query) {
      invoke("cmd_wgpu_term_search_clear", { id }).catch(() => {});
      setSearchTotal(0);
      setSearchCurrent(0);
      return;
    }
    invoke<{ total: number; current: number }>("cmd_wgpu_term_search", { id, query })
      .then((r) => { setSearchTotal(r.total); setSearchCurrent(r.current); })
      .catch(() => {});
  }, [id]);

  const handleSearchInput = useCallback((value: string) => {
    setSearchQuery(value);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => doSearch(value), 150);
  }, [doSearch]);

  const handleSearchNext = useCallback(() => {
    if (!createdRef.current) return;
    invoke<{ total: number; current: number }>("cmd_wgpu_term_search_next", { id })
      .then((r) => { setSearchTotal(r.total); setSearchCurrent(r.current); })
      .catch(() => {});
  }, [id]);

  const handleSearchPrev = useCallback(() => {
    if (!createdRef.current) return;
    invoke<{ total: number; current: number }>("cmd_wgpu_term_search_prev", { id })
      .then((r) => { setSearchTotal(r.total); setSearchCurrent(r.current); })
      .catch(() => {});
  }, [id]);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery("");
    setSearchTotal(0);
    setSearchCurrent(0);
    invoke("cmd_wgpu_term_search_clear", { id }).catch(() => {});
    textareaRef.current?.focus();
  }, [id]);

  // ── Keyboard input → PTY ──
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!createdRef.current) return;

      // Skip IME keystrokes — let the composition system handle them
      if (e.nativeEvent.isComposing || e.key === "Process") {
        return;
      }

      // Allow Cmd+Q (quit), Cmd+W (close window), and dev tools
      if (e.metaKey && (e.key === "q" || e.key === "w")) {
        return;
      }

      // Cmd+C → copy only (never SIGINT). Ctrl+C for SIGINT goes through
      // the general handler below. (Fallback for platforms where native menu
      // doesn't intercept — onCopy is primary on macOS.)
      if (e.metaKey && e.key === "c") {
        // Use cached text first (set on mouseUp), then fetch fresh as fallback
        if (selectedTextRef.current) {
          copyToClipboard(selectedTextRef.current);
        } else {
          fetchSelectedText().then(copyToClipboard);
        }
        e.preventDefault();
        return;
      }

      // Cmd+X → copy selection (cut = copy in terminal context)
      if (e.metaKey && e.key === "x") {
        if (selectedTextRef.current) {
          copyToClipboard(selectedTextRef.current);
        } else {
          fetchSelectedText().then(copyToClipboard);
        }
        e.preventDefault();
        return;
      }

      // Cmd+V → let native paste event fire (handled by onPaste handler).
      // Don't preventDefault so the paste DOM event triggers with clipboardData.
      if (e.metaKey && e.key === "v") {
        return;
      }

      // Cmd+F → toggle search bar
      if (e.metaKey && e.key === "f") {
        e.preventDefault();
        if (searchOpen) {
          closeSearch();
        } else {
          setSearchOpen(true);
        }
        return;
      }

      // Let global shortcuts (split pane, toggle sidebar, etc.) bubble up
      // instead of being swallowed by the terminal.
      const nativeEvent = e.nativeEvent;
      for (const def of SHORTCUT_DEFS) {
        const combo = getEffectiveCombo(def.id, keybindingOverrides);
        if (eventMatchesCombo(nativeEvent, combo)) return;
      }

      // Keys that need special escape-sequence encoding via key_to_bytes
      // (Ctrl+*, Alt+*, or named special keys) go through cmd_wgpu_term_input.
      const isSpecial = e.ctrlKey || e.altKey || TERMINAL_SPECIAL_KEYS.has(e.key);

      if (isSpecial) {
        invoke("cmd_wgpu_term_input", {
          id,
          key: e.key,
          code: e.code,
          mods: {
            ctrl: e.ctrlKey,
            alt: e.altKey,
            shift: e.shiftKey,
            meta: e.metaKey,
          },
        }).catch((err) => console.error("[SidecarTerminal] input error:", err));
        e.preventDefault();
        return;
      }

      // Modifier-only / dead keys — ignore (no PTY output)
      if (MODIFIER_ONLY_KEYS.has(e.key)) return;

      // Regular printable characters: let them enter the hidden textarea.
      // The textarea's `input` event handler will forward them to the PTY.
      // This ensures IME works: compositionstart fires BEFORE the input event,
      // so composingRef is true and the input handler correctly skips sending.
    },
    [id, fetchSelectedText, copyToClipboard, searchOpen, closeSearch, keybindingOverrides]
  );

  // ── Copy/Cut DOM events (primary handler on macOS) ──
  // On macOS, the native Edit menu intercepts Cmd+C/X before keydown reaches
  // the webview. The menu sends copy:/cut: to the first responder, which fires
  // these DOM events. We use the native Tauri clipboard command (NSPasteboard)
  // because e.clipboardData.setData() and navigator.clipboard.writeText() are
  // unreliable in WKWebView (transient activation, permission issues).
  const handleCopy = useCallback(
    (e: React.ClipboardEvent) => {
      if (!createdRef.current) return;
      e.preventDefault();
      const text = selectedTextRef.current;
      if (text) {
        copyToClipboard(text);
      } else {
        fetchSelectedText().then(copyToClipboard);
      }
    },
    [fetchSelectedText, copyToClipboard]
  );

  const handleCut = useCallback(
    (e: React.ClipboardEvent) => {
      if (!createdRef.current) return;
      e.preventDefault();
      const text = selectedTextRef.current;
      if (text) {
        copyToClipboard(text);
      } else {
        fetchSelectedText().then(copyToClipboard);
      }
    },
    [fetchSelectedText, copyToClipboard]
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      if (!createdRef.current) return;

      const text = e.clipboardData?.getData("text");
      if (text) {
        invoke("cmd_wgpu_term_input", {
          id,
          key: text,
          code: "Paste",
          mods: { ctrl: false, alt: false, shift: false, meta: false },
        }).catch(() => {});
      }
      e.preventDefault();
    },
    [id]
  );

  // ── Mouse → cell coordinate conversion ──
  // Cell sizes from Rust are already in CSS pixels (divided by DPR on the Rust side),
  // so we work entirely in CSS coordinates — no DPR multiplication needed.
  const pixelToCell = useCallback(
    (e: React.MouseEvent): { row: number; col: number } | null => {
      const el = ref.current;
      const cs = cellSizeRef.current;
      if (!el || !cs || cs.width === 0 || cs.height === 0) return null;
      const rect = el.getBoundingClientRect();
      const localX = e.clientX - rect.left - cs.padding;
      const localY = e.clientY - rect.top - cs.padding;
      return {
        col: Math.max(0, Math.floor(localX / cs.width)),
        row: Math.max(0, Math.floor(localY / cs.height)),
      };
    },
    []
  );

  // ── Scroll wheel → scrollback ──
  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      if (!createdRef.current) return;
      const lines = Math.sign(e.deltaY) * 3;
      // Positive deltaY = scroll down in browser = scroll up in terminal history
      invoke("cmd_wgpu_term_scroll", { id, delta: -lines }).catch(() => {});
    },
    [id]
  );

  // ── Mouse selection ──
  // ── Scrollbar drag: convert Y position to normalized scroll position ──
  const scrollbarDragMove = useCallback(
    (clientY: number) => {
      const el = ref.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      // Clamp to [0, 1] — 0 = top of div (oldest history), 1 = bottom of div (live)
      const yFraction = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      // Rust expects 0.0 = top of history, 1.0 = bottom (live)
      // Top of div = oldest = 0.0, bottom of div = live = 1.0 → same mapping
      invoke("cmd_wgpu_term_scroll_to", { id, position: yFraction }).catch(() => {});
    },
    [id]
  );

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (!createdRef.current || e.button !== 0) return;

      // Always refocus the hidden textarea on click so keyboard input works
      focusInput();

      // Close context menu on left click
      setCtxMenu(null);

      // Link click: if cmd/alt held and a link is highlighted, open it
      if ((e.metaKey || e.altKey) && linkHoverUrlRef.current) {
        e.preventDefault();
        const url = linkHoverUrlRef.current;
        const projectId = tabParams.projectId;
        if (projectId) {
          const sid = crypto.randomUUID();
          if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("ftp://") || url.startsWith("file://")) {
            // URL → open in browser tab
            invoke("cmd_appcache_set", { namespace: "tab_seed", key: `browser:${sid}`, value: url }).catch(() => {});
            newTab(`/tab/project/${projectId}/browser/${sid}`, { title: "Browser", skipDedup: true });
          } else {
            // File/directory path → open in file navigator, seeded to that path
            // Determine the directory to navigate to (strip filename if it looks like a file)
            const isLikelyFile = /\.[a-zA-Z0-9]+$/.test(url) && !url.endsWith("/");
            const dir = isLikelyFile ? url.replace(/\/[^/]+$/, "") : url;
            // Build ancestor chain for expandedFolders so the tree opens expanded
            const parts = dir.split("/").filter(Boolean);
            const ancestors: string[] = [];
            for (let i = 1; i <= parts.length; i++) {
              ancestors.push("/" + parts.slice(0, i).join("/"));
            }
            invoke("cmd_appcache_set", {
              namespace: "tab_seed",
              key: `home-files:${sid}`,
              value: JSON.stringify({ expandedFolders: ancestors, activeFolderId: dir }),
            }).catch(() => {});
            newTab(`/tab/project/${projectId}/files/${sid}`, { title: "Files", skipDedup: true });
          }
        }
        // Clear hover state after click
        linkHoverUrlRef.current = null;
        lastLinkCellRef.current = "";
        invoke("cmd_wgpu_term_link_clear", { id }).catch(() => {});
        if (ref.current) ref.current.style.cursor = "";
        return;
      }

      // Detect click on scrollbar region (right 12px, matching GPU scrollbar width + margin)
      const el = ref.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        if (e.clientX >= rect.right - 12) {
          e.preventDefault();
          isScrollbarDraggingRef.current = true;
          scrollbarDragMove(e.clientY);
          return;
        }
      }

      const cell = pixelToCell(e);
      if (!cell) return;

      isDraggingRef.current = true;
      selectionStartRef.current = cell;
      selectedTextRef.current = "";
      dragStartPixelRef.current = { x: e.clientX, y: e.clientY };
      selectionActiveRef.current = false;

      // Don't call cmd_wgpu_term_start_selection yet — wait until mouse
      // moves beyond a tolerance threshold to avoid accidental 1-char
      // selections on plain clicks.
    },
    [id, pixelToCell, scrollbarDragMove, newTab, tabParams.projectId]
  );

  // ── Auto-scroll while dragging past top/bottom edge ──
  const stopAutoScroll = useCallback(() => {
    if (autoScrollTimerRef.current) {
      clearInterval(autoScrollTimerRef.current);
      autoScrollTimerRef.current = null;
    }
  }, []);

  const startAutoScroll = useCallback(
    (direction: "up" | "down") => {
      stopAutoScroll();
      const delta = direction === "up" ? 2 : -2;
      autoScrollTimerRef.current = setInterval(() => {
        if (!isDraggingRef.current || !selectionStartRef.current) {
          stopAutoScroll();
          return;
        }
        // Scroll and extend selection atomically on the Rust side.
        // The render thread preserves the absolute start anchor and
        // extends the end to the edge row after scrolling.
        invoke("cmd_wgpu_term_scroll_extend_selection", {
          id,
          delta,
          direction,
        }).catch(() => {});
      }, 50);
    },
    [id, stopAutoScroll]
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      // Scrollbar drag takes priority
      if (isScrollbarDraggingRef.current) {
        scrollbarDragMove(e.clientY);
        return;
      }

      // Link hover: when cmd/alt is held, detect URLs under cursor
      if (linkModHeldRef.current && !isDraggingRef.current && createdRef.current) {
        const cell = pixelToCell(e);
        if (cell) {
          const key = `${cell.row},${cell.col}`;
          if (key !== lastLinkCellRef.current) {
            lastLinkCellRef.current = key;
            invoke<string | null>("cmd_wgpu_term_link_hover", {
              id,
              row: cell.row,
              col: cell.col,
            })
              .then((url) => {
                linkHoverUrlRef.current = url ?? null;
                if (ref.current) {
                  ref.current.style.cursor = url ? "pointer" : "";
                }
              })
              .catch(() => {});
          }
        }
        return;
      }

      if (!isDraggingRef.current || !selectionStartRef.current) return;

      lastMouseXRef.current = e.clientX;
      lastMouseYRef.current = e.clientY;

      // Require a minimum drag distance before starting selection to
      // prevent accidental 1-char selections on plain clicks.
      const DRAG_THRESHOLD = 5; // px
      if (!selectionActiveRef.current && dragStartPixelRef.current) {
        const dx = e.clientX - dragStartPixelRef.current.x;
        const dy = e.clientY - dragStartPixelRef.current.y;
        if (dx * dx + dy * dy < DRAG_THRESHOLD * DRAG_THRESHOLD) return;
        // Threshold exceeded — anchor selection at the original mousedown
        // cell so the selection starts exactly where the user pressed,
        // not where the cursor is now (which would skip characters).
        const start = selectionStartRef.current;
        invoke("cmd_wgpu_term_start_selection", { id, row: start.row, col: start.col }).catch(() => {});
        selectionActiveRef.current = true;
        // Don't extend yet on this move event — the next mousemove will
        // extend naturally, giving a clean 1-char minimum selection.
        return;
      }

      const el = ref.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();

      // Auto-scroll when dragging near or past top/bottom edge
      const edgeZone = 24; // px from edge to trigger auto-scroll
      if (e.clientY < rect.top + edgeZone) {
        startAutoScroll("up");
        return;
      }
      if (e.clientY > rect.bottom - edgeZone) {
        startAutoScroll("down");
        return;
      }

      // Mouse is inside bounds — stop any auto-scroll
      stopAutoScroll();

      const cell = pixelToCell(e);
      if (!cell) return;

      // Extend from the absolute anchor stored on mousedown — the Rust
      // side converts only the end point from viewport-relative, keeping
      // the start fixed even when the viewport has scrolled.
      invoke("cmd_wgpu_term_extend_selection", {
        id,
        endRow: cell.row,
        endCol: cell.col,
      }).catch(() => {});
    },
    [id, pixelToCell, scrollbarDragMove, startAutoScroll, stopAutoScroll]
  );

  const handleMouseUp = useCallback(() => {
    stopAutoScroll();
    if (isScrollbarDraggingRef.current) {
      isScrollbarDraggingRef.current = false;
      return;
    }
    const wasDragging = isDraggingRef.current;
    const wasSelecting = selectionActiveRef.current;
    isDraggingRef.current = false;
    selectionActiveRef.current = false;
    dragStartPixelRef.current = null;
    if (wasDragging && wasSelecting && selectionStartRef.current) {
      // Cache the selected text so Cmd+C can use it synchronously
      fetchSelectedText();
    } else if (wasDragging && !wasSelecting) {
      // Plain click (didn't exceed drag threshold) — clear any existing selection
      invoke("cmd_wgpu_term_clear_selection", { id }).catch(() => {});
      selectedTextRef.current = "";
    }
  }, [fetchSelectedText, stopAutoScroll]);

  // ── Right-click context menu ──
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation(); // Prevent PaneContent's default context menu
      const dismiss = () => setCtxMenu(null);
      const terminalItems = [
        {
          label: "Copy",
          icon: Copy,
          shortcut: "⌘C",
          onAction: () => {
            if (selectedTextRef.current) {
              copyToClipboard(selectedTextRef.current);
            } else {
              fetchSelectedText().then(copyToClipboard);
            }
            dismiss();
          },
        },
        {
          label: "Paste",
          icon: ClipboardPaste,
          shortcut: "⌘V",
          onAction: () => {
            pasteFromClipboard();
            dismiss();
          },
        },
        { label: "", separator: true },
        {
          label: "Clear",
          icon: Trash2,
          shortcut: "⌘K",
          onAction: () => {
            if (sessionId) {
              invoke("cmd_pty_write", { id: sessionId, data: "clear\n" }).catch(() => {});
            }
            dismiss();
          },
        },
        {
          label: "To Bottom",
          icon: ArrowDownToLine,
          onAction: () => {
            invoke("cmd_wgpu_term_scroll_to", { id, position: 1.0 }).catch(() => {});
            dismiss();
          },
        },
      ];
      setCtxMenu({
        x: e.clientX,
        y: e.clientY,
        items: buildMenu(dismiss, terminalItems),
      });
    },
    [fetchSelectedText, copyToClipboard, pasteFromClipboard, buildMenu]
  );

  // ── Core: sync bounds to native CALayer overlay ──
  // In the single-surface architecture, the NSView fills the same area as
  // the webview, so CSS coordinates from getBoundingClientRect() map directly
  // to surface coordinates (no content offset needed).
  const syncBounds = useCallback(() => {
    const el = ref.current;
    if (!el || !createdRef.current) return;

    const rect = el.getBoundingClientRect();
    // Skip zero bounds — element is hidden (display:none from tab switch).
    // Sending zero bounds would trigger a PTY resize to 0x0, and when the
    // tab is shown again the resize back to real dimensions sends SIGWINCH,
    // causing the shell to redraw and lose scrollback history.
    if (rect.width < 1 || rect.height < 1) return;

    const bounds: OverlayBounds = {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };

    const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
    if (key === lastBoundsRef.current) return;
    lastBoundsRef.current = key;

    invoke("cmd_wgpu_term_set_bounds", { id, bounds }).catch((e) =>
      console.error("[SidecarTerminal] set_bounds:", e)
    );
  }, [id]);

  // ── Core: sync visibility to native CALayer overlay ──
  const syncVisibility = useCallback(
    (isVisible: boolean) => {
      if (!createdRef.current) return;
      if (lastVisibleRef.current === isVisible) return;
      lastVisibleRef.current = isVisible;

      if (isVisible) {
        invoke("cmd_wgpu_term_show", { id }).catch((e) =>
          console.error("[SidecarTerminal] show:", e)
        );
        syncBounds();
      } else {
        // Don't touch the atom here — syncVisibility fires on tab switches
        // (IntersectionObserver detects display:none), not just unmount.
        // The atom is only cleaned up in killSessionForTab.
        invoke("cmd_wgpu_term_hide", { id }).catch(() => {});
      }
    },
    [id, syncBounds]
  );

  // ── Comprehensive observer (shared hook — see useNativeOverlayObserver.ts) ──
  useNativeOverlayObserver({
    ref,
    syncBounds,
    syncVisibility,
    visible,
    createdRef,
  });

  // ── Create overlay on mount ──
  useEffect(() => {
    const el = ref.current;
    if (!el || createdRef.current) return;

    let cancelled = false;

    const tryCreate = async () => {
      if (cancelled) return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        // Layout not ready — try again next frame
        requestAnimationFrame(tryCreate);
        return;
      }

      // Register listener BEFORE creating the viewport. The render thread
      // can emit wgpu-term-ready within ~1ms of creation; awaiting listen()
      // here guarantees the handler is active before the event can fire.
      // The listener is NOT cleaned up in this effect's cleanup — it must
      // survive `visible` dep changes. Cleanup is handled by a separate
      // effect (on id change / unmount) and by self-removal on fire.
      if (!unlistenReadyRef.current) {
        // Listen for diagnostic info from render thread
        listen("wgpu-term-diag", (e: any) => {
          console.log("[SidecarTerminal] DIAG:", e.payload);
        });
        const unlisten = await listen(`wgpu-term-ready:${id}`, () => {
          phaseRef.current = "ready";
          setGpuReady(true);
          // Self-cleanup: no need to keep listening after ready
          if (unlistenReadyRef.current) {
            try { unlistenReadyRef.current(); } catch { /* stale eventId */ }
            unlistenReadyRef.current = null;
          }
        });
        if (cancelled) {
          try { unlisten(); } catch { /* stale eventId */ }
          return;
        }
        unlistenReadyRef.current = unlisten;
      }

      // In the single-surface architecture, CSS coords map directly to the
      // surface — no content offset needed (the NSView fills the contentView).
      const bounds: OverlayBounds = {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      };

      createdRef.current = true;
      lastBoundsRef.current = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
      // Don't set lastVisibleRef here — it's set after creation succeeds
      // so the deferred syncVisibility call isn't blocked by the guard.
      phaseRef.current = "creating";
      onSidecarInfo?.({ phase: "creating", focused: false });

      try {
        await invoke("cmd_wgpu_term_create", {
          id,
          sessionId,
          bounds,
          bg: getTerminalBg(),
        });
        console.log("[SidecarTerminal] create success:", id);

        // Ensure the overlay is visible after creation. During place switches,
        // a stale cmd_wgpu_term_hide from the old component's cleanup can
        // arrive at Rust after our create (especially for the rightmost pane
        // whose effects run later). Reset the guard and explicitly show on
        // the next frame so we re-assert visibility after any pending hides.
        lastVisibleRef.current = null;
        if (visible && !cancelled) {
          requestAnimationFrame(() => {
            if (cancelled || !createdRef.current) return;
            syncVisibility(true);
          });
        }

        // Focus the hidden textarea so keyboard events (incl. IME) work.
        // Skip if another terminal textarea already has focus (e.g. during
        // place restore where the focused pane's terminal should keep focus).
        const otherTermFocused = document.activeElement?.tagName === "TEXTAREA"
          && document.activeElement !== textareaRef.current
          && document.activeElement.closest("[data-sidecar-term-id]");
        if (!otherTermFocused) {
          focusInput();
        }

        // Query cell size for mouse→cell mapping
        invoke<CellSize>("cmd_wgpu_term_get_cell_size", { id })
          .then((size) => {
            cellSizeRef.current = size;
          })
          .catch(() => {});
      } catch (e) {
        console.error("[SidecarTerminal] create error:", e);
        createdRef.current = false;
      }
    };

    // Try creating immediately — viewport creation is instant (~1ms) in the
    // single-surface architecture. Fall back to rAF only if layout isn't ready.
    tryCreate();

    return () => {
      cancelled = true;
      // NOTE: Do NOT clean up unlistenReadyRef here. This effect's deps
      // include `visible` (via React Compiler), so dep changes would kill
      // the listener. The listener must survive to catch wgpu-term-ready
      // after the creation effect re-runs as a no-op (createdRef is true).
      // Listener cleanup is handled by the dedicated effect below and by
      // the listener's self-removal on fire.
    };
  }, [id, sessionId, visible]);

  // ── Cleanup wgpu-term-ready listener on id change or unmount ──
  // Separated from the creation effect so the listener survives `visible`
  // dep changes (which cause the creation effect to re-run as a no-op).
  useEffect(() => {
    return () => {
      if (unlistenReadyRef.current) {
        try { unlistenReadyRef.current(); } catch { /* stale eventId */ }
        unlistenReadyRef.current = null;
      }
    };
  }, [id]);

  // ── Prop-driven visibility ──
  useEffect(() => {
    syncVisibility(visible);
  }, [visible, syncVisibility]);

  // ── Place-switch flag: skip the unmount hide delay ──
  // During place switches the entire layout tree swaps — the 100ms delay
  // designed for single-tab switches causes old overlays to linger. This
  // flag makes the unmount cleanup hide immediately so there's no gap.
  const placeSwitchingRef = useRef(false);
  useEffect(() => {
    const unlistenWill = listen("place-will-switch", () => {
      placeSwitchingRef.current = true;
    });
    const unlistenDid = listen("place-did-switch", () => {
      placeSwitchingRef.current = false;
    });
    return () => {
      unlistenWill
        .then((fn) => { try { fn(); } catch { /* stale eventId */ } })
        .catch(() => {});
      unlistenDid
        .then((fn) => { try { fn(); } catch { /* stale eventId */ } })
        .catch(() => {});
    };
  }, []);

  // ── Global mouseup listener for selection (handles mouse leaving the div) ──
  useEffect(() => {
    const onMouseUp = () => {
      isDraggingRef.current = false;
      selectionActiveRef.current = false;
      dragStartPixelRef.current = null;
      isScrollbarDraggingRef.current = false;
      if (autoScrollTimerRef.current) {
        clearInterval(autoScrollTimerRef.current);
        autoScrollTimerRef.current = null;
      }
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, []);

  // ── Link hover: track cmd/alt modifier keys globally ──
  useEffect(() => {
    const updateModifier = (e: KeyboardEvent) => {
      const held = e.metaKey || e.altKey;
      if (held !== linkModHeldRef.current) {
        linkModHeldRef.current = held;
        if (!held && createdRef.current) {
          // Modifier released — clear link highlight
          linkHoverUrlRef.current = null;
          lastLinkCellRef.current = "";
          invoke("cmd_wgpu_term_link_clear", { id }).catch(() => {});
          if (ref.current) ref.current.style.cursor = "";
        }
      }
    };
    // Also clear on window blur (cmd+tab away)
    const onBlur = () => {
      if (linkModHeldRef.current) {
        linkModHeldRef.current = false;
        linkHoverUrlRef.current = null;
        lastLinkCellRef.current = "";
        if (createdRef.current) {
          invoke("cmd_wgpu_term_link_clear", { id }).catch(() => {});
        }
        if (ref.current) ref.current.style.cursor = "";
      }
    };
    window.addEventListener("keydown", updateModifier);
    window.addEventListener("keyup", updateModifier);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", updateModifier);
      window.removeEventListener("keyup", updateModifier);
      window.removeEventListener("blur", onBlur);
    };
  }, [id]);

  // ── Hide on unmount (preserve render thread + model state) ──
  // The overlay is kept alive so remounting restores previous content.
  // Actual destruction happens via killSessionForTab (explicit tab close).
  useEffect(() => {
    return () => {
      if (createdRef.current) {
        if (placeSwitchingRef.current) {
          // Place switch: hide immediately so old overlays don't linger.
          invoke("cmd_wgpu_term_hide", { id }).catch(() => {});
        } else {
          // Mark as not-visible at cleanup entry. If Activity resurrects this
          // component within 100ms, its re-mount will flip lastVisibleRef back
          // to true via syncVisibility(true) and the guard below will skip
          // the stale hide. For a real unmount, the ref stays false and the
          // native overlay is hidden. Without this reset, lastVisibleRef would
          // still carry `true` from the last visible sync and the hide would
          // be wrongly skipped, leaving the terminal on screen forever.
          lastVisibleRef.current = false;
          // Delay so PanelLeaf's opaque bg paints first (macOS: view is behind webview).
          setTimeout(() => {
            if (lastVisibleRef.current === true) return;
            invoke("cmd_wgpu_term_hide", { id }).catch(() => {});
          }, 100);
        }
      }
    };
  }, [id]);

  // ── Focus the textarea when the tab becomes active (tab switch) ──
  // Only steal focus if this terminal's pane is the focused pane,
  // otherwise returning to a place always focuses the rightmost terminal.
  const isPaneFocused = paneId != null && paneId === focusedPaneId;
  useEffect(() => {
    if (isTabActive && isPaneFocused) {
      focusInput();
    }
  }, [isTabActive, isPaneFocused, focusInput]);

  // ── Delayed focus after GPU terminal is ready ──
  // On app restart, the focus effect above fires at mount but the terminal
  // may not be fully initialized. This ensures focus is set once gpuReady
  // becomes true (terminal is rendering and textarea is functional).
  useEffect(() => {
    if (!gpuReady || !isTabActive || !isPaneFocused) return;
    const t1 = setTimeout(() => focusInput(), 50);
    const t2 = setTimeout(() => focusInput(), 200);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [gpuReady, isTabActive, isPaneFocused, focusInput]);

  // ── Sync focus state to GPU terminal (unfocused = dimmed text) ──
  useEffect(() => {
    if (!gpuReady) return;
    const focused = isTabActive && isPaneFocused;
    invoke("cmd_wgpu_term_set_focused", { id, focused });
  }, [id, isTabActive, isPaneFocused, gpuReady]);

  // ── RpTerm tool input: send text to PTY ──
  useEffect(() => {
    if (!isTabActive || !createdRef.current) return;
    function handleToolInput(e: Event) {
      const detail = (e as CustomEvent<{ tool: string; text: string }>).detail;
      if (detail?.tool !== "terminal" || !detail.text) return;
      // Send text as paste, then press Enter
      invoke("cmd_wgpu_term_input", {
        id,
        key: detail.text + "\n",
        code: "Paste",
        mods: { ctrl: false, alt: false, shift: false, meta: false },
      }).catch(() => {});
    }
    window.addEventListener("rp:tool-input", handleToolInput);
    return () => window.removeEventListener("rp:tool-input", handleToolInput);
  }, [isTabActive, id]);

  // ── RpTerm tool key: forward keyboard shortcuts (Ctrl+C, etc.) ──
  useEffect(() => {
    if (!isTabActive || !createdRef.current) return;
    function handleToolKey(e: Event) {
      const detail = (e as CustomEvent<{
        tool: string;
        key: string;
        code: string;
        mods: { ctrl: boolean; alt: boolean; shift: boolean; meta: boolean };
      }>).detail;
      if (detail?.tool !== "terminal") return;
      invoke("cmd_wgpu_term_input", {
        id,
        key: detail.key,
        code: detail.code,
        mods: detail.mods,
      }).catch(() => {});
    }
    window.addEventListener("rp:tool-key", handleToolKey);
    return () => window.removeEventListener("rp:tool-key", handleToolKey);
  }, [isTabActive, id]);

  // ── Auto-focus search input when search bar opens ──
  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  // ── Cleanup search timer on unmount ──
  useEffect(() => {
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, []);

  // ── Drag-and-drop: send file paths as text to PTY ──
  // Handles both Finder/OS drops (Tauri native paths) and in-app navigator
  // drops (via navigatorClipboardAtom descriptor + staged temp files).
  const sendPathsToPty = useCallback(
    (paths: string[]) => {
      if (!paths.length || !createdRef.current) return;
      const text = paths.map(shellQuote).join(" ");
      invoke("cmd_wgpu_term_input", {
        id,
        key: text,
        code: "Paste",
        mods: { ctrl: false, alt: false, shift: false, meta: false },
      }).catch(() => {});
    },
    [id],
  );

  // Tauri native drag-drop (Finder, OS file drops)
  useEffect(() => {
    if (!createdRef.current && !gpuReady) return;

    let cancelled = false;
    let unlisten: (() => void) | undefined;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (cancelled || !createdRef.current) return;
        if (event.payload.type !== "drop") return;

        // Check if drop landed on this terminal
        const el = ref.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const { x, y } = event.payload.position;
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;

        const droppedPaths = event.payload.paths;
        if (droppedPaths.length > 0) {
          // Finder/OS drop — paths come directly from Tauri
          sendPathsToPty(droppedPaths);
          return;
        }

        // In-app navigator drop — check the descriptor atom
        const store = getDefaultStore();
        const descriptor = store.get(navigatorClipboardAtom);
        if (!descriptor) return;

        if (descriptor.sourceType === "local") {
          // Local file navigator: item.id is the full path
          sendPathsToPty(descriptor.items.map((item) => item.id));
        } else {
          // Remote (FTP/WP/S3): staged temp files are on the OS clipboard
          readFilesFromClipboard()
            .then((tempPaths) => {
              if (tempPaths.length > 0) {
                sendPathsToPty(tempPaths);
              }
            })
            .catch(() => {});
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [gpuReady, sendPathsToPty]);

  // HTML5 drag-over: allow drops on the terminal div (required for in-app drags)
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }, []);

  // HTML5 drop: handle in-app navigator drags that don't trigger Tauri native events
  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      if (!createdRef.current) return;

      const store = getDefaultStore();
      const descriptor = store.get(navigatorClipboardAtom);
      if (!descriptor) return;

      if (descriptor.sourceType === "local") {
        sendPathsToPty(descriptor.items.map((item) => item.id));
      } else {
        readFilesFromClipboard()
          .then((tempPaths) => {
            if (tempPaths.length > 0) {
              sendPathsToPty(tempPaths);
            }
          })
          .catch(() => {});
      }
    },
    [sendPathsToPty],
  );

  // ── RpTerm tool commands: clear, kill ──
  useEffect(() => {
    if (!isTabActive || !createdRef.current) return;
    function handleToolCommand(e: Event) {
      const detail = (e as CustomEvent<{ tool: string; command: string }>).detail;
      if (detail?.tool !== "terminal") return;
      switch (detail.command) {
        case "clear":
          invoke("cmd_wgpu_term_input", {
            id,
            key: "clear\n",
            code: "Paste",
            mods: { ctrl: false, alt: false, shift: false, meta: false },
          }).catch(() => {});
          break;
        case "kill":
          invoke("cmd_pty_kill", { id: sessionId }).catch(() => {});
          break;
      }
    }
    window.addEventListener("rp:tool-command", handleToolCommand);
    return () => window.removeEventListener("rp:tool-command", handleToolCommand);
  }, [isTabActive, id, sessionId]);

  return (
    <ClickThrough
      active={visible && isTabActive && isPaneFocused}
      layer="terminal"
      nativeInput={true}
      captureWhenInactive={visible && isTabActive && !isPaneFocused}
      onCapture={() => { if (paneId) focusPane(paneId); focusInput(); }}
      onHover={handleTerminalHover}
      className="w-full h-full"
    >
    <DOMCutout active={visible && isTabActive} className="w-full h-full">
      <div
        ref={ref}
        tabIndex={0}
        onFocus={(e) => {
          if (e.target === ref.current) {
            textareaRef.current?.focus();
          }
        }}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onContextMenu={handleContextMenu}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        className="w-full h-full outline-none relative"
        data-sidecar-term-id={id}
        data-native-overlay={id}
      >
        {/* Search bar */}
        {searchOpen && (
          <div
            className="comp-sidecar-terminal__search absolute top-0 right-0 z-50 flex items-center gap-1.5 px-2 bg-background/95 border border-border/50 rounded-bl-md"
            style={{ height: 'var(--toolbar-height)' }}
          >
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              autoFocus
              onChange={(e) => handleSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  closeSearch();
                } else if (e.key === "Enter" && e.shiftKey) {
                  e.preventDefault();
                  handleSearchPrev();
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  handleSearchNext();
                }
              }}
              placeholder="Search..."
              className="comp-sidecar-terminal__search-input w-36 bg-transparent outline-none placeholder:opacity-70"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
            />
            {searchQuery && (
              <span className="comp-sidecar-terminal__search-count opacity-70 whitespace-nowrap">
                {searchTotal > 0 ? `${searchCurrent + 1} of ${searchTotal}` : "No results"}
              </span>
            )}
            <button
              onClick={handleSearchPrev}
              disabled={searchTotal === 0}
              className="comp-sidecar-terminal__search-prev w-5 h-5 flex items-center justify-center rounded opacity-70 hover:opacity-100 hover:bg-foreground/[0.08] disabled:opacity-70"
              title="Previous match (Shift+Enter)"
            >
              <ChevronUp size={12} />
            </button>
            <button
              onClick={handleSearchNext}
              disabled={searchTotal === 0}
              className="comp-sidecar-terminal__search-next w-5 h-5 flex items-center justify-center rounded opacity-70 hover:opacity-100 hover:bg-foreground/[0.08] disabled:opacity-70"
              title="Next match (Enter)"
            >
              <ChevronDown size={12} />
            </button>
            <button
              onClick={closeSearch}
              className="comp-sidecar-terminal__search-close w-5 h-5 flex items-center justify-center rounded opacity-70 hover:opacity-100 hover:bg-foreground/[0.08]"
              title="Close (Escape)"
            >
              <X size={12} />
            </button>
          </div>
        )}
        {/* Hidden textarea receives keyboard focus for IME composition support.
            Positioned at top-left, 1×1px, invisible. pointer-events:none so
            clicks pass through to the div for mouse selection. */}
        <textarea
          ref={textareaRef}
          tabIndex={-1}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onKeyDown={handleKeyDown}
          onCompositionStart={handleCompositionStart}
          onCompositionUpdate={handleCompositionUpdate}
          onCompositionEnd={handleCompositionEnd}
          onInput={handleTextareaInput}
          onCopy={handleCopy}
          onCut={handleCut}
          onPaste={handlePaste}
          className="absolute top-0 left-0 w-[1px] h-[1px] opacity-0 pointer-events-none outline-none resize-none overflow-hidden p-0 border-0"
          aria-label="Terminal input"
        />
        {compositionText && (
          <div
            className="absolute px-2 py-0.5 rounded bg-card/95 border border-border text-sm font-mono z-50 pointer-events-none select-none"
            style={compositionPos
              ? { left: compositionPos.x, top: compositionPos.y }
              : { bottom: 8, left: 8 }
            }
          >
            {compositionText}
          </div>
        )}
      </div>
      <ContextMenu state={ctxMenu} onClose={() => setCtxMenu(null)} />
    </DOMCutout>
    </ClickThrough>
  );
}
