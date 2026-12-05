import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
// useTabParams — pull the no-arg compat variant. The host-stubs barrel
// re-exports the 2-arg `useTabParams(ctx, sessionId)` under this name;
// calling it with no args (as this page does, ported from the native
// page) leaves `ctx` undefined and throws on `ctx.resourceId`. The
// compat module reads the resourceId from the context that mount.tsx
// already provides via `TabParamsProvider`.
import { useTabParams } from "@rightplace/applet-host-compat/compat/useTabParams";
// useViewState — pull the 2-arg compat variant. The host-stubs barrel
// re-exports the 4-arg useAppletViewState under this name; calling it
// with two args (as this page does) silently returns undefined state
// and disables persistence. The compat module's signature matches the
// call site, and mount.tsx already wires the backend on mount.
import { useViewState } from "@rightplace/applet-host-compat/compat/useViewState";
import { Button, Input, Textarea, Label, Modal, ContextMenu, type ContextMenuState, useConfirm, LoadingSpinner } from "@rightplace/ui";
import { Plus, FileCode, Check, Trash2, ArrowLeft, Pencil, Play, Download, Terminal, RefreshCw, Sparkles } from "lucide-react";
import RobinPathNodes from "@robinpath/core-react";
import "@robinpath/core-react/nodes.css";
import type { ASTNode, FooterInfo, RobinPathSettings, SearchedModule, RemoteExecutionResult, InstalledModuleInfo } from "@robinpath/core-react";
// CodeEditor removed — using robinpath-react's built-in Monaco editor
import { registerRobinPathLanguage, updateRobinPathCompletions } from "@robinpath/core-react";
import { PaneFooterPortal } from "@rightplace/applet-host-compat/host-stubs";
import { useAtomValue, useSetAtom } from "jotai";
import { activeThemeAtom } from "@rightplace/applet-host-compat/host-stubs";
import { rightPanelOpenAtom } from "@rightplace/applet-host-compat/host-stubs";
import { buildRobinPathTheme } from "./robinpathThemeMapping";
import RobinPathIcon from "./icons/RobinPathIcon";
import { robinpathFrontend } from "./services/frontend";
// AIApplyToast removed — now handled by RobinPathChat internally
import {
  rpAIScriptAtom,
  rpAIModulesAtom,
  rpAIAutoApplyAtom,
  rpAILastExecutionErrorAtom,
  rpAIApplyCallbackAtom,
  rpAITriggerRunCallbackAtom,
  rpAIFormatScriptCallbackAtom,
  rpAIClearExecutionErrorCallbackAtom,
  rpAISessionsAtom,
  rpAIActiveSessionIdAtom,
  rpAISessionsChangeCallbackAtom,
} from "./robinpathAIAtoms";
import { ICON_MAP, ICON_NAMES, COLOR_PRESETS, type ProjectIcon } from "./projectIconData";

interface Automation {
  id: string;
  name: string;
  description: string;
  icon: ProjectIcon | null;
  createdAt: number;
  updatedAt: number;
}

async function listAutomations(resourceId: string): Promise<Automation[]> {
  return invoke<Automation[]>("cmd_automation_list", { resourceId });
}

async function saveAutomation(
  resourceId: string,
  input: { id?: string; name: string; description: string; icon: ProjectIcon | null },
): Promise<Automation> {
  return invoke<Automation>("cmd_automation_save", { resourceId, input });
}

async function deleteAutomation(resourceId: string, automationId: string): Promise<void> {
  return invoke<void>("cmd_automation_delete", { resourceId, automationId });
}

async function readScript(resourceId: string, automationId: string): Promise<string> {
  return invoke<string>("cmd_automation_read_script", { resourceId, automationId });
}

async function writeScript(resourceId: string, automationId: string, content: string): Promise<void> {
  return invoke<void>("cmd_automation_write_script", { resourceId, automationId, content });
}

// ── RobinPath CLI detection & install ────────────────────────────────

interface RpDetectResult {
  installed: boolean;
  version: string | null;
  path: string | null;
  platform: string;
  installCommand: string;
}

async function rpDetect(): Promise<RpDetectResult> {
  return invoke<RpDetectResult>("cmd_rp_detect");
}

async function rpInstall(): Promise<RpDetectResult> {
  return invoke<RpDetectResult>("cmd_rp_install");
}

// ── RobinPath CLI Server calls ──────────────────────────────────────

async function rpSearchModules(query: string): Promise<SearchedModule[]> {
  return invoke<SearchedModule[]>("cmd_rp_search_modules", { query });
}

interface RpExecuteResult {
  ok: boolean;
  jobId?: string;
  status?: string;
  output?: string;
  duration?: number;
  error?: string;
}

async function rpExecute(script: string, secrets?: Record<string, string>): Promise<RpExecuteResult> {
  return invoke<RpExecuteResult>("cmd_rp_execute", { script, secrets: secrets ?? null });
}

/** Execute with SSE streaming — emits "rp-block-event" Tauri events for real-time node progress */
async function rpExecuteStreaming(script: string, secrets?: Record<string, string>): Promise<RpExecuteResult> {
  return invoke<RpExecuteResult>("cmd_rp_execute_streaming", { script, secrets: secrets ?? null });
}

interface RpModulesInfo {
  nativeModules: InstalledModuleInfo[];
  installedModules: InstalledModuleInfo[];
}

async function rpInstalledModules(): Promise<RpModulesInfo> {
  return invoke<RpModulesInfo>("cmd_rp_installed_modules");
}

// The legacy flat `@robinpath/rightplace` module is superseded by the
// per-applet modules below (e.g. `git.branches`), so it's hidden from the
// node picker + completions.
const LEGACY_RIGHTPLACE_SHORT = "rightplace";
const LEGACY_RIGHTPLACE_NAME = "@robinpath/rightplace";

interface AutomationModuleEntryFE {
  appletId?: string;
  applet_id?: string;
  module: string;
  methods?: Array<{
    method?: string;
    methodName?: string;
    method_name?: string;
    description?: string;
    // JSON-Schema string for the method's params (snake_case from the HTTP
    // route, camelCase from Tauri invoke — tolerate both).
    paramsSchema?: string;
    params_schema?: string;
  }>;
}

/** One RobinPath parameter descriptor projected from a JSON-Schema property.
 *  Matches the subset of `ParameterMetadata` the node picker reads. */
interface RpParamMeta {
  name: string;
  title?: string;
  dataType?: string;
  formInputType?: string;
  description?: string;
  required?: boolean;
  defaultValue?: unknown;
  allowExpression?: boolean;
  choices?: unknown[];
  language?: string;
}

/** `projectId` → `Project Id` for the parameter label. Mirrors the `p()`
 *  helper in the `@robinpath/rightplace` module. */
function humanizeParamName(name: string): string {
  return name.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
}

/** Map a JSON-Schema `type` (+ enum presence) to RobinPath's
 *  `{ dataType, formInputType }` widget hint. */
