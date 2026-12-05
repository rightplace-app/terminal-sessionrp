import React, { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

// Minimal local shape for the OverlayScrollbars instance handed to
// onOsInitialized. We only need the viewport element for react-virtual's
// getScrollElement, so a structural type avoids dragging in the full type
// dependency from overlayscrollbars.
type OsInstance = { elements(): { viewport: HTMLElement } };
// Matches @rightplace/ui's `onOsInitialized` prop signature without
// importing the heavy overlayscrollbars type — bundle webview reads it as
// any-compatible at runtime.
type OsInitHandler = (instance: unknown) => void;
import { usePlatform } from "@rightplace/applet-host-compat/host-stubs";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useTauriListener } from "@rightplace/applet-host-compat/compat/useTauriListener";
import { useTabParams } from "@rightplace/applet-host-compat/compat/useTabParams";
import { useTabProject, usePaneId } from "@rightplace/applet-host-compat/host-stubs";
import { PaneFooterPortal } from "@rightplace/applet-host-compat/host-stubs";
import { usePaneActions } from "@rightplace/applet-host-compat/host-stubs";
import { useViewState } from "@rightplace/applet-host-compat/compat/useViewState";
import { useAtomValue } from "jotai";
import { projectsAtom } from "@rightplace/applet-host-compat/compat/projectAtoms";
import { useMaybeAppletCtx } from "@rightplace/applet-host-compat/compat/appletCtx";
import { setAppletUiState } from "@rightplace/applet-sdk/v2";
import { pathBasename, pathSegments, pathSeparator, displayPath } from "@rightplace/applet-host-compat/host-stubs";
import { Badge, Button, Input, Label, Modal, Textarea, ScrollArea, useResize, ResizeHandle, SegmentedToggle, RemoteMedia } from "@rightplace/ui";

import {
  GitBranch,
  CloudDownload,
  ArrowUp,
  ArrowDown,
  Loader2,
  Check,
  FileText,
  Plus,
  Minus,
  ChevronDown,
  Globe,
  FolderOpen,
  ExternalLink,
  RefreshCw,
  GitCommit as GitCommitIcon,
  Tag,
  Search,
  GitGraph,
} from "lucide-react";
import { DiffCodeEditor } from "@rightplace/code-editor";
import { computeGraph, type GraphNode } from "./gitGraph";
import { GraphColumn, GRAPH_ROW_HEIGHT } from "./GraphColumn";
import { loadGitStatus as cachedLoadGitStatus } from "./gitStatusCache";

type DiffViewMode = "inline" | "side-by-side";

function detectLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
    rs: 'rust', py: 'python', json: 'json', md: 'markdown', css: 'css',
    html: 'html', yaml: 'yaml', yml: 'yaml', toml: 'toml', sql: 'sql',
    sh: 'shell', bash: 'shell', php: 'php', rb: 'ruby', go: 'go',
    scss: 'scss', less: 'less', xml: 'xml', svg: 'xml',
  };
  return map[ext] ?? 'plaintext';
}

/* ── Types ──────────────────────────────────────────────────────── */

interface GitFileEntry {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed" | "untracked";
  staged: boolean;
}

interface GitRepoStatus {
  initialized: boolean;
  hasRemote: boolean;
  remoteUrl: string | null;
  branch: string | null;
  changedFiles: number;
  untrackedFiles: number;
  commitCount: number;
  ahead: number;
  behind: number;
  changedFilePaths: GitFileEntry[];
}

interface GitCommitEntry {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  email: string;
  timestamp: number;
  parentHashes: string[];
}

interface GitBranchEntry {
  name: string;
  isCurrent: boolean;
}

interface GitTagEntry {
  name: string;
  commitHash: string;
}

interface GitHubUser {
  login: string;
  avatarUrl: string | null;
  name: string | null;
  email: string | null;
}

type GitOp = "init" | "commit" | "push" | "pull" | "sync" | "fetch" | null;
type SidebarView = "changes" | "history" | "tags";

type HistorySegment =
  | { type: "commits"; items: GitCommitEntry[]; startOffset: number }
  | { type: "gap"; gapStart: number; gapEnd: number };

/* ── Avatars ──────────────────────────────────────────────────── */

// Deterministic pastel palette derived from name hash — similar to
// GitHub Desktop's colored-initial avatars.
const AVATAR_COLORS = [
  { bg: "#7c3aed", fg: "#fff" }, // purple
  { bg: "#2563eb", fg: "#fff" }, // blue
  { bg: "#059669", fg: "#fff" }, // green
  { bg: "#d97706", fg: "#fff" }, // amber
  { bg: "#db2777", fg: "#fff" }, // pink
  { bg: "#4f46e5", fg: "#fff" }, // indigo
  { bg: "#0d9488", fg: "#fff" }, // teal
  { bg: "#dc2626", fg: "#fff" }, // red
];

function nameColor(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = ((h << 5) - h + name.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
}

function InitialCircle({
  text,
  size,
  className = "",
}: {
  text: string;
  size: number;
  className?: string;
}) {
  const initial = (text || "?").charAt(0).toUpperCase();
  const color = nameColor(text || "?");
  return (
    <span
      className={className}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        width: size,
        height: size,
        borderRadius: "50%",
        fontSize: Math.max(8, Math.round(size * 0.45)),
        fontWeight: 600,
        lineHeight: 1,
        backgroundColor: color.bg,
        color: color.fg,
      }}
    >
      {initial}
    </span>
  );
}

function GitHubAvatar({
  avatarUrl,
  login,
  size = 16,
  className = "",
}: {
  avatarUrl: string | null;
  login: string;
  size?: number;
  className?: string;
}) {
  const fallback = <InitialCircle text={login} size={size} className={className} />;
  if (!avatarUrl) return fallback;
  return (
    <RemoteMedia
      src={avatarUrl}
      kind="image"
      alt={login}
      width={size}
      height={size}
      className={`shrink-0 rounded-full object-cover ${className}`}
      fallback={fallback}
    />
  );
}

function CommitAvatar({
  name,
  size = 20,
  className = "",
}: {
  email?: string | null | undefined;
  name: string;
  size?: number;
  className?: string;
}) {
  return <InitialCircle text={name} size={size} className={className} />;
}

/* ── Inline checkbox (consistent cross-platform) ───────────────── */

const GitCheckbox = React.memo(function GitCheckbox({
  checked,
  indeterminate,
  onChange,
  className = "",
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      onClick={(e) => { e.stopPropagation(); onChange(!checked); }}
      className={`page-git__checkbox inline-flex items-center justify-center w-3.5 h-3.5 rounded-[3px] border shrink-0 cursor-pointer ${
        checked || indeterminate
          ? "bg-primary border-primary text-primary-foreground"
          : "border-foreground/30 bg-transparent"
      } ${className}`}
    >
      {checked && <Check size={10} strokeWidth={3} />}
      {!checked && indeterminate && <Minus size={10} strokeWidth={3} />}
    </button>
  );
});

/* ── File status icon ──────────────────────────────────────────── */

function FileStatusIcon({ status }: { status: string }) {
  if (status === "added" || status === "untracked") {
    return (
      <span className="page-git__file-status shrink-0 ml-auto w-[14px] h-[14px] rounded-[3px] bg-emerald-500/15 text-emerald-500 inline-flex items-center justify-center text-[9px] font-bold leading-none">
        A
      </span>
    );
  }
  if (status === "deleted") {
    return (
      <span className="page-git__file-status shrink-0 ml-auto w-[14px] h-[14px] rounded-[3px] bg-red-400/15 text-red-400 inline-flex items-center justify-center text-[9px] font-bold leading-none">
        D
      </span>
    );
  }
  if (status === "modified" || status === "renamed") {
    return (
      <span className="page-git__file-status shrink-0 ml-auto w-[14px] h-[14px] rounded-[3px] bg-amber-400/15 text-amber-400 inline-flex items-center justify-center text-[9px] font-bold leading-none">
        M
      </span>
    );
  }
  return null;
}

/* ── Page ───────────────────────────────────────────────────────── */

