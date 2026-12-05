import { useState, useRef, useCallback, useEffect } from "react";
import { useMaybeAppletCtx } from "@rightplace/applet-host-compat/compat/appletCtx";
import { setAppletUiState, getAppletUiState } from "@rightplace/applet-sdk/v2";

const DEFAULT_STORAGE_KEY = "rp:widgetSectionRatios";
const HEADER_HEIGHT = 32;
const MIN_SECTION_HEIGHT = 60;

interface SectionInput {
  id: string;
  collapsed: boolean;
}

interface DividerProps {
  onMouseDown: (e: React.MouseEvent) => void;
  style: { cursor: string };
}

// In-memory fallback for when ctx is unavailable (e.g. host tree without AppletCtxProvider).
const _memStore = new Map<string, string>();

function readRatiosMem(key: string): Record<string, number> {
  try {
    const raw = _memStore.get(key);
    if (raw) return JSON.parse(raw);
  } catch {}
  return {};
}

export function useResizableSections(
  sections: SectionInput[],
  containerHeight: number,
  storageKey: string = DEFAULT_STORAGE_KEY,
) {
  const ctx = useMaybeAppletCtx();
  const [ratios, setRatios] = useState<Record<string, number>>(() => readRatiosMem(storageKey));
  const [isResizing, setIsResizing] = useState(false);

  // Hydrate from persisted storage on mount when ctx is available.
  useEffect(() => {
    if (!ctx) return;
    getAppletUiState<Record<string, number>>(ctx, storageKey, {}).then((stored) => {
      if (Object.keys(stored).length > 0) {
        setRatios(stored);
      }
    }).catch(() => { /* ignore */ });
    // Mount-only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const dragRef = useRef<{
    aboveId: string;
    belowId: string;
    startY: number;
    startAboveRatio: number;
    startBelowRatio: number;
    totalRatio: number;
  } | null>(null);

  // Compute expanded sections and their effective ratios
  const expanded = sections.filter((s) => !s.collapsed);
  const expandedIds = new Set(expanded.map((s) => s.id));

  // Assign default ratios to sections that don't have one
  const effectiveRatios: Record<string, number> = {};
  const defaultRatio = expanded.length > 0 ? 1 / expanded.length : 1;
  for (const s of expanded) {
    effectiveRatios[s.id] = ratios[s.id] ?? defaultRatio;
  }

  // Normalize ratios so they sum to 1
  const ratioSum = Object.values(effectiveRatios).reduce((a, b) => a + b, 0);
  if (ratioSum > 0) {
    for (const id of Object.keys(effectiveRatios)) {
      effectiveRatios[id] /= ratioSum;
    }
  }

  // Keep a ref to the latest effective ratios so onMouseDown always reads current values
  const effectiveRatiosRef = useRef(effectiveRatios);
  effectiveRatiosRef.current = effectiveRatios;

  // Calculate available content height (total - all headers)
  const totalHeaderHeight = sections.length * HEADER_HEIGHT;
  const availableHeight = Math.max(0, containerHeight - totalHeaderHeight);
  const availableHeightRef = useRef(availableHeight);
  availableHeightRef.current = availableHeight;

  // Compute section content heights
  const sectionHeights: Record<string, number> = {};
  for (const s of sections) {
    if (s.collapsed) {
      sectionHeights[s.id] = 0;
    } else {
      sectionHeights[s.id] = Math.max(0, availableHeight * (effectiveRatios[s.id] ?? 0));
    }
  }

  const getDividerProps = useCallback(
    (aboveId: string, belowId: string): DividerProps => ({
      style: { cursor: "row-resize" },
      onMouseDown: (e: React.MouseEvent) => {
        e.preventDefault();
        const current = effectiveRatiosRef.current;
        const aboveRatio = current[aboveId] ?? 0;
        const belowRatio = current[belowId] ?? 0;

        dragRef.current = {
          aboveId,
          belowId,
          startY: e.clientY,
          startAboveRatio: aboveRatio,
          startBelowRatio: belowRatio,
          totalRatio: aboveRatio + belowRatio,
        };
        setIsResizing(true);
        document.body.style.cursor = "row-resize";
        document.body.style.userSelect = "none";
      },
    }),
    [],
  );

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;

      const ah = availableHeightRef.current;
      const dy = e.clientY - drag.startY;
      const deltaRatio = ah > 0 ? dy / ah : 0;

      let newAbove = drag.startAboveRatio + deltaRatio;
      let newBelow = drag.startBelowRatio - deltaRatio;

      // Clamp to min heights
      const minRatio = ah > 0 ? MIN_SECTION_HEIGHT / ah : 0;
      if (newAbove < minRatio) {
        newAbove = minRatio;
        newBelow = drag.totalRatio - minRatio;
      }
      if (newBelow < minRatio) {
        newBelow = minRatio;
        newAbove = drag.totalRatio - minRatio;
      }

      setRatios((prev) => {
        const next = { ...prev, [drag.aboveId]: newAbove, [drag.belowId]: newBelow };
        _memStore.set(storageKey, JSON.stringify(next));
        if (ctx) void setAppletUiState(ctx, storageKey, next);
        return next;
      });
    };

    const handleMouseUp = () => {
      dragRef.current = null;
      setIsResizing(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isResizing]);

  return { sectionHeights, getDividerProps, isResizing, expandedIds };
}
