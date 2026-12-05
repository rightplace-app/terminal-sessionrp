import { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate } from "@rightplace/applet-host-compat/host-stubs";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Loader2, LogIn, Settings, Sparkles } from "lucide-react";
import { Button, useToast } from "@rightplace/ui";
import { RobinPathChat } from "@robinpath/core-react";
import type { InstalledModuleInfo, ChatMessage, ChatSession, ChatModel } from "@robinpath/core-react";
import type { RpAuthStatus, RpAiConfigStatus, AiStreamEvent } from "./types";

const SUGGESTIONS = [
  { label: "Send a Slack notification", prompt: "Send a Slack notification" },
  { label: "Read a CSV and filter rows", prompt: "Read a CSV and filter rows" },
  { label: "Monitor a folder for changes", prompt: "Monitor a folder for changes" },
];

const SLASH_COMMANDS = [
  { id: "run", label: "Run", description: "Execute current script" },
  { id: "fix", label: "Fix", description: "Fix last execution error" },
  { id: "explain", label: "Explain", description: "Explain current script" },
  { id: "format", label: "Format", description: "Format current script" },
  { id: "clear", label: "Clear", description: "Clear chat history" },
];

type AIGateState =
  | { status: "loading" }
  | { status: "no-auth" }
  | { status: "no-ai-config"; email: string }
  | { status: "ready"; email: string; provider: string; model: string; apiKeyPreview: string };

interface AIPanelContainerProps {
  script: string;
  onApply: (code: string) => void;
  rpModules: InstalledModuleInfo[];
  autoApply: boolean;
  onAutoApplyChange: (v: boolean) => void;
  onClose: () => void;
  persistedSessions?: ChatSession[] | null;
  persistedActiveSessionId?: string | null;
  onSessionsChange?: (sessions: ChatSession[], activeId: string) => void;
  lastExecutionError?: { error: string } | null;
  onClearExecutionError?: () => void;
  onTriggerRun?: () => void;
  onFormatScript?: () => void;
  embedded?: boolean;
}

// ── Helper: create a new session ──
function createSession(): ChatSession {
  const id = `session-${Date.now()}`;
  return { id, title: "New Chat", createdAt: Date.now(), updatedAt: Date.now() };
}

