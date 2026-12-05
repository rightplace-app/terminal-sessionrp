import { useState, useEffect, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAtomValue } from "jotai";
import { activeTabAtom } from "@rightplace/applet-host-compat/host-stubs";
import { useResource } from "@rightplace/applet-host-compat/host-stubs";
import { Button } from "@rightplace/ui";

type Indicator = "green" | "amber" | "red" | "gray";

const DOT: Record<Indicator, string> = {
  green: "bg-emerald-400",
  amber: "bg-amber-400",
  red: "bg-red-400",
  gray: "bg-foreground/20",
};

export default function SshPanel() {
  const activeTab = useAtomValue(activeTabAtom);
  const resourceId = activeTab?.path.match(/\/resource\/([^/]+)/)?.[1] ?? null;
  const { resource } = useResource(resourceId);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<"ok" | "fail" | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  // Parse connection config
  const config = useMemo(() => {
    if (!resource) return null;
    try {
      const cfg = JSON.parse(resource.configJson) as Record<string, unknown>;
      return {
        host: (cfg.host as string) || "",
        port: (cfg.port as number) ?? 22,
        username: (cfg.username as string) || "",
        authType: (cfg.authType as string) || "password",
      };
    } catch {
      return null;
    }
  }, [resource]);

  // Clear test result after a while
  useEffect(() => {
    if (!testResult) return;
    const t = setTimeout(() => setTestResult(null), 10000);
    return () => clearTimeout(t);
  }, [testResult]);

  const handleTest = async () => {
    if (!config || !resourceId) return;
    setTesting(true);
    setTestResult(null);
    setTestError(null);
    try {
      await invoke("cmd_test_ssh_connection", {
        host: config.host,
        port: config.port,
        username: config.username,
        authType: config.authType,
        secret: "",
        passphrase: null,
        resourceId,
      });
      setTestResult("ok");
      setCheckedAt(new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
    } catch (err) {
      setTestResult("fail");
      setTestError(String(err));
      setCheckedAt(new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
    } finally {
      setTesting(false);
    }
  };

  if (!resourceId || !config) return null;

  const authLabel =
    config.authType === "ssh_key_file" ? "Key File" :
    config.authType === "ssh_key" ? "Pasted Key" :
    "Password";

  const connIndicator: Indicator =
    testResult === "ok" ? "green" :
    testResult === "fail" ? "red" :
    "gray";

  const connValue =
    testResult === "ok" ? "Connected" :
    testResult === "fail" ? "Failed" :
    "Not checked";

  return (
    <div className="comp-ssh-panel p-3">
      {/* Header */}
      <div className="comp-ssh-panel__header nav-section-title mb-0.5">SSH</div>
      <div className="comp-ssh-panel__host font-medium tracking-tight truncate mb-3">
        {config.username}@{config.host}
        {config.port !== 22 && `:${config.port}`}
      </div>

      {/* Connection details */}
      <div className="comp-ssh-panel__details nav-section-title mb-2">Connection</div>
      <div className="comp-ssh-panel__rows space-y-1.5 mb-3">
        <StatusRow label="Status" indicator={connIndicator} value={connValue} checking={testing} />
        <StatusRow label="Auth" indicator="gray" value={authLabel} />
        <StatusRow label="Port" indicator="gray" value={String(config.port)} />
      </div>

      {/* Error detail */}
      {testError && (
        <p className="comp-ssh-panel__error rounded-md bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive mb-3 break-words">
          {testError}
        </p>
      )}

      {/* Footer */}
      <div className="comp-ssh-panel__footer flex items-center justify-between pt-2 border-t border-border/50">
        {checkedAt ? (
          <span>Last checked {checkedAt}</span>
        ) : (
          <span />
        )}
        <Button
          size="xs"
          variant="ghost"
          onClick={handleTest}
          disabled={testing}
        >
          {testing ? "Checking..." : "Check Now"}
        </Button>
      </div>
    </div>
  );
}

// ── Status Row ────────────────────────────────────────

function StatusRow({
  label,
  indicator,
  value,
  checking,
}: {
  label: string;
  indicator: Indicator;
  value: string;
  checking?: boolean;
}) {
  return (
    <div className="comp-ssh-panel__row flex items-center gap-2">
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${DOT[indicator]} ${checking ? "animate-[pulse-slow_2s_ease-in-out_infinite]" : ""}`}
      />
      <span className="w-[46px] shrink-0 font-medium">
        {label}
      </span>
      <span className="font-medium">
        {value}
      </span>
    </div>
  );
}
