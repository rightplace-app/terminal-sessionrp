// Shared bundle page used by both `@rightplace/terminal-session` and
// `@rightplace/ssh`. Renders the shared xterm.js view (RP-10) and routes
// session-spawn through either `cmd_pty_spawn` (terminal-session) or
// `ssh.spawn` (SSH). In the user's browser the terminal-session page
// attaches through the host's terminal socket instead of spawning.
//
// History capture and CWD persistence are PTY-only.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LoadingSpinner } from "@rightplace/ui";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { callMethod } from "@rightplace/applet-sdk/v2";

import {
  PaneFooterPortal,
  usePaneActions,
  useResource,
  type ResourceRow,
} from "@rightplace/applet-host-compat/host-stubs";
import { browserTransport, coreTransport, type TerminalTransport } from "@rightplace/terminal-view";
import ActiveTerminal, { destroyCachedTerminal } from "./ActiveTerminal";
const TS_STORAGE_KEY_PTY = "terminal-session:tabSessionMap";
const TS_STORAGE_KEY_SSH = "ssh-terminal:tabSessionMap";

function persistMap(key: string, map: Map<string, string>) {
  invoke("cmd_appcache_set", {
    namespace: "tab_seed",
    key,
    value: JSON.stringify([...map]),
  }).catch(() => {});
}

// Module-level in-memory cache (hydrated async on first mount below).
const ptyTabMap = new Map<string, string>();
const sshTabMap = new Map<string, string>();
let _mapsHydrated = false;

async function hydrateMaps() {
  if (_mapsHydrated) return;
  _mapsHydrated = true;
  try {
    const [rawPty, rawSsh] = await Promise.all([
      invoke<string | null>("cmd_appcache_get", { namespace: "tab_seed", key: TS_STORAGE_KEY_PTY }),
      invoke<string | null>("cmd_appcache_get", { namespace: "tab_seed", key: TS_STORAGE_KEY_SSH }),
    ]);
    if (rawPty) {
      for (const [k, v] of JSON.parse(rawPty) as [string, string][]) ptyTabMap.set(k, v);
    }
    if (rawSsh) {
      for (const [k, v] of JSON.parse(rawSsh) as [string, string][]) sshTabMap.set(k, v);
    }
  } catch { /* ignore */ }
}

export interface BundleTerminalPageProps {
  ctx: AppletCtx;
  /** "pty" = terminal-session (cmd_pty_spawn + history). "ssh" = ssh.spawn host hook (no history pane). */
  kind: "pty" | "ssh";
}

/** Open terminal tabs and their PTY sessions, for the terminals widget. */
export function listBundleTerminalTabs(): Array<[tabId: string, sessionId: string]> {
  return [...ptyTabMap.entries(), ...sshTabMap.entries()];
}

export function killBundleTerminalForTab(tabId: string, kind: "pty" | "ssh") {
  const map = kind === "pty" ? ptyTabMap : sshTabMap;
  const sessionId = map.get(tabId);
  if (!sessionId) return;
  if (kind === "pty") invoke("cmd_history_stop", { sessionId }).catch(() => {});
  invoke("cmd_pty_kill", { id: sessionId }).catch(() => {});
  destroyCachedTerminal(sessionId);
  map.delete(tabId);
  persistMap(kind === "pty" ? TS_STORAGE_KEY_PTY : TS_STORAGE_KEY_SSH, map);
}

/** One transport per view: the browser socket, or Core's stream channel. */
const transports = new Map<string, TerminalTransport>();
function transportFor(sessionId: string, socketUrl: string | null): TerminalTransport {
  let transport = transports.get(sessionId);
  if (!transport) {
    transport = socketUrl ? browserTransport(socketUrl) : coreTransport(sessionId);
    transports.set(sessionId, transport);
  }
  return transport;
}

