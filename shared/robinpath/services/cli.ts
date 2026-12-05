// RobinPath CLI service — typed facade over `cmd_rp_*` Tauri commands.
//
// Every method here delegates to the *external* `robinpath` binary (started
// and supervised by the desktop app via the Rust side). It is the wrong
// runtime for hot in-process operations like AST parsing of editor buffers;
// for those, use `RobinPathFrontend` from `./frontend.ts`.
//
// Method names carry an explicit `Cli` suffix so call sites read
// unambiguously next to the frontend equivalents in `./frontend.ts`.

import { invoke } from "@tauri-apps/api/core";

import type {
  PublicSnippetCli,
  RegistrySearchResultCli,
  RpAiConfigStatusCli,
  RpAiModelsResponseCli,
  RpAuthStatusCli,
  RpDetectResultCli,
  RpExecuteResultCli,
  RpModulesInfoCli,
  RpServerHealthCli,
  RpServerStartInfoCli,
  SearchedModuleCli,
  SnippetSearchResultCli,
  SnippetsBrowseArgsCli,
} from "./types";

// ── Detect / install / auth ──────────────────────────────────────────

function detectCli(): Promise<RpDetectResultCli> {
  return invoke<RpDetectResultCli>("cmd_rp_detect");
}

function installCli(): Promise<RpDetectResultCli> {
  return invoke<RpDetectResultCli>("cmd_rp_install");
}

function authStatusCli(): Promise<RpAuthStatusCli> {
  return invoke<RpAuthStatusCli>("cmd_rp_auth_status");
}

// ── Server lifecycle ─────────────────────────────────────────────────

function serverStartCli(): Promise<RpServerStartInfoCli> {
  return invoke<RpServerStartInfoCli>("cmd_rp_start");
}

function serverStopCli(): Promise<void> {
  return invoke<void>("cmd_rp_stop");
}

function serverRestartCli(): Promise<void> {
  return invoke<void>("cmd_rp_restart");
}

function serverStatusCli<T = unknown>(): Promise<T> {
  return invoke<T>("cmd_rp_status");
}

function serverHealthCli(): Promise<RpServerHealthCli> {
  return invoke<RpServerHealthCli>("cmd_rp_health_status");
}

function serverLogsCli(): Promise<string[]> {
  return invoke<string[]>("cmd_rp_logs");
}

// ── Language ops (execute / format) ──────────────────────────────────
//
// AST parsing lives in `RobinPathFrontend` (in-process); the CLI binary
// no longer exposes a parse endpoint. These CLI variants exist for
// execution paths that need the binary's exact behaviour.

function executeCli(script: string, secrets?: Record<string, string> | null): Promise<RpExecuteResultCli> {
  return invoke<RpExecuteResultCli>("cmd_rp_execute", { script, secrets: secrets ?? null });
}

/** SSE-style execution — emits `rp-block-event` Tauri events for live progress. */
function executeStreamingCli(script: string, secrets?: Record<string, string> | null): Promise<RpExecuteResultCli> {
  return invoke<RpExecuteResultCli>("cmd_rp_execute_streaming", { script, secrets: secrets ?? null });
}

function executeCancelCli(): Promise<void> {
  return invoke<void>("cmd_rp_execute_cancel");
}

function formatCli(script: string): Promise<string> {
  return invoke<string>("cmd_rp_format", { script });
}

/** Respond to an interactive `ask` prompt raised mid-execution. */
function askResponseCli(askId: string, response: string): Promise<void> {
  return invoke<void>("cmd_rp_ask_response", { askId, response });
}

// ── Modules (local) ──────────────────────────────────────────────────

function installedModulesCli(): Promise<RpModulesInfoCli> {
  return invoke<RpModulesInfoCli>("cmd_rp_installed_modules");
}

function listBundledModulesCli(): Promise<string[]> {
  return invoke<string[]>("cmd_rp_list_bundled_modules");
}

function searchModulesCli(query: string): Promise<SearchedModuleCli[]> {
  return invoke<SearchedModuleCli[]>("cmd_rp_search_modules", { query });
}

// ── Modules (remote registry) ────────────────────────────────────────

function registrySearchCli(query: string, limit?: number): Promise<RegistrySearchResultCli> {
  return invoke<RegistrySearchResultCli>("cmd_rp_registry_search", { query, limit });
}

function registryInstallCli(name: string): Promise<string> {
  return invoke<string>("cmd_rp_registry_install", { name });
}

function registryUninstallCli(name: string): Promise<string> {
  return invoke<string>("cmd_rp_registry_uninstall", { name });
}

// ── Snippets (remote registry) ───────────────────────────────────────

function snippetsBrowseCli(args: SnippetsBrowseArgsCli): Promise<SnippetSearchResultCli> {
  return invoke<SnippetSearchResultCli>("cmd_rp_snippets_browse", args as unknown as Record<string, unknown>);
}

function snippetGetCli(id: string): Promise<PublicSnippetCli> {
  return invoke<PublicSnippetCli>("cmd_rp_snippet_get", { id });
}

function snippetStarCli(id: string): Promise<void> {
  return invoke<void>("cmd_rp_snippet_star", { id });
}

// ── AI (chat / models / config) ──────────────────────────────────────
//
// `aiChatCli` is fire-and-forget — streaming deltas arrive via Tauri
// events. Stop with `aiChatStopCli`.

function aiChatCli(prompt: string, sessionId: string, model?: string): Promise<void> {
  return invoke<void>("cmd_rp_ai_chat", { prompt, sessionId, model });
}

function aiChatStopCli(): Promise<void> {
  return invoke<void>("cmd_rp_ai_chat_stop");
}

function aiModelsCli(): Promise<RpAiModelsResponseCli> {
  return invoke<RpAiModelsResponseCli>("cmd_rp_ai_models");
}

function aiConfigStatusCli(): Promise<RpAiConfigStatusCli> {
  return invoke<RpAiConfigStatusCli>("cmd_rp_ai_config_status");
}

// ── Bundled @robinpath/rightplace module install (auto-bootstrap) ────
//
// These two commands manage the bundled "rightplace" module that the
// CLI uses to talk back to the desktop app. They live outside the
// `cmd_rp_*` namespace because they predate it, but they are still
// CLI-side concerns.

function checkRightplaceModuleCli(): Promise<boolean> {
  return invoke<boolean>("cmd_check_robinpath_module");
}

function installRightplaceModuleCli(): Promise<void> {
  return invoke<void>("cmd_install_robinpath_module");
}

// ── Public service ───────────────────────────────────────────────────

export const robinpathCli = {
  // detect / install / auth
  detectCli,
  installCli,
  authStatusCli,

  // server lifecycle
  serverStartCli,
  serverStopCli,
  serverRestartCli,
  serverStatusCli,
  serverHealthCli,
  serverLogsCli,

  // language ops
  executeCli,
  executeStreamingCli,
  executeCancelCli,
  formatCli,
  askResponseCli,

  // local modules
  installedModulesCli,
  listBundledModulesCli,
  searchModulesCli,

  // remote module registry
  registrySearchCli,
  registryInstallCli,
  registryUninstallCli,

  // snippet registry
  snippetsBrowseCli,
  snippetGetCli,
  snippetStarCli,

  // AI
  aiChatCli,
  aiChatStopCli,
  aiModelsCli,
  aiConfigStatusCli,

  // bundled rightplace module bootstrap
  checkRightplaceModuleCli,
  installRightplaceModuleCli,
};

export type RobinPathCli = typeof robinpathCli;
