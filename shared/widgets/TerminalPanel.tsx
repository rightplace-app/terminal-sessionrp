import { useState, useEffect, useCallback, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAtomValue, getDefaultStore } from "jotai";
import { ChevronRight, SquareTerminal, FolderOpen, Layers, X } from "lucide-react";
import { useConfirm } from "@rightplace/ui";
import {
  layoutTreeAtom,
  focusedPaneAtom,
  workspacesAtom,
  activeWorkspaceIdAtom,
  useSelectWorkspace,
  type WorkspaceSummary,
} from "@rightplace/applet-host-compat/host-stubs";
import { collectLeaves } from "@rightplace/applet-host-compat/host-stubs";
import { usePaneActions } from "@rightplace/applet-host-compat/host-stubs";
import { pathBasename, displayPath } from "@rightplace/applet-host-compat/host-stubs";
import { listBundleTerminalTabs } from "../terminal/BundleTerminalPage";

// ── Types ──────────────────────────────────────────────────────

/** One open terminal tab: `sterm-<tabId>` and its PTY session. */
interface ViewportStats {
  id: string;
  sessionId: string;
}

interface TerminalSession {
  id: string;
  placeId: string | null;
  title: string;
  cwd: string;
  state: string;
}

interface TerminalEntry {
  viewportId: string;
  sessionId: string;
  tabId: string;
  paneId: string;
  placeId: string;
  tabTitle: string;
  cwd: string;
  projectName: string;
  placeName: string;
  visible: boolean;
  isActive: boolean;
}

// ── Helpers ────────────────────────────────────────────────────

function viewportToTabId(viewportId: string): string | null {
  return viewportId.startsWith("sterm-") ? viewportId.slice(6) : null;
}

function formatCwd(cwd: string): string {
  if (!cwd) return "";
  return displayPath(cwd.replace(/^\/Users\/[^/]+/, "~").replace(/^C:\\Users\\[^\\]+/, "~"));
}

// ── Component ──────────────────────────────────────────────────

