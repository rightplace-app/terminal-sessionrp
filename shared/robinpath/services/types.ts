// Shared types for the RobinPath service layer.
//
// This module is the canonical source for the data shapes returned by
// the RobinPath CLI bridge (Tauri `cmd_rp_*` commands). The frontend
// in-process runtime (RobinPathFrontend) shares the AST shape but has
// its own host/handler types — those live next to that service.
//
// CLI-only payloads carry a `Cli` suffix in their name to keep the
// runtime they belong to unambiguous at every call site.

// ── CLI: detect / install / auth ─────────────────────────────────────

export interface RpDetectResultCli {
  installed: boolean;
  version?: string | null;
  path?: string | null;
  platform: string;
  installCommand: string;
}

export interface RpAuthStatusCli {
  authenticated: boolean;
  email?: string;
  name?: string;
}

// ── CLI: server lifecycle ────────────────────────────────────────────

export interface RpServerHealthCli {
  status: string;
  running: boolean;
  port: number;
  restartCount: number;
  message: string;
}

export interface RpServerStartInfoCli {
  ok: boolean;
  port: number;
  session: string;
}

// ── CLI: language ops (parse / execute / format) ─────────────────────

export interface RpExecuteResultCli {
  ok: boolean;
  jobId?: string;
  status?: string;
  output?: string;
  duration?: number;
  error?: string;
}

// Loose AST shape — the dispatcher emits objects with a `type` and
// optional `body` / branch / block arrays. Consumers may narrow further.
export interface RpAstNode {
  type: string;
  name?: string;
  module?: string;
  body?: RpAstNode[];
  thenBranch?: RpAstNode[];
  elseBranch?: RpAstNode[];
  elseifBranches?: Array<{ body: RpAstNode[] }>;
  blocks?: Array<{ body: RpAstNode[] }>;
  command?: RpAstNode;
  nodeKey?: string;
  [key: string]: unknown;
}

// ── CLI: modules ─────────────────────────────────────────────────────

export interface InstalledModuleCli {
  name: string;
  shortName?: string;
  version?: string;
  description?: string;
  functions?: string[];
  [key: string]: unknown;
}

export interface RpModulesInfoCli {
  nativeModules: InstalledModuleCli[];
  installedModules: InstalledModuleCli[];
}

export interface SearchedModuleCli {
  name: string;
  shortName?: string;
  description?: string;
  [key: string]: unknown;
}

// ── CLI: registry (remote modules) ───────────────────────────────────

export interface RegistryModuleCli {
  scope?: string;
  name?: string;
  id?: string;
  version?: string;
  latestVersion?: string;
  description?: string;
  downloadsTotal?: number;
  downloadsWeekly?: number;
  stars?: number;
  isOfficial?: boolean;
  isVerified?: boolean;
  updatedAt?: string;
  category?: string;
}

export interface PaginationCli {
  page?: number;
  pages?: number;
  total?: number;
}

export interface RegistrySearchResultCli {
  data: RegistryModuleCli[];
  pagination?: PaginationCli;
}

// ── CLI: snippets ────────────────────────────────────────────────────

export interface SnippetAuthorCli {
  name?: string;
  username?: string;
}

export interface PublicSnippetCli {
  id?: string;
  name?: string;
  description?: string;
  code?: string;
  category?: string;
  tags?: string[];
  author?: SnippetAuthorCli;
  starCount?: number;
  viewCount?: number;
  forkCount?: number;
  featured?: boolean;
  verified?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface SnippetSearchResultCli {
  data: PublicSnippetCli[];
  pagination?: PaginationCli;
}

export interface SnippetsBrowseArgsCli {
  query?: string | null;
  category?: string | null;
  sort?: string | null;
  page?: number;
  limit?: number;
}

// ── CLI: AI ──────────────────────────────────────────────────────────

export interface RpAiConfigStatusCli {
  configured: boolean;
  provider?: string;
  model?: string;
  apiKeyPreview?: string;
}

export interface RpAiModelCli {
  id: string;
  name: string;
  group: string;
}

export interface RpAiModelsResponseCli {
  ok: boolean;
  models: RpAiModelCli[];
  current: { model: string };
}
