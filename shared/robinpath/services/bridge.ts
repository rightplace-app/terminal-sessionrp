// rightplace-robinpath-bridge — in-process bridge module.
//
// Loaded into the single `RobinPath` instance owned by
// `RobinPathFrontend`. Exposes three surfaces to scripts:
//
//   1. MCP tools   — every permission-allowed tool from the app's
//                    in-process MCP dispatcher, namespaced under
//                    `rightplace.<tool>` (e.g. `rightplace.list_projects`).
//                    Plus a generic `rightplace.mcp <name> <args>`.
//   2. Hook API    — `rightplace.hook <resourceId> <name> <params>`
//                    wraps `cmd_method_invoke_devtool`.
//   3. System ops  — a curated set of `cmd_*` commands that RobinPath
//                    scripts can reasonably call (clipboard, tab open,
//                    notify, etc.).
//
// This module is renderer-only. See `./cli.ts` for the external-binary counterpart.

import { invoke } from "@tauri-apps/api/core";
import type {
  BuiltinHandler,
  DataType,
  FormInputType,
  FunctionMetadata,
  ModuleMetadata,
  ParameterMetadata,
  RobinPath,
  Value,
} from "@robinpath/core";

// ── Metadata helpers ─────────────────────────────────────────────────

function defaultInput(dataType: DataType): FormInputType {
  switch (dataType) {
    case "object":
    case "array":
      return "json";
    case "boolean":
      return "checkbox";
    case "number":
      return "number";
    default:
      return "text";
  }
}

function param(
  name: string,
  dataType: DataType,
  description: string,
  required = true,
  defaultValue?: Value,
): ParameterMetadata {
  return { name, dataType, description, formInputType: defaultInput(dataType), required, defaultValue };
}

function fnMeta(
  description: string,
  parameters: ParameterMetadata[],
  returnType: DataType,
  returnDescription = "",
): FunctionMetadata {
  return { description, parameters, returnType, returnDescription };
}

// ── Helpers ──────────────────────────────────────────────────────────

/** Unpack a RobinPath `Value` argument that the caller expects to be an object. */
function asRecord(v: Value | undefined): Record<string, Value> {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    return v as Record<string, Value>;
  }
  return {};
}

/** Coerce to string; treat `null` / `undefined` as empty string. */
function asString(v: Value | undefined): string {
  return v == null ? "" : String(v);
}

// ── MCP dispatch ─────────────────────────────────────────────────────

async function mcpCall(name: string, args: Record<string, Value>): Promise<Value> {
  return invoke<Value>("cmd_mcp_tools_call", { name, arguments: args });
}

/** Generic dispatcher: `rightplace.mcp "list_projects" {}`. */
const mcpGeneric: BuiltinHandler = async (args) => {
  const name = asString(args[0]);
  if (!name) throw new Error("rightplace.mcp: first arg must be a tool name");
  const params = asRecord(args[1]);
  return mcpCall(name, params);
};

// ── Hook API ─────────────────────────────────────────────────────────

/** `rightplace.hook <resourceId> <hookName> <paramsObject> [paneId]` */
const hookInvoke: BuiltinHandler = async (args) => {
  const resourceId = asString(args[0]);
  const name = asString(args[1]);
  if (!resourceId || !name) {
    throw new Error("rightplace.hook: need resourceId and hookName");
  }
  const params = asRecord(args[2]);
  const paneId = args[3] == null ? null : asString(args[3]);
  return invoke<Value>("cmd_method_invoke_devtool", {
    resourceId,
    paneId,
    name,
    params,
  });
};

/** Enumerate hooks. */
const hookList: BuiltinHandler = async () => {
  return invoke<Value>("cmd_method_list");
};

/** Fetch a single hook's JSON Schema (params + returns). */
const hookSchema: BuiltinHandler = async (args) => {
  const name = asString(args[0]);
  if (!name) throw new Error("rightplace.hook_schema: need hook name");
  return invoke<Value>("cmd_method_get_schema", { name });
};

// ── System ops ───────────────────────────────────────────────────────
//
// A curated, non-destructive set. Anything touching auth, keychain, or
// credential mutation stays out on purpose.

const clipboardCopy: BuiltinHandler = async (args) => {
  await invoke<void>("cmd_clipboard_copy_text", { text: asString(args[0]) });
  return true;
};

const openResource: BuiltinHandler = async (args) => {
  const resourceId = asString(args[0]);
  if (!resourceId) throw new Error("rightplace.open_resource: need resourceId");
  await invoke<Value>("cmd_place_open_resource", { args: { resourceId } });
  return true;
};