export default function BundleTerminalPage({ ctx, kind }: BundleTerminalPageProps) {
  const resourceId = ctx.resourceId ?? "";
  const tabId = resourceId; // single-view fallback
  const { closeTab } = usePaneActions();
  const { resource } = useResource(ctx, resourceId);
  // In the user's browser the host resolves the Resource's session over its
  // terminal socket (RP-10 TJ-4); in Core the page spawns or restores it.
  const browserMode = Boolean((window as { __rp?: { appletBrowserMode?: boolean } }).__rp?.appletBrowserMode);
  const browserSocketUrl = (ctx.sdk as { terminal?: { socketUrl?: () => string | null } }).terminal?.socketUrl?.() ?? null;

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const sessionIdRef = useRef<string | null>(null);
  const lastPersistedCwdRef = useRef<string | null>(null);

  const handleCwdChange = useCallback((newCwd: string) => {
    if (kind !== "pty") return;
    const sid = sessionIdRef.current;
    if (sid && newCwd !== lastPersistedCwdRef.current) {
      lastPersistedCwdRef.current = newCwd;
      invoke("cmd_terminal_update_cwd", { sessionId: sid, cwd: newCwd }).catch(() => {});
    }
  }, [kind]);

  const config = useMemo<Record<string, unknown> | null>(() => {
    if (!resource) return null;
    try {
      return JSON.parse((resource as ResourceRow).configJson) as Record<string, unknown>;
    } catch {
      return null;
    }
  }, [resource]);

  const resourceReady = !!resource;

  // ── Session spawn ──
  useEffect(() => {
    if (!tabId) return;
    mountedRef.current = true;
    if (browserMode) {
      // The view's cache key; the host picks the actual PTY session.
      if (kind !== "pty") setError("SSH terminals open in RightPlace Core.");
      else if (!browserSocketUrl) setError("This browser tab has no terminal connection.");
      else setSessionId(`browser:${resourceId}`);
      return () => {
        mountedRef.current = false;
      };
    }
    if (!resourceReady) return;
    const map = kind === "pty" ? ptyTabMap : sshTabMap;
    const storageKey = kind === "pty" ? TS_STORAGE_KEY_PTY : TS_STORAGE_KEY_SSH;

    // Hydrate maps from appcache on first mount, then spawn.
    hydrateMaps().then(() => {
      if (!mountedRef.current) return;
      const existing = map.get(tabId);
      if (existing) {
        invoke<string>("cmd_pty_snapshot", { id: existing })
          .then(() => {
            if (mountedRef.current) {
              sessionIdRef.current = existing;
              setSessionId(existing);
            }
          })
          .catch(() => {
            map.delete(tabId);
            persistMap(storageKey, map);
            spawn(existing);
          });
      } else {
        spawn(null);
      }
    });

    async function spawn(previousSessionId: string | null) {
      try {
        let id: string;
        if (kind === "ssh") {
          id = await callMethod(ctx, "@rightplace/ssh.spawn", {
            resourceId,
            cols: 80,
            rows: 24,
          }) as string;
        } else {
          // PTY: optional restoreCwd lookup
          let restoreCwd: string | null = null;
          if (previousSessionId) {
            try {
              const sessions = await invoke<Array<{ id: string; cwd: string }>>("cmd_terminal_list");
              const prev = sessions.find((s) => s.id === previousSessionId);
              if (prev?.cwd) restoreCwd = prev.cwd;
            } catch {}
          }
          const cwd = restoreCwd || (config?.cwd as string) || undefined;
          id = await invoke<string>("cmd_pty_spawn", {
            cwd,
            cols: 80,
            rows: 24,
            sessionId: previousSessionId,
            resourceId,
          });
          await invoke("cmd_history_start", {
            sessionId: id,
            resourceId,
            inputLimitMb: (config?.inputLimitMb as number) ?? 2,
            outputLimitMb: (config?.outputLimitMb as number) ?? 5,
            sessionName: tabId,
            cwd: cwd || undefined,
          }).catch(() => {});
        }

        if (!mountedRef.current) {
          invoke("cmd_pty_kill", { id }).catch(() => {});
          return;
        }
        sessionIdRef.current = id;
        map.set(tabId, id);
        persistMap(storageKey, map);
        setSessionId(id);
      } catch (err) {
        if (mountedRef.current) setError(String(err));
      }
    }

    return () => {
      mountedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, resourceReady, kind, resourceId, browserMode, browserSocketUrl]);

  // ── PTY exit → close tab ──
  useEffect(() => {
    if (!sessionId || !tabId || browserMode) return;
    const unlistenPromise = listen(`pty-exit:${sessionId}`, () => {
      if (kind === "pty") invoke("cmd_history_stop", { sessionId }).catch(() => {});
      try { closeTab(tabId); } catch {}
    });
    return () => {
      unlistenPromise
        .then((fn) => { try { fn(); } catch { /* stale eventId */ } })
        .catch(() => {});
    };
  }, [sessionId, tabId, kind, closeTab]);

  // ── SSH connection-info label ──
  const sshConnLabel = useMemo(() => {
    if (kind !== "ssh" || !config) return null;
    const host = (config.host as string) || "";
    const port = (config.port as number) ?? 22;
    const username = (config.username as string) || "";
    if (!host || !username) return null;
    return `${username}@${host}${port !== 22 ? `:${port}` : ""}`;
  }, [kind, config]);

  const terminal = sessionId ? (
    <ActiveTerminal
      key={sessionId}
      sessionId={sessionId}
      transport={transportFor(sessionId, browserMode ? browserSocketUrl : null)}
      onCwdChange={handleCwdChange}
      onExit={browserMode ? () => setError("The terminal session ended.") : undefined}
    />
  ) : null;

  if (error) {
    return (
      <div className="comp-bundle-terminal absolute inset-0 flex items-center justify-center">
        <div className="comp-bundle-terminal__error text-center space-y-2 max-w-md px-4">
          <p className="comp-bundle-terminal__error-title text-destructive">
            {kind === "ssh" ? "Failed to connect" : "Failed to start terminal"}
          </p>
          <p className="comp-bundle-terminal__error-detail opacity-70">{error}</p>
        </div>
      </div>
    );
  }

  if (!sessionId) {
    return (
      <div className="comp-bundle-terminal absolute inset-0">
        <LoadingSpinner label={kind === "ssh" ? "Connecting via SSH…" : "Starting terminal..."} />
      </div>
    );
  }

  return (
    <div className="comp-bundle-terminal w-full h-full">
      {terminal}
      <PaneFooterPortal
        connectionInfo={<span>{kind === "ssh" ? "SSH · Connected" : "Terminal Session"}</span>}
        label={sshConnLabel ?? resource?.name}
      />
    </div>
  );
}
