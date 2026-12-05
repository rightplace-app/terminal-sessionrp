import { useEffect, type RefObject, type MutableRefObject } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

interface UseNativeOverlayObserverOptions {
  /** Ref to the placeholder div that represents the overlay's position */
  ref: RefObject<HTMLDivElement | null>;
  /** Called when the element's bounds may have changed */
  syncBounds: () => void;
  /** Called when the element's visibility changes */
  syncVisibility: (isVisible: boolean) => void;
  /** Whether the parent considers this overlay visible (prop-driven) */
  visible: boolean;
  /** Ref tracking whether the native overlay has been created yet.
   *  MUST be a ref (not a callback) — React Compiler auto-manages deps
   *  and treats RefObjects as stable, but may incorrectly re-create
   *  effects when a callback wrapper changes reference each render. */
  createdRef: MutableRefObject<boolean>;
}

/**
 * Sets up 6 observation strategies to keep a native overlay's bounds and
 * visibility in sync with its DOM placeholder element. Used by both
 * Browser.tsx (WKWebView) and SidecarTerminal.tsx (wgpu NSView).
 *
 * Strategies:
 * 1. IntersectionObserver — visibility (enters/leaves viewport, display:none, tab switch)
 * 2. ResizeObserver — element size changes
 * 3. Scroll listeners on all scrollable ancestors
 * 4. Window resize listener
 * 5. MutationObserver on all ancestors (style/class changes — sidebar collapse, panel toggle)
 * 6. Polling fallback (500ms) — catches CSS animations, unrelated layout shifts
 *
 * See: docs/design/features/native-overlays/README.md
 */
export function useNativeOverlayObserver({
  ref,
  syncBounds,
  syncVisibility,
  visible,
  createdRef,
}: UseNativeOverlayObserverOptions) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let raf = 0;
    let hideTimer = 0;
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (!createdRef.current) return;
        syncBounds();
      });
    };

    // --- 1. IntersectionObserver: visibility detection ---
    // Fires when the element enters/leaves the viewport or is
    // hidden by overflow:hidden ancestors, display:none, tab switch, etc.
    // Hide is debounced (150ms) so transient layout changes (pane split/close/
    // rearrange reflows) don't cause the native overlay to flicker off and stay
    // hidden. 150ms gives DOM reflows enough time to settle.
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const isVisible = entry.isIntersecting && entry.intersectionRatio > 0;
          if (isVisible && visible) {
            clearTimeout(hideTimer);
            syncVisibility(true);
            schedule();
          } else {
            clearTimeout(hideTimer);
            hideTimer = window.setTimeout(() => {  // 150ms debounce
              // Verify the element is actually invisible before hiding.
              // During pane close/split reflows, IntersectionObserver can
              // transiently report isIntersecting=false even though the
              // element is still (or about to be) visible. Check the actual
              // rect — if it has non-zero dimensions, the element survived
              // the reflow and the native overlay should stay visible.
              const rect = el.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0) {
                // Element is actually visible — re-sync instead of hiding
                syncVisibility(true);
                schedule();
              } else {
                syncVisibility(false);
              }
            }, 150);
          }
        }
      },
      { threshold: [0, 0.01, 0.5, 1] }
    );
    io.observe(el);

    // --- 2. ResizeObserver: element size changes ---
    const ro = new ResizeObserver(schedule);
    ro.observe(el);

    // --- 3. Scroll listeners on ALL scrollable ancestors ---
    // Scroll changes the element's viewport-relative position
    // without triggering resize.
    const scrollAncestors: HTMLElement[] = [];
    let ancestor = el.parentElement;
    while (ancestor) {
      const cs = getComputedStyle(ancestor);
      if (/(auto|scroll)/.test(cs.overflow + cs.overflowX + cs.overflowY)) {
        scrollAncestors.push(ancestor);
        ancestor.addEventListener("scroll", schedule, { passive: true });
      }
      ancestor = ancestor.parentElement;
    }
    // Also the window/document scroll
    window.addEventListener("scroll", schedule, { passive: true });

    // --- 4. Window resize + layout change events ---
    window.addEventListener("resize", schedule);
    window.addEventListener("rp-layout-changed", schedule);

    // --- 5. MutationObserver: ancestor layout changes ---
    // Catches style/class/attribute changes on ancestors that
    // shift the element (e.g. sidebar collapse, panel toggle).
    const mo = new MutationObserver(schedule);
    let mutParent = el.parentElement;
    while (mutParent) {
      mo.observe(mutParent, {
        attributes: true,
        attributeFilter: ["style", "class"],
        childList: false,
        subtree: false,
      });
      mutParent = mutParent.parentElement;
    }

    // --- 6. Polling fallback ---
    // Catches anything the observers miss (e.g. CSS animations,
    // position changes from unrelated layout shifts).
    // Also re-checks visibility: if `visible` is true but the overlay
    // was hidden (e.g. transient zero-rect during pane rearrange), this
    // recovers it once the element has non-zero dimensions again.
    const poll = setInterval(() => {
      if (!createdRef.current) return;
      const rect = el.getBoundingClientRect();
      if (visible && rect.width > 0 && rect.height > 0) {
        syncVisibility(true);
      }
      schedule();
    }, 500);

    // --- 7. Window move/resize (Windows popup browser windows) ---
    // On Windows, browser popups are separate top-level windows that
    // need repositioning when the main window moves or resizes.
    const unlistenMove = getCurrentWindow().onMoved(schedule);
    const unlistenResize = getCurrentWindow().onResized(schedule);

    // --- Initial sync ---
    schedule();

    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(hideTimer);
      clearInterval(poll);
      io.disconnect();
      ro.disconnect();
      mo.disconnect();
      for (const a of scrollAncestors) {
        a.removeEventListener("scroll", schedule);
      }
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("rp-layout-changed", schedule);
      unlistenMove.then((fn) => fn());
      unlistenResize.then((fn) => fn());
    };
  }, [syncBounds, syncVisibility, visible]);
}
