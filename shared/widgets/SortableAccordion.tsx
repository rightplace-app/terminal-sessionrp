import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ScrollArea, Badge, ResizeHandle } from "@rightplace/ui";
import { ChevronRight } from "lucide-react";

// ── Types ────────────────────────────────────────────────────────────

export interface AccordionSection {
  id: string;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
}

// ── SortableAccordion ────────────────────────────────────────────────

export function SortableAccordion({
  section,
  collapsed,
  onToggle,
  actions,
  info,
  badge,
  contentHeight,
  keepMounted,
  children,
}: {
  section: AccordionSection;
  collapsed: boolean;
  onToggle: () => void;
  actions?: React.ReactNode;
  /** Always-visible content in the header (right side, before hover actions). */
  info?: React.ReactNode;
  badge?: number;
  contentHeight?: number;
  keepMounted?: boolean;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: section.id,
  });

  const style = {
    transform: CSS.Transform.toString(
      transform ? { ...transform, scaleX: 1, scaleY: 1 } : null,
    ),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  const showContent = !collapsed || keepMounted;

  return (
    <div ref={setNodeRef} style={style} className="min-w-0 flex flex-col">
      <div
        {...attributes}
        {...listeners}
        className="group flex items-center gap-1 px-2 h-8 cursor-grab active:cursor-grabbing min-w-0 shrink-0"
      >
        <button onClick={onToggle} className="flex items-center gap-1.5 flex-1 min-w-0">
          <ChevronRight
            size={12}
            className={`shrink-0 opacity-40 ${collapsed ? "" : "rotate-90"}`}
          />
          <section.icon size={12} className="shrink-0 opacity-50" />
          <span className="nav-section-title truncate">
            {section.label}
          </span>
          {badge != null && badge > 0 && (
            <Badge variant="secondary" className="h-[16px] min-w-[16px] px-1 rounded-sm bg-foreground/[0.08]">
              {badge}
            </Badge>
          )}
        </button>
        {info && <div className="shrink-0 flex items-center">{info}</div>}
        <div className="shrink-0 flex items-center opacity-0 group-hover:opacity-100">
          {actions}
        </div>
      </div>
      {showContent && (
        <div
          style={{
            ...(contentHeight != null ? { height: contentHeight } : undefined),
            ...(collapsed && keepMounted ? { height: 0, overflow: "hidden" } : undefined),
          }}
          className="min-w-0 overflow-hidden"
        >
          <ScrollArea overflowX="hidden" overflowY="scroll" autoHide="leave" className="h-full">
            {children}
          </ScrollArea>
        </div>
      )}
    </div>
  );
}

// ── ResizeDivider ────────────────────────────────────────────────────

export function ResizeDivider({ dividerProps }: { dividerProps: { onMouseDown: (e: React.MouseEvent) => void; style: { cursor: string } } }) {
  return (
    <div className="shrink-0 relative -mx-1" style={{ height: 0 }}>
      <ResizeHandle edge="top" onMouseDown={dividerProps.onMouseDown} />
    </div>
  );
}