function jsonTypeToInput(
  jsonType: unknown,
  hasEnum: boolean,
): { dataType: string; formInputType: string } {
  if (hasEnum) {
    const num = jsonType === "number" || jsonType === "integer";
    return { dataType: num ? "number" : "string", formInputType: "select" };
  }
  switch (jsonType) {
    case "integer":
    case "number":
      return { dataType: "number", formInputType: "number" };
    case "boolean":
      return { dataType: "boolean", formInputType: "checkbox" };
    case "array":
      return { dataType: "array", formInputType: "json" };
    case "object":
      return { dataType: "object", formInputType: "json" };
    default:
      return { dataType: "string", formInputType: "text" };
  }
}

/** Translate an applet method's JSON-Schema `paramsSchema` into RobinPath's
 *  positional `ParameterMetadata[]`. Property declaration order = positional
 *  arg order (`args[0]`, `args[1]`, …), matching the `@robinpath/rightplace`
 *  convention where `args[0]` is the scope id (first declared property). */
function schemaToParameters(schemaJson: string | undefined): RpParamMeta[] {
  if (!schemaJson) return [];
  let schema: { properties?: Record<string, any>; required?: unknown };
  try {
    schema = JSON.parse(schemaJson);
  } catch {
    return [];
  }
  const props = schema?.properties;
  if (!props || typeof props !== "object") return [];
  const required: string[] = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  return Object.keys(props).map((name) => {
    const spec = props[name] ?? {};
    const hasEnum = Array.isArray(spec.enum) && spec.enum.length > 0;
    const { dataType, formInputType } = jsonTypeToInput(spec.type, hasEnum);
    const p: RpParamMeta = {
      name,
      title: humanizeParamName(name),
      dataType,
      formInputType,
      required: required.includes(name),
      allowExpression: true,
    };
    if (spec.description) p.description = String(spec.description);
    if (spec.default !== undefined) p.defaultValue = spec.default;
    if (hasEnum) p.choices = spec.enum;
    if (formInputType === "json") p.language = "json";
    return p;
  });
}

/** Project every installed applet's exposed tools into the node picker's
 *  `InstalledModuleInfo` shape — module = applet id sans `@rightplace/`
 *  (e.g. `git`), functions = the bare verbs (e.g. `branches`). Mirrors what
 *  the RobinPath sidecar preloads for execution so discovery + run agree. */
async function appletModulesAsInstalled(): Promise<InstalledModuleInfo[]> {
  try {
    const mods = await invoke<AutomationModuleEntryFE[]>("cmd_applet_list_automation_modules");
    return (mods ?? [])
      .filter((m) => m.module && Array.isArray(m.methods) && m.methods.length > 0)
      .map((m) => {
        const appletId = m.appletId ?? m.applet_id ?? m.module;
        const functions: string[] = [];
        // `functionMetadata` drives the per-method description AND the
        // per-parameter inputs shown in the node picker. `parameters` are
        // projected from the method's declared `paramsSchema`. Key by both
        // bare verb and `module.verb` so the picker's lookup finds it either
        // way.
        const functionMetadata: Record<
          string,
          { description?: string; parameters?: RpParamMeta[] }
        > = {};
        for (const h of m.methods ?? []) {
          const verb = h.method ?? h.methodName ?? h.method_name;
          if (!verb) continue;
          functions.push(verb);
          const parameters = schemaToParameters(h.paramsSchema ?? h.params_schema);
          const meta = { description: h.description || undefined, parameters };
          functionMetadata[verb] = meta;
          functionMetadata[`${m.module}.${verb}`] = meta;
        }
        return {
          name: appletId,
          shortName: m.module,
          version: "",
          description: `RightPlace applet '${appletId}' tools.`,
          functions,
          author: "RightPlace",
          category: "applet",
          functionMetadata,
        } as InstalledModuleInfo;
      });
  } catch (err) {
    console.warn("[robinpath] applet modules load failed:", err);
    return [];
  }
}

/** Module list for the node picker + completions: native modules + per-applet
 *  modules, minus the legacy flat `rightplace` module. */
async function loadModuleList(): Promise<InstalledModuleInfo[]> {
  const [info, applet] = await Promise.all([
    rpInstalledModules().catch(
      () => ({ nativeModules: [], installedModules: [] }) as RpModulesInfo,
    ),
    appletModulesAsInstalled(),
  ]);
  const installed = info.installedModules.filter(
    (m) => m.shortName !== LEGACY_RIGHTPLACE_SHORT && m.name !== LEGACY_RIGHTPLACE_NAME,
  );
  return [...info.nativeModules, ...installed, ...applet];
}

// ── Prebuilt templates ───────────────────────────────────────────────

interface ScriptTemplate {
  id: string;
  name: string;
  description: string;
  icon: typeof FileCode;
  script: string;
}

const SCRIPT_TEMPLATES: ScriptTemplate[] = [
  {
    id: "empty",
    name: "Start empty",
    description: "A blank canvas to build your automation from scratch.",
    icon: FileCode,
    script: "",
  },
  {
    id: "hello-world",
    name: "Hello World",
    description: "A simple greeting script using variables and template strings.",
    icon: FileCode,
    script: `# Hello World
$name = "World"
say \`Hello, $name!\`

# Change the name and greet again
$name = "RobinPath"
say \`Welcome to $name.\`
`,
  },
  {
    id: "arithmetic",
    name: "Simple Arithmetic",
    description: "Basic math operations: add, subtract, multiply, divide.",
    icon: FileCode,
    script: `# Simple Arithmetic
$a = 10
$b = 3

math.add $a $b into $sum
math.subtract $a $b into $diff
math.multiply $a $b into $product
math.divide $a $b into $quotient

say \`$a + $b = $sum\`
say \`$a - $b = $diff\`
say \`$a × $b = $product\`
say \`$a ÷ $b = $quotient\`
`,
  },
];

// ── New Automation Modal ─────────────────────────────────────────────

