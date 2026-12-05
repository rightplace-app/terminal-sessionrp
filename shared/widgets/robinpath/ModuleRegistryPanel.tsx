import { useState, useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Badge,
  Button,
  Input,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  useToast,
} from "@rightplace/ui";
import { Search, Download, Check, ChevronLeft, ChevronRight, Package, Star, Trash2, Loader2, ArrowUpDown } from "lucide-react";
import type { InstalledModuleInfo } from "@robinpath/core-react";
import type { RegistryModule, RegistrySearchResult } from "./types";
import { MODULE_CATEGORIES, MODULE_SORTS } from "./types";
import { useModuleIcon } from "@rightplace/applet-host-compat/host-stubs";

/* ─── Registry-row avatar (icon with category-color fallback) ─────────────── */

function RegistryAvatar({ name, catColor }: { name: string; catColor: string }) {
  const iconUrl = useModuleIcon(name);
  if (iconUrl) {
    return (
      <div className="panel-module-registry__avatar-icon w-8 h-8 rounded-lg overflow-hidden bg-white shrink-0 flex items-center justify-center ring-1 ring-border/30">
        <img src={iconUrl} alt={name} className="w-full h-full object-contain p-1" />
      </div>
    );
  }
  return (
    <div className={`panel-module-registry__avatar w-8 h-8 rounded-lg ${catColor} flex items-center justify-center text-white font-medium shrink-0`} style={{ fontSize: 10 }}>
      {(name || "").slice(0, 2).toUpperCase()}
    </div>
  );
}

/* ─── Helpers ───────────────────────────────────────────────────────────────── */

const CATEGORY_COLORS: Record<string, string> = {
  utilities: "bg-slate-500", devops: "bg-orange-500", productivity: "bg-emerald-500",
  web: "bg-blue-500", sales: "bg-purple-500", marketing: "bg-pink-500",
  data: "bg-cyan-500", communication: "bg-amber-500", ai: "bg-violet-500",
};