export default function ProjectGitPage({ projectId: propProjectId, folderPath: propFolderPath }: { projectId?: string; folderPath?: string } = {}) {
  const ctx = useMaybeAppletCtx();
  const params = useTabParams<{ projectId: string }>();
  const projectId = propProjectId ?? params.projectId;
  const { isMac } = usePlatform();
  const tabProject = useTabProject();
  const paneId = usePaneId();
  const { openTab } = usePaneActions();
  const projects = useAtomValue(projectsAtom);
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [gitStatus, setGitStatus] = useState<GitRepoStatus | null>(null);
  const [gitStatusLoaded, setGitStatusLoaded] = useState(false);
  const [gitStatusLoadError, setGitStatusLoadError] = useState<string | null>(null);
  const [gitOp, setGitOp] = useState<GitOp>(null);
  const [doneOp, setDoneOp] = useState<GitOp>(null);
  const [gitError, setGitError] = useState<string | null>(null);
  const [commitMsg, setCommitMsg] = useState("");

  const [sidebarView, setSidebarView] = useState<SidebarView>("changes");
  const [githubUser, setGithubUser] = useState<GitHubUser | null>(null);

  // "Git not found" empty-state actions
  const [relocating, setRelocating] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);

  // Diff viewer state
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [diffViewMode, setDiffViewMode] = useState<DiffViewMode>("inline");
  const [originalContent, setOriginalContent] = useState<string | null>(null);
  const [modifiedContent, setModifiedContent] = useState<string | null>(null);
  const [contentLoading, setContentLoading] = useState(false);

  // History state
  const [segments, setSegments] = useState<HistorySegment[]>([
    { type: "commits", items: [], startOffset: 0 },
  ]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [commitFiles, setCommitFiles] = useState<Record<string, string[]>>({});
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const selectedCommitRef = useRef<HTMLDivElement | null>(null); // used by tag-jump (Task 5)
  const pendingScrollRef = useRef(false); // used by tag-jump (Task 5)
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;

  // Flat list of all loaded commits across segments (for tag map, commit lookup, etc.)
  const allCommits = useMemo(() => {
    const result: GitCommitEntry[] = [];
    for (const seg of segments) {
      if (seg.type === "commits") result.push(...seg.items);
    }
    return result;
  }, [segments]);

  // Branches state
  const [branches, setBranches] = useState<GitBranchEntry[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [branchesLoaded, setBranchesLoaded] = useState(false);
  const [switchingBranch, setSwitchingBranch] = useState<string | null>(null);
  const [showNewBranch, setShowNewBranch] = useState(false);
  const [newBranchName, setNewBranchName] = useState("");
  const [creatingBranch, setCreatingBranch] = useState(false);

  // Tags state
  const [tags, setTags] = useState<GitTagEntry[]>([]);
  const [tagsLoading, setTagsLoading] = useState(false);
  const [tagsLoaded, setTagsLoaded] = useState(false);

  // Graph state (persisted)
  const [graphState, setGraphState] = useViewState("git-graph", {
    showGraph: true,
    allBranches: false,
  });
  const { showGraph, allBranches } = graphState;

  // Branch dropdown
  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const branchRef = useRef<HTMLDivElement>(null);

  // Sidebar resize (persisted) — min matches sidebar content's natural width
  const { size: sidebarWidth, handleProps: sidebarHandleProps } = useResize({
    defaultSize: 280,
    min: 260,
    max: 480,
    edge: "right",
    onResizeEnd: (size) => {
      if (ctx) void setAppletUiState(ctx, "rp:git-sidebar-width", Math.round(size));
    },
  });

  const busy = gitOp !== null;

  // When rendered from a git_repo resource, propFolderPath overrides the project folder.
  // Spread into every invoke call so Rust resolve_folder uses the correct path.
  const fp = propFolderPath ? { folderPath: propFolderPath } : {};

  /* ── Data loading ─────────────────────────────────────────────── */

  const loadGitStatus = useCallback(async (opts?: { force?: boolean }) => {
    // Fall back to folderPath-only invoke when projectId missing — Rust's
    // `resolve_folder` returns the override directly when supplied, so a
    // synthetic "" projectId still resolves correctly. Without this, the
    // page strands at "No project context" whenever a tool-mode tab opens
    // outside a project (e.g. /tab/git) but we DO have a folder path.
    if (!projectId && !propFolderPath) {
      setGitStatusLoaded(true);
      setGitStatusLoadError("No project context");
      console.warn("[ProjectGitPage] missing projectId and folderPath", { projectId, propFolderPath });
      return;
    }
    try {
      // Routes through the shared in-memory cache (gitStatusCache.ts) so the
      // widget panel and this page share one libgit2 walk per (projectId,
      // folderPath) within the 5s TTL.
      const status = await cachedLoadGitStatus(projectId ?? null, propFolderPath, opts);
      if (status) setGitStatus(status as GitRepoStatus);
      setGitStatusLoadError(null);
    } catch (e) {
      setGitStatus(null);
      setGitStatusLoadError(typeof e === "string" ? e : (e as Error)?.message ?? "Failed to load git status");
    } finally {
      setGitStatusLoaded(true);
    }
    // propFolderPath drives `fp`; refetch when it changes so resource-level
    // mounts pick up the resolved folder after the async resource lookup.
  }, [projectId, propFolderPath]);

  useEffect(() => {
    loadGitStatus();
  }, [loadGitStatus]);

  useTauriListener("projects-changed", () => loadGitStatus({ force: true }), [loadGitStatus]);

  // When folder path changes (e.g. resource rootPath resolves async),
  // reset loaded flags so data reloads from the correct working tree.
  const prevFolderRef = useRef(propFolderPath);
  useEffect(() => {
    if (prevFolderRef.current === propFolderPath) return;
    prevFolderRef.current = propFolderPath;
    setHistoryLoaded(false);
    setSegments([{ type: "commits", items: [], startOffset: 0 }]);
    setBranchesLoaded(false);
    setTagsLoaded(false);
    setCommitFiles({});
    setSelectedCommit(null);
    setSelectedFilePath(null);
    setSelectedCommitHash(null);
  }, [propFolderPath]);

  // Load GitHub user for avatar
  useEffect(() => {
    invoke<GitHubUser | null>("cmd_github_status").then(setGithubUser).catch(() => {});
  }, []);

  const loadCommits = useCallback(async (skip = 0) => {
    setHistoryLoading(true);
    try {
      const entries = await invoke<GitCommitEntry[]>("cmd_git_log", { projectId, skip, limit: 30, allBranches: allBranches || undefined, ...fp });
      if (skip === 0) {
        setSegments([{ type: "commits", items: entries, startOffset: 0 }]);
      } else {
        setSegments((prev) => {
          const last = prev[prev.length - 1];
          if (last.type === "commits") {
            return [...prev.slice(0, -1), { ...last, items: [...last.items, ...entries] }];
          }
          return prev;
        });
      }
      setHistoryLoaded(true);
    } catch (e) {
      console.error("[git] log failed:", e);
    } finally {
      setHistoryLoading(false);
    }
  }, [projectId, propFolderPath, allBranches]);

  // When commit count changes (external commit, fetch, pull, etc.),
  // refresh the history list so it stays in sync with the status bar.
  const prevCommitCountRef = useRef(gitStatus?.commitCount);
  useEffect(() => {
    if (!gitStatus) return;
    const prev = prevCommitCountRef.current;
    prevCommitCountRef.current = gitStatus.commitCount;
    if (prev !== undefined && prev !== gitStatus.commitCount && historyLoaded) {
      loadCommits(0);
    }
  }, [gitStatus?.commitCount, historyLoaded, loadCommits]);

  const loadBranches = useCallback(async () => {
    setBranchesLoading(true);
    try {
      const entries = await invoke<GitBranchEntry[]>("cmd_git_branches", { projectId, ...fp });
      setBranches(entries);
      setBranchesLoaded(true);
    } catch (e) {
      console.error("[git] branches failed:", e);
    } finally {
      setBranchesLoading(false);
    }
  }, [projectId, propFolderPath]);

  const loadTags = useCallback(async () => {
    setTagsLoading(true);
    try {
      const entries = await invoke<GitTagEntry[]>("cmd_git_tags", { projectId, ...fp });
      setTags(entries);
      setTagsLoaded(true);
    } catch (e) {
      console.error("[git] tags failed:", e);
    } finally {
      setTagsLoading(false);
    }
  }, [projectId, propFolderPath]);

  // Load history when switching to history tab
  useEffect(() => {
    if (sidebarView === "history" && !historyLoaded) loadCommits(0);
  }, [sidebarView, historyLoaded, loadCommits]);

  // Load tags when switching to history or tags tab
  useEffect(() => {
    if ((sidebarView === "history" || sidebarView === "tags") && !tagsLoaded) loadTags();
  }, [sidebarView, tagsLoaded, loadTags]);

  // Reload history when allBranches toggle changes
  useEffect(() => {
    if (historyLoaded) loadCommits(0);
  }, [allBranches]);

  // Auto-scroll to selected commit after tag jump (not on normal "Load more")
  useLayoutEffect(() => {
    if (!pendingScrollRef.current || !selectedCommitRef.current) return;
    pendingScrollRef.current = false;
    requestAnimationFrame(() => {
      selectedCommitRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, [segments, selectedCommit]);

  // Close branch dropdown on outside click
  useEffect(() => {
    if (!branchDropdownOpen) return;
    const handler = (e: MouseEvent) => {
      if (branchRef.current && !branchRef.current.contains(e.target as Node)) {
        setBranchDropdownOpen(false);
        setShowNewBranch(false);
        setNewBranchName("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [branchDropdownOpen]);

  /* ── Diff loading ─────────────────────────────────────────────── */

  const handleSelectFile = (filePath: string) => {
    setSelectedFilePath(filePath);
    setSelectedCommitHash(null);
  };

  const handleSelectCommitFile = (commitHash: string, filePath: string) => {
    setSelectedFilePath(filePath);
    setSelectedCommitHash(commitHash);
  };

  // Load file content for Monaco diff
  const loadFileContent = useCallback(async (filePath: string, commitHash: string | null) => {
    setContentLoading(true);
    try {
      let orig: string;
      let mod: string;
      if (commitHash) {
        // History mode: compare parent commit vs this commit
        const [parentContent, commitContent] = await Promise.all([
          invoke<string | null>("cmd_git_file_at_ref", { projectId, refSpec: commitHash + "~1", filePath, ...fp }),
          invoke<string | null>("cmd_git_file_at_ref", { projectId, refSpec: commitHash, filePath, ...fp }),
        ]);
        orig = parentContent ?? "";
        mod = commitContent ?? "";
      } else {
        // Working tree: compare HEAD vs current file
        const [headContent, currentContent] = await Promise.all([
          invoke<string | null>("cmd_git_file_at_ref", { projectId, refSpec: "HEAD", filePath, ...fp }),
          invoke<string>("cmd_git_file_content", { projectId, filePath, ...fp }).catch(() => ""),
        ]);
        orig = headContent ?? "";
        mod = currentContent;
      }
      setOriginalContent(orig);
      setModifiedContent(mod);
    } catch {
      setOriginalContent("");
      setModifiedContent("");
    } finally {
      setContentLoading(false);
    }
  }, [projectId, propFolderPath]);

  // Reload content when file/commit selection changes
  useEffect(() => {
    if (selectedFilePath) {
      loadFileContent(selectedFilePath, selectedCommitHash);
    }
  }, [selectedFilePath, selectedCommitHash, loadFileContent]);

  /* ── Git operations ───────────────────────────────────────────── */

  const finishOp = useCallback((op: GitOp) => {
    setGitOp(null);
    setDoneOp(op);
    setTimeout(() => setDoneOp(null), 1500);
  }, []);

  const runOp = async (op: NonNullable<GitOp>, fn: () => Promise<void>) => {
    setGitOp(op);
    setGitError(null);
    try {
      await fn();
      await loadGitStatus({ force: true });
      finishOp(op);
    } catch (e) {
      console.error(`[git] ${op}: failed`, e);
      setGitError(String(e));
      setGitOp(null);
    }
  };

  const handleInit = () => runOp("init", async () => {
    await invoke("cmd_git_init_project", { projectId, ...fp });
    await invoke("cmd_git_export_project", { projectId, ...fp });
    const authorName = githubUser?.name || githubUser?.login || undefined;
    const authorEmail = githubUser?.email || (githubUser?.login ? `${githubUser.login}@users.noreply.github.com` : undefined);
    await invoke("cmd_git_commit", { projectId, message: "Initial project export", paths: [".rightplace/*"], ...fp, ...(authorName ? { authorName, authorEmail } : {}) });
  });

  // Repoint the working tree path for the "Git not found" empty state.
  // Works in both modes:
  //   - Project tab (no propFolderPath): updates the project's
  //     `folder_path` via cmd_update_project.
  //   - Resource tab (propFolderPath + ctx.resourceId): updates the
  //     git_repo resource's `configJson.rootPath` via cmd_update_resource
  //     so the next mount + status load uses the new location.
  const handleRelocate = useCallback(async () => {
    const isResourceMode = !!propFolderPath;
    const resourceId = ctx?.resourceId;
    if (!isResourceMode && !projectId) return;
    if (isResourceMode && !resourceId) return;

    const selected = await openDialog({ directory: true, multiple: false, title: "Locate git repository folder" });
    if (!selected) return;
    const folder = typeof selected === "string" ? selected : selected[0];
    if (!folder) return;

    setRelocating(true);
    setGitError(null);
    try {
      if (isResourceMode && resourceId) {
        // Resource mode: rewrite configJson.rootPath (git_repo stores
        // its working tree path there per AddForm.tsx).
        const res = await invoke<{ configJson?: string } | null>("cmd_get_resource", { id: resourceId });
        const cfg = res?.configJson ? JSON.parse(res.configJson) as Record<string, unknown> : {};
        cfg.rootPath = folder;
        await invoke("cmd_update_resource", {
          id: resourceId,
          params: { configJson: JSON.stringify(cfg) },
        });
      } else if (projectId) {
        // Project mode: update the project's folder_path.
        await invoke("cmd_update_project", { projectId, updates: { folder_path: folder } });
      }
      await loadGitStatus({ force: true });
    } catch (e) {
      console.error("[git] relocate failed:", e);
      setGitError(typeof e === "string" ? e : (e as Error)?.message ?? "Failed to update folder path");
    } finally {
      setRelocating(false);
    }
  }, [projectId, propFolderPath, ctx, loadGitStatus]);

  const handleCommit = () => {
    const isResourceMode = !!propFolderPath;
    const msg = commitMsg.trim() || (isResourceMode ? "Update" : "Export project data");
    runOp("commit", async () => {
      // Project mode: export project data before committing .rightplace/* files.
      // Resource mode (or missing projectId): skip export — export_project()
      // independently calls get_project() which fails for non-project IDs.
      if (!isResourceMode && projectId) {
        await invoke("cmd_git_export_project", { projectId, ...fp });
      }
      // Resolve commit author from connected GitHub account
      const authorName = githubUser?.name || githubUser?.login || undefined;
      const authorEmail = githubUser?.email || (githubUser?.login ? `${githubUser.login}@users.noreply.github.com` : undefined);
      await invoke("cmd_git_commit", {
        projectId,
        message: msg,
        ...(isResourceMode ? {} : { paths: [".rightplace/*"] }),
        ...fp,
        ...(authorName ? { authorName, authorEmail } : {}),
      });
      setCommitMsg("");
      if (historyLoaded) loadCommits(0);
      if (tagsLoaded) loadTags();
    });
  };

  const handlePush = () => runOp("push", () => invoke("cmd_git_push", { projectId, ...fp }));

  const handlePull = () => runOp("pull", async () => {
    await invoke("cmd_git_pull", { projectId, ...fp });
    // Import may fail if rightplace/project.json doesn't exist yet (e.g. fresh clone)
    try { await invoke("cmd_git_import_project", { projectId, ...fp }); } catch {}
    if (historyLoaded) loadCommits(0);
    if (tagsLoaded) loadTags();
  });

  const handleFetch = () => runOp("fetch", async () => {
    await invoke("cmd_git_fetch", { projectId, ...fp });
    if (historyLoaded) loadCommits(0);
  });

  const handleSync = () => runOp("sync", async () => {
    await invoke("cmd_git_pull", { projectId, ...fp });
    try { await invoke("cmd_git_import_project", { projectId, ...fp }); } catch {}
    await invoke("cmd_git_push", { projectId, ...fp });
  });

  const handleStageFile = async (filePath: string) => {
    try {
      await invoke("cmd_git_stage_file", { projectId, filePath, ...fp });
      await loadGitStatus({ force: true });
    } catch (e) { console.error("[git] stage:", e); }
  };

  const handleUnstageFile = async (filePath: string) => {
    try {
      await invoke("cmd_git_unstage_file", { projectId, filePath, ...fp });
      await loadGitStatus({ force: true });
    } catch (e) { console.error("[git] unstage:", e); }
  };

  const handleStageFiles = async (filePaths: string[]) => {
    try {
      await invoke("cmd_git_stage_files", { projectId, filePaths, ...fp });
      await loadGitStatus({ force: true });
    } catch (e) { console.error("[git] stage batch:", e); }
  };

  const handleUnstageFiles = async (filePaths: string[]) => {
    try {
      await invoke("cmd_git_unstage_files", { projectId, filePaths, ...fp });
      await loadGitStatus({ force: true });
    } catch (e) { console.error("[git] unstage batch:", e); }
  };

  const handleCheckoutBranch = async (name: string) => {
    setSwitchingBranch(name);
    try {
      await invoke("cmd_git_checkout_branch", { projectId, name, ...fp });
      await loadBranches();
      await loadGitStatus({ force: true });
      if (historyLoaded) loadCommits(0);
      if (tagsLoaded) loadTags();
      setBranchDropdownOpen(false);
    } catch (e) { console.error("[git] checkout:", e); }
    finally { setSwitchingBranch(null); }
  };

  const handleCreateBranch = async () => {
    const name = newBranchName.trim();
    if (!name) return;
    setCreatingBranch(true);
    try {
      await invoke("cmd_git_create_branch", { projectId, name, ...fp });
      setNewBranchName("");
      setShowNewBranch(false);
      await loadBranches();
      await loadGitStatus({ force: true });
      setBranchDropdownOpen(false);
    } catch (e) { console.error("[git] create branch:", e); }
    finally { setCreatingBranch(false); }
  };

  const handleExpandGap = useCallback(async (direction: "down" | "up") => {
    const current = segmentsRef.current;
    const gapIdx = current.findIndex((s) => s.type === "gap");
    if (gapIdx === -1) return;
    const gap = current[gapIdx] as { type: "gap"; gapStart: number; gapEnd: number };

    if (direction === "down") {
      const entries = await invoke<GitCommitEntry[]>("cmd_git_log", {
        projectId, skip: gap.gapStart, limit: 30, ...fp,
      });
      setSegments((prev) => {
        const gi = prev.findIndex((s) => s.type === "gap");
        if (gi === -1) return prev;
        const g = prev[gi] as { type: "gap"; gapStart: number; gapEnd: number };
        const above = prev[gi - 1];
        if (!above || above.type !== "commits") return prev;

        const newAbove = { ...above, items: [...above.items, ...entries] };
        const newGapStart = g.gapStart + entries.length;

        if (newGapStart >= g.gapEnd) {
          const below = prev[gi + 1];
          if (below && below.type === "commits") {
            const merged = { ...newAbove, items: [...newAbove.items, ...below.items] };
            return [...prev.slice(0, gi - 1), merged, ...prev.slice(gi + 2)];
          }
          return [...prev.slice(0, gi - 1), newAbove, ...prev.slice(gi + 1)];
        }

        return [
          ...prev.slice(0, gi - 1),
          newAbove,
          { type: "gap" as const, gapStart: newGapStart, gapEnd: g.gapEnd },
          ...prev.slice(gi + 1),
        ];
      });
    } else {
      const newSkip = Math.max(gap.gapStart, gap.gapEnd - 30);
      const fetchLimit = gap.gapEnd - newSkip;
      const entries = await invoke<GitCommitEntry[]>("cmd_git_log", {
        projectId, skip: newSkip, limit: fetchLimit, ...fp,
      });
      setSegments((prev) => {
        const gi = prev.findIndex((s) => s.type === "gap");
        if (gi === -1) return prev;
        const g = prev[gi] as { type: "gap"; gapStart: number; gapEnd: number };
        const below = prev[gi + 1];
        if (!below || below.type !== "commits") return prev;

        const newBelow = { ...below, items: [...entries, ...below.items], startOffset: newSkip };
        const newGapEnd = newSkip;

        if (g.gapStart >= newGapEnd) {
          const above = prev[gi - 1];
          if (above && above.type === "commits") {
            const merged = { ...above, items: [...above.items, ...newBelow.items] };
            return [...prev.slice(0, gi - 1), merged, ...prev.slice(gi + 2)];
          }
          return [...prev.slice(0, gi), newBelow, ...prev.slice(gi + 2)];
        }

        return [
          ...prev.slice(0, gi),
          { type: "gap" as const, gapStart: g.gapStart, gapEnd: newGapEnd },
          newBelow,
          ...prev.slice(gi + 2),
        ];
      });
    }
  }, [projectId, propFolderPath]);

  const handleOpenInEditor = (relativePath: string) => {
    if (!effectiveFolderPath) return;
    const sessionId = crypto.randomUUID();
    const absolutePath = `${effectiveFolderPath}/${relativePath}`;
    invoke("cmd_appcache_set", {
      namespace: "tab_seed",
      key: `home-editor:${sessionId}`,
      value: JSON.stringify({ openFilePath: absolutePath, selectedFile: [absolutePath] }),
    }).catch(() => {});
    openTab(`/tab/project/${projectId}/editor/${sessionId}`, {
      title: pathBasename(relativePath, "Untitled"),
      project: tabProject,
      paneId: paneId ?? undefined,
    });
  };

  const handleSelectCommitRow = async (hash: string) => {
    if (selectedCommit === hash) {
      setSelectedCommit(null);
      return;
    }
    setSelectedCommit(hash);
    if (!commitFiles[hash]) {
      try {
        const files = await invoke<string[]>("cmd_git_log_commit_files", { projectId, commitHash: hash, ...fp });
        setCommitFiles((prev) => ({ ...prev, [hash]: files }));
        if (files.length > 0) {
          setSelectedFilePath(files[0]);
          setSelectedCommitHash(hash);
        }
      } catch (e) { console.error("[git] commit files:", e); }
    } else if (commitFiles[hash].length > 0) {
      setSelectedFilePath(commitFiles[hash][0]);
      setSelectedCommitHash(hash);
    }
  };

  const handleBranchDropdownToggle = () => {
    const next = !branchDropdownOpen;
    setBranchDropdownOpen(next);
    if (next && !branchesLoaded) loadBranches();
  };

  /* ── Derived data ─────────────────────────────────────────────── */

  const staged = useMemo(() => gitStatus?.changedFilePaths.filter((f) => f.staged) ?? [], [gitStatus]);
  const pendingCount = (gitStatus?.changedFiles ?? 0) + (gitStatus?.untrackedFiles ?? 0);
  const activeCommit = selectedCommit ? allCommits.find((c) => c.hash === selectedCommit) : null;
  const [msgExpanded, setMsgExpanded] = useState(false);
  const msgRef = useRef<HTMLParagraphElement | null>(null);
  const [msgClamped, setMsgClamped] = useState(false);
  useEffect(() => { setMsgExpanded(false); }, [selectedCommit]);
  useLayoutEffect(() => {
    if (!msgRef.current || msgExpanded) return;
    const el = msgRef.current;
    setMsgClamped(el.scrollHeight - el.clientHeight > 1);
  }, [activeCommit?.hash, msgExpanded]);

  // Map commit hash → tag names for inline badges
  const tagMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const tag of tags) {
      const existing = map.get(tag.commitHash);
      if (existing) existing.push(tag.name);
      else map.set(tag.commitHash, [tag.name]);
    }
    return map;
  }, [tags]);

  // Compute graph nodes per segment, keyed by commit hash
  const { graphMap, globalMaxLane } = useMemo(() => {
    if (!showGraph) return { graphMap: new Map<string, GraphNode>(), globalMaxLane: 0 };
    const map = new Map<string, GraphNode>();
    let maxLane = 0;
    for (const seg of segments) {
      if (seg.type !== "commits") continue;
      const nodes = computeGraph(seg.items);
      for (let i = 0; i < nodes.length; i++) {
        map.set(seg.items[i].hash, nodes[i]);
        maxLane = Math.max(maxLane, nodes[i].maxLane);
      }
    }
    return { graphMap: map, globalMaxLane: maxLane };
  }, [segments, showGraph]);

  // File change counts for toolbar
  const changeCounts = useMemo(() => {
    if (!gitStatus) return { added: 0, modified: 0, deleted: 0 };
    const files = gitStatus.changedFilePaths;
    const seen = new Set<string>();
    let added = 0, modified = 0, deleted = 0;
    for (const f of files) {
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      if (f.status === "added" || f.status === "untracked") added++;
      else if (f.status === "deleted") deleted++;
      else modified++;
    }
    return { added, modified, deleted };
  }, [gitStatus]);

  /* ── No folder path ───────────────────────────────────────────── */

  const effectiveFolderPath = propFolderPath || project?.folderPath;

  if (!effectiveFolderPath) {
    return (
      <div className="page-git page-git--empty absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-background">
        <div className="page-git__empty-icon w-10 h-10 rounded-xl bg-foreground/[0.04] flex items-center justify-center">
          <FolderOpen size={18} className="opacity-70" />
        </div>
        <div className="page-git__empty-text flex flex-col items-center gap-0.5">
          <p className="tracking-tight font-medium">No folder path</p>
          <p className="tracking-tight opacity-70">Set a project folder path in Settings to enable Git.</p>
        </div>
      </div>
    );
  }

  /* ── Empty states ─────────────────────────────────────────────
     Two distinct shapes:

     1. "No git repository" + Initialize button
        Only when running as the PROJECT git tab (propFolderPath
        undefined) AND the folder exists but has no .git. This is the
        affirmative "create a repo here" path.

     2. "Git not found" + relocate / clone hint
        Everything else that means the working repo isn't usable:
          - libgit2 failed to load status (path missing, .git corrupt,
            credentials, etc.)
          - resource-mode tab (propFolderPath set) pointing at a
            folder that has no .git -- we don't auto-init someone
            else's resource folder; the user has to repoint the
            resource or re-clone.
  */

  // Project git tab: folder is set but no .git yet -> offer init.
  if (gitStatus && !gitStatus.initialized && !propFolderPath) {
    return (
      <div className="page-git page-git--empty absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-background">
        <div className="page-git__empty-icon w-10 h-10 rounded-xl bg-foreground/[0.04] flex items-center justify-center">
          <GitBranch size={18} className="opacity-70" />
        </div>
        <div className="page-git__empty-text flex flex-col items-center gap-0.5">
          <p className="tracking-tight font-medium">No git repository</p>
          <p className="tracking-tight opacity-70">Initialize a repository to start tracking changes.</p>
        </div>
        <Button variant="outline" onClick={handleInit} disabled={busy} className="mt-1">
          {gitOp === "init" ? <Loader2 size={12} className="animate-spin" /> : <GitBranch size={12} />}
          Initialize Repository
        </Button>
      </div>
    );
  }

  /* ── Loading ──────────────────────────────────────────────────── */

  if (!gitStatusLoaded) {
    return (
      <div className="page-git page-git--loading absolute inset-0 flex items-center justify-center bg-background">
        <Loader2 size={14} className="animate-spin opacity-70" />
      </div>
    );
  }

  // "Git not found": (a) load failed, or (b) resource-mode tab whose
  // folder has no .git. No init affordance -- the user needs to
  // repoint the path or re-clone. In project mode, we offer Relocate
  // Folder + Clone Again buttons that do exactly that.
  if (!gitStatus || !gitStatus.initialized) {
    const isResourceMode = !!propFolderPath;
    const resourceId = ctx?.resourceId;
    const canAct = isResourceMode ? !!resourceId : !!projectId;
    return (
      <div className="page-git page-git--empty absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-background">
        <div className="page-git__empty-icon w-10 h-10 rounded-xl bg-foreground/[0.04] flex items-center justify-center">
          <GitBranch size={18} className="opacity-70" />
        </div>
        <div className="page-git__empty-text flex flex-col items-center gap-0.5 text-center max-w-[360px]">
          <p className="tracking-tight font-medium">Git not found</p>
          <p className="tracking-tight opacity-70">
            Relocate the git file path or clone the repository again.
          </p>
          {gitStatusLoadError && (
            <p className="tracking-tight opacity-70 mt-1 text-[11px]">{gitStatusLoadError}</p>
          )}
        </div>
        {canAct && (
          <div className="page-git__empty-actions flex items-center gap-2 mt-1">
            <Button variant="outline" onClick={handleRelocate} disabled={relocating}>
              {relocating ? <Loader2 size={12} className="animate-spin" /> : <FolderOpen size={12} />}
              Relocate Folder
            </Button>
            <Button variant="outline" onClick={() => setCloneOpen(true)} disabled={relocating}>
              <CloudDownload size={12} />
              Clone Again
            </Button>
          </div>
        )}
        {gitError && (
          <p className="page-git__empty-error tracking-tight text-red-400 text-[11px] mt-1 max-w-[360px] text-center">
            {gitError}
          </p>
        )}
        {cloneOpen && (projectId || resourceId) && (
          <CloneAgainModal
            projectId={projectId ?? null}
            defaultDest={effectiveFolderPath || ""}
            onClose={() => setCloneOpen(false)}
            onCloned={async (dest) => {
              setCloneOpen(false);
              setGitError(null);
              try {
                // Repoint the current scope at the freshly-cloned folder
                // when the user chose a destination different from the
                // existing path, so the page resolves the new working tree.
                if (dest && dest !== effectiveFolderPath) {
                  if (isResourceMode && resourceId) {
                    const res = await invoke<{ configJson?: string } | null>("cmd_get_resource", { id: resourceId });
                    const cfg = res?.configJson ? JSON.parse(res.configJson) as Record<string, unknown> : {};
                    cfg.rootPath = dest;
                    await invoke("cmd_update_resource", {
                      id: resourceId,
                      params: { configJson: JSON.stringify(cfg) },
                    });
                  } else if (projectId) {
                    await invoke("cmd_update_project", { projectId, updates: { folder_path: dest } });
                  }
                }
                await loadGitStatus({ force: true });
              } catch (e) {
                console.error("[git] post-clone repoint failed:", e);
                setGitError(typeof e === "string" ? e : (e as Error)?.message ?? "Clone completed but failed to refresh");
              }
            }}
          />
        )}
      </div>
    );
  }

  /* ── Main layout ──────────────────────────────────────────────── */

  const syncLabel = (() => {
    if (!gitStatus.hasRemote) return null;
    if (gitStatus.behind > 0 && gitStatus.ahead === 0) return { label: "Pull", onClick: handlePull, op: "pull" as GitOp };
    if (gitStatus.ahead > 0 && gitStatus.behind === 0) return { label: "Push", onClick: handlePush, op: "push" as GitOp };
    if (gitStatus.behind > 0 && gitStatus.ahead > 0) return { label: "Sync", onClick: handleSync, op: "sync" as GitOp };
    return { label: "Fetch", onClick: handleFetch, op: "fetch" as GitOp, icon: CloudDownload };
  })();

  const showCommitDetail = sidebarView === "history" && selectedCommit !== null;

  return (
    <div className="page-git absolute inset-0 flex flex-col bg-background">
      {/* ── Toolbar ──────────────────────────────────────────── */}
      <div className="page-git__toolbar icon-tab-bar shrink-0 flex items-center px-2 gap-1.5 border-b-[0.5px] border-header-border select-none">
        {/* Branch dropdown */}
        <div className="page-git__branch-dropdown relative" ref={branchRef}>
          <button
            className="page-git__branch flex items-center gap-1 font-medium tracking-tight px-1.5 py-0.5 rounded bg-foreground/[0.05] hover:bg-foreground/[0.08] cursor-pointer"
            onClick={handleBranchDropdownToggle}
          >
            <GitBranch size={11} className="opacity-70" />
            {gitStatus.branch ?? "\u2014"}
            <ChevronDown size={9} className="opacity-70" />
          </button>

          {branchDropdownOpen && (
            <div className="page-git__branch-menu absolute top-full left-0 mt-1 w-[200px] bg-card border border-border rounded-md shadow-lg z-50 overflow-hidden">
              <ScrollArea className="max-h-[260px]">
                <div className="page-git__branch-menu-list py-0.5">
                  {branchesLoading && branches.length === 0 && (
                    <div className="page-git__branch-menu-loading flex items-center justify-center py-4">
                      <Loader2 size={12} className="animate-spin opacity-70" />
                    </div>
                  )}
                  {branches.map((branch) => (
                    <button
                      key={branch.name}
                      className={`page-git__branch-menu-item w-full flex items-center gap-1.5 px-2.5 py-1 text-left hover:bg-foreground/[0.04] ${
                        branch.isCurrent ? "bg-primary/[0.06]" : ""
                      }`}
                      onClick={() => { if (!branch.isCurrent) handleCheckoutBranch(branch.name); }}
                      disabled={switchingBranch === branch.name}
                    >
                      <GitBranch size={10} className={`shrink-0 ${branch.isCurrent ? "text-emerald-400" : "opacity-70"}`} />
                      <span className="page-git__branch-menu-name flex-1 truncate tracking-tight">{branch.name}</span>
                      {branch.isCurrent && <Check size={10} className="shrink-0 text-emerald-400" />}
                      {switchingBranch === branch.name && <Loader2 size={10} className="shrink-0 animate-spin" />}
                    </button>
                  ))}
                </div>
              </ScrollArea>

              {/* New branch */}
              <div className="page-git__branch-menu-footer border-t border-border">
                {showNewBranch ? (
                  <div className="page-git__branch-menu-create flex items-center gap-1 px-2 py-1">
                    <Input
                      placeholder="Branch name..."
                      value={newBranchName}
                      onChange={(e) => setNewBranchName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !creatingBranch) handleCreateBranch();
                        if (e.key === "Escape") { setShowNewBranch(false); setNewBranchName(""); }
                      }}
                      disabled={creatingBranch}
                      className="page-git__branch-menu-input flex-1 h-6"
                      autoFocus
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleCreateBranch}
                      disabled={creatingBranch || !newBranchName.trim()}
                      className="h-6"
                    >
                      {creatingBranch ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />}
                    </Button>
                  </div>
                ) : (
                  <button
                    className="page-git__branch-menu-new w-full flex items-center gap-1 px-2.5 py-1 opacity-70 hover:opacity-100 hover:bg-foreground/[0.04] font-medium tracking-tight"
                    onClick={() => setShowNewBranch(true)}
                  >
                    <Plus size={10} />
                    New Branch
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Ahead / Behind */}
        {gitStatus.hasRemote && (gitStatus.ahead > 0 || gitStatus.behind > 0) && (
          <span className="page-git__sync-status flex items-center gap-1 tabular-nums opacity-70">
            {gitStatus.ahead > 0 && (
              <span className="page-git__ahead flex items-center gap-0.5">
                <ArrowUp size={9} />{gitStatus.ahead}
              </span>
            )}
            {gitStatus.behind > 0 && (
              <span className="page-git__behind flex items-center gap-0.5">
                <ArrowDown size={9} />{gitStatus.behind}
              </span>
            )}
          </span>
        )}

        {/* Status badge */}
        {pendingCount === 0 && gitStatus.hasRemote && gitStatus.ahead === 0 && gitStatus.behind === 0 && (
          <span className="page-git__status flex items-center gap-1 opacity-70 text-emerald-400">
            <Check size={9} />
            <span>Up to date</span>
          </span>
        )}
        {pendingCount > 0 && (
          <span className="page-git__change-counts flex items-center gap-1.5 tabular-nums">
            {changeCounts.added > 0 && (
              <span className="page-git__count-added flex items-center gap-0.5 text-emerald-500">
                <Plus size={9} />{changeCounts.added}
              </span>
            )}
            {changeCounts.modified > 0 && (
              <span className="page-git__count-modified flex items-center gap-0.5 text-amber-400">
                <span className="inline-block w-[5px] h-[5px] rounded-full bg-amber-400" />{changeCounts.modified}
              </span>
            )}
            {changeCounts.deleted > 0 && (
              <span className="page-git__count-deleted flex items-center gap-0.5 text-red-400">
                <Minus size={9} />{changeCounts.deleted}
              </span>
            )}
          </span>
        )}

        <div className="flex-1" />

        {/* Remote URL */}
        {gitStatus.remoteUrl && (
          <button
            className="page-git__remote flex items-center gap-1 opacity-70 hover:opacity-100"
            onClick={() => window.open(gitStatus.remoteUrl!.replace(/\.git$/, ""), "_blank")}
          >
            <Globe size={9} className="shrink-0" />
            <span className="truncate">{gitStatus.remoteUrl.replace(/^https?:\/\//, "").replace(/\.git$/, "")}</span>
          </button>
        )}

        {/* Sync button */}
        {syncLabel && (
          <Button
            size="sm"
            variant={syncLabel.label === "Push" ? "default" : "outline"}
            className="page-git__sync-btn h-6"
            onClick={syncLabel.onClick}
            disabled={busy}
          >
            {gitOp !== null && gitOp === syncLabel.op ? (
              <Loader2 size={11} className="animate-spin" />
            ) : doneOp !== null && doneOp === syncLabel.op ? (
              <Check size={11} className="text-emerald-400" />
            ) : syncLabel.label === "Push" ? (
              <ArrowUp size={11} />
            ) : syncLabel.label === "Pull" ? (
              <ArrowDown size={11} />
            ) : syncLabel.label === "Sync" ? (
              <RefreshCw size={11} />
            ) : (
              <CloudDownload size={11} />
            )}
            {syncLabel.label}
          </Button>
        )}

        {/* Refresh */}
        <button
          onClick={() => loadGitStatus({ force: true })}
          disabled={busy}
          className="page-git__refresh flex items-center justify-center w-4 h-4 rounded opacity-70 hover:opacity-100 hover:bg-foreground/[0.06] disabled:opacity-70"
        >
          <RefreshCw size={10} />
        </button>
      </div>

      {/* ── Body ─────────────────────────────────────────────── */}
      <div className="page-git__body flex flex-1 min-h-0">

        {/* ── Sidebar ──────────────────────────────────────── */}
        <div className="page-git__sidebar relative flex flex-col shrink-0 border-r-[0.5px] border-header-border" style={{ width: sidebarWidth }}>

          {/* Sidebar tab bar */}
          <div className="page-git__sidebar-tabs icon-tab-bar shrink-0 flex items-center px-2 border-b-[0.5px] border-header-border">
            <SegmentedToggle<SidebarView>
              size="sm"
              value={sidebarView}
              onChange={setSidebarView}
              options={[
                {
                  value: "changes",
                  label: (
                    <span className="page-git__sidebar-tab inline-flex items-center gap-1 capitalize">
                      changes
                      {pendingCount > 0 && (
                        <span className="page-git__sidebar-tab-badge inline-flex items-center justify-center min-w-[14px] h-[14px] px-1 rounded-full bg-foreground/[0.08] tabular-nums leading-none">
                          {pendingCount}
                        </span>
                      )}
                    </span>
                  ),
                },
                { value: "history", label: <span className="capitalize">history</span> },
                { value: "tags", label: <span className="capitalize">tags</span> },
              ]}
            />
          </div>

          {/* Sidebar content */}
          <div className="page-git__sidebar-content flex flex-col flex-1 min-h-0">
            {sidebarView === "changes" && (
              <ChangesPanel
                allFiles={gitStatus.changedFilePaths}
                onStageFile={handleStageFile}
                onUnstageFile={handleUnstageFile}
                onStageFiles={handleStageFiles}
                onUnstageFiles={handleUnstageFiles}
                onSelectFile={handleSelectFile}
                selectedFilePath={selectedFilePath}
                commitMsg={commitMsg}
                onCommitMsgChange={setCommitMsg}
                onCommit={handleCommit}
                gitOp={gitOp}
                doneOp={doneOp}
                gitError={gitError}
                busy={busy}
                stagedCount={staged.length}
                githubUser={githubUser}
                isMac={isMac}
              />
            )}
            {sidebarView === "history" && (
              <HistoryPanel
                segments={segments}
                commitCount={gitStatus.commitCount}
                ahead={gitStatus.ahead}
                loading={historyLoading}
                loaded={historyLoaded}
                selectedCommit={selectedCommit}
                selectedCommitRef={selectedCommitRef}
                onSelectCommit={handleSelectCommitRow}
                onLoadMore={() => {
                  const lastSeg = segments[segments.length - 1];
                  if (lastSeg.type === "commits") {
                    loadCommits(lastSeg.startOffset + lastSeg.items.length);
                  }
                }}
                onExpandGap={handleExpandGap}
                showGraph={showGraph}
                graphMap={graphMap}
                globalMaxLane={globalMaxLane}
                allBranches={allBranches}
                onToggleGraph={() => setGraphState({ showGraph: !showGraph })}
                onToggleAllBranches={() => setGraphState({ allBranches: !allBranches })}
                onSearch={async (query) => {
                  const results = await invoke<GitCommitEntry[]>("cmd_git_search_log", {
                    projectId, query, limit: 50, ...fp,
                  });
                  return results;
                }}
                tagMap={tagMap}
              />
            )}
            {sidebarView === "tags" && (
              <TagsPanel
                tags={tags}
                loading={tagsLoading}
                loaded={tagsLoaded}
                commits={allCommits}
                onSelectTag={async (commitHash) => {
                  setSidebarView("history");

                  // Check if commit is already loaded in any segment
                  for (const seg of segmentsRef.current) {
                    if (seg.type === "commits" && seg.items.find((c) => c.hash === commitHash)) {
                      pendingScrollRef.current = true;
                      handleSelectCommitRow(commitHash);
                      return;
                    }
                  }

                  // Need to jump — get position and load window
                  try {
                    const position = await invoke<number>("cmd_git_commit_position", {
                      projectId, commitHash, ...fp,
                    });
                    const current = segmentsRef.current;
                    const topEnd = current[0].type === "commits"
                      ? current[0].startOffset + current[0].items.length
                      : 0;
                    const windowSkip = Math.max(topEnd, position - 15);
                    const entries = await invoke<GitCommitEntry[]>("cmd_git_log", {
                      projectId, skip: windowSkip, limit: 30, ...fp,
                    });

                    if (!historyLoaded) setHistoryLoaded(true);

                    setSegments((prev) => {
                      const top = prev[0];
                      if (top.type !== "commits") return prev;

                      if (windowSkip <= topEnd) {
                        // No gap needed — append directly
                        return [{ ...top, items: [...top.items, ...entries] }];
                      }

                      // Single-gap policy: discard any existing gap + bottom segment
                      return [
                        top,
                        { type: "gap", gapStart: topEnd, gapEnd: windowSkip },
                        { type: "commits", items: entries, startOffset: windowSkip },
                      ];
                    });

                    pendingScrollRef.current = true;
                    handleSelectCommitRow(commitHash);
                  } catch (e) {
                    console.error("[git] tag jump failed:", e);
                    setGitError(`Tag commit not reachable: ${e}`);
                  }
                }}
              />
            )}
          </div>

          {/* Sidebar resize handle */}
          <ResizeHandle
            edge="right"
            {...sidebarHandleProps}
            className="absolute top-0 right-[-6px] z-50 h-full w-[12px] cursor-col-resize outline-none"
          />
        </div>

        {/* ── Content area (right of sidebar) ──────────────── */}
        <div className="page-git__content flex flex-col flex-1 min-w-0">

          {/* Full-width commit description bar */}
          {showCommitDetail && activeCommit && (
            <div className="page-git__commit-info shrink-0 border-b-[0.5px] border-header-border px-3 py-2.5 flex flex-col gap-1.5">
              <p
                ref={msgRef}
                className="page-git__commit-info-msg font-medium tracking-tight leading-snug whitespace-pre-wrap break-words"
                style={msgExpanded ? undefined : {
                  display: "-webkit-box",
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: "vertical",
                  overflow: "hidden",
                }}
              >
                {activeCommit.message}
              </p>
              {(msgClamped || msgExpanded) && (
                <button
                  type="button"
                  onClick={() => setMsgExpanded((v) => !v)}
                  className="page-git__commit-info-toggle self-start opacity-70 hover:opacity-100 font-medium tracking-tight"
                >
                  {msgExpanded ? "Show less" : "Show more"}
                </button>
              )}
              <div className="page-git__commit-info-meta flex items-center gap-1.5 opacity-70">
                <CommitAvatar
                  email={activeCommit.email || null}
                  name={activeCommit.author}
                  size={18}
                  className="page-git__commit-info-avatar"
                />
                <span className="page-git__commit-info-hash tabular-nums px-1 py-0.5 rounded bg-foreground/[0.05]">{activeCommit.shortHash}</span>
                <span>{activeCommit.author}</span>
                <span className="opacity-70">&middot;</span>
                <span className="tabular-nums">{new Date(activeCommit.timestamp * 1000).toLocaleString()}</span>
              </div>
            </div>
          )}

          {/* Row: commit files + diff viewer */}
          <div className="page-git__content-row flex flex-1 min-h-0">

            {/* Commit files column (history mode) */}
            {showCommitDetail && activeCommit && (
              <div className="page-git__commit-detail flex flex-col w-[240px] shrink-0 border-r-[0.5px] border-header-border">
                {/* File list header — matches SortableAccordion */}
                <div className="page-git__commit-files-header icon-tab-bar flex items-center gap-1 px-2 min-w-0 shrink-0 border-b-[0.5px] border-header-border">
                  <FileText size={12} className="shrink-0 opacity-70" />
                  <span className="page-git__commit-files-title nav-section-title truncate flex-1">
                    Files
                  </span>
                  {commitFiles[selectedCommit!] && commitFiles[selectedCommit!].length > 0 && (
                    <Badge variant="secondary" className="h-[16px] min-w-[16px] px-1 rounded-sm bg-foreground/[0.08]">
                      {commitFiles[selectedCommit!].length}
                    </Badge>
                  )}
                </div>

                {/* File list */}
                <ScrollArea className="flex-1 min-h-0">
                  <div className="page-git__commit-files-list">
                    {!commitFiles[selectedCommit!] && (
                      <div className="page-git__commit-files-loading flex items-center justify-center py-8">
                        <Loader2 size={12} className="animate-spin opacity-70" />
                      </div>
                    )}
                    {commitFiles[selectedCommit!]?.map((filePath) => {
                      const isSelected = selectedFilePath === filePath && selectedCommitHash === selectedCommit;
                      return (
                        <div
                          key={filePath}
                          className={`page-git__commit-file-item flex items-center gap-1.5 px-2.5 py-1 cursor-pointer border-b-[0.5px] border-foreground/[0.04] hover:bg-foreground/[0.04] ${
                            isSelected ? "bg-primary/[0.08]" : ""
                          }`}
                          onClick={() => handleSelectCommitFile(selectedCommit!, filePath)}
                        >
                          <span className="page-git__commit-file-path truncate flex-1" title={filePath}>
                            {truncateMiddle(filePath)}
                          </span>
                        </div>
                      );
                    })}
                    {commitFiles[selectedCommit!] && commitFiles[selectedCommit!].length === 0 && (
                      <div className="page-git__commit-files-empty flex flex-col items-center justify-center py-8 gap-1">
                        <FileText size={12} className="opacity-70" />
                        <span className="tracking-tight opacity-70">No files changed</span>
                      </div>
                    )}
                  </div>
                </ScrollArea>
              </div>
            )}

            {/* ── Main (diff viewer) ───────────────────────── */}
            <div className="page-git__main flex flex-col flex-1 min-w-0 bg-background">
              {selectedFilePath ? (
                <DiffViewer
                  filePath={selectedFilePath}
                  commitHash={selectedCommitHash}
                  onOpenInEditor={() => handleOpenInEditor(selectedFilePath)}
                  diffViewMode={diffViewMode}
                  onDiffViewModeChange={setDiffViewMode}
                  originalContent={originalContent}
                  modifiedContent={modifiedContent}
                  contentLoading={contentLoading}
                />
              ) : (
                <div className="page-git__main-empty flex-1 flex flex-col items-center justify-center gap-1.5">
                  <div className="page-git__main-empty-icon w-8 h-8 rounded-lg bg-foreground/[0.04] flex items-center justify-center">
                    <FileText size={14} className="opacity-70" />
                  </div>
                  <p className="tracking-tight font-medium">No file selected</p>
                  <p className="tracking-tight opacity-70">Select a file to view changes</p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <PaneFooterPortal
        label={selectedFilePath ? pathBasename(selectedFilePath) : null}
        right={
          selectedFilePath ? (
            <>
              <span className="capitalize">{detectLanguage(selectedFilePath)}</span>
              <span>UTF-8</span>
            </>
          ) : undefined
        }
      />
    </div>
  );
}

/* ── Clone Again modal ─────────────────────────────────────────────
   Drives the "Clone Again" button in the "Git not found" empty state.
   Asks for a remote URL + destination folder, calls cmd_git_clone, then
   hands the chosen dest back to the parent so it can repoint the
   project's folder_path + refresh status. Mirrors the clone flow in
   apps/rightplace-core/src/components/project/ProjectFolderGuard.tsx. */
function CloneAgainModal({
  projectId,
  defaultDest,
  onClose,
  onCloned,
}: {
  /** Project to attribute the clone to. Optional -- resource-mode tabs
   *  may not have a real projectId in scope, in which case cmd_git_clone
   *  is invoked without it and the host falls back to dest-only. */
  projectId: string | null;
  defaultDest: string;
  onClose: () => void;
  onCloned: (dest: string) => void | Promise<void>;
}) {
  const [url, setUrl] = useState("");
  const [dest, setDest] = useState(defaultDest);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickDest = useCallback(async () => {
    const selected = await openDialog({ directory: true, multiple: false, title: "Select clone destination" });
    if (!selected) return;
    const folder = typeof selected === "string" ? selected : selected[0];
    if (folder) setDest(folder);
  }, []);

  const handleSubmit = useCallback(async () => {
    const u = url.trim();
    const d = dest.trim();
    if (!u || !d) {
      setError("Both URL and destination folder are required.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const args: Record<string, unknown> = { url: u, dest: d };
      if (projectId) args.projectId = projectId;
      await invoke("cmd_git_clone", args);
      await onCloned(d);
    } catch (e) {
      console.error("[git] clone failed:", e);
      setError(typeof e === "string" ? e : (e as Error)?.message ?? "Clone failed");
      setSubmitting(false);
    }
  }, [projectId, url, dest, onCloned]);

  return (
    <Modal open onClose={onClose} maxWidth={460}>
      <Modal.Header>
        <h3 className="font-semibold">Clone Repository</h3>
      </Modal.Header>
      <Modal.Body className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label>Remote URL</Label>
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://github.com/owner/repo.git"
            autoFocus
            disabled={submitting}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label>Destination Folder</Label>
          <div className="flex items-center gap-2">
            <Input
              value={dest}
              onChange={(e) => setDest(e.target.value)}
              placeholder="/path/to/clone/into"
              className="flex-1"
              disabled={submitting}
            />
            <Button variant="outline" size="sm" onClick={pickDest} disabled={submitting} className="gap-1.5">
              <FolderOpen size={12} />
              Browse
            </Button>
          </div>
        </div>
        {error && <p className="text-red-400 text-[12px]">{error}</p>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline" size="sm" onClick={onClose} disabled={submitting}>
          Cancel
        </Button>
        <Button size="sm" onClick={handleSubmit} disabled={submitting || !url.trim() || !dest.trim()}>
          {submitting ? <Loader2 size={12} className="animate-spin" /> : <CloudDownload size={12} />}
          {submitting ? "Cloning..." : "Clone"}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}

/* ── Helpers ────────────────────────────────────────────────────── */

/** Truncate middle of a path, always showing filename + start of dir. */
function truncateMiddle(path: string, maxLen = 40): string {
  const dp = displayPath(path);
  if (dp.length <= maxLen) return dp;
  const sep = pathSeparator;
  const parts = pathSegments(dp);
  const fileName = parts.pop()!;
  const dir = parts.join(sep);
  const keep = maxLen - fileName.length - 4;
  if (keep <= 0) return fileName;
  return dir.slice(0, keep) + sep + "\u2026" + sep + fileName;
}

/* ── Virtualized lists ──────────────────────────────────────────── */

// react-virtual scroll-container bridge. Uses a ref callback so the
// virtualizer gets its scroll element immediately on mount — works in
// both the host webview and bundle iframes (where OverlayScrollbars'
// onOsInitialized callback may not fire).
function useScrollAreaViewport() {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const scrollRef = useCallback((node: HTMLDivElement | null) => {
    setScroller(node);
  }, []);
  // Keep onInit for backward compat but also accept the ref path.
  const onInit = useCallback((os: unknown) => {
    const inst = os as OsInstance | undefined;
    const el = inst?.elements?.().viewport ?? null;
    if (el) setScroller(el);
  }, []);
  return { scroller, onInit, scrollRef };
}

const FILE_ROW_HEIGHT = 28; // px-2 py-1 + 1-line content
const COMMIT_ROW_HEIGHT = 56; // px-3 py-3 + avatar + 2-line content
const GAP_ROW_HEIGHT = 64;
const LOAD_MORE_HEIGHT = 36;

interface VirtualizedFileListProps {
  uniqueFiles: GitFileEntry[];
  selectedFilePath: string | null;
  onSelectFile: (path: string) => void;
  onStageFile: (path: string) => void;
  onUnstageFile: (path: string) => void;
}

function VirtualizedFileList({
  uniqueFiles,
  selectedFilePath,
  onSelectFile,
  onStageFile,
  onUnstageFile,
}: VirtualizedFileListProps) {
  const { scroller, scrollRef } = useScrollAreaViewport();
  const virt = useVirtualizer({
    count: uniqueFiles.length,
    getScrollElement: () => scroller,
    estimateSize: () => FILE_ROW_HEIGHT,
    overscan: 12,
  });

  return (
    <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto">
      <div
        className="page-git__file-lists"
        style={{ height: virt.getTotalSize(), position: "relative" }}
      >
        {virt.getVirtualItems().map((vi) => {
          const file = uniqueFiles[vi.index];
          if (!file) return null;
          const isViewing = selectedFilePath === file.path;
          const segs = pathSegments(file.path);
          const fileName = segs.pop()!;
          const dir = segs.join(pathSeparator);
          return (
            <div
              key={file.path}
              data-index={vi.index}
              ref={virt.measureElement}
              className={`page-git__file-item group flex items-center gap-1.5 px-2 py-1 cursor-pointer border-b-[0.5px] border-foreground/[0.04] hover:bg-foreground/[0.04] ${
                isViewing ? "bg-primary/[0.08]" : ""
              }`}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                transform: `translateY(${vi.start}px)`,
              }}
              onClick={() => onSelectFile(file.path)}
            >
              <GitCheckbox
                checked={file.staged}
                onChange={(checked) =>
                  checked ? onStageFile(file.path) : onUnstageFile(file.path)
                }
              />
              <span
                className="page-git__file-path flex-1 min-w-0 flex items-center"
                title={file.path}
              >
                {dir && (
                  <span className="page-git__file-dir truncate min-w-0 shrink opacity-70">
                    {dir}/
                  </span>
                )}
                <span className="page-git__file-name truncate min-w-0">{fileName}</span>
              </span>
              <FileStatusIcon status={file.status} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── Changes Panel ──────────────────────────────────────────────── */

function ChangesPanel({
  allFiles,
  onStageFile,
  onUnstageFile,
  onStageFiles,
  onUnstageFiles,
  onSelectFile,
  selectedFilePath,
  commitMsg,
  onCommitMsgChange,
  onCommit,
  gitOp,
  doneOp,
  gitError,
  busy,
  stagedCount,
  githubUser,
  isMac,
}: {
  allFiles: GitFileEntry[];
  onStageFile: (path: string) => void;
  onUnstageFile: (path: string) => void;
  onStageFiles: (paths: string[]) => void;
  onUnstageFiles: (paths: string[]) => void;
  onSelectFile: (path: string) => void;
  selectedFilePath: string | null;
  commitMsg: string;
  onCommitMsgChange: (v: string) => void;
  onCommit: () => void;
  gitOp: GitOp;
  doneOp: GitOp;
  gitError: string | null;
  busy: boolean;
  stagedCount: number;
  githubUser: GitHubUser | null;
  isMac: boolean;
}) {
  // Deduplicate by path — a file is "staged" if any entry with that path is staged
  const uniqueFiles = useMemo(() => {
    const map = new Map<string, GitFileEntry>();
    for (const f of allFiles) {
      const existing = map.get(f.path);
      if (!existing) {
        map.set(f.path, f);
      } else if (f.staged && !existing.staged) {
        map.set(f.path, f); // prefer staged entry
      }
    }
    return [...map.values()];
  }, [allFiles]);

  const totalFiles = uniqueFiles.length;
  const stagedFiles = uniqueFiles.filter((f) => f.staged);
  const allStaged = totalFiles > 0 && stagedFiles.length === totalFiles;
  const noneStaged = stagedFiles.length === 0;
  const someStaged = !allStaged && !noneStaged;

  return (
    <>
      {/* Select all header */}
      {totalFiles > 0 && (
        <div className="page-git__select-all icon-tab-bar shrink-0 flex items-center gap-2 px-2 border-b-[0.5px] border-header-border">
          <div
            className="page-git__select-all-label flex items-center gap-2 cursor-pointer min-w-0"
            onClick={() => {
              if (allStaged) {
                const paths = uniqueFiles.filter((f) => f.staged).map((f) => f.path);
                if (paths.length > 0) onUnstageFiles(paths);
              } else {
                const paths = uniqueFiles.filter((f) => !f.staged).map((f) => f.path);
                if (paths.length > 0) onStageFiles(paths);
              }
            }}
          >
            <GitCheckbox
              checked={allStaged}
              indeterminate={someStaged}
              onChange={(next) => {
                if (next) {
                  const paths = uniqueFiles.filter((f) => !f.staged).map((f) => f.path);
                  if (paths.length > 0) onStageFiles(paths);
                } else {
                  const paths = uniqueFiles.filter((f) => f.staged).map((f) => f.path);
                  if (paths.length > 0) onUnstageFiles(paths);
                }
              }}
            />
            <span className="page-git__select-all-text opacity-70 truncate">
              {allStaged ? "Deselect all" : someStaged ? `${stagedFiles.length} of ${totalFiles} staged` : "Select all"}
            </span>
          </div>
        </div>
      )}

      {/* File list or empty state */}
      {totalFiles > 0 ? (
        <VirtualizedFileList
          uniqueFiles={uniqueFiles}
          selectedFilePath={selectedFilePath}
          onSelectFile={onSelectFile}
          onStageFile={onStageFile}
          onUnstageFile={onUnstageFile}
        />
      ) : (
        <div className="page-git__changes-empty flex flex-col items-center justify-center flex-1 min-h-0 gap-1.5">
          <div className="page-git__changes-empty-icon w-6 h-6 rounded-full bg-emerald-500/10 flex items-center justify-center">
            <Check size={11} className="text-emerald-400" />
          </div>
          <span className="tracking-tight font-medium">No changes</span>
          <span className="tracking-tight opacity-70">Working tree clean</span>
        </div>
      )}

      {/* Error */}
      {gitError && (
        <div className="page-git__error shrink-0 px-3 py-2 border-t border-border">
          <span className="text-red-400 break-all">{gitError}</span>
        </div>
      )}

      {/* Commit form — pinned at bottom */}
      <div className="page-git__commit-form shrink-0 flex flex-col gap-1.5 p-2 border-t-[0.5px] border-header-border">
        {/* Current user */}
        {githubUser && (
          <div className="page-git__commit-user flex items-center gap-1.5">
            <GitHubAvatar
              avatarUrl={githubUser.avatarUrl}
              login={githubUser.login}
              size={16}
              className="page-git__commit-user-avatar"
            />
            <span className="page-git__commit-user-name opacity-70 truncate">{githubUser.login}</span>
          </div>
        )}
        <Textarea
          placeholder="Commit message..."
          rows={3}
          value={commitMsg}
          onChange={(e) => onCommitMsgChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (isMac ? e.metaKey : e.ctrlKey) && !busy) onCommit();
          }}
          disabled={busy}
          className="page-git__commit-input resize-none"
        />
        <Button
          variant={stagedCount > 0 ? "default" : "outline"}
          className="page-git__commit-btn w-full h-7"
          onClick={onCommit}
          disabled={busy || totalFiles === 0}
        >
          {gitOp === "commit" ? (
            <Loader2 size={11} className="animate-spin" />
          ) : doneOp === "commit" ? (
            <Check size={11} className="text-emerald-400" />
          ) : null}
          {gitOp === "commit" ? "Committing..." : doneOp === "commit" ? "Committed" : stagedCount > 0 ? `Commit ${stagedCount} staged` : "Commit"}
        </Button>
        <span className="page-git__commit-hint text-center opacity-70">
          {isMac ? "\u2318" : "Ctrl+"}Enter
        </span>
      </div>
    </>
  );
}

/* ── History Panel ──────────────────────────────────────────────── */

function HistoryPanel({
  segments,
  commitCount,
  ahead,
  loading,
  loaded,
  selectedCommit,
  selectedCommitRef,
  onSelectCommit,
  onLoadMore,
  onExpandGap,
  onSearch,
  showGraph,
  graphMap,
  globalMaxLane,
  allBranches,
  onToggleGraph,
  onToggleAllBranches,
  tagMap,
}: {
  segments: HistorySegment[];
  commitCount: number;
  ahead: number;
  loading: boolean;
  loaded: boolean;
  selectedCommit: string | null;
  selectedCommitRef: React.MutableRefObject<HTMLDivElement | null>;
  onSelectCommit: (hash: string) => void;
  onLoadMore: () => void;
  onExpandGap: (direction: "down" | "up") => Promise<void>;
  onSearch: (query: string) => Promise<GitCommitEntry[]>;
  showGraph: boolean;
  graphMap: Map<string, GraphNode>;
  globalMaxLane: number;
  allBranches: boolean;
  onToggleGraph: () => void;
  onToggleAllBranches: () => void;
  tagMap: Map<string, string[]>;
}) {
  const [expandingDown, setExpandingDown] = useState(false);
  const [expandingUp, setExpandingUp] = useState(false);
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<GitCommitEntry[] | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const relativeTime = (ts: number) => {
    const diff = Date.now() / 1000 - ts;
    if (diff < 60) return "just now";
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
    return new Date(ts * 1000).toLocaleDateString();
  };

  let totalLoaded = 0;
  for (const seg of segments) {
    if (seg.type === "commits") totalLoaded += seg.items.length;
  }

  // Debounced search via backend
  const handleSearchChange = (value: string) => {
    setSearch(value);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    const q = value.trim();
    if (!q) {
      setSearchResults(null);
      setSearchLoading(false);
      return;
    }
    setSearchLoading(true);
    searchTimerRef.current = setTimeout(async () => {
      try {
        const results = await onSearch(q);
        setSearchResults(results);
      } catch {
        setSearchResults([]);
      } finally {
        setSearchLoading(false);
      }
    }, 300);
  };

  return (
    <>
    {/* Search */}
    <div className="page-git__history-search shrink-0 flex items-center gap-1.5 px-2 py-1 border-b-[0.5px] border-header-border">
      <Search size={11} className="shrink-0 opacity-70" />
      <input
        placeholder="Search commits, tags..."
        value={search}
        onChange={(e) => handleSearchChange(e.target.value)}
        autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
        className="page-git__history-search-input flex-1 bg-transparent outline-none placeholder:opacity-70 tracking-tight"
      />
        <button
          onClick={onToggleGraph}
          className={`page-git__graph-toggle shrink-0 flex items-center justify-center w-5 h-5 rounded ${showGraph ? "bg-primary/15 text-primary" : "opacity-70 hover:opacity-100"}`}
          title="Toggle commit graph"
        >
          <GitGraph size={11} />
        </button>
        {showGraph && (
          <button
            onClick={onToggleAllBranches}
            className={`page-git__branches-toggle shrink-0 flex items-center justify-center px-1.5 h-5 rounded tracking-tight font-medium ${allBranches ? "bg-primary/15 text-primary" : "opacity-70 hover:opacity-100"}`}
            title="Show all branches"
          >
            All
          </button>
        )}
    </div>

    <VirtualizedHistoryList
      segments={segments}
      searchResults={searchResults}
      searchLoading={searchLoading}
      loading={loading}
      loaded={loaded}
      commitCount={commitCount}
      ahead={ahead}
      totalLoaded={totalLoaded}
      selectedCommit={selectedCommit}
      selectedCommitRef={selectedCommitRef}
      showGraph={showGraph}
      graphMap={graphMap}
      globalMaxLane={globalMaxLane}
      tagMap={tagMap}
      onSelectCommit={onSelectCommit}
      onExpandGap={onExpandGap}
      onLoadMore={onLoadMore}
      expandingDown={expandingDown}
      expandingUp={expandingUp}
      setExpandingDown={setExpandingDown}
      setExpandingUp={setExpandingUp}
      relativeTime={relativeTime}
    />
    </>
  );
}

// ── Virtualized history (segments + gaps + load-more) ─────────────

type HistoryRow =
  | { kind: "commit"; commit: GitCommitEntry; segIdx: number; segItemIdx: number }
  | { kind: "gap"; segIdx: number; gapStart: number; gapEnd: number }
  | { kind: "load-more" };

interface VirtualizedHistoryListProps {
  segments: HistorySegment[];
  searchResults: GitCommitEntry[] | null;
  searchLoading: boolean;
  loading: boolean;
  loaded: boolean;
  commitCount: number;
  ahead: number;
  totalLoaded: number;
  selectedCommit: string | null;
  selectedCommitRef: React.MutableRefObject<HTMLDivElement | null>;
  showGraph: boolean;
  graphMap: Map<string, GraphNode>;
  globalMaxLane: number;
  tagMap: Map<string, string[]>;
  onSelectCommit: (hash: string) => void;
  onExpandGap: (direction: "down" | "up") => Promise<void>;
  onLoadMore: () => void;
  expandingDown: boolean;
  expandingUp: boolean;
  setExpandingDown: (v: boolean) => void;
  setExpandingUp: (v: boolean) => void;
  relativeTime: (ts: number) => string;
}

function VirtualizedHistoryList(props: VirtualizedHistoryListProps) {
  const {
    segments, searchResults, searchLoading, loading, loaded, commitCount,
    ahead, totalLoaded, selectedCommit, selectedCommitRef, showGraph,
    graphMap, globalMaxLane, tagMap, onSelectCommit, onExpandGap, onLoadMore,
    expandingDown, expandingUp, setExpandingDown, setExpandingUp, relativeTime,
  } = props;

  const { scroller, onInit, scrollRef } = useScrollAreaViewport();

  // Flatten segments + gaps + load-more into a single row stream for the
  // virtualizer. Search results take a separate non-virtualized path because
  // the backend caps them at 50 — not enough volume to need windowing.
  const rows = useMemo<HistoryRow[]>(() => {
    if (searchResults) return [];
    const out: HistoryRow[] = [];
    segments.forEach((segment, segIdx) => {
      if (segment.type === "gap") {
        out.push({ kind: "gap", segIdx, gapStart: segment.gapStart, gapEnd: segment.gapEnd });
        return;
      }
      segment.items.forEach((commit, segItemIdx) => {
        out.push({ kind: "commit", commit, segIdx, segItemIdx });
      });
    });
    if (totalLoaded < commitCount) out.push({ kind: "load-more" });
    return out;
  }, [segments, searchResults, totalLoaded, commitCount]);

  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller,
    estimateSize: (i) => {
      const row = rows[i];
      if (!row) return COMMIT_ROW_HEIGHT;
      if (row.kind === "gap") return GAP_ROW_HEIGHT;
      if (row.kind === "load-more") return LOAD_MORE_HEIGHT;
      return showGraph ? GRAPH_ROW_HEIGHT : COMMIT_ROW_HEIGHT;
    },
    overscan: 8,
  });

  const renderCommitRow = (commit: GitCommitEntry, segIdx: number, segItemIdx: number) => {
    const graphNode = showGraph ? graphMap.get(commit.hash) : undefined;
    const isSelected = selectedCommit === commit.hash;
    const globalIdx = segIdx === 0 ? segItemIdx : ahead;
    const unpushed = segIdx === 0 && globalIdx < ahead;
    return (
      <div
        ref={isSelected ? selectedCommitRef : undefined}
        className={`page-git__history-row flex items-center gap-2.5 px-3 cursor-pointer border-b border-foreground/[0.08] hover:bg-foreground/[0.04] ${
          isSelected ? "bg-primary/[0.08]" : ""
        }`}
        style={showGraph ? { height: GRAPH_ROW_HEIGHT } : { paddingTop: '0.875rem', paddingBottom: '0.875rem' }}
        onClick={() => onSelectCommit(commit.hash)}
      >
        {graphNode && <GraphColumn node={graphNode} globalMaxLane={globalMaxLane} />}
        <CommitAvatar
          email={commit.email || null}
          name={commit.author}
          size={20}
          className="page-git__history-avatar"
        />
        <div className="page-git__history-content flex-1 min-w-0">
          <div className="page-git__history-msg truncate font-medium tracking-tight leading-[1.35]">
            {commit.message}
          </div>
          <div className="page-git__history-meta flex items-center gap-1 opacity-70 leading-[1.35]">
            <span className="truncate max-w-[80px]">{commit.author}</span>
            <span className="opacity-70">&middot;</span>
            <span className="tabular-nums shrink-0">{commit.shortHash}</span>
            <span className="opacity-70">&middot;</span>
            <span className="tabular-nums shrink-0">{relativeTime(commit.timestamp)}</span>
          </div>
        </div>
        {tagMap.get(commit.hash) && (
          <div className="page-git__history-tags shrink-0 flex flex-col items-end gap-0.5">
            {tagMap.get(commit.hash)!.map((tagName) => (
              <span
                key={tagName}
                className="page-git__history-tag inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-primary/15 text-primary font-bold leading-none"
              >
                <Tag size={8} />
                {tagName}
              </span>
            ))}
          </div>
        )}
        {unpushed && (
          <span
            className="page-git__history-unpushed shrink-0 inline-flex items-center justify-center w-5 h-5 rounded-full bg-primary/15 text-primary"
            title="Not pushed"
          >
            <ArrowUp size={13} strokeWidth={2.5} />
          </span>
        )}
      </div>
    );
  };

  return (
    <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto">
      <div className="page-git__history">
        {loading && totalLoaded === 0 && (
          <div className="page-git__history-loading flex items-center justify-center py-10">
            <Loader2 size={12} className="animate-spin opacity-70" />
          </div>
        )}

        {loaded && totalLoaded === 0 && !loading && (
          <div className="page-git__history-empty flex flex-col items-center justify-center min-h-[200px] gap-1.5">
            <div className="page-git__history-empty-icon w-6 h-6 rounded-full bg-foreground/[0.04] flex items-center justify-center">
              <GitCommitIcon size={11} className="opacity-70" />
            </div>
            <span className="tracking-tight font-medium">No commits yet</span>
          </div>
        )}

        {searchLoading && (
          <div className="page-git__history-search-loading flex items-center justify-center py-4">
            <Loader2 size={12} className="animate-spin opacity-70" />
          </div>
        )}

        {searchResults && !searchLoading && searchResults.length === 0 && (
          <div className="page-git__history-search-empty flex flex-col items-center justify-center py-8 gap-1">
            <span className="tracking-tight opacity-70">No matching commits</span>
          </div>
        )}

        {searchResults && !searchLoading && searchResults.map((commit) => {
          const isSelected = selectedCommit === commit.hash;
          return (
            <div
              key={commit.hash}
              ref={isSelected ? selectedCommitRef : undefined}
              className={`page-git__history-row flex items-start gap-2.5 px-3 py-3 cursor-pointer border-b border-foreground/[0.08] hover:bg-foreground/[0.04] ${
                isSelected ? "bg-primary/[0.08]" : ""
              }`}
              onClick={() => onSelectCommit(commit.hash)}
            >
              <CommitAvatar
                email={commit.email || null}
                name={commit.author}
                size={20}
                className="page-git__history-avatar mt-0.5"
              />
              <div className="page-git__history-content flex-1 min-w-0">
                <div className="page-git__history-msg truncate font-medium tracking-tight leading-[1.35]">
                  {commit.message}
                </div>
                <div className="page-git__history-meta flex items-center gap-1 opacity-70 leading-[1.35]">
                  <span className="truncate max-w-[80px]">{commit.author}</span>
                  <span className="opacity-70">&middot;</span>
                  <span className="tabular-nums shrink-0">{commit.shortHash}</span>
                  <span className="opacity-70">&middot;</span>
                  <span className="tabular-nums shrink-0">{relativeTime(commit.timestamp)}</span>
                </div>
              </div>
              {tagMap.get(commit.hash) && (
                <div className="page-git__history-tags shrink-0 flex flex-col items-end gap-0.5 mt-0.5">
                  {tagMap.get(commit.hash)!.map((tagName) => (
                    <span
                      key={tagName}
                      className="page-git__history-tag inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-primary/15 text-primary font-bold leading-none"
                    >
                      <Tag size={8} />
                      {tagName}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {!searchResults && (
          <div style={{ height: virt.getTotalSize(), position: "relative" }}>
            {virt.getVirtualItems().map((vi) => {
              const row = rows[vi.index];
              if (!row) return null;
              const baseStyle: React.CSSProperties = {
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                transform: `translateY(${vi.start}px)`,
              };

              if (row.kind === "gap") {
                const skipped = row.gapEnd - row.gapStart;
                return (
                  <div
                    key={`gap-${row.segIdx}`}
                    data-index={vi.index}
                    ref={virt.measureElement}
                    style={baseStyle}
                    className="page-git__history-gap flex flex-col items-center gap-1 py-2 border-b-[0.5px] border-foreground/[0.04]"
                  >
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => { setExpandingDown(true); await onExpandGap("down"); setExpandingDown(false); }}
                      disabled={expandingDown}
                      className="page-git__history-gap-down"
                    >
                      {expandingDown ? <Loader2 size={10} className="animate-spin" /> : <ArrowDown size={10} />}
                      Load next 30
                    </Button>
                    <span className="page-git__history-gap-label opacity-70 tracking-tight">
                      {skipped} commits skipped
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => { setExpandingUp(true); await onExpandGap("up"); setExpandingUp(false); }}
                      disabled={expandingUp}
                      className="page-git__history-gap-up"
                    >
                      {expandingUp ? <Loader2 size={10} className="animate-spin" /> : <ArrowUp size={10} />}
                      Load previous 30
                    </Button>
                  </div>
                );
              }

              if (row.kind === "load-more") {
                return (
                  <div
                    key="load-more"
                    data-index={vi.index}
                    ref={virt.measureElement}
                    style={baseStyle}
                    className="page-git__history-more flex justify-center py-2"
                  >
                    <Button size="sm" variant="ghost" onClick={onLoadMore} disabled={loading}>
                      {loading ? <Loader2 size={10} className="animate-spin" /> : null}
                      Load more
                    </Button>
                  </div>
                );
              }

              return (
                <div
                  key={row.commit.hash}
                  data-index={vi.index}
                  ref={virt.measureElement}
                  style={baseStyle}
                >
                  {renderCommitRow(row.commit, row.segIdx, row.segItemIdx)}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Tags Panel ────────────────────────────────────────────────── */

function TagsPanel({
  tags,
  loading,
  loaded,
  commits,
  onSelectTag,
}: {
  tags: GitTagEntry[];
  loading: boolean;
  loaded: boolean;
  commits: GitCommitEntry[];
  onSelectTag: (commitHash: string) => void;
}) {
  const [search, setSearch] = useState("");

  // Build a commit timestamp map for sorting
  const commitTimestamps = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of commits) map.set(c.hash, c.timestamp);
    return map;
  }, [commits]);

  const sortedTags = useMemo(() => {
    return [...tags].sort((a, b) => {
      const tsA = commitTimestamps.get(a.commitHash) ?? 0;
      const tsB = commitTimestamps.get(b.commitHash) ?? 0;
      return tsB - tsA;
    });
  }, [tags, commitTimestamps]);

  const filteredTags = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sortedTags;
    return sortedTags.filter((tag) =>
      tag.name.toLowerCase().includes(q) ||
      tag.commitHash.startsWith(q)
    );
  }, [sortedTags, search]);

  const relativeTime = (ts: number) => {
    const diff = Date.now() / 1000 - ts;
    if (diff < 60) return "just now";
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
    return new Date(ts * 1000).toLocaleDateString();
  };

  return (
    <>
      {/* Search */}
      <div className="page-git__tags-search shrink-0 flex items-center gap-1.5 px-2 py-1 border-b-[0.5px] border-header-border">
        <Search size={11} className="shrink-0 opacity-70" />
        <input
          placeholder="Search tags..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
          className="page-git__tags-search-input flex-1 bg-transparent outline-none placeholder:opacity-70 tracking-tight"
        />
      </div>

      <ScrollArea className="flex-1 min-h-0">
        <div className="page-git__tags">
          {loading && tags.length === 0 && (
            <div className="page-git__tags-loading flex items-center justify-center py-10">
              <Loader2 size={12} className="animate-spin opacity-70" />
            </div>
          )}

          {loaded && tags.length === 0 && !loading && (
            <div className="page-git__tags-empty flex flex-col items-center justify-center min-h-[200px] gap-1.5">
              <div className="page-git__tags-empty-icon w-6 h-6 rounded-full bg-foreground/[0.04] flex items-center justify-center">
                <Tag size={11} className="opacity-70" />
              </div>
              <span className="tracking-tight font-medium">No tags</span>
            </div>
          )}

          {filteredTags.map((tag) => {
            const ts = commitTimestamps.get(tag.commitHash);
            return (
              <div
                key={tag.name}
                className="page-git__tag-row flex items-center gap-2 px-2.5 py-1.5 cursor-pointer border-b-[0.5px] border-foreground/[0.04] hover:bg-foreground/[0.04]"
                onClick={() => onSelectTag(tag.commitHash)}
              >
                <Tag size={11} className="shrink-0 opacity-70" />
                <span className="page-git__tag-name flex-1 min-w-0 truncate font-medium tracking-tight">
                  {tag.name}
                </span>
                <span className="page-git__tag-meta shrink-0 flex items-center gap-1 opacity-70 tabular-nums">
                  {tag.commitHash.slice(0, 7)}
                  {ts != null && (
                    <>
                      <span className="opacity-70">&middot;</span>
                      {relativeTime(ts)}
                    </>
                  )}
                </span>
              </div>
            );
          })}

          {search && filteredTags.length === 0 && tags.length > 0 && (
            <div className="page-git__tags-no-results flex flex-col items-center justify-center py-8 gap-1">
              <span className="tracking-tight opacity-70">No matching tags</span>
            </div>
          )}
        </div>
      </ScrollArea>
    </>
  );
}

/* ── Diff Viewer ────────────────────────────────────────────────── */

function DiffViewer({
  filePath,
  commitHash,
  onOpenInEditor,
  diffViewMode,
  onDiffViewModeChange,
  originalContent,
  modifiedContent,
  contentLoading,
}: {
  filePath: string;
  commitHash: string | null;
  onOpenInEditor: () => void;
  diffViewMode: DiffViewMode;
  onDiffViewModeChange: (mode: DiffViewMode) => void;
  originalContent: string | null;
  modifiedContent: string | null;
  contentLoading: boolean;
}) {
  return (
    <>
      {/* Diff header */}
      <div className="page-git__diff-header icon-tab-bar shrink-0 flex items-center gap-1.5 px-2.5 border-b-[0.5px] border-header-border">
        <FileText size={10} className="shrink-0 opacity-70" />
        <span className="page-git__diff-filename font-medium tracking-tight truncate flex-1">
          {filePath}
        </span>

        {/* Mode toggle */}
        <div className="page-git__diff-mode flex items-center gap-0.5 rounded bg-foreground/[0.05] p-0.5">
          {(["inline", "side-by-side"] as DiffViewMode[]).map((m) => (
            <button
              key={m}
              onClick={() => onDiffViewModeChange(m)}
              className={`page-git__diff-mode-btn px-1.5 py-0.5 rounded-[4px] tracking-tight font-medium ${
                diffViewMode === m ? "bg-background shadow-sm" : "opacity-70 hover:opacity-100"
              }`}
            >
              {m === "side-by-side" ? "Side by Side" : "Inline"}
            </button>
          ))}
        </div>

        {!commitHash && (
          <button
            className="page-git__diff-open flex items-center gap-1 opacity-70 hover:opacity-100 font-medium tracking-tight shrink-0"
            onClick={onOpenInEditor}
          >
            <ExternalLink size={10} />
            Open
          </button>
        )}
      </div>

      {/* Diff content */}
      {contentLoading ? (
        <div className="page-git__diff-loading flex-1 flex items-center justify-center">
          <Loader2 size={12} className="animate-spin opacity-70" />
        </div>
      ) : (
        <DiffCodeEditor
          original={originalContent ?? ""}
          modified={modifiedContent ?? ""}
          mode={diffViewMode}
          language={detectLanguage(filePath)}
          theme="vs-dark"
          filePath={filePath}
        />
      )}
    </>
  );
}