export default function TerminalPanel() {
  const tree = useAtomValue(layoutTreeAtom);
  const focusedPane = useAtomValue(focusedPaneAtom);
  const places = useAtomValue(workspacesAtom);
  const activePlaceId = useAtomValue(activeWorkspaceIdAtom);
  const selectPlace = useSelectWorkspace();
  const { switchTab } = usePaneActions();

  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [currentOpen, setCurrentOpen] = useState(true);
  const [allOpen, setAllOpen] = useState(true);

  // ── Build place lookup ──
  const placeMap = useMemo(() => {
    const map = new Map<string, WorkspaceSummary>();
    for (const p of places) map.set(p.id, p);
    return map;
  }, [places]);

  // ── Poll data ──
  const refresh = useCallback(async () => {
    try {
      setSessions(await invoke<TerminalSession[]>("cmd_terminal_list"));
    } catch {
      setSessions([]);
    }
  }, []);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 2000);
    return () => clearInterval(interval);
  }, [refresh]);

  // ── Session lookup by ID ──
  const sessionMap = useMemo(() => {
    const map = new Map<string, TerminalSession>();
    for (const s of sessions) map.set(s.id, s);
    return map;
  }, [sessions]);

  // ── Resolve entries ──
  const leaves = collectLeaves(tree);
  const fp = focusedPane as { id?: string; activeTabId?: string | null } | null;

  // Open terminal tabs whose session is still registered (RP-10: the
  // native overlay's viewport list no longer exists).
  const viewports: ViewportStats[] = useMemo(
    () =>
      listBundleTerminalTabs()
        .filter(([, sessionId]) => sessionMap.has(sessionId))
        .map(([tabId, sessionId]) => ({ id: `sterm-${tabId}`, sessionId })),
    [sessionMap],
  );

  const entries: TerminalEntry[] = useMemo(() => {
    return viewports.map((vp) => {
      const tabId = viewportToTabId(vp.id);
      let paneId = "";
      let tabTitle = vp.id;
      let isActive = false;
      let visible = false;
      let projectName = "";
      let placeName = "";

      if (tabId) {
        for (const leaf of leaves) {
          // Match by direct tab ID (host TerminalPane uses `sterm-{tabId}`)
          // OR by path containing resourceId (bundle terminal uses `sterm-{resourceId}`)
          const tab = leaf.tabs.find(
            (t) => t.id === tabId || (tabId && t.path?.includes(tabId)),
          );
          if (tab) {
            paneId = leaf.id;
            tabTitle = tab.title || tabId;
            // Compare against the resolved tab.id, not the viewport-derived tabId
            isActive = leaf.activeTabId === tab.id && leaf.id === fp?.id;
            visible = leaf.activeTabId === tab.id;
            projectName = tab.project?.name ?? "";
            break;
          }
        }
      }

      // Resolve CWD and place from session
      const session = sessionMap.get(vp.sessionId);
      const cwd = session?.cwd ?? "";
      if (session?.placeId) {
        const place = placeMap.get(session.placeId);
        if (place) {
          placeName = place.title;
          if (!projectName) projectName = place.projectName;
        }
      }

      return {
        viewportId: vp.id,
        sessionId: vp.sessionId,
        tabId: tabId ?? vp.id,
        paneId,
        placeId: session?.placeId ?? "",
        tabTitle,
        cwd,
        projectName,
        placeName,
        visible,
        isActive,
      };
    });
  }, [viewports, leaves, fp, sessionMap, placeMap]);

  const activeEntry = entries.find((e) => e.isActive) ?? null;
  const otherEntries = entries.filter((e) => !e.isActive);

  // ── Handlers ──
  const handleNavigate = useCallback(async (entry: TerminalEntry) => {
    if (!entry.tabId) return;

    // If the terminal lives in a different place, switch place first.
    // selectPlace is async — when it resolves the new tree is already
    // in the store, so we can search it synchronously for the target tab.
    if (entry.placeId && entry.placeId !== activePlaceId) {
      await selectPlace(entry.placeId);
    }

    // Find the tab in the (possibly new) tree and switch to it.
    // Match by direct tab ID or by resourceId in the tab path (bundle terminals).
    const tree = getDefaultStore().get(layoutTreeAtom);
    const leaves = collectLeaves(tree);
    for (const leaf of leaves) {
      const tab = leaf.tabs.find(
        (t) => t.id === entry.tabId || (entry.tabId && t.path?.includes(entry.tabId)),
      );
      if (tab) {
        switchTab(tab.id, leaf.id);
        return;
      }
    }
  }, [switchTab, activePlaceId, selectPlace]);

  const confirm = useConfirm();
  const handleKill = useCallback(async (entry: TerminalEntry, e: React.MouseEvent) => {
    e.stopPropagation();
    const ok = await confirm({
      title: "Kill Terminal",
      description: `Kill "${formatCwd(entry.cwd) || entry.tabTitle}"?`,
      confirmLabel: "Kill",
      variant: "danger",
    });
    if (!ok) return;
    try {
      await invoke("cmd_history_stop", { sessionId: entry.sessionId }).catch(() => {});
      await invoke("cmd_pty_kill", { id: entry.sessionId }).catch(() => {});
      await invoke("cmd_terminal_delete", { id: entry.sessionId }).catch(() => {});
      refresh();
    } catch {
      refresh();
    }
  }, [refresh, confirm]);

  // ── Render ──
  return (
    <div className="comp-terminal-panel h-full flex flex-col">
      {/* Current Terminal */}
      <div className="comp-terminal-panel__section">
        <button
          className="comp-terminal-panel__section-toggle flex items-center gap-1.5 px-2 w-full min-w-0 shrink-0"
          style={{ height: "var(--toolbar-height)" }}
          onClick={() => setCurrentOpen((v) => !v)}
        >
          <ChevronRight
            size={12}
            className={`shrink-0 opacity-40 ${currentOpen ? "rotate-90" : ""}`}
          />
          <SquareTerminal size={12} className="shrink-0 opacity-70" />
          <span className="nav-section-title truncate">Current Terminal</span>
        </button>
        {currentOpen && (
          <div className="px-3 pb-2">
            {activeEntry ? (
              <div className="flex items-center gap-1.5 min-w-0 opacity-80">
                <FolderOpen size={11} className="shrink-0" />
                <span className="truncate">{formatCwd(activeEntry.cwd) || "—"}</span>
              </div>
            ) : (
              <span className="opacity-70">No active terminal</span>
            )}
          </div>
        )}
      </div>

      {/* All Terminals */}
      <div className="comp-terminal-panel__section flex-1 min-h-0">
        <button
          className="comp-terminal-panel__section-toggle flex items-center gap-1.5 px-2 w-full min-w-0 shrink-0"
          style={{ height: "var(--toolbar-height)" }}
          onClick={() => setAllOpen((v) => !v)}
        >
          <ChevronRight
            size={12}
            className={`shrink-0 opacity-40 ${allOpen ? "rotate-90" : ""}`}
          />
          <Layers size={12} className="shrink-0 opacity-70" />
          <span className="nav-section-title truncate">All Terminals</span>
          <span className="ml-auto opacity-70">{entries.length}</span>
        </button>
        {allOpen && (
          <div className="overflow-auto px-1 pb-2">
            {entries.length === 0 ? (
              <p className="px-2 opacity-70">No terminals</p>
            ) : (
              <div className="flex flex-col gap-px">
                {entries.map((entry) => (
                  <div
                    key={entry.viewportId}
                    className={`comp-terminal-panel__item group flex items-start gap-1.5 px-2 py-1 rounded cursor-pointer hover:bg-foreground/[0.06] ${entry.isActive ? "bg-foreground/[0.08]" : ""}`}
                    onClick={() => handleNavigate(entry)}
                  >
                    <SquareTerminal size={12} className="shrink-0 mt-0.5 opacity-70" />
                    <div className="flex-1 min-w-0 flex flex-col">
                      {(entry.projectName || entry.placeName) && (
                        <span className="truncate opacity-70">
                          {entry.projectName}{entry.projectName && entry.placeName ? " · " : ""}{entry.placeName}
                        </span>
                      )}
                      <span className="truncate opacity-80">
                        {formatCwd(entry.cwd) || entry.tabTitle}
                      </span>
                    </div>
                    <button
                      className="comp-terminal-panel__kill-btn shrink-0 opacity-0 group-hover:opacity-70 hover:!opacity-100 p-0.5 rounded"
                      onClick={(e) => handleKill(entry, e)}
                      title="Kill terminal"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