function NewAutomationModal({
  open,
  onClose,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (name: string, description: string, icon: ProjectIcon | null, template: string) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [iconData, setIconData] = useState<ProjectIcon | null>(null);
  const [showIconPicker, setShowIconPicker] = useState(false);
  const [selectedColor, setSelectedColor] = useState(COLOR_PRESETS[0]);
  const [selectedTemplate, setSelectedTemplate] = useState("empty");
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setName("");
      setDescription("");
      setIconData(null);
      setShowIconPicker(false);
      setSelectedColor(COLOR_PRESETS[0]);
      setSelectedTemplate("empty");
    }
  }, [open]);

  useEffect(() => {
    if (!showIconPicker) return;
    function handleClick(e: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setShowIconPicker(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [showIconPicker]);

  const canSubmit = name.trim().length > 0;
  const template = SCRIPT_TEMPLATES.find((t) => t.id === selectedTemplate) ?? SCRIPT_TEMPLATES[0];

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    onCreate(name.trim(), description.trim(), iconData, template.script);
    onClose();
  }

  return (
    <Modal open={open} onClose={onClose} maxWidth={1032}>
      <form onSubmit={handleSubmit} className="comp-new-automation-modal">
        <Modal.Header>New Automation</Modal.Header>
        <div className="comp-new-automation-modal__layout flex" style={{ height: 696 }}>
          {/* Left column — form (40%) */}
          <div className="comp-new-automation-modal__form flex flex-col border-r border-border/40 p-6" style={{ width: "40%" }}>
            <div className="comp-new-automation-modal__fields flex flex-col gap-5 flex-1">
              {/* Title */}
              <div className="comp-new-automation-modal__field">
                <Label>Title</Label>
                <div className="flex items-center gap-2">
                  {/* Icon picker trigger */}
                  <div className="relative shrink-0" ref={pickerRef}>
                    <button
                      type="button"
                      onClick={() => setShowIconPicker(!showIconPicker)}
                      className="comp-new-automation-modal__icon-btn flex h-[42px] w-[42px] items-center justify-center rounded-lg border border-border bg-input/10 hover:bg-input/20"
                    >
                      {iconData ? (
                        (() => {
                          const Icon = ICON_MAP[iconData.name];
                          return Icon ? <Icon className="h-5 w-5" style={{ color: iconData.color }} /> : <RobinPathIcon size={20} className="opacity-70" />;
                        })()
                      ) : (
                        <RobinPathIcon size={20} className="opacity-70" />
                      )}
                    </button>

                    {showIconPicker && (
                      <div className="comp-new-automation-modal__icon-picker absolute left-0 top-full z-50 mt-2 w-[320px] rounded-lg border border-border bg-card p-3 shadow-sm">
                        {/* Color switcher */}
                        <div className="mb-3 flex flex-wrap gap-1.5">
                          {COLOR_PRESETS.map((color) => (
                            <button
                              key={color}
                              type="button"
                              onClick={() => {
                                setSelectedColor(color);
                                if (iconData) setIconData({ ...iconData, color });
                              }}
                              className="flex h-6 w-6 items-center justify-center rounded-full hover:scale-110 active:scale-95"
                              style={{
                                backgroundColor: color,
                                boxShadow: selectedColor === color ? `0 0 0 2px var(--card), 0 0 0 3.5px ${color}` : "none",
                              }}
                            />
                          ))}
                        </div>

                        <div className="mb-2 h-px bg-border/80" />

                        {/* Icon grid */}
                        <div className="grid max-h-[240px] grid-cols-10 gap-1 overflow-y-auto overflow-x-hidden">
                          {ICON_NAMES.map((iconName) => {
                            const Icon = ICON_MAP[iconName];
                            const isSelected = iconData?.name === iconName;
                            return (
                              <button
                                key={iconName}
                                type="button"
                                onClick={() => {
                                  setIconData({ name: iconName, color: selectedColor });
                                  setShowIconPicker(false);
                                }}
                                className={`flex aspect-square w-full items-center justify-center rounded ${isSelected ? "bg-primary/20" : "hover:bg-foreground/10"}`}
                              >
                                <Icon className="h-[18px] w-[18px]" style={{ color: isSelected ? selectedColor : "var(--foreground)", opacity: isSelected ? 1 : 0.6 }} />
                              </button>
                            );
                          })}
                        </div>

                        {iconData && (
                          <>
                            <div className="mt-2 h-px bg-border/80" />
                            <button
                              type="button"
                              onClick={() => {
                                setIconData(null);
                                setShowIconPicker(false);
                              }}
                              className="mt-2 w-full rounded px-2 py-1.5 text-center font-medium hover:bg-foreground/5"
                            >
                              Remove icon
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Name input */}
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="My Automation"
                    autoFocus
                    className="h-[42px] flex-1 px-3 tracking-tight"
                  />
                </div>
              </div>

              {/* Description */}
              <div className="comp-new-automation-modal__field">
                <Label>Description <span className="opacity-70 font-normal">(optional)</span></Label>
                <Textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What does this automation do?"
                  rows={3}
                  className="resize-none px-3 py-2.5 leading-relaxed"
                />
              </div>
            </div>

            {/* Actions pinned to bottom of left column */}
            <div className="comp-new-automation-modal__actions flex gap-2">
              <Button type="button" variant="ghost" onClick={onClose} className="flex-1">
                Cancel
              </Button>
              <Button type="submit" disabled={!canSubmit} className="flex-1">
                Create
              </Button>
            </div>
          </div>

          {/* Right column — template picker (60%) */}
          <div className="comp-new-automation-modal__templates flex flex-col gap-2 p-6 min-w-0 overflow-y-auto" style={{ width: "60%" }}>
            <Label>Template</Label>
            <div className="comp-new-automation-modal__template-list flex flex-col gap-1">
              {SCRIPT_TEMPLATES.map((t) => {
                const TIcon = t.icon;
                const isActive = selectedTemplate === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedTemplate(t.id)}
                    className={
                      "comp-new-automation-modal__template-item flex items-start gap-3 w-full rounded-lg px-3 py-2.5 text-left" +
                      (isActive
                        ? " comp-new-automation-modal__template-item--active bg-accent"
                        : " hover:bg-accent/50")
                    }
                  >
                    <TIcon size={16} className="shrink-0 mt-0.5 opacity-70" />
                    <div className="comp-new-automation-modal__template-info flex-1 min-w-0">
                      <div className="comp-new-automation-modal__template-name font-medium tracking-tight">{t.name}</div>
                      <div className="comp-new-automation-modal__template-desc opacity-70 tracking-tight leading-snug mt-0.5">{t.description}</div>
                    </div>
                    {isActive && <Check size={14} className="shrink-0 mt-0.5 opacity-70" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </form>
    </Modal>
  );
}

// ── Main Page ────────────────────────────────────────────────────────

export default function ResourceRobinPathPage() {
  const { resourceId } = useTabParams<{ resourceId: string }>();
  const activeTheme = useAtomValue(activeThemeAtom);
  const rpTheme = useMemo(() => buildRobinPathTheme(activeTheme), [activeTheme]);
  const [viewState, setViewState] = useViewState("robinpath", {
    navCollapsed: false,
    navMode: "collapse" as "show" | "collapse" | "hide",
    codeMode: false,
    floatingEditorRect: null as { x: number; y: number; width: number; height: number } | null,
    selectedAutomationId: null as string | null,
    rpSettings: null as Partial<RobinPathSettings> | null,
    aiAutoApply: true,
    aiSessions: null as import("./robinpath/types").AiChatSession[] | null,
    aiActiveSessionId: null as string | null,
  });
  const [rpDetection, setRpDetection] = useState<RpDetectResult | null>(null);
  const [rpInstalling, setRpInstalling] = useState(false);
  const [rpInstallError, setRpInstallError] = useState<string | null>(null);
  const [rpModules, setRpModules] = useState<InstalledModuleInfo[]>([]);
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [selectedId, setSelectedIdRaw] = useState<string | null>(null);
  const [script, setScript] = useState("");
  const [loading, setLoading] = useState(true);
  const [scriptLoading, setScriptLoading] = useState(false);
  const [showNewModal, setShowNewModal] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkRunState, setBulkRunState] = useState<{
    running: boolean;
    results: Map<string, { ok: boolean; output?: string; error?: string; duration?: number }>;
    currentId: string | null;
  }>({ running: false, results: new Map(), currentId: null });
  const [showResults, setShowResults] = useState(false);
  const [expandedResultIds, setExpandedResultIds] = useState<Set<string>>(new Set());
  const [footerInfo, setFooterInfo] = useState<FooterInfo | null>(null);
  const [triggerRun, setTriggerRun] = useState(0);
  const [searchedModules, setSearchedModules] = useState<SearchedModule[]>([]);
  const confirm = useConfirm();
  const saveRef = useRef<ReturnType<typeof setTimeout>>();
  const undoStackRef = useRef<string[]>([]);
  const MAX_UNDO = 20;
  const [aiToastVisible, setAiToastVisible] = useState(false);
  const [lastExecutionError, setLastExecutionError] = useState<{ error: string } | null>(null);

  // Block event subscription callback for robinpath-react
  const handleSubscribeBlockEvents = useCallback((handler: (event: any) => void) => {
    let cleanup: (() => void) | null = null;
    listen('rp-block-event', (event: { payload: any }) => {
      handler(event.payload);
    }).then(unlisten => { cleanup = unlisten; });
    return () => { cleanup?.(); };
  }, []);

  // ── Ask/Approve dialog for interactive script prompts ──
  const [askDialog, setAskDialog] = useState<{
    id: string;
    type: 'ask' | 'approve';
    prompt: string;
    choices?: string[];
    defaultValue?: string;
    detail?: string;
  } | null>(null);
  const [askInput, setAskInput] = useState('');

  useEffect(() => {
    let cleanup: (() => void) | null = null;
    listen('rp-ask-prompt', (event: { payload: any }) => {
      const p = event.payload;
      const isApprove = p.message !== undefined; // approve has 'message', ask has 'prompt'
      setAskDialog({
        id: p.id,
        type: isApprove ? 'approve' : 'ask',
        prompt: p.prompt || p.message || '',
        choices: p.choices,
        defaultValue: p.defaultValue,
        detail: p.detail,
      });
      setAskInput(p.defaultValue || '');
    }).then(unlisten => { cleanup = unlisten; });
    return () => { cleanup?.(); };
  }, []);

  const handleAskSubmit = useCallback(() => {
    if (!askDialog) return;
    const response = askDialog.type === 'approve' ? 'true' : askInput;
    invoke('cmd_rp_ask_response', { askId: askDialog.id, response }).catch(console.error);
    setAskDialog(null);
    setAskInput('');
  }, [askDialog, askInput]);

  const handleAskReject = useCallback(() => {
    if (!askDialog) return;
    const response = askDialog.type === 'approve' ? 'false' : '';
    invoke('cmd_rp_ask_response', { askId: askDialog.id, response }).catch(console.error);
    setAskDialog(null);
    setAskInput('');
  }, [askDialog]);

  // Stop execution callback for robinpath-react
  const handleStopExecution = useCallback(() => {
    invoke('cmd_rp_execute_cancel').catch(() => {});
  }, []);

  const handleAIApply = useCallback((aiCode: string) => {
    undoStackRef.current.push(script);
    if (undoStackRef.current.length > MAX_UNDO) undoStackRef.current.shift();
    setScript(aiCode);
    if (viewState.aiAutoApply) {
      setAiToastVisible(true);
    }
  }, [script, viewState.aiAutoApply]);

  const handleAIUndo = useCallback(() => {
    const prev = undoStackRef.current.pop();
    if (prev !== undefined) {
      setScript(prev);
    }
  }, []);

  // ── Atom setters for AI widget panel (hooks must be called unconditionally) ──
  const rightPanelOpen = useAtomValue(rightPanelOpenAtom);
  const setRightPanel = useSetAtom(rightPanelOpenAtom);
  const setRpAIScript = useSetAtom(rpAIScriptAtom);
  const setRpAIModules = useSetAtom(rpAIModulesAtom);
  const setRpAIAutoApply = useSetAtom(rpAIAutoApplyAtom);
  const setRpAILastExecutionError = useSetAtom(rpAILastExecutionErrorAtom);
  const setRpAIApplyCallback = useSetAtom(rpAIApplyCallbackAtom);
  const setRpAITriggerRunCallback = useSetAtom(rpAITriggerRunCallbackAtom);
  const setRpAIFormatScriptCallback = useSetAtom(rpAIFormatScriptCallbackAtom);
  const setRpAIClearExecutionErrorCallback = useSetAtom(rpAIClearExecutionErrorCallbackAtom);
  const setRpAISessions = useSetAtom(rpAISessionsAtom);
  const setRpAIActiveSessionId = useSetAtom(rpAIActiveSessionIdAtom);
  const setRpAISessionsChangeCallback = useSetAtom(rpAISessionsChangeCallbackAtom);

  // ── RobinPath CLI Server callbacks ──
  const handleSearchModule = useCallback(async (query: string): Promise<SearchedModule[]> => {
    try {
      const modules = await rpSearchModules(query);
      setSearchedModules(modules);
      return modules;
    } catch (err) {
      console.error("Module search failed:", err);
      return [];
    }
  }, []);

  const handleRemoteExecution = useCallback(async (code: string): Promise<RemoteExecutionResult> => {
    try {
      // Use streaming execution — emits "rp-block-event" Tauri events
      // for real-time per-node progress (n8n-style)
      const result = await rpExecuteStreaming(code);
      if (result.ok) {
        setLastExecutionError(null);
      } else if (result.error) {
        setLastExecutionError({ error: result.error });
      }
      return {
        ok: result.ok,
        output: result.output,
        error: result.error,
        duration: result.duration,
      };
    } catch (err) {
      const errorMsg = String(err);
      setLastExecutionError({ error: errorMsg });
      return { ok: false, error: errorMsg };
    }
  }, []);

  // Cache server info for HTTP fallback
  const handleParseAST = useCallback(async (code: string) => {
    try {
      return await robinpathFrontend.parseAst(code);
    } catch (err) {
      console.warn("[handleParseAST] failed:", err);
      return [];
    }
  }, []);

  const handleFormatScript = useCallback(async (code: string): Promise<string> => {
    try {
      return await invoke<string>("cmd_rp_format", { script: code });
    } catch {
      return code;
    }
  }, []);

  // ── Atom sync effects for AI widget panel ──
  useEffect(() => { setRpAIScript(script); }, [script, setRpAIScript]);
  useEffect(() => { setRpAIModules(rpModules); updateRobinPathCompletions(rpModules); }, [rpModules, setRpAIModules]);
  useEffect(() => { setRpAIAutoApply(viewState.aiAutoApply); }, [viewState.aiAutoApply, setRpAIAutoApply]);
  useEffect(() => { setRpAILastExecutionError(lastExecutionError); }, [lastExecutionError, setRpAILastExecutionError]);
  useEffect(() => { setRpAIApplyCallback(() => handleAIApply); }, [handleAIApply, setRpAIApplyCallback]);
  useEffect(() => { setRpAITriggerRunCallback(() => () => setTriggerRun((n) => n + 1)); }, [setRpAITriggerRunCallback]);
  useEffect(() => {
    setRpAIFormatScriptCallback(() => async () => {
      const formatted = await handleFormatScript(script);
      if (formatted !== script) setScript(formatted);
    });
  }, [handleFormatScript, script, setRpAIFormatScriptCallback]);
  useEffect(() => { setRpAIClearExecutionErrorCallback(() => () => setLastExecutionError(null)); }, [setRpAIClearExecutionErrorCallback]);
  useEffect(() => {
    setRpAISessionsChangeCallback(() => (sessions: any[], activeId: string | null) => {
      setViewState({ aiSessions: sessions, aiActiveSessionId: activeId });
    });
  }, [setViewState, setRpAISessionsChangeCallback]);
  useEffect(() => { setRpAISessions(viewState.aiSessions); }, [viewState.aiSessions, setRpAISessions]);
  useEffect(() => { setRpAIActiveSessionId(viewState.aiActiveSessionId); }, [viewState.aiActiveSessionId, setRpAIActiveSessionId]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      setRpAIApplyCallback(null);
      setRpAITriggerRunCallback(null);
      setRpAIFormatScriptCallback(null);
      setRpAIClearExecutionErrorCallback(null);
      setRpAISessionsChangeCallback(null);
    };
  }, [setRpAIApplyCallback, setRpAITriggerRunCallback, setRpAIFormatScriptCallback, setRpAIClearExecutionErrorCallback, setRpAISessionsChangeCallback]);

  // Wrap setSelectedId to also persist to viewState
  const setSelectedId = useCallback((id: string | null) => {
    setSelectedIdRaw(id);
    setViewState({ selectedAutomationId: id });
  }, [setViewState]);

  // ── Detect RobinPath CLI on mount & load installed modules ──
  useEffect(() => {
    rpDetect().then((result) => {
      setRpDetection(result);
      if (result.installed) {
        loadModuleList()
          .then(setRpModules)
          .catch((err) => console.warn("Failed to load RobinPath modules:", err));
      }
    }).catch(() => {
      setRpDetection({ installed: false, version: null, path: null, platform: "unknown", installCommand: "" });
    });
  }, []);

  const handleInstallRp = useCallback(async () => {
    setRpInstalling(true);
    setRpInstallError(null);
    try {
      const result = await rpInstall();
      setRpDetection(result);
      if (result.installed) {
        loadModuleList()
          .then(setRpModules)
          .catch(() => {});
      }
    } catch (err) {
      setRpInstallError(String(err));
    } finally {
      setRpInstalling(false);
    }
  }, []);

  const handleRedetect = useCallback(() => {
    rpDetect().then(setRpDetection);
  }, []);

  // Capture persisted automation ID once (before effects can overwrite it)
  const initialAutomationIdRef = useRef(viewState.selectedAutomationId);

  useEffect(() => {
    listAutomations(resourceId)
      .then((list) => {
        setAutomations(list);
        // Restore persisted automation selection
        const persistedId = initialAutomationIdRef.current;
        if (persistedId) {
          const found = list.find((a) => a.id === persistedId);
          if (found) {
            setSelectedIdRaw(persistedId);
            setScriptLoading(true);
            readScript(resourceId, persistedId)
              .then(setScript)
              .catch(() => setScript(""))
              .finally(() => setScriptLoading(false));
          }
        }
      })
      .finally(() => setLoading(false));
  }, [resourceId]);

  const refetch = useCallback(
    () => listAutomations(resourceId).then(setAutomations),
    [resourceId],
  );

  // Refresh automation list when external changes occur (CLI/MCP)
  useEffect(() => {
    const unlisten = listen("automations-changed", () => { refetch(); });
    return () => { unlisten.then((f) => f()); };
  }, [refetch]);

  const selected = automations.find((a) => a.id === selectedId) ?? null;

  const handleChange = useCallback(
    (newScript: string, _ast: ASTNode[]) => {
      setScript(newScript);
      if (!selectedId) return;
      clearTimeout(saveRef.current);
      const id = selectedId;
      saveRef.current = setTimeout(() => {
        writeScript(resourceId, id, newScript).catch((err) =>
          console.error("Failed to save script:", err),
        );
      }, 500);
    },
    [resourceId, selectedId],
  );

  const handleSelect = async (a: Automation) => {
    setSelectedId(a.id);
    setScriptLoading(true);
    try {
      const s = await readScript(resourceId, a.id);
      setScript(s);
    } catch {
      setScript("");
    } finally {
      setScriptLoading(false);
    }
  };

  const handleBack = useCallback(() => {
    setSelectedId(null);
    setScript("");
    setTriggerRun(0);
  }, [setSelectedId]);

  const handleRunFromList = async (a: Automation) => {
    setSelectedId(a.id);
    setScriptLoading(true);
    try {
      const s = await readScript(resourceId, a.id);
      setScript(s);
      setTriggerRun((prev) => prev + 1);
    } catch {
      setScript("");
    } finally {
      setScriptLoading(false);
    }
  };

  // ── Execute inline (run in list view, no navigation) ──
  const handleExecuteInline = useCallback(async (a: Automation) => {
    // Mark as running in bulkRunState (reuse the same status display)
    setBulkRunState(prev => ({
      ...prev,
      running: true,
      currentId: a.id,
    }));
    setShowResults(true);

    try {
      const s = await readScript(resourceId, a.id);
      const start = Date.now();
      const result = await rpExecute(s);
      setBulkRunState(prev => {
        const results = new Map(prev.results);
        results.set(a.id, {
          ok: result.ok,
          output: result.output,
          error: result.error,
          duration: result.duration ?? (Date.now() - start),
        });
        return { ...prev, running: false, currentId: null, results };
      });
    } catch (err: any) {
      setBulkRunState(prev => {
        const results = new Map(prev.results);
        results.set(a.id, { ok: false, error: err?.message || String(err) });
        return { ...prev, running: false, currentId: null, results };
      });
    }
  }, [resourceId]);

  // ── Selection helpers ──
  const toggleSelect = useCallback((id: string, e?: React.MouseEvent) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedIds(prev =>
      prev.size === automations.length ? new Set() : new Set(automations.map(a => a.id))
    );
  }, [automations]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setBulkRunState({ running: false, results: new Map(), currentId: null });
  }, []);

  // ── Bulk run selected ──
  const handleBulkRun = useCallback(async () => {
    if (bulkRunState.running || selectedIds.size === 0) return;
    setBulkRunState({ running: true, results: new Map(), currentId: null });
    setShowResults(true);
    setExpandedResultIds(new Set());

    const toRun = automations.filter(a => selectedIds.has(a.id));
    const results = new Map<string, { ok: boolean; output?: string; error?: string; duration?: number }>();

    for (const a of toRun) {
      setBulkRunState(prev => ({ ...prev, currentId: a.id }));
      try {
        const s = await readScript(resourceId, a.id);
        const start = Date.now();
        const result = await rpExecute(s);
        results.set(a.id, {
          ok: result.ok,
          output: result.output,
          error: result.error,
          duration: result.duration ?? (Date.now() - start),
        });
      } catch (err: any) {
        results.set(a.id, { ok: false, error: err?.message || String(err) });
      }
      setBulkRunState(prev => ({ ...prev, results: new Map(results) }));
    }

    setBulkRunState({ running: false, results: new Map(results), currentId: null });
  }, [automations, resourceId, selectedIds, bulkRunState.running]);

  // ── Bulk delete selected ──
  const handleBulkDelete = useCallback(async () => {
    if (selectedIds.size === 0) return;
    const ok = await confirm({
      title: `Delete ${selectedIds.size} automation${selectedIds.size > 1 ? 's' : ''}?`,
      description: "This will permanently remove the selected automations and their scripts.",
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    for (const id of selectedIds) {
      try { await deleteAutomation(resourceId, id); } catch {}
    }
    setSelectedIds(new Set());
    setBulkRunState({ running: false, results: new Map(), currentId: null });
    refetch();
  }, [selectedIds, resourceId, confirm, refetch]);

  const handleCreate = async (name: string, description: string, icon: ProjectIcon | null, templateScript: string) => {
    try {
      const a = await saveAutomation(resourceId, { name, description, icon });
      if (templateScript) {
        await writeScript(resourceId, a.id, templateScript);
      }
      await refetch();
      setSelectedId(a.id);
      setScript(templateScript);
    } catch (err) {
      console.error("Failed to create automation:", err);
    }
  };

  const handleAutomationContextMenu = useCallback(
    (e: React.MouseEvent, a: Automation) => {
      e.preventDefault();
      setCtxMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          {
            label: "Delete",
            icon: Trash2,
            danger: true,
            onAction: async () => {
              const ok = await confirm({
                title: `Delete "${a.name}"?`,
                description: "This automation and its script will be permanently removed.",
                confirmLabel: "Delete",
                variant: "danger",
              });
              if (!ok) return;
              try {
                await deleteAutomation(resourceId, a.id);
                if (selectedId === a.id) {
                  setSelectedId(null);
                  setScript("");
                }
                await refetch();
              } catch (err) {
                console.error("Failed to delete automation:", err);
              }
            },
          },
        ],
      });
    },
    [resourceId, selectedId, refetch, confirm],
  );

  if (loading) return null;

  // ── RobinPath not installed — show install prompt ──
  if (rpDetection && !rpDetection.installed) {
    return (
      <div className="page-resource-robinpath__install flex h-full items-center justify-center bg-background">
        <div className="page-resource-robinpath__install-card flex flex-col items-center gap-5 max-w-md px-8 text-center">
          <div className="page-resource-robinpath__install-icon flex h-16 w-16 items-center justify-center rounded-2xl bg-foreground/[0.04]">
            <RobinPathIcon size={28} className="opacity-70" />
          </div>
          <div className="page-resource-robinpath__install-text flex flex-col items-center gap-1.5">
            <h2 className="font-semibold tracking-tight text-lg">Install RobinPath Locally</h2>
            <p className="opacity-70 tracking-tight leading-relaxed">
              RobinPath CLI is required to run automations. Install it to get started.
            </p>
          </div>

          {/* Install command preview */}
          <div className="page-resource-robinpath__install-cmd flex items-center gap-2 w-full rounded-lg border border-border/50 bg-card px-3 py-2.5">
            <Terminal size={14} className="shrink-0 opacity-70" />
            <code className="page-resource-robinpath__install-cmd-text flex-1 min-w-0 truncate opacity-80 tracking-tight">
              npm install -g @robinpath/cli
            </code>
          </div>

          {rpInstallError && (
            <p className="page-resource-robinpath__install-error text-destructive tracking-tight leading-snug">
              {rpInstallError}
            </p>
          )}

          <div className="page-resource-robinpath__install-actions flex items-center gap-2">
            <Button onClick={handleInstallRp} disabled={rpInstalling}>
              {rpInstalling ? (
                <>
                  <LoadingSpinner />
                  Installing…
                </>
              ) : (
                <>
                  <Download size={14} />
                  Install RobinPath
                </>
              )}
            </Button>
            <Button variant="ghost" onClick={handleRedetect} title="Re-check installation">
              <RefreshCw size={14} />
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // ── Editor view (automation selected) ──
  if (selected) {
    const SelIcon = selected.icon ? ICON_MAP[selected.icon.name] : null;
    const headerLeft = (
      <button
        onClick={handleBack}
        className="page-resource-robinpath__back flex items-center gap-1.5 px-2 h-full opacity-80 hover:opacity-100"
        title="Back to automations"
      >
        <ArrowLeft size={14} />
        {SelIcon ? (
          <SelIcon size={13} className="shrink-0" style={{ color: selected.icon!.color }} />
        ) : (
          <RobinPathIcon size={13} className="shrink-0 opacity-70" />
        )}
        <span className="page-resource-robinpath__back-name tracking-tight truncate max-w-[200px]">{selected.name}</span>
      </button>
    );

    registerRobinPathLanguage();

    const headerRight = (
      <button
        onClick={() => setRightPanel(!rightPanelOpen)}
        className="flex items-center gap-1 px-2 py-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06]"
        title="Toggle Robin AI"
      >
        <Sparkles size={11} className="text-primary/70" />
        Robin AI
      </button>
    );

    return (
      <>
        <div className="page-resource-robinpath flex h-full relative">
          <div className="page-resource-robinpath__canvas flex-1 min-w-0 min-h-0 overflow-x-auto">
            {scriptLoading ? (
              <div className="page-resource-robinpath__loading w-full h-full flex items-center justify-center">
                <LoadingSpinner label="Loading script…" />
              </div>
            ) : (
              <RobinPathNodes
                key={selected.id}
                script={script}
                onChange={handleChange}
                onScriptChange={setScript}
                theme={rpTheme}
                customComponents={{ headerLeft, headerRight }}
                hideHeaderRight
                navigatorMode={viewState.navMode}
                onNavigatorModeChange={(m) => setViewState({ navMode: m })}
                floatingEditorRect={viewState.floatingEditorRect ?? undefined}
                onFloatingEditorRectChange={(r) => setViewState({ floatingEditorRect: r })}
                showCodeToggle
                codeMode={viewState.codeMode}
                onCodeModeChange={(c) => setViewState({ codeMode: c })}
                onFooterInfo={setFooterInfo}
                triggerRun={triggerRun}
                initialSettings={viewState.rpSettings ?? undefined}
                onSettingsChange={(s) => setViewState({ rpSettings: s })}
                onSearchModule={handleSearchModule}
                searchedModules={searchedModules}
                onRemoteExecution={handleRemoteExecution}
                onStopExecution={handleStopExecution}
                onSubscribeBlockEvents={handleSubscribeBlockEvents}
                installedModules={rpModules}
                onParseAST={handleParseAST}
                onFormatScript={handleFormatScript}
              />
            )}
          </div>
        </div>
        {/* Ask/Approve dialog for interactive script prompts */}
        <Modal open={!!askDialog} onClose={handleAskReject}>
          <Modal.Header>{askDialog?.type === 'approve' ? 'Approval Required' : 'Script Input'}</Modal.Header>
          <div style={{ padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <div style={{ opacity: 0.9 }}>{askDialog?.prompt}</div>
            {askDialog?.detail && <div style={{ opacity: 0.7 }}>{askDialog.detail}</div>}
            {askDialog?.type === 'ask' && (
              askDialog.choices && askDialog.choices.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {askDialog.choices.map(choice => (
                    <Button
                      key={choice}
                      variant={askInput === choice ? 'default' : 'outline'}
                      onClick={() => setAskInput(choice)}
                      className="comp-ask-choice-btn"
                    >
                      {choice}
                    </Button>
                  ))}
                </div>
              ) : (
                <Input
                  value={askInput}
                  onChange={e => setAskInput(e.target.value)}
                  placeholder={askDialog?.defaultValue || 'Type your response...'}
                  onKeyDown={e => { if (e.key === 'Enter') handleAskSubmit(); }}
                />
              )
            )}
            <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
              <Button variant="outline" onClick={handleAskReject}>
                {askDialog?.type === 'approve' ? 'Reject' : 'Cancel'}
              </Button>
              <Button onClick={handleAskSubmit}>
                {askDialog?.type === 'approve' ? 'Approve' : 'Submit'}
              </Button>
            </div>
          </div>
        </Modal>

        <PaneFooterPortal
          label={selected.name}
          right={
            footerInfo ? (
              <>
                <span>X: {footerInfo.panX} Y: {footerInfo.panY}</span>
                <span>{Math.round(footerInfo.scale * 100)}%</span>
                {footerInfo.isRunning && <span>Running</span>}
                {footerInfo.hoveredConnection && (
                  <span>{footerInfo.hoveredConnection.from} → {footerInfo.hoveredConnection.to}</span>
                )}
              </>
            ) : null
          }
        />
        <ContextMenu state={ctxMenu} onClose={() => setCtxMenu(null)} />
      </>
    );
  }

  // ── List view (no automation selected) ──
  return (
    <div className="page-resource-robinpath__list-scroll h-full overflow-x-auto flex flex-col">
      <div className="page-resource-robinpath page-resource-robinpath--list flex flex-col flex-1 min-h-0 bg-background" style={{ minWidth: 720 }}>
        {/* Header */}
        <div className="page-resource-robinpath__list-header flex shrink-0 items-center justify-between px-4 border-b border-border/30" style={{ height: 'var(--toolbar-height)' }}>
          {selectedIds.size > 0 ? (
            /* ── Bulk action bar (when items selected) ── */
            <div className="page-resource-robinpath__bulk-bar flex items-center gap-3 w-full">
              <button
                onClick={toggleSelectAll}
                className="page-resource-robinpath__bulk-check flex items-center justify-center h-5 w-5 rounded border border-foreground/30 shrink-0"
                title="Select all / Deselect all"
              >
                {selectedIds.size === automations.length ? (
                  <Check size={12} />
                ) : (
                  <span style={{ width: 8, height: 2, background: 'currentColor', borderRadius: 1 }} />
                )}
              </button>
              <span className="page-resource-robinpath__bulk-count tracking-tight opacity-80">
                {selectedIds.size} selected
              </span>
              <div className="page-resource-robinpath__bulk-actions flex items-center gap-1 ml-auto">
                <Button variant="ghost" size="sm" onClick={handleBulkRun} disabled={bulkRunState.running}>
                  <Play size={14} />
                  {bulkRunState.running ? "Running..." : `Run ${selectedIds.size}`}
                </Button>
                <Button variant="ghost" size="sm" onClick={handleBulkDelete} disabled={bulkRunState.running}>
                  <Trash2 size={14} />
                  Delete
                </Button>
                <Button variant="ghost" size="sm" onClick={clearSelection}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            /* ── Normal header ── */
            <>
              <span className="page-resource-robinpath__list-title tracking-tight font-medium">Automations</span>
              <Button variant="ghost" size="sm" onClick={() => setShowNewModal(true)}>
                <Plus size={14} />
                New
              </Button>
            </>
          )}
        </div>

        {/* Card list */}
        {automations.length === 0 ? (
          <div className="page-resource-robinpath__empty flex-1 flex flex-col items-center justify-center gap-4 px-8">
            <div className="page-resource-robinpath__empty-icon flex h-16 w-16 items-center justify-center rounded-2xl bg-foreground/[0.04]">
              <RobinPathIcon size={28} className="opacity-70" />
            </div>
            <div className="page-resource-robinpath__empty-text flex flex-col items-center gap-1.5 text-center max-w-md">
              <h2 className="font-semibold tracking-tight text-lg">Automate anything</h2>
              <p className="opacity-70 tracking-tight leading-relaxed">
                Build visual automations that connect your resources, run tasks on schedule, and keep everything in sync using the RobinPath scripting language.
              </p>
            </div>
            <Button className="page-resource-robinpath__empty-btn mt-2" onClick={() => setShowNewModal(true)}>
              <Plus size={14} />
              Create Automation
            </Button>
          </div>
        ) : (
          <div className="page-resource-robinpath__list flex-1 overflow-y-auto min-h-0 px-6 py-4">
            <style>{`.page-resource-robinpath__list-card:hover .page-resource-robinpath__list-card-run { visibility: visible !important; }`}</style>
            <div className="page-resource-robinpath__list-grid mx-auto flex flex-col rounded-lg border border-border/50 overflow-hidden" style={{ maxWidth: 1024 }}>
              {/* Table header */}
              <div className="page-resource-robinpath__list-thead flex items-center gap-3 px-4 py-2 bg-foreground/[0.02] border-b border-border/30">
                <button
                  onClick={toggleSelectAll}
                  className={`page-resource-robinpath__list-thead-check flex items-center justify-center h-4 w-4 shrink-0 rounded border ${selectedIds.size > 0 ? 'border-primary bg-primary/20' : 'border-foreground/25'}`}
                >
                  {selectedIds.size === automations.length && selectedIds.size > 0 ? (
                    <Check size={10} />
                  ) : selectedIds.size > 0 ? (
                    <span style={{ width: 6, height: 2, background: 'currentColor', borderRadius: 1 }} />
                  ) : null}
                </button>
                <span className="page-resource-robinpath__list-thead-name flex-1 tracking-tight opacity-70" style={{ marginLeft: 44 }}>Name</span>
                <span className="page-resource-robinpath__list-thead-status tracking-tight opacity-70" style={{ width: 80, textAlign: 'right' }}>Status</span>
                <span style={{ width: 64 }} />
              </div>
              {automations.map((a) => {
                const ItemIcon = a.icon ? ICON_MAP[a.icon.name] : null;
                const runResult = bulkRunState.results.get(a.id);
                const isRunning = bulkRunState.currentId === a.id;
                const isChecked = selectedIds.has(a.id);
                return (
                  <div
                    key={a.id}
                    onClick={() => handleSelect(a)}
                    onContextMenu={(e) => handleAutomationContextMenu(e, a)}
                    className={`page-resource-robinpath__list-card group flex items-center gap-3 w-full px-4 py-3 cursor-default border-b border-border/15 last:border-b-0 ${isChecked ? 'bg-primary/[0.03]' : 'hover:bg-foreground/[0.02]'}`}
                  >
                    {/* Checkbox */}
                    <button
                      onClick={(e) => { e.stopPropagation(); toggleSelect(a.id); }}
                      className={`page-resource-robinpath__list-card-check flex items-center justify-center h-4 w-4 shrink-0 rounded border ${isChecked ? 'border-primary bg-primary/20' : 'border-foreground/20'}`}
                    >
                      {isChecked && <Check size={10} />}
                    </button>
                    {/* Icon */}
                    <div className="page-resource-robinpath__list-card-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-foreground/[0.04]">
                      {ItemIcon ? (
                        <ItemIcon size={15} style={{ color: a.icon!.color }} />
                      ) : (
                        <RobinPathIcon size={15} className="opacity-70" />
                      )}
                    </div>
                    {/* Info */}
                    <div className="page-resource-robinpath__list-card-info flex-1 min-w-0">
                      <div className="page-resource-robinpath__list-card-name font-medium tracking-tight truncate">{a.name}</div>
                      <div className="page-resource-robinpath__list-card-desc opacity-70 tracking-tight leading-snug mt-0.5 truncate">
                        {a.description || "No description"}
                      </div>
                    </div>
                    {/* Status */}
                    <div className="page-resource-robinpath__list-card-status shrink-0" style={{ width: 80, textAlign: 'right' }}>
                      {isRunning ? (
                        <RefreshCw size={13} className="animate-spin opacity-70 inline-block" />
                      ) : runResult ? (
                        runResult.ok ? (
                          <span className="inline-flex items-center gap-1" style={{ color: '#4ade80' }}>
                            <Check size={13} /> {runResult.duration ?? 0}ms
                          </span>
                        ) : (
                          <span style={{ color: '#f87171' }}>Failed</span>
                        )
                      ) : null}
                    </div>
                    {/* Run button — visible on hover */}
                    <button
                      onClick={(e) => { e.stopPropagation(); handleExecuteInline(a); }}
                      disabled={bulkRunState.running}
                      className="page-resource-robinpath__list-card-run inline-flex items-center gap-1.5 h-7 px-3 shrink-0 rounded-md border border-border/50 hover:bg-foreground/[0.06] tracking-tight disabled:opacity-70"
                      style={{ visibility: 'hidden' }}
                    >
                      <Play size={11} />
                      Run
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
      {/* ── Bulk Run Results Panel ── */}
      {showResults && bulkRunState.results.size > 0 && (
        <div className="page-resource-robinpath__results-panel flex flex-col border-t border-border/50 bg-background" style={{ maxHeight: '40%', minHeight: 120 }}>
          {/* Results header */}
          <div className="page-resource-robinpath__results-header flex items-center justify-between px-4 shrink-0 border-b border-border/30" style={{ height: 'var(--toolbar-height)' }}>
            <div className="flex items-center gap-2">
              <span className="tracking-tight font-medium">
                Run Results
              </span>
              <span className="tracking-tight opacity-70">
                {(() => {
                  const passed = Array.from(bulkRunState.results.values()).filter(r => r.ok).length;
                  const failed = bulkRunState.results.size - passed;
                  const total = selectedIds.size;
                  if (bulkRunState.running) return `(${bulkRunState.results.size}/${total} running...)`;
                  return `(${passed} passed${failed > 0 ? `, ${failed} failed` : ''})`;
                })()}
              </span>
            </div>
            <button
              onClick={() => setShowResults(false)}
              className="flex items-center justify-center h-6 w-6 rounded-md hover:bg-foreground/[0.08] opacity-70"
              title="Close results"
            >
              ✕
            </button>
          </div>
          {/* Results list */}
          <div className="page-resource-robinpath__results-list flex-1 overflow-y-auto">
            {automations
              .filter(a => bulkRunState.results.has(a.id) || bulkRunState.currentId === a.id)
              .map(a => {
                const result = bulkRunState.results.get(a.id);
                const isRunning = bulkRunState.currentId === a.id && !result;
                const isExpanded = expandedResultIds.has(a.id);
                return (
                  <div key={a.id} className="page-resource-robinpath__results-item border-b border-border/20 last:border-b-0">
                    <button
                      className="page-resource-robinpath__results-item-header flex items-center gap-3 w-full px-4 py-2 text-left hover:bg-accent/30"
                      onClick={() => setExpandedResultIds(prev => {
                        const next = new Set(prev);
                        if (next.has(a.id)) next.delete(a.id); else next.add(a.id);
                        return next;
                      })}
                    >
                      {/* Status icon */}
                      <span className="shrink-0" style={{ width: 16 }}>
                        {isRunning ? (
                          <RefreshCw size={14} className="animate-spin opacity-70" />
                        ) : result?.ok ? (
                          <Check size={14} style={{ color: '#4ade80' }} />
                        ) : (
                          <span style={{ color: '#f87171', fontWeight: 700 }}>✕</span>
                        )}
                      </span>
                      {/* Name */}
                      <span className="flex-1 tracking-tight truncate">{a.name}</span>
                      {/* Duration */}
                      {result && (
                        <span className="shrink-0 tabular-nums opacity-70">
                          {result.duration ?? 0}ms
                        </span>
                      )}
                      {/* Expand arrow */}
                      {result && (
                        <span className="shrink-0 opacity-70" style={{ transform: isExpanded ? 'rotate(90deg)' : undefined }}>
                          ›
                        </span>
                      )}
                    </button>
                    {/* Expanded output */}
                    {isExpanded && result && (
                      <div className="page-resource-robinpath__results-item-output px-4 pb-3">
                        <pre className="page-resource-robinpath__results-output-pre overflow-x-auto rounded-md p-3 bg-foreground/[0.03] border border-border/30 whitespace-pre-wrap break-words opacity-90" style={{ maxHeight: 200 }}>
                          {result.ok
                            ? (result.output || '(no output)')
                            : (result.error || 'Unknown error')}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      )}

      <ContextMenu state={ctxMenu} onClose={() => setCtxMenu(null)} />
      <NewAutomationModal open={showNewModal} onClose={() => setShowNewModal(false)} onCreate={handleCreate} />
    </div>
  );
}
