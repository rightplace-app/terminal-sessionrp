import { useEffect, useId, useRef, useState, useCallback, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AboveMask } from "@rightplace/ui";
import { useAtomValue } from "jotai";
import { disableClickThroughAtom } from "@rightplace/applet-host-compat/host-stubs";

const IS_WINDOWS = navigator.userAgent.includes("Windows");

// Cross-root disambiguator: region ids key a GLOBAL host-side map, but useId
// is only unique per React root — each applet bundle runs its own root, so
// bare useId collides with the host root's ClickThrough/ClickBlock ids and
// one root's clear/set clobbers another's region.
const REGION_NS = Math.random().toString(36).slice(2, 8);

interface ClickThroughProps {
  children: ReactNode;
  /** When false, click-through is disabled and region is cleared. */
  active?: boolean;
  /** Which native layer to elevate when this region is active.
   *  "browser" (default) or "terminal". Windows only. */
  layer?: "browser" | "terminal";
  /** When false, skip click-through region registration and pointer-events:none.
   *  Use for views that handle input via React (e.g. terminal) but still need
   *  the visibility observer and z-order layer switching. Default true. */
  nativeInput?: boolean;
  /** Called when the element becomes visible (non-zero bounds). */
  onVisible?: () => void;
  /** Called when the element becomes hidden (zero bounds / display:none). */
  onHidden?: () => void;
  /** When true AND active is false, renders an invisible click-catching layer
   *  above the DOMCutout clip-path (via AboveMask portal). This lets the user
   *  click to focus a native overlay pane even though clip-path blocks normal
   *  React pointer events in the cutout hole. Off by default. */
  captureWhenInactive?: boolean;
  /** Called when the capture layer is clicked (use to focus pane + input). */
  onCapture?: () => void;
  /** Called when mouse enters this region. Use to promote native layer z-order. */
  onHover?: () => void;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Wrapper that registers a click-through region for native overlay views
 * (CEF browser, GPU terminal). When the element is visible, hitTest: on
 * macOS passes clicks through to native views behind the WKWebView.
 * On Windows, SetWindowRgn punches a hole in the main window.
 *
 * Automatically detects visibility changes (display:none, tab switch,
 * view switch) via IntersectionObserver + ResizeObserver and clears
 * the region when hidden. Re-registers when visible again.
 *
 * Calls onVisible/onHidden so the parent can show/hide native views.
 */
export function ClickThrough({
  children,
  active = true,
  layer = "browser",
  nativeInput = true,
  onVisible,
  onHidden,
  captureWhenInactive = false,
  onCapture,
  onHover,
  className,
  style,
}: ClickThroughProps) {
  const disableClickThrough = useAtomValue(disableClickThroughAtom);
  const effectiveActive = active && !disableClickThrough;

  const regionId = `${REGION_NS}-${useId()}`;
  const ref = useRef<HTMLDivElement>(null);
  const activeRef = useRef(effectiveActive);
  activeRef.current = effectiveActive;
  const layerRef = useRef(layer);
  layerRef.current = layer;
  const nativeInputRef = useRef(nativeInput);
  nativeInputRef.current = nativeInput;
  const onVisibleRef = useRef(onVisible);
  onVisibleRef.current = onVisible;
  const onHiddenRef = useRef(onHidden);
  onHiddenRef.current = onHidden;

  // Exposed so the active-change effect can trigger a sync without
  // duplicating the region-registration logic from the main effect.
  const syncRef = useRef<((force?: boolean) => void) | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let lastKey = "";
    let regionActive = false;
    let mountedAt = Date.now();

    const setRegion = (rect: DOMRect) => {
      if (IS_WINDOWS) {
        const dpr = window.devicePixelRatio || 1;
        // Inset by 6px (half the resize handle grab area) so the
        // resize handles at pane edges remain hoverable.
        const inset = 6 * dpr;
        invoke("cmd_set_click_through_region", {
          regionId,
          x: Math.round(rect.x * dpr + inset),
          y: Math.round(rect.y * dpr + inset),
          width: Math.round(rect.width * dpr - inset * 2),
          height: Math.round(rect.height * dpr - inset * 2),
        }).catch(() => {});
      } else {
        invoke("cmd_set_click_through_region", {
          regionId,
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }).catch(() => {});
      }
    };

    const clearRegion = () => {
      if (regionActive) {
        regionActive = false;
        lastKey = "";
        if (nativeInputRef.current) {
          invoke("cmd_set_click_through_region", {
            regionId, x: 0, y: 0, width: 0, height: 0,
          }).catch(() => {});
        }
        // When a non-default layer deactivates, reset to "browser" (default)
        if (IS_WINDOWS && layerRef.current !== "browser") {
          invoke("cmd_set_front_layer", { layer: "browser" }).catch(() => {});
        }
        onHiddenRef.current?.();
      }
    };

    const sync = (force?: boolean) => {
      if (!activeRef.current) {
        clearRegion();
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) {
        clearRegion();
        return;
      }

      // Becoming visible — notify parent and elevate the right native layer.
      // Fires on tab-select / pane-focus (display:none → visible) on both
      // macOS and Windows. Same effect as onHover but without requiring the
      // user to move the mouse into the region first.
      if (!regionActive) {
        invoke("cmd_set_front_layer", { layer: layerRef.current }).catch(() => {});
        onVisibleRef.current?.();
      }

      const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
      if (!force && key === lastKey) return;
      lastKey = key;
      regionActive = true;
      // Only register click-through region for native input views (e.g. CEF browser).
      // Views that handle input via React (e.g. terminal) skip this.
      if (nativeInputRef.current) {
        setRegion(rect);
      }
    };

    const resizeObserver = new ResizeObserver(() => sync());
    resizeObserver.observe(el);

    // IntersectionObserver catches display:none from view/tab switches
    // that ResizeObserver may miss. Hide is debounced (150ms) so transient
    // layout reflows (tab close, pane split) don't permanently hide the view.
    let hideTimer = 0;
    const intersectionObserver = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        clearTimeout(hideTimer);
        sync(true);
      } else {
        // Skip hide events in the first 500ms after mount — the element
        // may report !isIntersecting during initial layout before the
        // browser is even created. Hiding at this point causes a flicker.
        if (Date.now() - mountedAt < 500) return;
        clearTimeout(hideTimer);
        hideTimer = window.setTimeout(() => {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            sync(true);
          } else {
            clearRegion();
          }
        }, 150);
      }
    });
    intersectionObserver.observe(el);

    const onResize = () => sync();
    window.addEventListener("resize", onResize);

    // visibilitychange fires on minimize/restore — IntersectionObserver
    // may not re-trigger on restore, so force a sync to re-show the
    // native view that was hidden during minimize.
    const onVisChange = () => {
      if (document.visibilityState === "visible") sync(true);
    };
    document.addEventListener("visibilitychange", onVisChange);

    const moveUnlisten = getCurrentWindow().onMoved(() => sync(true));

    syncRef.current = sync;

    // Initial sync
    sync();

    return () => {
      syncRef.current = null;
      clearTimeout(hideTimer);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisChange);
      moveUnlisten.then((fn) => fn());
      clearRegion();
    };
  }, [regionId]);

  // Re-sync when active changes.
  // When active transitions false→true (e.g. CefBrowser ready fires after mount),
  // neither ResizeObserver nor IntersectionObserver fires because the element
  // didn't change size or intersection. Force a sync so the region is registered
  // immediately rather than waiting for the next resize.
  useEffect(() => {
    if (effectiveActive) {
      syncRef.current?.(true);
    } else {
      if (nativeInput) {
        invoke("cmd_set_click_through_region", {
          regionId, x: 0, y: 0, width: 0, height: 0,
        }).catch(() => {});
      }
      onHiddenRef.current?.();
    }
  }, [effectiveActive, regionId, nativeInput]);

  // ── Focus-capture layer ──
  // When captureWhenInactive is true and active is false, render an invisible
  // div above the DOMCutout clip-path (via AboveMask). This catches the first
  // click so the pane can be focused, after which ClickThrough activates and
  // native input works normally. Without this, the clip-path blocks all React
  // pointer events in the cutout hole — creating a dead zone.
  const showCapture = captureWhenInactive && !effectiveActive;
  const [captureRect, setCaptureRect] = useState<DOMRect | null>(null);

  // Sync capture rect from the main ref
  useEffect(() => {
    if (!showCapture || !ref.current) { setCaptureRect(null); return; }
    const el = ref.current;
    const sync = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setCaptureRect(r);
      else setCaptureRect(null);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showCapture]);

  const handleCapture = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    requestAnimationFrame(() => onCapture?.());
  }, [onCapture]);

  // ── Hover-detection layer ──
  // Always rendered when the region has non-zero bounds, regardless of
  // active/focus state. Detects mouseenter to promote the native layer
  // (terminal/browser) above the other. Uses AboveMask so it works even
  // when DOMCutout masks the underlying area.
  const [hoverRect, setHoverRect] = useState<DOMRect | null>(null);
  const showHover = !!onHover && effectiveActive;

  useEffect(() => {
    if (!showHover || !ref.current) { setHoverRect(null); return; }
    const el = ref.current;
    const sync = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setHoverRect(r);
      else setHoverRect(null);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [showHover]);

  const handleHover = useCallback(() => {
    onHover?.();
  }, [onHover]);

  return (
    <div
      ref={ref}
      className={`comp-click-through ${className ?? ""}`}
      style={{
        ...style,
        // Windows + nativeInput: pointer-events:none so clicks fall through
        // the SetWindowRgn hole to the native view behind.
        // nativeInput=false: keep pointer-events for React event forwarding.
        // macOS: pointer-events enabled (hitTest: handles passthrough).
        pointerEvents: IS_WINDOWS && nativeInput ? "none" : undefined,
      }}
    >
      {children}
      {showHover && hoverRect && (
        <AboveMask>
          <div
            className="comp-click-through__hover"
            onMouseEnter={handleHover}
            style={{
              position: "fixed",
              left: hoverRect.left,
              top: hoverRect.top,
              width: hoverRect.width,
              height: hoverRect.height,
              pointerEvents: "auto",
            }}
          />
        </AboveMask>
      )}
      {showCapture && captureRect && (
        <AboveMask>
          <div
            className="comp-click-through__capture"
            onMouseDown={handleCapture}
            style={{
              position: "fixed",
              left: captureRect.left,
              top: captureRect.top,
              width: captureRect.width,
              height: captureRect.height,
              pointerEvents: "auto",
              zIndex: 1,
              // Invisible — just catches the click
            }}
          />
        </AboveMask>
      )}
    </div>
  );
}
