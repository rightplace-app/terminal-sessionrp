import { useEffect, useId, useRef } from "react";
import { atom, getDefaultStore } from "jotai";

// ── Global cutout state via jotai atom ──────────────────────────────

interface CutoutRect {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

interface CutoutEntry {
  rect: CutoutRect;
  /** The clip-root element this cutout belongs to (dom-cutout-anchor or above-mask-layer). */
  target: HTMLElement;
}

/** Atom holding all active cutout entries (rect + target element). */
export const cutoutRectsAtom = atom<Map<string, CutoutEntry>>(new Map());

/** Walk up the DOM to find ALL clip roots — the native view is behind every layer,
 *  so every layer between the view and the user needs a hole. */
function findClipRoots(el: HTMLElement): HTMLElement[] {
  const roots: HTMLElement[] = [];
  let node: HTMLElement | null = el;
  while (node) {
    if (node.classList.contains("dom-cutout-anchor") || node.id === "above-mask-layer") {
      roots.push(node);
    }
    node = node.parentElement;
  }
  // Also include dom-cutout-anchor even if we're in above-mask-layer (portaled outside it)
  const anchor = document.querySelector(".dom-cutout-anchor") as HTMLElement | null;
  if (anchor && !roots.includes(anchor)) roots.push(anchor);
  return roots.length > 0 ? roots : [document.documentElement];
}

// ── Batched cutout updates ───────────────────────────────────────
// During fast resize, ResizeObserver fires multiple times per frame.
// Each registerCutout call would trigger atom → useEffect → applyMask
// → data URL reparse. Batching via rAF coalesces all updates into a
// single atom write + mask reparse per frame, eliminating the WebKit
// reparse gap that causes the full-window flash.
let _pendingUpdates = new Map<string, CutoutEntry | null>(); // null = unregister
let _rafId = 0;

function _flushCutouts() {
  _rafId = 0;
  const store = getDefaultStore();
  const prev = store.get(cutoutRectsAtom);
  const next = new Map(prev);
  let changed = false;

  for (const [id, entry] of _pendingUpdates) {
    if (entry === null) {
      if (next.has(id)) { next.delete(id); changed = true; }
    } else {
      next.set(id, entry);
      changed = true;
    }
  }
  _pendingUpdates.clear();

  if (changed) {
    _lastWindowWidth = window.innerWidth;
    _lastWindowHeight = window.innerHeight;
    store.set(cutoutRectsAtom, next);
  }
}

function registerCutout(id: string, rect: CutoutRect, targets: HTMLElement[]) {
  // Register a separate entry per target so each clip root gets the hole
  for (const target of targets) {
    _pendingUpdates.set(`${id}::${target.id || target.className}`, { rect, target });
  }
  if (!_rafId) _rafId = requestAnimationFrame(_flushCutouts);
}

function unregisterCutout(id: string) {
  // Remove all entries for this cutout (one per target)
  const store = getDefaultStore();
  const prev = store.get(cutoutRectsAtom);
  for (const key of prev.keys()) {
    if (key.startsWith(`${id}::`)) {
      _pendingUpdates.set(key, null);
    }
  }
  // Also clear any pending registers
  for (const key of _pendingUpdates.keys()) {
    if (key.startsWith(`${id}::`)) {
      _pendingUpdates.set(key, null);
    }
  }
  if (!_rafId) _rafId = requestAnimationFrame(_flushCutouts);
}

/** Build the SVG mask CSS string from the current cutout rects.
 *  Stores the window size alongside rects so the viewBox always matches
 *  the dimensions at the time rects were measured. */
export function buildMaskCss(cutouts: Map<string, CutoutRect>, selector = "html"): string {
  if (cutouts.size === 0) return "";

  // Use the stored window size from the most recent registration
  const vw = _lastWindowWidth || window.innerWidth;
  const vh = _lastWindowHeight || window.innerHeight;

  const rects = Array.from(cutouts.values())
    .map((r) => `%3Crect x='${r.x}' y='${r.y}' width='${r.w}' height='${r.h}' rx='${r.r}' fill='black'/%3E`)
    .join("");

  const svg = `%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${vw} ${vh}'%3E%3Cdefs%3E%3Cmask id='c'%3E%3Crect width='${vw}' height='${vh}' fill='white'/%3E${rects}%3C/mask%3E%3C/defs%3E%3Crect width='${vw}' height='${vh}' mask='url(%23c)' fill='white'/%3E%3C/svg%3E`;

  return `${selector} { -webkit-mask-image: url("data:image/svg+xml,${svg}"); -webkit-mask-size: 100% 100%; -webkit-mask-repeat: no-repeat; }`;
}

let _lastWindowWidth = 0;
let _lastWindowHeight = 0;

// ── Component ───────────────────────────────────────────────────────

interface DOMCutoutProps {
  children: React.ReactNode;
  active?: boolean;
  borderRadius?: number;
  className?: string;
  style?: React.CSSProperties;
}

export function DOMCutout({ children, active = true, borderRadius = 0, className, style }: DOMCutoutProps) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const lastKeyRef = useRef("");

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const sync = () => {
      if (!active) {
        unregisterCutout(id);
        lastKeyRef.current = "";
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) {
        unregisterCutout(id);
        lastKeyRef.current = "";
        return;
      }
      const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
      if (key === lastKeyRef.current) return;
      lastKeyRef.current = key;
      const targets = findClipRoots(el);
      registerCutout(id, { x: rect.x, y: rect.y, w: rect.width, h: rect.height, r: borderRadius }, targets);
    };

    const observer = new ResizeObserver(() => sync());
    observer.observe(el);
    window.addEventListener("resize", sync);
    sync();
    // Re-cut after DOM settles — elements rendered after DOMCutout need time to mount.
    const t = setTimeout(() => { lastKeyRef.current = ""; sync(); }, 200);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sync);
      clearTimeout(t);
      unregisterCutout(id);
    };
  }, [active, id, borderRadius]);

  return (
    <div ref={ref} className={`comp-dom-cutout ${className ?? ""}`} style={style}>
      {children}
    </div>
  );
}
