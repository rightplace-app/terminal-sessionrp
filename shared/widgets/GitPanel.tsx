import { useState, useCallback, useEffect, useMemo } from "react";
import { useAtomValue } from "jotai";
import { invoke } from "@tauri-apps/api/core";
import { activeTabAtom } from "@rightplace/applet-host-compat/host-stubs";
import { projectsAtom } from "@rightplace/applet-host-compat/compat/projectAtoms";
import { metaPageContextAtom } from "@rightplace/applet-host-compat/host-stubs";
import {
  GitBranch,
  RefreshCw,
  ArrowUp,
  ArrowDown,
  BarChart3,
  Users,
  Loader2,
  FolderOpen,
} from "lucide-react";
import { WidgetSectionLayout, type WidgetSection } from "./WidgetSectionLayout";
import { useGitStatusCache } from "@shared/git-page/gitStatusCache";

// ── Types ────────────────────────────────────────────────────────

interface GitContributor {
  name: string;
  email: string;
  commits: number;
  lastCommitTs: number;
}

interface GitActivityDay {
  date: string; // YYYY-MM-DD
  count: number;
}

// ── Cache helpers ────────────────────────────────────────────────

const CACHE_NS = "git_widget";

async function getCached<T>(projectId: string, key: string): Promise<T | null> {
  try {
    const json = await invoke<string | null>("cmd_appcache_get", { namespace: CACHE_NS, key: `${projectId}:${key}` });
    if (!json) return null;
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

async function setCache(projectId: string, key: string, data: unknown): Promise<void> {
  try {
    await invoke("cmd_appcache_set", { namespace: CACHE_NS, key: `${projectId}:${key}`, value: JSON.stringify(data) });
  } catch {}
}

// ── Sections ─────────────────────────────────────────────────────

const SECTIONS: WidgetSection[] = [
  { id: "stats", label: "Stats", icon: BarChart3 },
  { id: "contributors", label: "Contributors", icon: Users },
];

const DEFAULT_COLLAPSED: Record<string, boolean> = {};

// ── Helpers ──────────────────────────────────────────────────────

function relativeTime(ts: number): string {
  const now = Math.floor(Date.now() / 1000);
  const diff = now - ts;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(ts * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function initial(name: string): string {
  return (name[0] ?? "?").toUpperCase();
}

// ── Main Component ───────────────────────────────────────────────

export default function GitPanel() {
  const activeTab = useAtomValue(activeTabAtom);
  const projects = useAtomValue(projectsAtom);
  const metaPageContext = useAtomValue(metaPageContextAtom);

  // Derive project: prefer meta page context (handles project page navigation),
  // fall back to active tab's project (handles pane tabs).
  const project = useMemo(() => {
    const metaProjectId = metaPageContext?.project?.id;
    const tabProjectId = activeTab?.project?.id;
    const effectiveId = metaProjectId ?? tabProjectId;
    if (!effectiveId) return null;
    return projects.find((p) => p.id === effectiveId) ?? null;
  }, [metaPageContext?.project?.id, activeTab?.project?.id, projects]);

  const projectId = project?.id ?? null;

  // Resource-specific folder path override (e.g. git_repo resource's rootPath)
  const resourceFolderPath = metaPageContext?.resource?.folderPath;

  // Cache key incorporates resource folder to avoid mixing project/resource data
  const cacheKey = resourceFolderPath ?? projectId ?? "";

  // Status reads through the shared cache so we don't re-walk the working tree
  // on top of ProjectGitPage's own load. 5s TTL coalesces the two consumers.
  const { status: gitStatus, reload: reloadStatus } = useGitStatusCache(projectId, resourceFolderPath);
  const [loading, setLoading] = useState(false);

  // Contributor count for the section badge — loaded lazily inside
  // ContributorsSection. The section reports its count back here so the
  // accordion badge updates without forcing the contributors fetch when the
  // section is collapsed.
  const [contributorCount, setContributorCount] = useState(0);

  // Bumped on refresh-button click. Sections that are mounted (i.e. expanded)
  // observe the change and re-fetch their slice. Collapsed sections are
  // unmounted and pick up the latest data when the user expands them.
  const [refreshTick, setRefreshTick] = useState(0);

  const handleRefresh = useCallback(async () => {
    setLoading(true);
    try {
      await reloadStatus();
      setRefreshTick((n) => n + 1);
    } finally {
      setLoading(false);
    }
  }, [reloadStatus]);

  // All hooks above early returns
  const badges = useMemo(() => ({
    contributors: contributorCount || undefined,
  }), [contributorCount]);

  const projectName = activeTab?.project?.name ?? metaPageContext?.project?.name ?? null;

  // ── Empty states ──

  if (!project) {
    return (
      <div className="widget-git h-full flex flex-col">
        <Header onRefresh={() => {}} projectName={null} loading={false} />
        <div className="flex-1 flex flex-col items-center justify-center px-4 gap-2">
          <FolderOpen size={20} className="opacity-70" />
          <p className="widget-git__empty text-center opacity-70">Open a project to view git info</p>
        </div>
      </div>
    );
  }

  const hasFolder = !!resourceFolderPath || !!project.folderPath;

  if (!hasFolder || (gitStatus && !gitStatus.initialized)) {
    return (
      <div className="widget-git h-full flex flex-col">
        <Header onRefresh={handleRefresh} projectName={projectName} loading={loading} />
        <div className="flex-1 flex flex-col items-center justify-center px-4 gap-2">
          <GitBranch size={20} className="opacity-70" />
          <p className="widget-git__empty text-center opacity-70">
            {!hasFolder ? "No folder path set" : "No git repository"}
          </p>
        </div>
      </div>
    );
  }

  if (!gitStatus) {
    return (
      <div className="widget-git h-full flex flex-col">
        <Header onRefresh={handleRefresh} projectName={projectName} loading={loading} />
        <div className="flex-1 flex items-center justify-center">
          <Loader2 size={16} className="animate-spin opacity-70" />
        </div>
      </div>
    );
  }

  const totalCommits = gitStatus.commitCount;

  const renderSection = (section: WidgetSection) => {
    if (section.id === "stats") {
      return (
        <StatsSection
          status={gitStatus}
          projectId={projectId!}
          folderPath={resourceFolderPath}
          cacheKey={cacheKey}
          refreshTick={refreshTick}
        />
      );
    }
    if (section.id === "contributors") {
      return (
        <ContributorsSection
          totalCommits={totalCommits}
          projectId={projectId!}
          folderPath={resourceFolderPath}
          cacheKey={cacheKey}
          refreshTick={refreshTick}
          onCountChange={setContributorCount}
        />
      );
    }
    return null;
  };

  const renderActions = (section: WidgetSection) => {
    if (section.id === "stats") {
      return (
        <button
          onClick={handleRefresh}
          className="widget-git__refresh flex items-center justify-center w-5 h-5 rounded opacity-70 hover:opacity-100 hover:bg-foreground/[0.06]"
        >
          <RefreshCw size={10} className={loading ? "animate-spin" : ""} />
        </button>
      );
    }
    return null;
  };

  return (
    <div className="widget-git h-full flex flex-col">
      <Header onRefresh={handleRefresh} projectName={projectName} loading={loading} />
      <div className="flex-1 min-h-0">
        <WidgetSectionLayout
          storageKey="rp:gitWidgetSections"
          sections={SECTIONS}
          defaultCollapsed={DEFAULT_COLLAPSED}
          renderSection={renderSection}
          renderActions={renderActions}
          badges={badges}
        />
      </div>
    </div>
  );
}

// ── Header ───────────────────────────────────────────────────────

function Header({ onRefresh, projectName, loading }: { onRefresh: () => void; projectName: string | null; loading: boolean }) {
  return (
    <div className="widget-git__header shrink-0 h-8 flex items-center justify-between px-3 border-b-[0.5px] border-header-border gap-2">
      <span className="nav-section-title shrink-0">Git</span>
      {projectName && (
        <span className="widget-git__project truncate font-medium opacity-70 flex-1 text-right">{projectName}</span>
      )}
      <button
        onClick={onRefresh}
        className="widget-git__refresh-btn flex items-center justify-center w-5 h-5 rounded shrink-0 opacity-70 hover:opacity-100 hover:bg-foreground/[0.06]"
      >
        <RefreshCw size={11} className={loading ? "animate-spin" : ""} />
      </button>
    </div>
  );
}

// ── Stats Section ────────────────────────────────────────────────

function StatRow({ label, value, icon }: { label: string; value: string | number; icon?: React.ReactNode }) {
  return (
    <div className="widget-git__stat-row flex items-center justify-between py-1 px-3">
      <span className="widget-git__stat-label flex items-center gap-1.5 opacity-70">
        {icon}
        {label}
      </span>
      <span className="widget-git__stat-value font-medium tabular-nums">{value}</span>
    </div>
  );
}

interface StatsSectionProps {
  status: { branch: string | null; commitCount: number; hasRemote: boolean; ahead: number; behind: number; changedFiles: number; untrackedFiles: number; remoteUrl: string | null };
  projectId: string;
  folderPath: string | undefined;
  cacheKey: string;
  refreshTick: number;
}

function StatsSection({ status, projectId, folderPath, cacheKey, refreshTick }: StatsSectionProps) {
  const [activity, setActivity] = useState<GitActivityDay[]>([]);

  // Heatmap data — fetched only when this section is expanded (i.e. mounted).
  // The accordion unmounts collapsed children, so the activity walk doesn't
  // run until the user opens the Stats section.
  useEffect(() => {
    let cancelled = false;
    const fp = folderPath ? { folderPath } : {};
    void (async () => {
      const cached = await getCached<GitActivityDay[]>(cacheKey, "activity");
      if (!cancelled && cached) setActivity(cached);
      try {
        const fresh = await invoke<GitActivityDay[]>("cmd_git_activity", { projectId, ...fp });
        if (cancelled) return;
        setActivity(fresh);
        void setCache(cacheKey, "activity", fresh);
      } catch {
        // silent
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, folderPath, cacheKey, refreshTick]);

  const pendingCount = status.changedFiles + status.untrackedFiles;
  return (
    <div className="widget-git__stats py-1">
      <StatRow label="Branch" value={status.branch ?? "—"} icon={<GitBranch size={11} />} />
      <StatRow label="Commits" value={status.commitCount} />
      {status.hasRemote && <StatRow label="Ahead" value={status.ahead} icon={<ArrowUp size={11} />} />}
      {status.hasRemote && <StatRow label="Behind" value={status.behind} icon={<ArrowDown size={11} />} />}
      <StatRow label="Pending changes" value={pendingCount} />
      {status.remoteUrl && (
        <div className="widget-git__stat-row flex items-center justify-between py-1 px-3">
          <span className="widget-git__stat-label opacity-70">Remote</span>
          <span className="widget-git__stat-value font-mono truncate max-w-[160px]" title={status.remoteUrl}>
            {status.remoteUrl.replace(/^https?:\/\//, "").replace(/\.git$/, "")}
          </span>
        </div>
      )}
      {activity.length > 0 && (
        <div className="widget-git__heatmap px-3 py-2">
          <Heatmap activity={activity} />
        </div>
      )}
    </div>
  );
}

// ── Heatmap ──────────────────────────────────────────────────────

const WEEKS = 20;
const DAYS_PER_WEEK = 7;

function Heatmap({ activity }: { activity: GitActivityDay[] }) {
  // Build lookup: date string → count
  const countMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const d of activity) map.set(d.date, d.count);
    return map;
  }, [activity]);

  // Build grid: WEEKS columns x 7 rows, ending today
  const { grid, maxCount, months } = useMemo(() => {
    const today = new Date();
    const todayDay = today.getDay(); // 0=Sun
    // Start from WEEKS ago, aligned to Sunday
    const startDate = new Date(today);
    startDate.setDate(startDate.getDate() - (WEEKS * 7) - todayDay);

    const cells: { date: string; count: number; col: number; row: number }[] = [];
    let max = 0;
    const monthLabels: { label: string; col: number }[] = [];
    let lastMonth = -1;

    for (let w = 0; w < WEEKS + 1; w++) {
      for (let d = 0; d < DAYS_PER_WEEK; d++) {
        const date = new Date(startDate);
        date.setDate(date.getDate() + w * 7 + d);
        if (date > today) continue;

        const dateStr = date.toISOString().slice(0, 10);
        const count = countMap.get(dateStr) ?? 0;
        if (count > max) max = count;
        cells.push({ date: dateStr, count, col: w, row: d });

        const month = date.getMonth();
        if (month !== lastMonth && d === 0) {
          monthLabels.push({
            label: date.toLocaleDateString(undefined, { month: "short" }),
            col: w,
          });
          lastMonth = month;
        }
      }
    }

    return { grid: cells, maxCount: max, months: monthLabels };
  }, [countMap]);

  const cellSize = 8;
  const gap = 2;
  const step = cellSize + gap;
  const svgWidth = (WEEKS + 1) * step;
  const svgHeight = DAYS_PER_WEEK * step + 12; // +12 for month labels

  function intensity(count: number): string {
    if (count === 0) return "var(--foreground-rgb, 128 128 128) / 0.06";
    if (maxCount === 0) return "var(--foreground-rgb, 128 128 128) / 0.06";
    const level = Math.ceil((count / maxCount) * 4);
    switch (level) {
      case 1: return "74 222 128 / 0.4";  // green-400
      case 2: return "34 197 94 / 0.6";   // green-500
      case 3: return "22 163 74 / 0.8";   // green-600
      default: return "21 128 61 / 1";    // green-700
    }
  }

  return (
    <div className="widget-git__heatmap-grid">
      <svg width="100%" viewBox={`0 0 ${svgWidth} ${svgHeight}`} className="block">
        {/* Month labels */}
        {months.map((m) => (
          <text
            key={m.col}
            x={m.col * step}
            y={8}
            fill="currentColor"
            opacity={0.4}
            style={{ fontSize: 7 }}
          >
            {m.label}
          </text>
        ))}
        {/* Cells */}
        {grid.map((cell) => (
          <rect
            key={cell.date}
            x={cell.col * step}
            y={12 + cell.row * step}
            width={cellSize}
            height={cellSize}
            rx={1.5}
            fill={`rgb(${intensity(cell.count)})`}
          >
            <title>{`${cell.date}: ${cell.count} commits`}</title>
          </rect>
        ))}
      </svg>
    </div>
  );
}

// ── Contributors Section ─────────────────────────────────────────

interface ContributorsSectionProps {
  totalCommits: number;
  projectId: string;
  folderPath: string | undefined;
  cacheKey: string;
  refreshTick: number;
  onCountChange: (n: number) => void;
}

function ContributorsSection({ totalCommits, projectId, folderPath, cacheKey, refreshTick, onCountChange }: ContributorsSectionProps) {
  const [contributors, setContributors] = useState<GitContributor[]>([]);

  // Walks the entire commit history — heavy on big repos. Defer to the
  // moment the section is actually rendered (i.e. expanded). The accordion
  // unmounts the children when collapsed, so this effect doesn't fire.
  useEffect(() => {
    let cancelled = false;
    const fp = folderPath ? { folderPath } : {};
    void (async () => {
      const cached = await getCached<GitContributor[]>(cacheKey, "contributors");
      if (!cancelled && cached) {
        setContributors(cached);
        onCountChange(cached.length);
      }
      try {
        const fresh = await invoke<GitContributor[]>("cmd_git_contributors", { projectId, ...fp });
        if (cancelled) return;
        setContributors(fresh);
        onCountChange(fresh.length);
        void setCache(cacheKey, "contributors", fresh);
      } catch {
        // silent
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, folderPath, cacheKey, refreshTick, onCountChange]);

  if (contributors.length === 0) {
    return (
      <div className="widget-git__contributors-empty py-3 px-3 opacity-70 text-center">
        <Loader2 size={12} className="animate-spin inline-block mr-1" />
        Loading…
      </div>
    );
  }

  return (
    <div className="widget-git__contributors py-1">
      {contributors.slice(0, 10).map((c) => {
        const pct = totalCommits > 0 ? Math.round((c.commits / totalCommits) * 100) : 0;
        return (
          <div key={c.email || c.name} className="widget-git__contributor flex items-center gap-2 py-1 px-3">
            <div className="widget-git__contributor-avatar w-5 h-5 rounded-full bg-foreground/[0.08] flex items-center justify-center font-medium shrink-0">
              {initial(c.name)}
            </div>
            <div className="widget-git__contributor-info flex-1 min-w-0">
              <div className="widget-git__contributor-name truncate font-medium tracking-tight">{c.name}</div>
              <div className="widget-git__contributor-meta opacity-70 truncate">
                {c.commits} commits &middot; {pct}% &middot; {relativeTime(c.lastCommitTs)}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