// ── Ready state: Tauri bridge → RobinPathChat ──
function AIPanelReady({
  script, onApply, rpModules, autoApply, onAutoApplyChange, onClose,
  persistedSessions, persistedActiveSessionId, onSessionsChange,
  lastExecutionError, onClearExecutionError, onTriggerRun, onFormatScript,
  embedded: _embedded, configuredModel,
}: AIPanelContainerProps & { configuredModel: string }) {
  // ── Sessions ──
  const [sessions, setSessionsRaw] = useState<ChatSession[]>(() =>
    persistedSessions?.length ? persistedSessions : [createSession()]
  );
  const [activeSessionId, setActiveSessionId] = useState(() =>
    persistedActiveSessionId && sessions.some(s => s.id === persistedActiveSessionId)
      ? persistedActiveSessionId : sessions[0].id
  );
  const setSessions = useCallback((updater: ChatSession[] | ((prev: ChatSession[]) => ChatSession[])) => {
    setSessionsRaw(prev => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      setTimeout(() => onSessionsChange?.(next, activeSessionId), 100);
      return next;
    });
  }, [activeSessionId, onSessionsChange]);

  // ── Messages (per-session) ──
  const [sessionMessages, setSessionMessages] = useState<Record<string, ChatMessage[]>>(() => {
    const map: Record<string, ChatMessage[]> = {};
    for (const s of sessions) {
      map[s.id] = (s as any).messages?.map((m: any) => ({
        id: m.id, role: m.role, content: m.content, status: "complete" as const, timestamp: m.timestamp,
      })) || [];
    }
    return map;
  });

  const messages = sessionMessages[activeSessionId] || [];

  const updateMessages = useCallback((sessionId: string, updater: (msgs: ChatMessage[]) => ChatMessage[]) => {
    setSessionMessages(prev => ({ ...prev, [sessionId]: updater(prev[sessionId] || []) }));
    setSessions(prev => prev.map(s => s.id === sessionId ? { ...s, updatedAt: Date.now() } : s));
  }, [setSessions]);

  // ── Streaming ──
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const streamBufferRef = useRef("");
  const unlistenRef = useRef<(() => void) | null>(null);

  // ── Models ──
  const [aiModels, setAiModels] = useState<ChatModel[]>([]);
  const [selectedModel, setSelectedModel] = useState(configuredModel || "");
  const [chatMode, setChatMode] = useState<string>("agent");

  // Fetch models on mount
  useEffect(() => {
    invoke<{ ok: boolean; models: Array<{ id: string; name: string; group: string }>; current: { model: string } }>("cmd_rp_ai_models")
      .then(res => {
        if (res.ok && res.models?.length) {
          setAiModels(res.models.map(m => ({ id: m.id, label: m.name, group: m.group })));
          if (!selectedModel && res.current?.model) setSelectedModel(res.current.model);
        }
      })
      .catch(() => {});
  }, []); // eslint-disable-line

  // Cleanup listener on unmount
  useEffect(() => () => { unlistenRef.current?.(); }, []);

  // ── Send message ──
  const handleSendMessage = useCallback(async (content: string, metadata?: { mode?: string; model?: string; mentionedModules?: string[] }) => {
    if (isStreaming) return;
    setStreamError(null);
    const sessionId = activeSessionId;

    // Build prompt with context
    const systemInstruction = chatMode === "agent"
      ? `[You are Robin, an AI assistant in the RightPlace Automation Editor. You help users write RobinPath automation scripts. Be friendly and conversational. When the user asks for code or to build something, respond with a \`\`\`robinpath code block. When they ask a question or say hello, respond naturally like a helpful assistant. Be concise but warm.]`
      : `[You are Robin, an AI assistant in the RightPlace Automation Editor. You help users learn and understand RobinPath scripting. Be friendly, explain concepts clearly, and provide code examples when helpful. You don't modify the user's script directly — you teach and guide.]`;
    const parts: string[] = [systemInstruction];
    if (script?.trim()) parts.push(`\n[Current script]\n\`\`\`robinpath\n${script}\n\`\`\``);
    // Add module context from mentions
    if (metadata?.mentionedModules?.length) {
      const moduleContext = metadata.mentionedModules.map(shortName => {
        const mod = rpModules.find(m => m.shortName === shortName || m.name === shortName);
        if (!mod) return null;
        return `[Module: ${mod.shortName} — ${mod.description || ""}. Functions: ${mod.functions?.join(", ") || ""}]`;
      }).filter(Boolean).join("\n");
      if (moduleContext) parts.push(`\n${moduleContext}`);
    }
    parts.push(`\n${content}`);
    const prompt = parts.join("\n");

    // Auto-title from first message
    if (messages.length === 0) {
      setSessions(prev => prev.map(s => s.id === sessionId ? { ...s, title: content.slice(0, 40) } : s));
    }

    // Add user + empty assistant messages
    const userMsg: ChatMessage = { id: `user-${Date.now()}`, role: "user", content, status: "complete", timestamp: Date.now() };
    const assistantMsg: ChatMessage = { id: `assistant-${Date.now()}`, role: "assistant", content: "", status: "streaming", timestamp: Date.now() };
    updateMessages(sessionId, prev => [...prev, userMsg, assistantMsg]);
    setIsStreaming(true);
    streamBufferRef.current = "";

    // Safety timeout
    const safetyTimer = setTimeout(() => setIsStreaming(false), 120000);

    // Tear down previous listener
    if (unlistenRef.current) { unlistenRef.current(); unlistenRef.current = null; }
    await invoke("cmd_rp_ai_chat_stop").catch(() => {});

    const unlisten = await listen<AiStreamEvent>("rp-ai-stream", (event) => {
      const { delta, done, error } = event.payload;

      if (error) {
        setStreamError(error);
        setIsStreaming(false);
        clearTimeout(safetyTimer);
        unlistenRef.current?.(); unlistenRef.current = null;
        return;
      }

      if (done) {
        setIsStreaming(false);
        clearTimeout(safetyTimer);
        unlistenRef.current?.(); unlistenRef.current = null;
        // Mark message complete
        updateMessages(sessionId, prev => {
          const updated = [...prev];
          const last = updated[updated.length - 1];
          if (last?.role === "assistant") updated[updated.length - 1] = { ...last, status: "complete" };
          return updated;
        });
        // Agent mode: auto-apply last code block
        if (chatMode === "agent") {
          const buf = streamBufferRef.current;
          const codeBlocks = [...buf.matchAll(/```(?:\w*)\n([\s\S]*?)```/g)];
          if (codeBlocks.length > 0) {
            const lastBlock = codeBlocks[codeBlocks.length - 1][1].trim();
            if (lastBlock) onApply(lastBlock);
          }
        }
        return;
      }

      if (delta) {
        streamBufferRef.current += delta;
        updateMessages(sessionId, prev => {
          const updated = [...prev];
          const last = updated[updated.length - 1];
          if (last?.role === "assistant") updated[updated.length - 1] = { ...last, content: last.content + delta };
          return updated;
        });
      }
    });
    unlistenRef.current = unlisten;

    try {
      await invoke("cmd_rp_ai_chat", { prompt, sessionId, model: selectedModel || undefined });
    } catch (err) {
      setStreamError(String(err));
      setIsStreaming(false);
      clearTimeout(safetyTimer);
      updateMessages(sessionId, prev => {
        const last = prev[prev.length - 1];
        if (last?.role === "assistant" && last.content === "") return prev.slice(0, -1);
        return prev;
      });
    }
  }, [isStreaming, script, chatMode, selectedModel, rpModules, activeSessionId, messages.length, updateMessages, setSessions, onApply]);

  // ── Stop ──
  const handleStop = useCallback(() => {
    invoke("cmd_rp_ai_chat_stop").catch(() => {});
  }, []);

  // ── Session management ──
  const handleNewSession = useCallback(() => {
    const s = createSession();
    setSessions(prev => [s, ...prev]);
    setActiveSessionId(s.id);
    setStreamError(null);
  }, [setSessions]);

  const handleDeleteSession = useCallback((id: string) => {
    setSessions(prev => {
      const filtered = prev.filter(s => s.id !== id);
      if (filtered.length === 0) {
        const fresh = createSession();
        setActiveSessionId(fresh.id);
        return [fresh];
      }
      if (id === activeSessionId) setActiveSessionId(filtered[0].id);
      return filtered;
    });
  }, [activeSessionId, setSessions]);

  // ── Slash commands ──
  const handleSlashCommand = useCallback((cmdId: string) => {
    switch (cmdId) {
      case "run": onTriggerRun?.(); break;
      case "fix":
        if (lastExecutionError) {
          handleSendMessage(`Fix this error: ${lastExecutionError.error}`);
          onClearExecutionError?.();
        }
        break;
      case "explain": handleSendMessage("Explain this script step by step"); break;
      case "format": onFormatScript?.(); break;
      case "clear": updateMessages(activeSessionId, () => []); break;
    }
  }, [onTriggerRun, lastExecutionError, onClearExecutionError, onFormatScript, handleSendMessage, activeSessionId, updateMessages]);

  // ── Edit/Regenerate ──
  const handleEditMessage = useCallback((msgId: string, newContent: string) => {
    updateMessages(activeSessionId, prev => {
      const idx = prev.findIndex(m => m.id === msgId);
      if (idx === -1) return prev;
      return prev.slice(0, idx);
    });
    handleSendMessage(newContent);
  }, [activeSessionId, updateMessages, handleSendMessage]);

  const handleRegenerate = useCallback(() => {
    const lastUser = [...messages].reverse().find(m => m.role === "user");
    if (!lastUser) return;
    updateMessages(activeSessionId, prev => {
      const trimmed = [...prev];
      if (trimmed.length > 0 && trimmed[trimmed.length - 1].role === "assistant") trimmed.pop();
      return trimmed;
    });
    handleSendMessage(lastUser.content);
  }, [messages, activeSessionId, updateMessages, handleSendMessage]);

  return (
    <RobinPathChat
      messages={messages}
      currentScript={script}
      isStreaming={isStreaming}
      onSendMessage={handleSendMessage}
      onStopStreaming={handleStop}
      onEditMessage={handleEditMessage}
      onRegenerate={handleRegenerate}
      onApplyCode={onApply}
      autoApply={autoApply}
      onAutoApplyChange={onAutoApplyChange}
      sessions={sessions}
      activeSessionId={activeSessionId}
      onNewSession={handleNewSession}
      onSessionChange={(id) => { setActiveSessionId(id); setStreamError(null); }}
      onSessionDelete={handleDeleteSession}
      modes={[
        { id: "agent", label: "Agent", description: "Writes and applies code" },
        { id: "chat", label: "Chat", description: "Explains and teaches" },
      ]}
      activeMode={chatMode}
      onModeChange={setChatMode}
      models={aiModels}
      activeModel={selectedModel}
      onModelChange={setSelectedModel}
      modules={rpModules.map(m => ({
        name: m.name, shortName: m.shortName, version: m.version,
        description: m.description, functions: m.functions,
        functionMetadata: m.functionMetadata,
      }))}
      slashCommands={SLASH_COMMANDS.map(c => ({
        ...c, disabled: c.id === "fix" && !lastExecutionError,
      }))}
      onSlashCommand={handleSlashCommand}
      suggestions={SUGGESTIONS}
      error={streamError}
      onErrorDismiss={() => setStreamError(null)}
      lastExecutionError={lastExecutionError}
      onFixError={() => {
        if (lastExecutionError) {
          handleSendMessage(`Fix this error: ${lastExecutionError.error}`);
          onClearExecutionError?.();
        }
      }}
      onClose={onClose}
      onSettingsClick={() => {}}
      showHeader
      showSessionList={false}
      title="Robin AI"
      layout="embedded"
    />
  );
}