const openTabUrl: BuiltinHandler = async (args) => {
  const path = asString(args[0]);
  if (!path) throw new Error("rightplace.open_tab: need app path");
  await invoke<void>("cmd_navigate_app_url", { url: path });
  return true;
};

// ── Registration ─────────────────────────────────────────────────────

const MODULE_NAME = "rightplace";

/** Built-ins that are always registered, catalog-independent. */
const STATIC_HANDLERS: Record<string, BuiltinHandler> = {
  mcp: mcpGeneric,
  hook: hookInvoke,
  hook_list: hookList,
  hook_schema: hookSchema,
  clipboard_copy: clipboardCopy,
  open_resource: openResource,
  open_tab: openTabUrl,
};

/** Lightweight metadata so `getFunctionMetadata` returns something useful. */
const STATIC_META: Record<string, FunctionMetadata> = {
  mcp: fnMeta(
    "Dispatch an MCP tool by name.",
    [
      param("tool", "string", "MCP tool name (e.g. \"rightplace_list_projects\")"),
      param("args", "object", "Tool arguments", false, {}),
    ],
    "any",
  ),
  hook: fnMeta(
    "Invoke a resource hook via the CallRegistry (devtool privilege).",
    [
      param("resourceId", "string", "Target resource ID"),
      param("hookName", "string", "Hook name (e.g. \"browser.eval\")"),
      param("params", "object", "Hook parameters", false, {}),
      param("paneId", "string", "Target pane ID (optional)", false),
    ],
    "any",
  ),
  hook_list: fnMeta("List every registered hook.", [], "array"),
  hook_schema: fnMeta(
    "Get the JSON Schema for a single hook.",
    [param("hookName", "string", "Hook name")],
    "object",
  ),
  clipboard_copy: fnMeta(
    "Copy plain text to the system clipboard.",
    [param("text", "string", "Text to copy")],
    "boolean",
  ),
  open_resource: fnMeta(
    "Open a resource in a new tab in the active pane.",
    [param("resourceId", "string", "Resource ID")],
    "boolean",
  ),
  open_tab: fnMeta(
    "Open an in-app URL in a new tab (e.g. \"/tab/project/<id>\").",
    [param("url", "string", "App-relative URL")],
    "boolean",
  ),
};

const MODULE_META: ModuleMetadata = {
  description:
    "RightPlace in-process bridge — MCP tools, resource hooks, and system ops exposed to RobinPath scripts.",
  methods: Object.keys(STATIC_HANDLERS),
  author: "RightPlace",
  category: "system",
};

interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

/**
 * Pull the live MCP tool catalog and register one handler per tool so
 * scripts can call `rightplace.<tool_name>` directly.
 *
 * External MCP tool names already carry a `rightplace_` prefix at the
 * dispatcher boundary (e.g. `rightplace_list_projects`). Strip it for
 * the script-side name — the module namespace already qualifies it.
 */
async function registerMcpCatalog(rp: RobinPath): Promise<number> {
  let catalog: McpToolDescriptor[] = [];
  try {
    catalog = await invoke<McpToolDescriptor[]>("cmd_mcp_list_tools");
  } catch (err) {
    console.warn("[bridge] cmd_mcp_list_tools failed:", err);
    return 0;
  }

  const dynFns: Record<string, BuiltinHandler> = {};
  const dynMeta: Record<string, FunctionMetadata> = {};

  for (const tool of catalog) {
    if (!tool?.name) continue;
    const scriptName = tool.name.startsWith("rightplace_")
      ? tool.name.slice("rightplace_".length)
      : tool.name;
    if (scriptName in STATIC_HANDLERS) continue; // don't shadow generics

    const fullName = tool.name;
    dynFns[scriptName] = async (args) => {
      const params = asRecord(args[0]);
      return mcpCall(fullName, params);
    };
    dynMeta[scriptName] = fnMeta(
      tool.description ?? `MCP tool: ${fullName}`,
      [param("args", "object", "Tool arguments", false, {})],
      "any",
    );
  }

  rp.registerModule(MODULE_NAME, dynFns);
  rp.registerModuleMeta(MODULE_NAME, dynMeta);
  return Object.keys(dynFns).length;
}

/**
 * Load the bridge into a `RobinPath` instance. Should be called once
 * per interpreter.
 */
export async function registerBridge(rp: RobinPath): Promise<void> {
  rp.registerModule(MODULE_NAME, STATIC_HANDLERS);
  rp.registerModuleMeta(MODULE_NAME, STATIC_META);
  rp.registerModuleInfo(MODULE_NAME, MODULE_META);

  const dynamicCount = await registerMcpCatalog(rp);
  console.info(
    `[bridge] registered ${Object.keys(STATIC_HANDLERS).length} static + ${dynamicCount} MCP tools under ${MODULE_NAME}.*`,
  );
}
