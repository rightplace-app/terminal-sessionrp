// Module-level cache + in-flight dedup for `cmd_git_status`.
//
// ProjectGitPage and GitPanel (widget) both render on every git-tab open.
// Without this they each fire `cmd_git_status` independently, doubling the
// libgit2 working-tree walk on big repos. Shared cache + 5s TTL collapses
// that into one request and serves snappy reloads on rapid tab switches.

import { useEffect, useReducer } from "react";
import { invoke } from "@tauri-apps/api/core";

export interface GitFileEntry {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed" | "untracked";
  staged: boolean;
}

export interface GitRepoStatus {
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
  truncated?: boolean;
}

const TTL_MS = 5000;

interface CacheEntry {
  status: GitRepoStatus;
  ts: number;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<GitRepoStatus>>();
const subs = new Set<() => void>();

function keyFor(projectId: string | null, folderPath?: string): string {
  return `${projectId ?? ""}|${folderPath ?? ""}`;
}

function notify() {
  for (const cb of subs) cb();
}

export function peekGitStatus(
  projectId: string | null,
  folderPath?: string,
): GitRepoStatus | null {
  return cache.get(keyFor(projectId, folderPath))?.status ?? null;
}

export async function loadGitStatus(
  projectId: string | null,
  folderPath: string | undefined,
  opts?: { force?: boolean },
): Promise<GitRepoStatus | null> {
  if (!projectId && !folderPath) return null;
  const key = keyFor(projectId, folderPath);
  const now = Date.now();

  if (!opts?.force) {
    const hit = cache.get(key);
    if (hit && now - hit.ts < TTL_MS) return hit.status;
    const pending = inflight.get(key);
    if (pending) return pending;
  } else {
    cache.delete(key);
  }

  const fp = folderPath ? { folderPath } : {};
  const p = invoke<GitRepoStatus>("cmd_git_status", {
    projectId: projectId ?? "",
    ...fp,
  })
    .then((status) => {
      cache.set(key, { status, ts: Date.now() });
      inflight.delete(key);
      notify();
      return status;
    })
    .catch((e) => {
      inflight.delete(key);
      throw e;
    });
  inflight.set(key, p);
  return p;
}

/** Drop the cached status entry for a (projectId, folderPath) pair. Call after
 *  a mutation (commit, stage, branch switch) so the next read fetches fresh. */
export function invalidateGitStatus(
  projectId: string | null,
  folderPath?: string,
): void {
  cache.delete(keyFor(projectId, folderPath));
  notify();
}

export function subscribeGitStatus(cb: () => void): () => void {
  subs.add(cb);
  return () => {
    subs.delete(cb);
  };
}

/** React hook — returns the cached status (or null) and triggers a load.
 *  Re-renders when any consumer in the same realm refreshes the cache. */
export function useGitStatusCache(
  projectId: string | null,
  folderPath: string | undefined,
): {
  status: GitRepoStatus | null;
  reload: () => Promise<GitRepoStatus | null>;
} {
  const [, force] = useReducer((x) => x + 1, 0);

  useEffect(() => subscribeGitStatus(force), []);

  useEffect(() => {
    void loadGitStatus(projectId, folderPath).catch(() => {
      /* swallow — caller observes via cache */
    });
  }, [projectId, folderPath]);

  return {
    status: peekGitStatus(projectId, folderPath),
    reload: () => loadGitStatus(projectId, folderPath, { force: true }),
  };
}
