import { useState, useCallback, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Loader2, Download } from "lucide-react";
import { Button } from "@rightplace/ui";
import type { InstalledModuleInfo } from "@robinpath/core-react";
import ModuleRegistryPanel from "./ModuleRegistryPanel";
import RobinPathIcon from "@shared/robinpath/icons/RobinPathIcon";

interface RpModulesInfo {
  nativeModules: InstalledModuleInfo[];
  installedModules: InstalledModuleInfo[];
}

interface RpDetectResult {
  installed: boolean;
  version?: string;
  path?: string;
  platform: string;
  installCommand: string;
}

type GateState =
  | { status: "loading" }
  | { status: "no-cli"; installCommand: string }
  | { status: "ready" };

export default function RobinPathMarketplacePage() {
  const [gate, setGate] = useState<GateState>({ status: "loading" });
  const [rpModules, setRpModules] = useState<InstalledModuleInfo[]>([]);
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const detect = await invoke<RpDetectResult>("cmd_rp_detect");
        if (!detect.installed) {
          setGate({ status: "no-cli", installCommand: detect.installCommand });
          return;
        }
        setGate({ status: "ready" });
      } catch {
        setGate({ status: "no-cli", installCommand: "npm install -g @robinpath/cli" });
      }
    })();
  }, []);

  useEffect(() => {
    if (gate.status === "ready") {
      invoke<RpModulesInfo>("cmd_rp_installed_modules")
        .then((info) => setRpModules([...info.nativeModules, ...info.installedModules]))
        .catch((err) => console.warn("Failed to load modules:", err));
    }
  }, [gate.status]);

  const handleRefreshModules = useCallback(() => {
    invoke<RpModulesInfo>("cmd_rp_installed_modules")
      .then((info) => setRpModules([...info.nativeModules, ...info.installedModules]))
      .catch((err) => console.warn("Failed to refresh modules:", err));
  }, []);

  const handleInstallCli = useCallback(async () => {
    setInstalling(true);
    try {
      await invoke("cmd_rp_install");
      const detect = await invoke<RpDetectResult>("cmd_rp_detect");
      if (detect.installed) setGate({ status: "ready" });
    } catch (err) {
      console.error("CLI install failed:", err);
    } finally {
      setInstalling(false);
    }
  }, []);

  // ── Loading ──
  if (gate.status === "loading") {
    return (
      <div className="page-robinpath-marketplace__gate page-robinpath-marketplace__gate--loading flex flex-col items-center justify-center h-full gap-3 py-16">
        <Loader2 size={20} className="page-robinpath-marketplace__loader animate-spin opacity-70" />
        <span className="page-robinpath-marketplace__loading-text opacity-70">Checking RobinPath CLI...</span>
      </div>
    );
  }

  // ── CLI not installed ──
  if (gate.status === "no-cli") {
    return (
      <div className="page-robinpath-marketplace__gate page-robinpath-marketplace__gate--no-cli flex flex-col items-center justify-center h-full gap-4 py-16 text-center">
        <div className="page-robinpath-marketplace__gate-icon flex items-center justify-center w-12 h-12 rounded-2xl bg-foreground/[0.04]">
          <RobinPathIcon size={24} className="opacity-70" />
        </div>
        <div className="page-robinpath-marketplace__gate-text space-y-1">
          <p className="page-robinpath-marketplace__gate-title font-medium">RobinPath CLI Required</p>
          <p className="page-robinpath-marketplace__gate-desc opacity-70">Install the CLI to browse and install modules.</p>
        </div>
        <Button onClick={handleInstallCli} disabled={installing} className="page-robinpath-marketplace__install-btn gap-1.5">
          {installing ? <><Loader2 size={14} className="animate-spin" /> Installing...</> : <><Download size={14} /> Install RobinPath CLI</>}
        </Button>
        {gate.installCommand && (
          <code className="page-robinpath-marketplace__command opacity-70 bg-foreground/[0.04] px-3 py-1.5 rounded-lg block">{gate.installCommand}</code>
        )}
      </div>
    );
  }

  // ── Not logged in ──

  // ── Ready ──
  return (
    <div className="page-robinpath-marketplace flex flex-col h-full bg-background">
      <ModuleRegistryPanel installedModules={rpModules} onModulesChanged={handleRefreshModules} />
    </div>
  );
}
