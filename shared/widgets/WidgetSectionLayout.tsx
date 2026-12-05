import { useState, useEffect, useRef, useCallback } from "react";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  arrayMove,
} from "@dnd-kit/sortable";
import { useMaybeAppletCtx } from "@rightplace/applet-host-compat/compat/appletCtx";
import { getAppletUiState, setAppletUiState } from "@rightplace/applet-sdk/v2";
import { useResizableSections } from "./useResizableSections";
import {
  SortableAccordion,
  ResizeDivider,
  type AccordionSection,
} from "./SortableAccordion";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type { AccordionSection as WidgetSection };

interface WidgetSectionLayoutProps {
  /** Unique key for persisting section order, collapsed state, and resize ratios. */
  storageKey: string;
  /** Section definitions (id, label, icon). */
  sections: AccordionSection[];
  /** Which sections start collapsed (by id). Default: none. */
  defaultCollapsed?: Record<string, boolean>;
  /** Render the content for each section. */
  renderSection: (section: AccordionSection) => React.ReactNode;
  /** Render optional action buttons in a section header (hover-only). */
  renderActions?: (section: AccordionSection) => React.ReactNode;
  /** Render always-visible info in the section header (right side, before hover actions). */
  renderInfo?: (section: AccordionSection) => React.ReactNode;
  /** Badge counts shown next to section labels. */
  badges?: Record<string, number | undefined>;
}

// ---------------------------------------------------------------------------
// WidgetSectionLayout
// ---------------------------------------------------------------------------

export function WidgetSectionLayout({
  storageKey,
  sections,
  defaultCollapsed = {},
  renderSection,
  renderActions,
  renderInfo,
  badges,
}: WidgetSectionLayoutProps) {
  const ctx = useMaybeAppletCtx();
  const defaultIds = sections.map((s) => s.id);
  const [sectionOrder, setSectionOrder] = useState<string[]>(defaultIds);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(defaultCollapsed);
  const [containerHeight, setContainerHeight] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  // Hydrate from persisted storage on mount when ctx is available.
  useEffect(() => {
    if (!ctx) return;
    Promise.all([
      getAppletUiState<string[]>(ctx, `${storageKey}:order`, []),
      getAppletUiState<Record<string, boolean>>(ctx, `${storageKey}:collapsed`, {}),
    ]).then(([order, col]) => {
      if (order.length > 0) {
        // Merge: keep stored order but append any new sections.
        const missing = defaultIds.filter((id) => !order.includes(id));
        setSectionOrder(missing.length > 0 ? [...order, ...missing] : order);
      }
      if (Object.keys(col).length > 0) {
        setCollapsed({ ...defaultCollapsed, ...col });
      }
    }).catch(() => { /* ignore */ });
    // Mount-only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Measure container
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) =>
      setContainerHeight(entry.contentRect.height),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const orderedSections = sectionOrder
    .map((id) => sections.find((s) => s.id === id))
    .filter(Boolean) as AccordionSection[];

  const sectionInputs = orderedSections.map((s) => ({
    id: s.id,
    collapsed: !!collapsed[s.id],
  }));

  const { sectionHeights, getDividerProps, expandedIds } =
    useResizableSections(sectionInputs, containerHeight, `${storageKey}:ratios`);

  const toggleCollapsed = useCallback(
    (id: string) => {
      setCollapsed((prev) => {
        const next = { ...prev, [id]: !prev[id] };
        if (ctx) void setAppletUiState(ctx, `${storageKey}:collapsed`, next);
        return next;
      });
    },
    // ctx identity stable for life of mount; storageKey is a prop
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storageKey],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      setSectionOrder((prev) => {
        const oldIdx = prev.indexOf(active.id as string);
        const newIdx = prev.indexOf(over.id as string);
        if (oldIdx === -1 || newIdx === -1) return prev;
        const next = arrayMove(prev, oldIdx, newIdx);
        if (ctx) void setAppletUiState(ctx, `${storageKey}:order`, next);
        return next;
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storageKey],
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
    >
      <SortableContext
        items={orderedSections.map((s) => s.id)}
        strategy={verticalListSortingStrategy}
      >
        <div
          ref={containerRef}
          className="h-full flex flex-col min-w-0 pb-2 mb-2"
        >
          {orderedSections.map((section, i) => {
            const prevExpanded = orderedSections
              .slice(0, i)
              .reverse()
              .find((s) => expandedIds.has(s.id));
            const showDivider =
              prevExpanded && expandedIds.has(section.id);

            return (
              <div
                key={section.id}
                className={`min-w-0 flex flex-col shrink-0 ${i > 0 ? "border-t border-border/40" : ""}`}
              >
                {showDivider && (
                  <ResizeDivider
                    dividerProps={getDividerProps(
                      prevExpanded!.id,
                      section.id,
                    )}
                  />
                )}
                <SortableAccordion
                  section={section}
                  collapsed={!!collapsed[section.id]}
                  onToggle={() => toggleCollapsed(section.id)}
                  actions={renderActions?.(section)}
                  info={renderInfo?.(section)}
                  badge={badges?.[section.id]}
                  contentHeight={sectionHeights[section.id]}
                >
                  {renderSection(section)}
                </SortableAccordion>
              </div>
            );
          })}
        </div>
      </SortableContext>
    </DndContext>
  );
}
