import { useState, useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, Input, LoadingSpinner } from "@rightplace/ui";
import { Search, Star, FileCode, ChevronLeft, ChevronRight, User } from "lucide-react";
import type { PublicSnippet, SnippetSearchResult } from "./types";
import { SNIPPET_CATEGORIES, SNIPPET_SORTS } from "./types";
import SnippetDetailModal from "./SnippetDetailModal";

interface SnippetMarketplacePanelProps {
  onCreateFromSnippet: (name: string, code: string) => void;
}

export default function SnippetMarketplacePanel({ onCreateFromSnippet }: SnippetMarketplacePanelProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PublicSnippet[]>([]);
  const [pagination, setPagination] = useState<{ page: number; pages: number; total: number }>({ page: 1, pages: 1, total: 0 });
  const [loading, setLoading] = useState(false);
  const [category, setCategory] = useState("");
  const [sort, setSort] = useState("popular");
  const [error, setError] = useState<string | null>(null);
  const [selectedSnippet, setSelectedSnippet] = useState<PublicSnippet | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const fetchSnippets = useCallback(
    async (searchQuery: string, cat: string, sortBy: string, page: number) => {
      setLoading(true);
      setError(null);
      try {
        const result = await invoke<SnippetSearchResult>("cmd_rp_snippets_browse", {
          query: searchQuery || null,
          category: cat || null,
          sort: sortBy || null,
          page,
          limit: 20,
        });
        setResults(result.data || []);
        setPagination({
          page: result.pagination?.page ?? 1,
          pages: result.pagination?.pages ?? 1,
          total: result.pagination?.total ?? 0,
        });
      } catch (err) {
        setError(String(err));
        setResults([]);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // Initial load
  useEffect(() => {
    fetchSnippets("", "", "popular", 1);
  }, [fetchSnippets]);

  const handleQueryChange = useCallback(
    (value: string) => {
      setQuery(value);
      clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        fetchSnippets(value, category, sort, 1);
      }, 300);
    },
    [category, sort, fetchSnippets],
  );

  const handleCategoryChange = useCallback(
    (cat: string) => {
      const next = category === cat ? "" : cat;
      setCategory(next);
      fetchSnippets(query, next, sort, 1);
    },
    [query, category, sort, fetchSnippets],
  );

  const handleSortChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      setSort(e.target.value);
      fetchSnippets(query, category, e.target.value, 1);
    },
    [query, category, fetchSnippets],
  );

  const handleSelectSnippet = useCallback(async (snippet: PublicSnippet) => {
    // If we already have the code, show directly
    if (snippet.code) {
      setSelectedSnippet(snippet);
      return;
    }
    // Otherwise fetch full detail
    if (!snippet.id) return;
    setDetailLoading(true);
    try {
      const full = await invoke<PublicSnippet>("cmd_rp_snippet_get", { id: snippet.id });
      setSelectedSnippet(full);
    } catch (err) {
      console.error("Failed to load snippet:", err);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const formatDate = (iso?: string) => {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    } catch {
      return "";
    }
  };

  return (
    <div className="rp-snippets flex flex-col h-full">
      {/* Search & Filters */}
      <div className="rp-snippets__filters flex flex-col gap-3 px-6 py-4 border-b border-border/30">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 opacity-70" />
            <Input
              value={query}
              onChange={(e) => handleQueryChange(e.target.value)}
              placeholder="Search snippets…"
              className="pl-9 h-9"
            />
          </div>
          <select
            value={sort}
            onChange={handleSortChange}
            className="h-9 rounded-md border border-border bg-input/10 px-2.5 text-sm tracking-tight"
          >
            {SNIPPET_SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>

        {/* Category pills */}
        <div className="flex flex-wrap gap-1.5">
          {SNIPPET_CATEGORIES.map((cat) => (
            <button
              key={cat}
              onClick={() => handleCategoryChange(cat)}
              className={
                "rounded-full px-3 py-1 text-xs font-medium tracking-tight capitalize transition-colors " +
                (category === cat
                  ? "bg-foreground/10 text-foreground"
                  : "bg-foreground/[0.04] text-foreground/70 hover:bg-foreground/[0.08]")
              }
            >
              {cat.replace("-", " ")}
            </button>
          ))}
        </div>
      </div>

      {/* Results */}
      <div className="rp-snippets__results flex-1 overflow-y-auto min-h-0 px-6 py-3">
        {loading && results.length === 0 ? (
          <div className="flex items-center justify-center py-16">
            <LoadingSpinner label="Searching snippets…" />
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center py-16 gap-2 text-center">
            <p className="text-destructive tracking-tight">{error}</p>
            <Button variant="ghost" size="sm" onClick={() => fetchSnippets(query, category, sort, 1)}>
              Retry
            </Button>
          </div>
        ) : results.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 gap-2 text-center">
            <FileCode size={28} className="opacity-70" />
            <p className="opacity-70 tracking-tight">No snippets found</p>
          </div>
        ) : (
          <div
            className="grid gap-3"
            style={{ gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))", maxWidth: 1024, margin: "0 auto" }}
          >
            {results.map((snippet) => (
              <button
                key={snippet.id}
                onClick={() => handleSelectSnippet(snippet)}
                className="rp-snippets__card flex flex-col gap-2 p-4 rounded-lg border border-border/50 bg-card hover:bg-accent/30 text-left transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium tracking-tight truncate">{snippet.name || "Untitled"}</span>
                  {snippet.category && (
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-foreground/[0.06] capitalize shrink-0">
                      {snippet.category.replace("-", " ")}
                    </span>
                  )}
                </div>
                <p className="text-sm opacity-70 tracking-tight leading-snug line-clamp-2">
                  {snippet.description || "No description"}
                </p>
                <div className="flex items-center gap-3 mt-auto pt-1 text-xs opacity-70">
                  <span className="flex items-center gap-1">
                    <User size={10} />
                    {snippet.author?.name || snippet.author?.username || "Anonymous"}
                  </span>
                  <span className="flex items-center gap-1">
                    <Star size={10} />
                    {snippet.starCount ?? 0}
                  </span>
                  {snippet.createdAt && (
                    <span className="ml-auto">{formatDate(snippet.createdAt)}</span>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Pagination */}
      {pagination.pages > 1 && (
        <div className="rp-snippets__pagination flex items-center justify-center gap-3 px-6 py-3 border-t border-border/30">
          <Button
            variant="ghost"
            size="sm"
            disabled={pagination.page <= 1 || loading}
            onClick={() => fetchSnippets(query, category, sort, pagination.page - 1)}
          >
            <ChevronLeft size={14} />
            Prev
          </Button>
          <span className="text-xs opacity-70 tracking-tight">
            Page {pagination.page} of {pagination.pages}
            {pagination.total > 0 && ` (${pagination.total} snippets)`}
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={pagination.page >= pagination.pages || loading}
            onClick={() => fetchSnippets(query, category, sort, pagination.page + 1)}
          >
            Next
            <ChevronRight size={14} />
          </Button>
        </div>
      )}

      {/* Detail Modal */}
      <SnippetDetailModal
        snippet={selectedSnippet}
        open={!!selectedSnippet}
        onClose={() => setSelectedSnippet(null)}
        onCreateFromSnippet={onCreateFromSnippet}
      />

      {/* Loading overlay for detail fetch */}
      {detailLoading && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/50">
          <LoadingSpinner label="Loading snippet…" />
        </div>
      )}
    </div>
  );
}