function formatNumber(n?: number): string {
  if (!n) return "0";
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/* ─── Component ─────────────────────────────────────────────────────────────── */

interface ModuleRegistryPanelProps {
  installedModules: InstalledModuleInfo[];
  onModulesChanged: () => void;
}

export default function ModuleRegistryPanel({ installedModules, onModulesChanged }: ModuleRegistryPanelProps) {
  const showToast = useToast();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<RegistryModule[]>([]);
  const [pagination, setPagination] = useState<{ page: number; pages: number; total: number }>({ page: 1, pages: 1, total: 0 });
  const [loading, setLoading] = useState(false);
  const [category, setCategory] = useState("");
  const [sort, setSort] = useState("downloads");
  const [installingSet, setInstallingSet] = useState<Set<string>>(new Set());
  const [uninstallingSet, setUninstallingSet] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [initialLoad, setInitialLoad] = useState(true);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const installedNames = new Set(installedModules.map((m) => m.name));

  const fetchModules = useCallback(
    async (searchQuery: string, cat: string, sortBy: string, page: number) => {
      setLoading(true);
      setError(null);
      try {
        const result = await invoke<RegistrySearchResult>("cmd_rp_registry_search", {
          query: searchQuery || null, category: cat || null, sort: sortBy || null, page, limit: 20,
        });
        setResults(result.data || []);
        setPagination({ page: result.pagination?.page ?? 1, pages: result.pagination?.pages ?? 1, total: result.pagination?.total ?? 0 });
      } catch (err) {
        setError(String(err));
        setResults([]);
      } finally {
        setLoading(false);
        setInitialLoad(false);
      }
    },
    [],
  );

  useEffect(() => { fetchModules("", "", "downloads", 1); }, [fetchModules]);

  const handleQueryChange = useCallback(
    (value: string) => {
      setQuery(value);
      clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => { fetchModules(value, category, sort, 1); }, 300);
    },
    [category, sort, fetchModules],
  );

  const handleCategoryChange = useCallback(
    (cat: string) => {
      const next = category === cat ? "" : cat;
      setCategory(next);
      fetchModules(query, next, sort, 1);
    },
    [query, category, sort, fetchModules],
  );

  const handleSortChange = useCallback(
    (value: string) => {
      setSort(value);
      fetchModules(query, category, value, 1);
    },
    [query, category, fetchModules],
  );

  const handleInstall = useCallback(
    async (mod: RegistryModule) => {
      const fullName = mod.scope ? `@${mod.scope}/${mod.name}` : mod.name || "";
      if (!fullName) return;
      setInstallingSet((prev) => new Set(prev).add(fullName));
      try {
        await invoke<string>("cmd_rp_registry_install", { name: fullName });
        onModulesChanged();
        showToast({ title: "Module added", message: fullName, severity: "success" });
      } catch (err) {
        showToast({ title: "Add failed", message: String(err), severity: "error" });
      } finally {
        setInstallingSet((prev) => { const n = new Set(prev); n.delete(fullName); return n; });
      }
    },
    [onModulesChanged, showToast],
  );

  const handleUninstall = useCallback(
    async (mod: RegistryModule) => {
      const fullName = mod.scope ? `@${mod.scope}/${mod.name}` : mod.name || "";
      if (!fullName) return;
      setUninstallingSet((prev) => new Set(prev).add(fullName));
      try {
        await invoke<string>("cmd_rp_registry_uninstall", { name: fullName });
        onModulesChanged();
        showToast({ title: "Module uninstalled", message: fullName, severity: "success" });
      } catch (err) {
        showToast({ title: "Uninstall failed", message: String(err), severity: "error" });
      } finally {
        setUninstallingSet((prev) => { const n = new Set(prev); n.delete(fullName); return n; });
      }
    },
    [onModulesChanged, showToast],
  );

  if (initialLoad) {
    return (
      <div className="panel-module-registry panel-module-registry--initial-load flex flex-col h-full items-center justify-center gap-3 py-20">
        <Loader2 size={20} className="panel-module-registry__initial-loader animate-spin opacity-70" />
        <span className="panel-module-registry__initial-text opacity-70">Loading modules...</span>
      </div>
    );
  }

  return (
    <div className="panel-module-registry flex flex-col h-full">
      {/* Search bar */}
      <div className="panel-module-registry__toolbar flex items-center gap-2 px-5 border-b border-border/20 shrink-0" style={{ height: 38 }}>
        <Search size={14} className="panel-module-registry__search-icon opacity-70 shrink-0" />
        <Input
          value={query}
          onChange={(e) => handleQueryChange(e.target.value)}
          placeholder="Search modules (e.g. slack, csv, fetch)..."
          className="panel-module-registry__search-input h-7 flex-1 border-0 bg-transparent shadow-none focus-visible:ring-0 px-0"
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="panel-module-registry__sort-btn h-7 gap-1 px-2 shrink-0">
              <ArrowUpDown size={13} /> {MODULE_SORTS.find((s) => s.value === sort)?.label || "Sort"}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuRadioGroup value={sort} onValueChange={handleSortChange}>
              {MODULE_SORTS.map((s) => (
                <DropdownMenuRadioItem key={s.value} value={s.value}>{s.label}</DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {pagination.total > 0 && (
          <span className="panel-module-registry__count opacity-70 shrink-0">{pagination.total} modules</span>
        )}
      </div>

      {/* Category chips */}
      <div className="panel-module-registry__categories flex items-center gap-1.5 px-5 py-2 border-b border-border/20 overflow-x-auto shrink-0 scrollbar-none">
        <button
          className={"panel-module-registry__category-chip shrink-0 whitespace-nowrap px-2.5 py-1 rounded-full border " + (!category ? "bg-foreground/10 border-foreground/20 font-medium" : "border-border/30 opacity-70 hover:opacity-100 hover:bg-foreground/[0.03]")}
          onClick={() => { setCategory(""); fetchModules(query, "", sort, 1); }}
        >
          All
        </button>
        {MODULE_CATEGORIES.map((cat) => {
          const isActive = category === cat;
          const color = CATEGORY_COLORS[cat] || "bg-foreground/30";
          return (
            <button
              key={cat}
              className={"panel-module-registry__category-chip shrink-0 whitespace-nowrap flex items-center gap-1.5 px-2.5 py-1 rounded-full border capitalize " + (isActive ? "bg-foreground/10 border-foreground/20 font-medium" : "border-border/30 opacity-70 hover:opacity-100 hover:bg-foreground/[0.03]")}
              onClick={() => handleCategoryChange(cat)}
            >
              <span className={`panel-module-registry__category-dot w-1.5 h-1.5 rounded-full ${color}`} />
              {cat}
            </button>
          );
        })}
      </div>

      {/* Results */}
      <div className="panel-module-registry__results flex-1 overflow-y-auto min-h-0">
        {loading && results.length === 0 ? (
          <div className="panel-module-registry__loading flex flex-col items-center justify-center gap-3 py-20">
            <Loader2 size={20} className="animate-spin opacity-70" />
            <span className="panel-module-registry__loading-text opacity-70">Loading modules...</span>
          </div>
        ) : error ? (
          <div className="panel-module-registry__error flex flex-col items-center justify-center gap-3 py-16 text-center">
            <p className="panel-module-registry__error-text text-destructive">{error}</p>
            <Button variant="ghost" size="sm" className="panel-module-registry__retry-btn" onClick={() => fetchModules(query, category, sort, 1)}>Retry</Button>
          </div>
        ) : results.length === 0 ? (
          <div className="panel-module-registry__empty flex flex-col items-center justify-center gap-4 py-20 text-center">
            <div className="panel-module-registry__empty-icon flex items-center justify-center w-14 h-14 rounded-2xl bg-foreground/[0.04]">
              <Package size={28} className="opacity-70" />
            </div>
            <div className="panel-module-registry__empty-text space-y-1">
              <p className="panel-module-registry__empty-title font-medium">{query || category ? "No modules match your search" : "Registry is empty"}</p>
              {!query && !category && (
                <p className="panel-module-registry__empty-desc opacity-70">No modules have been published yet.</p>
              )}
            </div>
          </div>
        ) : (
          <div className="panel-module-registry__list divide-y divide-border/8">
            {results.map((mod) => {
              const fullName = mod.scope ? `@${mod.scope}/${mod.name}` : mod.name || "";
              const isInstalled = installedNames.has(fullName);
              const isInstalling = installingSet.has(fullName);
              const isUninstalling = uninstallingSet.has(fullName);
              const catColor = CATEGORY_COLORS[mod.category || ""] || "bg-foreground/30";

              return (
                <div key={mod.id || fullName} className="panel-module-registry__item flex items-center gap-3 px-5 py-3 hover:bg-foreground/[0.02]">
                  {/* Avatar */}
                  <RegistryAvatar name={mod.name || ""} catColor={catColor} />

                  {/* Info */}
                  <div className="panel-module-registry__info flex-1 min-w-0">
                    <div className="panel-module-registry__name-row flex items-center gap-2">
                      <span className="panel-module-registry__name font-medium truncate">{fullName}</span>
                      {mod.latestVersion && (
                        <Badge variant="outline" className="panel-module-registry__version shrink-0">v{mod.latestVersion}</Badge>
                      )}
                      {mod.isOfficial && (
                        <Badge className="panel-module-registry__official shrink-0 bg-blue-500/10 text-blue-500 border-blue-500/20">official</Badge>
                      )}
                    </div>
                    <div className="panel-module-registry__desc opacity-70 truncate mt-0.5">
                      {mod.description || "No description"}
                    </div>
                  </div>

                  {/* Stats */}
                  <div className="panel-module-registry__stats flex items-center gap-3 shrink-0 opacity-70">
                    <span className="panel-module-registry__stat flex items-center gap-1" title="Downloads">
                      <Download size={12} />
                      {formatNumber(mod.downloadsTotal)}
                    </span>
                    <span className="panel-module-registry__stat flex items-center gap-1" title="Stars">
                      <Star size={12} />
                      {formatNumber(mod.stars)}
                    </span>
                  </div>

                  {/* Action */}
                  <div className="panel-module-registry__action shrink-0 w-24 flex justify-end">
                    {isInstalled ? (
                      <div className="panel-module-registry__installed flex items-center gap-1">
                        <span className="panel-module-registry__installed-label flex items-center gap-1 text-green-500 font-medium">
                          <Check size={13} /> Added
                        </span>
                        <button
                          className="panel-module-registry__uninstall-btn p-1 rounded opacity-70 hover:opacity-100 hover:bg-foreground/[0.06]"
                          onClick={() => handleUninstall(mod)}
                          disabled={isUninstalling}
                          title="Uninstall"
                        >
                          {isUninstalling ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                        </button>
                      </div>
                    ) : (
                      <Button variant="ghost" size="sm" className="panel-module-registry__install-btn h-7 gap-1 px-2" onClick={() => handleInstall(mod)} disabled={isInstalling}>
                        {isInstalling ? <><Loader2 size={13} className="animate-spin" /> Adding</> : <><Download size={13} /> Add</>}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Pagination */}
      {pagination.pages > 1 && (
        <div className="panel-module-registry__pagination flex items-center justify-between px-5 border-t border-border/30 shrink-0" style={{ height: 38 }}>
          <span className="panel-module-registry__page-info opacity-70">
            Page {pagination.page} of {pagination.pages}
            {pagination.total > 0 && ` (${pagination.total} modules)`}
          </span>
          <div className="panel-module-registry__page-controls flex items-center gap-1">
            <Button variant="ghost" size="sm" className="h-7 w-7 p-0" disabled={pagination.page <= 1 || loading} onClick={() => fetchModules(query, category, sort, pagination.page - 1)}>
              <ChevronLeft size={14} />
            </Button>
            <span className="panel-module-registry__page-number px-2 opacity-70">{pagination.page} / {pagination.pages}</span>
            <Button variant="ghost" size="sm" className="h-7 w-7 p-0" disabled={pagination.page >= pagination.pages || loading} onClick={() => fetchModules(query, category, sort, pagination.page + 1)}>
              <ChevronRight size={14} />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
