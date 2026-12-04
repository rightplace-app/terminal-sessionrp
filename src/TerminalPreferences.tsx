import { useState, useEffect, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { useWorkspacesSnapshot, type AppletCtx } from "@rightplace/applet-sdk/v2";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { RefreshCw, ChevronLeft, ChevronRight, Trash2, X, Copy, TerminalSquare } from "lucide-react";
import {
  Input,
  Switch,
  FilePathInput,
  Button,
  SettingsPanel,
  SettingsSection,
  SettingsRow,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  SearchSelect,
  type SearchSelectOption,
} from "@rightplace/ui";

// ── Types ──────────────────────────────────────────────────────

interface TerminalSettings {
  visible_fps: number;
  hidden_fps: number;
  default_shell: string;
  default_cwd: string;
  auto_respawn: boolean;
  terminal_font: string;
  powerline_font: string;
}

interface TerminalSession {
  id: string;
  placeId: string | null;
  title: string;
  cwd: string;
  shell: string | null;
  command: string | null;
  state: string;
  ptyPid: number | null;
  createdAt: string;
  lastActiveAt: string | null;
}

// ── Font cache (module-level, survives re-mounts) ────────────────
let _fontCache: string[] | null = null;

const PAGE_SIZE = 10;

const STATE_DOT: Record<string, string> = {
  active: "bg-emerald-400",
  dormant: "bg-foreground/20",
  was_active: "bg-blue-400",
};

const STATE_LABEL: Record<string, string> = {
  active: "Running",
  dormant: "Saved",
  was_active: "Was running",
};

// ── Helpers ────────────────────────────────────────────────────

function parseSettings(pairs: [string, string][]): TerminalSettings {
  const map = Object.fromEntries(pairs);
  return {
    visible_fps: Number(map.visible_fps) || 30,
    hidden_fps: Number(map.hidden_fps) || 5,
    default_shell: map.default_shell || "",
    default_cwd: map.default_cwd || "",
    auto_respawn: map.auto_respawn !== "false",
    terminal_font: map.terminal_font || "",
    powerline_font: map.powerline_font || "",
  };
}

function formatTimeAgo(iso: string | null): string {
  if (!iso) return "\u2014";
  const diff = Date.now() - new Date(iso).getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

// ── Component ──────────────────────────────────────────────────

export default function TerminalPreferences({ ctx }: { ctx: AppletCtx }) {
  const [settings, setSettings] = useState<TerminalSettings>({
    visible_fps: 30,
    hidden_fps: 5,
    default_shell: "",
    default_cwd: "",
    auto_respawn: true,
    terminal_font: "",
    powerline_font: "",
  });
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [selectedSession, setSelectedSession] = useState<TerminalSession | null>(null);
  const [page, setPage] = useState(0);
  const workspaces = useWorkspacesSnapshot(ctx);
  const [workspaceFilter, setWorkspaceFilter] = useState<string>("all");

  // ── Monospace font list (async + cached) ──────────────────────
  const [fontOptions, setFontOptions] = useState<SearchSelectOption[]>(() => {
    // Show cache immediately if available
    if (_fontCache) {
      return _fontCache.map((f) => ({ value: f, label: f }));
    }
    return [];
  });

  useEffect(() => {
    // Always fetch fresh list; if cache exists it's already showing
    invoke<string[]>("cmd_list_monospace_fonts")
      .then((fonts) => {
        _fontCache = fonts;
        setFontOptions(fonts.map((f) => ({ value: f, label: f })));
      })
      .catch(() => {});
  }, []);

  const loadSettings = useCallback(() => {
    invoke<[string, string][]>("cmd_terminal_get_settings")
      .then((pairs) => setSettings(parseSettings(pairs)))
      .catch(() => {});
  }, []);

  const loadSessions = useCallback(() => {
    invoke<TerminalSession[]>("cmd_terminal_list")
      .then(setSessions)
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadSettings();
    loadSessions();
  }, [loadSettings, loadSessions]);

  // Build a map of workspace id → Workspace for quick lookup
  const workspaceMap = useMemo(() => {
    const map = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
    return map;
  }, [workspaces]);

  // Resolve the legacy session placeId against the current Workspace owner.
  const workspaceLabel = useCallback(
    (workspaceId: string): string => {
      const workspace = workspaceMap.get(workspaceId);
      if (!workspace) return workspaceId.slice(0, 8);
      return workspace.title;
    },
    [workspaceMap]
  );

  // Unique workspaces that actually appear in sessions
  const workspaceOptions = useMemo(() => {
    const ids = new Set<string>();
    for (const s of sessions) {
      if (s.placeId) ids.add(s.placeId);
    }
    return Array.from(ids).map((id) => ({
      id,
      label: workspaceLabel(id),
    }));
  }, [sessions, workspaceLabel]);

  const filteredSessions = useMemo(() => {
    if (workspaceFilter === "all") return sessions;
    if (workspaceFilter === "none") return sessions.filter((s) => !s.placeId);
    return sessions.filter((s) => s.placeId === workspaceFilter);
  }, [sessions, workspaceFilter]);

  function saveSetting(key: string, value: string) {
    invoke("cmd_terminal_set_setting", { key, value }).catch(() => {});
  }

  function updateFps(key: "visible_fps" | "hidden_fps", raw: string) {
    const n = Math.max(5, Math.min(60, Number(raw) || 5));
    setSettings((s) => ({ ...s, [key]: n }));
    saveSetting(key, String(n));
  }

  function killSession(id: string) {
    invoke("cmd_pty_kill", { id }).then(loadSessions).catch(() => {});
  }

  function deleteSession(id: string) {
    invoke("cmd_terminal_delete", { id }).then(loadSessions).catch(() => {});
  }

  const totalPages = Math.max(1, Math.ceil(filteredSessions.length / PAGE_SIZE));
  const clampedPage = Math.min(page, totalPages - 1);
  const paginated = filteredSessions.slice(
    clampedPage * PAGE_SIZE,
    (clampedPage + 1) * PAGE_SIZE
  );

  return (
    <SettingsPanel
      className="page-terminal-settings"
      title="Terminal"
      description="Terminal refresh rate, font, default shell and startup behavior."
      icon={<TerminalSquare size={18} />}
    >
      <SettingsSection title="Performance" className="page-terminal-settings__performance">
        <SettingsRow
          label="Refresh rate, active terminals"
          description="How often the terminal you are looking at redraws (frames per second)."
        >
          <Input
            type="number"
            min={5}
            max={60}
            value={settings.visible_fps}
            onChange={(e) => updateFps("visible_fps", e.target.value)}
            className="page-terminal-settings__fps-input w-[60px] h-[28px] text-center tabular-nums"
          />
          <span className="page-terminal-settings__fps-unit">fps</span>
        </SettingsRow>
        <SettingsRow
          label="Refresh rate, background terminals"
          description="How often terminals you are not looking at redraw (frames per second)."
          last
        >
          <Input
            type="number"
            min={5}
            max={60}
            value={settings.hidden_fps}
            onChange={(e) => updateFps("hidden_fps", e.target.value)}
            className="page-terminal-settings__fps-input w-[60px] h-[28px] text-center tabular-nums"
          />
          <span className="page-terminal-settings__fps-unit">fps</span>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Font" className="page-terminal-settings__font">
        <SettingsRow
          label="Font"
          description="Terminal font. Default is JetBrains Mono (built-in)."
        >
          <SearchSelect
            value={settings.terminal_font}
            onValueChange={(val) => {
              setSettings((s) => ({ ...s, terminal_font: val }));
              saveSetting("terminal_font", val);
            }}
            options={[
              { value: "", label: "JetBrains Mono (default)" },
              ...fontOptions,
            ]}
            placeholder="JetBrains Mono (default)"
            className="page-terminal-settings__font-select w-[200px]"
            size="sm"
          />
        </SettingsRow>
        <SettingsRow
          label="Powerline font"
          description="Monospace font for Powerline and Nerd Font symbols. Choose Disabled to turn it off."
          last
        >
          <SearchSelect
            value={settings.powerline_font}
            onValueChange={(val) => {
              setSettings((s) => ({ ...s, powerline_font: val }));
              saveSetting("powerline_font", val);
            }}
            options={[
              { value: "", label: "Disabled" },
              ...fontOptions,
            ]}
            placeholder="Disabled"
            className="page-terminal-settings__powerline-select w-[200px]"
            size="sm"
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Shell" className="page-terminal-settings__shell">
        <SettingsRow
          label="Default shell"
          description="Leave blank to use the system $SHELL."
        >
          <Input
            value={settings.default_shell}
            placeholder="$SHELL"
            onChange={(e) => {
              setSettings((s) => ({ ...s, default_shell: e.target.value }));
              saveSetting("default_shell", e.target.value);
            }}
            className="page-terminal-settings__shell-input w-[180px] h-[28px]"
          />
        </SettingsRow>
        <SettingsRow
          label="Default working directory"
          description="Leave blank to use your home directory."
          last
        >
          <FilePathInput
            value={settings.default_cwd}
            placeholder="~"
            onChange={(value) => {
              setSettings((s) => ({ ...s, default_cwd: value }));
              saveSetting("default_cwd", value);
            }}
            onBrowse={async () => {
              const selected = await open({ directory: true });
              return typeof selected === "string" ? selected : null;
            }}
            className="page-terminal-settings__cwd-input w-[180px] h-[28px]"
          />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Startup" className="page-terminal-settings__startup">
        <SettingsRow
          label="Reopen terminals on launch"
          description="Restart the terminals that were open when you quit."
          last
        >
          <Switch
            className="page-terminal-settings__auto-respawn"
            checked={settings.auto_respawn}
            onCheckedChange={(checked) => {
              setSettings((s) => ({ ...s, auto_respawn: checked }));
              saveSetting("auto_respawn", String(checked));
            }}
          />
        </SettingsRow>
      </SettingsSection>

      {/* Sessions list */}
      <div className="page-terminal-settings__sessions mb-6">
        <div className="page-terminal-settings__sessions-header flex items-center justify-between mb-2">
          <h4 className="page-terminal-settings__sessions-title font-medium">
            Sessions
          </h4>
          <div className="page-terminal-settings__sessions-controls flex items-center gap-2">
            {workspaceOptions.length > 0 && (
              <Select
                value={workspaceFilter}
                onValueChange={(v) => {
                  setWorkspaceFilter(v);
                  setPage(0);
                }}
              >
                <SelectTrigger className="page-terminal-settings__workspace-filter h-6 w-[140px] rounded border-border/40 bg-card px-2 gap-1">
                  <SelectValue placeholder="All workspaces" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All workspaces</SelectItem>
                  <SelectItem value="none">No workspace</SelectItem>
                  {workspaceOptions.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <span className="page-terminal-settings__sessions-count tabular-nums">
              {filteredSessions.length} total
            </span>
            <button
              onClick={loadSessions}
              className="page-terminal-settings__refresh h-6 w-6 flex items-center justify-center rounded bg-card border border-border/40 hover:bg-foreground/5"
              title="Refresh"
            >
              <RefreshCw size={11} />
            </button>
          </div>
        </div>

        <div className="page-terminal-settings__sessions-table rounded-xl border bg-card text-card-foreground shadow-sm overflow-hidden">
          {/* Table header */}
          <div className="page-terminal-settings__sessions-thead flex items-center px-4 border-b border-border/40 font-medium" style={{ height: "var(--toolbar-height)" }}>
            <span className="page-terminal-settings__col-state w-[70px]">State</span>
            <span className="page-terminal-settings__col-title flex-1 min-w-0">Title</span>
            <span className="page-terminal-settings__col-workspace w-[120px]">Workspace</span>
            <span className="page-terminal-settings__col-created w-[120px]">Created</span>
            <span className="page-terminal-settings__col-actions w-[60px]" />
          </div>

          {filteredSessions.length === 0 ? (
            <div className="page-terminal-settings__sessions-empty flex items-center justify-center h-16">
              {sessions.length === 0 ? "No terminal sessions" : "No sessions match the filter"}
            </div>
          ) : (
            paginated.map((s, i) => (
              <div
                key={s.id}
                onClick={() => setSelectedSession(s)}
                className={`page-terminal-settings__session-row flex items-center h-9 px-4 cursor-pointer hover:bg-foreground/[0.04] ${
                  i < paginated.length - 1 ? "border-b border-border/20" : ""
                }`}
              >
                <span className="page-terminal-settings__session-state w-[70px] flex items-center gap-2">
                  <span
                    className={`page-terminal-settings__session-dot h-[6px] w-[6px] rounded-full shrink-0 ${
                      STATE_DOT[s.state] || "bg-foreground/20"
                    }`}
                  />
                  <span>{STATE_LABEL[s.state] || s.state}</span>
                </span>
                <span className="page-terminal-settings__session-title flex-1 min-w-0 truncate font-medium tracking-tight">
                  {s.title}
                </span>
                <span className="page-terminal-settings__session-workspace w-[120px] truncate">
                  {s.placeId ? workspaceLabel(s.placeId) : "\u2014"}
                </span>
                <span className="page-terminal-settings__session-created w-[120px] tabular-nums">
                  {formatTimeAgo(s.createdAt)}
                </span>
                <span className="page-terminal-settings__session-actions w-[60px] flex justify-end">
                  {s.state === "active" ? (
                    <button
                      onClick={(e) => { e.stopPropagation(); killSession(s.id); }}
                      className="page-terminal-settings__session-kill h-6 px-2 rounded bg-foreground/[0.04] border border-border/40 text-red-400 hover:bg-foreground/[0.08]"
                    >
                      Kill
                    </button>
                  ) : (
                    <button
                      onClick={(e) => { e.stopPropagation(); deleteSession(s.id); }}
                      className="page-terminal-settings__session-delete h-6 w-6 flex items-center justify-center rounded bg-foreground/[0.04] border border-border/40 text-red-400 hover:bg-foreground/[0.08]"
                      title="Delete"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </span>
              </div>
            ))
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="page-terminal-settings__pagination flex items-center justify-between h-9 px-4 border-t border-border/40">
              <span className="page-terminal-settings__pagination-label tabular-nums">
                Page {clampedPage + 1} of {totalPages}
              </span>
              <div className="page-terminal-settings__pagination-controls flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={clampedPage === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  aria-label="Previous page"
                  className="page-terminal-settings__page-prev h-6 w-6 p-0"
                >
                  <ChevronLeft size={13} />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={clampedPage >= totalPages - 1}
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  aria-label="Next page"
                  className="page-terminal-settings__page-next h-6 w-6 p-0"
                >
                  <ChevronRight size={13} />
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
      {/* Session detail modal */}
      {selectedSession && createPortal(
        <SessionDetailModal
          session={selectedSession}
          workspaceLabel={selectedSession.placeId ? workspaceLabel(selectedSession.placeId) : null}
          onKill={() => { killSession(selectedSession.id); setSelectedSession(null); }}
          onDelete={() => { deleteSession(selectedSession.id); setSelectedSession(null); }}
          onClose={() => setSelectedSession(null)}
        />,
        document.body,
      )}
    </SettingsPanel>
  );
}

// ── Session Detail Modal ──────────────────────────────────────

function SessionDetailModal({
  session: s,
  workspaceLabel,
  onKill,
  onDelete,
  onClose,
}: {
  session: TerminalSession;
  workspaceLabel: string | null;
  onKill: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  const copyId = () => navigator.clipboard.writeText(s.id);
  const rows: [string, React.ReactNode][] = [
    ["ID", (
      <span className="comp-terminal-session-modal__id flex items-center gap-1.5">
        {s.id}
        <button onClick={copyId} className="comp-terminal-session-modal__copy hover:text-foreground" title="Copy">
          <Copy size={11} />
        </button>
      </span>
    )],
    ["State", (
      <span className="comp-terminal-session-modal__state flex items-center gap-2">
        <span className={`comp-terminal-session-modal__dot h-[6px] w-[6px] rounded-full shrink-0 ${STATE_DOT[s.state] || "bg-foreground/20"}`} />
        {STATE_LABEL[s.state] || s.state}
        {s.ptyPid != null && <span className="comp-terminal-session-modal__pid opacity-70">(PID {s.ptyPid})</span>}
      </span>
    )],
    ["Title", s.title],
    ["Working directory", <span className="comp-terminal-session-modal__cwd">{s.cwd}</span>],
    ["Shell", s.shell ? <span className="comp-terminal-session-modal__shell">{s.shell}</span> : "\u2014"],
    ["Command", s.command ? <span className="comp-terminal-session-modal__command">{s.command}</span> : "\u2014"],
    ["Workspace", workspaceLabel || "\u2014"],
    ["Created", s.createdAt ? new Date(s.createdAt).toLocaleString() : "\u2014"],
    ["Last active", s.lastActiveAt ? new Date(s.lastActiveAt).toLocaleString() : "\u2014"],
  ];

  return (
    <div
      className="comp-terminal-session-modal fixed inset-0 z-[100] flex items-center justify-center bg-black/30 backdrop-blur-[2px]"
      onMouseDown={onClose}
    >
      <div
        className="comp-terminal-session-modal__dialog w-[420px] rounded-lg border border-border bg-popover shadow-sm"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="comp-terminal-session-modal__header flex items-center justify-between px-4 border-b border-border/40" style={{ height: "var(--toolbar-height)" }}>
          <h3 className="comp-terminal-session-modal__title font-medium tracking-tight truncate">{s.title}</h3>
          <button onClick={onClose} aria-label="Close" className="comp-terminal-session-modal__close h-6 w-6 flex items-center justify-center rounded hover:bg-foreground/5">
            <X size={13} />
          </button>
        </div>

        {/* Detail rows */}
        <div className="comp-terminal-session-modal__body p-4 space-y-2.5">
          {rows.map(([label, value]) => (
            <div key={label} className="comp-terminal-session-modal__row flex gap-3">
              <span className="comp-terminal-session-modal__label w-[120px] shrink-0 opacity-70">{label}</span>
              <span className="comp-terminal-session-modal__value min-w-0 break-all">{value}</span>
            </div>
          ))}
        </div>

        {/* Actions */}
        <div className="comp-terminal-session-modal__actions flex justify-end gap-2 px-4 pb-4">
          <button
            onClick={onClose}
            className="comp-terminal-session-modal__action-close rounded-md px-3 py-1.5 font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          >
            Close
          </button>
          {s.state === "active" ? (
            <button
              onClick={onKill}
              className="comp-terminal-session-modal__action-kill rounded-md px-3 py-1.5 font-medium bg-destructive/15 text-destructive hover:bg-destructive/25"
            >
              Kill session
            </button>
          ) : (
            <button
              onClick={onDelete}
              className="comp-terminal-session-modal__action-delete rounded-md px-3 py-1.5 font-medium bg-destructive/15 text-destructive hover:bg-destructive/25"
            >
              Delete session
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