// ── Main container: auth gate + ready state ──
export default function AIPanelContainer(props: AIPanelContainerProps) {
  const navigate = useNavigate();
  const showToast = useToast();
  const [gate, setGate] = useState<AIGateState>({ status: "loading" });
  const [signingIn, setSigningIn] = useState(false);

  const checkGates = useCallback(async () => {
    setGate({ status: "loading" });
    try {
      const auth = await invoke<RpAuthStatus>("cmd_rp_auth_status");
      if (!auth.authenticated) { setGate({ status: "no-auth" }); return; }
      const aiConfig = await invoke<RpAiConfigStatus>("cmd_rp_ai_config_status");
      if (!aiConfig.configured) { setGate({ status: "no-ai-config", email: auth.email ?? "" }); return; }
      setGate({ status: "ready", email: auth.email ?? "", provider: aiConfig.provider ?? "openrouter", model: aiConfig.model ?? "", apiKeyPreview: aiConfig.apiKeyPreview ?? "" });
    } catch { setGate({ status: "no-auth" }); }
  }, []);

  useEffect(() => { checkGates(); }, [checkGates]);

  // React to auth-state flips emitted by the Rust-side watcher (sign-in completion).
  useEffect(() => {
    const unlisten = listen<RpAuthStatus>("robinpath-auth-changed", (e) => {
      setSigningIn(false);
      if (e.payload.authenticated) checkGates();
    });
    return () => { unlisten.then((f) => f()); };
  }, [checkGates]);

  const inlineCls = props.embedded ? "" : "w-[340px] shrink-0 border-l border-border/80";

  if (gate.status === "loading") {
    return (
      <div className={`panel-ai-container panel-ai-container--loading ${inlineCls} bg-card flex items-center justify-center h-full`}>
        <Loader2 className="panel-ai-container__loader size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (gate.status === "no-auth") {
    const handleSignIn = async () => {
      setSigningIn(true);
      try {
        const { loginUrl, code } = await invoke<{ loginUrl: string; code: string }>("cmd_rp_auth_login");
        try { const { openUrl } = await import("@tauri-apps/plugin-opener"); await openUrl(loginUrl); }
        catch { window.open(loginUrl, "_blank"); }
        showToast({
          title: "Complete sign in",
          message: `Confirm code ${code} in your browser`,
          severity: "info",
        });
        // Auth-state flips are pushed via the `robinpath-auth-changed` event
        // — see the listener effect at component top-level.
      } catch { setSigningIn(false); }
    };

    return (
      <div className={`panel-ai-container panel-ai-container--no-auth ${inlineCls} bg-card flex flex-col h-full`}>
        {!props.embedded && <GateHeader onClose={props.onClose} />}
        <div className="panel-ai-container__gate-body flex-1 flex flex-col items-center justify-center gap-4 px-6 text-center">
          <LogIn className="panel-ai-container__gate-icon size-8 text-muted-foreground" />
          <div><p className="font-medium">Sign in to use AI</p><p className="text-muted-foreground mt-1">Connect your RobinPath account to enable the AI assistant.</p></div>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={handleSignIn} disabled={signingIn}>
            {signingIn ? <><Loader2 size={13} className="animate-spin" /> Signing in...</> : "Sign in"}
          </Button>
          <button className="text-muted-foreground underline hover:text-foreground" onClick={() => navigate("/settings/robinpath")}>Go to RobinPath Settings</button>
        </div>
      </div>
    );
  }

  if (gate.status === "no-ai-config") {
    return (
      <div className={`panel-ai-container panel-ai-container--no-config ${inlineCls} bg-card flex flex-col h-full`}>
        {!props.embedded && <GateHeader onClose={props.onClose} />}
        <div className="panel-ai-container__gate-body flex-1 flex flex-col items-center justify-center gap-4 px-6 text-center">
          <Settings className="panel-ai-container__gate-icon size-8 text-muted-foreground" />
          <div><p className="font-medium">Add OpenRouter API Key</p><p className="text-muted-foreground mt-1">Configure your API key to enable the AI assistant.</p></div>
          <Button variant="outline" size="sm" onClick={() => navigate("/settings/robinpath")}>Open RobinPath Settings</Button>
          <Button variant="ghost" size="sm" onClick={checkGates}>Re-check</Button>
          <p className="text-muted-foreground">Signed in as {gate.email}</p>
        </div>
      </div>
    );
  }

  // Ready — render the Tauri bridge + RobinPathChat
  return <AIPanelReady {...props} configuredModel={gate.model} />;
}

function GateHeader({ onClose }: { onClose: () => void }) {
  return (
    <div className="panel-ai-container__gate-header flex items-center justify-between h-9 px-3 border-b border-border/40 shrink-0">
      <span className="text-xs font-medium text-muted-foreground flex items-center gap-1.5"><Sparkles className="size-3 text-primary/70" />Robin</span>
      <button onClick={onClose} className="flex items-center justify-center size-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-foreground/[0.04] transition-colors">
        <span className="text-sm leading-none">&times;</span>
      </button>
    </div>
  );
}
