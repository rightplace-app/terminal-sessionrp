// ── Module Registry Types ────────────────────────────────────────────────

export interface Pagination {
  page?: number;
  pages?: number;
  total?: number;
}

export interface RegistryModule {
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

export interface RegistrySearchResult {
  data: RegistryModule[];
  pagination?: Pagination;
}

// ── Snippet Types ────────────────────────────────────────────────────────

export interface SnippetAuthor {
  name?: string;
  username?: string;
}

export interface PublicSnippet {
  id?: string;
  name?: string;
  description?: string;
  code?: string;
  category?: string;
  tags?: string[];
  author?: SnippetAuthor;
  starCount?: number;
  viewCount?: number;
  forkCount?: number;
  featured?: boolean;
  verified?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface SnippetSearchResult {
  data: PublicSnippet[];
  pagination?: Pagination;
}

// ── Auth Status ──────────────────────────────────────────────────────────

export interface RpAuthStatus {
  authenticated: boolean;
  email?: string;
  name?: string;
}

// ── AI Types ────────────────────────────────────────────────────────────

export interface RpAiConfigStatus {
  configured: boolean;
  provider?: string;
  model?: string;
  apiKeyPreview?: string;
}

export interface AiStreamEvent {
  delta?: string;
  done: boolean;
  error?: string;
}

export interface AiLocalMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
}

// ── Chat Session Types ──────────────────────────────────────────────────

export interface AiChatSession {
  id: string;
  title: string;
  messages: AiLocalMessage[];
  createdAt: number;
  updatedAt: number;
}

// ── Constants ────────────────────────────────────────────────────────────

export const MODULE_CATEGORIES = [
  "utilities",
  "devops",
  "productivity",
  "web",
  "sales",
  "marketing",
  "data",
  "communication",
  "ai",
] as const;

export const MODULE_SORTS = [
  { value: "downloads", label: "Downloads" },
  { value: "stars", label: "Stars" },
  { value: "updated", label: "Updated" },
  { value: "created", label: "Newest" },
  { value: "name", label: "Name" },
] as const;

export const SNIPPET_CATEGORIES = [
  "forms",
  "notifications",
  "crm",
  "e-commerce",
  "data-processing",
  "auth",
  "ai",
  "webhooks",
  "utilities",
  "other",
] as const;

export const SNIPPET_SORTS = [
  { value: "popular", label: "Popular" },
  { value: "stars", label: "Stars" },
  { value: "newest", label: "Newest" },
  { value: "updated", label: "Updated" },
] as const;
