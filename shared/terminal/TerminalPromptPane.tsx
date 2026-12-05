import { useState, useCallback, useRef, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ChevronRight } from "lucide-react";
import { pasteToTerminal, writeToTerminal } from "@rightplace/terminal-view";

interface TerminalPromptPaneProps {
  sessionId: string;
  resourceId: string;
  /** Kept for callers; no longer used since the native overlay is not built. */
  termId?: string;
}

const MAX_PROMPTS = 200;

export default function TerminalPromptPane({ sessionId, resourceId }: TerminalPromptPaneProps) {
  const [value, setValue] = useState("");
  const [prompts, setPrompts] = useState<string[]>([]);
  const ref = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const loadedRef = useRef(false);

  // Load saved prompts on mount
  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    invoke<string[]>("cmd_prompts_load", { resourceId })
      .then((saved) => {
        if (saved.length > 0) setPrompts(saved);
      })
      .catch(() => {});
  }, [resourceId]);

  // Listen for commands typed directly in the terminal
  useEffect(() => {
    const unlisten = listen<{ resourceId: string; command: string }>(
      "terminal-prompt-added",
      (event) => {
        if (event.payload.resourceId !== resourceId) return;
        setPrompts((prev) => {
          const next = [event.payload.command, ...prev].slice(0, MAX_PROMPTS);
          return next;
        });
      },
    );
    return () => { unlisten.then((fn) => fn()); };
  }, [resourceId]);

  // Auto-focus on mount
  useEffect(() => {
    ref.current?.focus();
  }, []);

  // Auto-resize textarea to fit content
  const autoResize = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
  }, []);

  useEffect(() => {
    autoResize();
  }, [value, autoResize]);

  // Keep scroll pinned to top (latest entries are at top)
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [prompts]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      e.stopPropagation();

      // Keys and submitted text go to the PTY through the terminal view's
      // ordered input writer (RP-10; the native overlay is not built).
      const send = (data: string) => {
        if (!writeToTerminal(sessionId, data)) {
          invoke("cmd_pty_write", { id: sessionId, data }).catch(() => {});
        }
      };
      if (e.key === "Tab") {
        e.preventDefault();
        send("\t");
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        send("\x1b");
        return;
      }
      if (e.key === "c" && e.ctrlKey) {
        e.preventDefault();
        send("\x03");
        return;
      }

      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const text = value.trim();
        if (!text) return;
        // Paste the text (bracketed when the program enabled it), then a
        // separate Enter: interactive CLIs (Claude Code, etc.) submit on the
        // Enter key, while a pasted newline only inserts a line.
        if (!pasteToTerminal(sessionId, text)) send(text);
        send("\r");
        // Prompt list update is handled by the "terminal-prompt-added" event
        // emitted from Rust when process_input commits the command.
        setValue("");
      }
    },
    [sessionId, resourceId, value, prompts],
  );

  const handleEntryClick = useCallback(
    (text: string) => {
      setValue(text);
      ref.current?.focus();
    },
    [],
  );

  return (
    <div
      className="comp-terminal-prompt-pane absolute inset-0 flex flex-col overflow-hidden"
      onMouseDown={(e) => {
        // Click on empty space (not on an entry button) → focus textarea
        if ((e.target as HTMLElement).closest(".comp-terminal-prompt-pane__entry")) return;
        if (e.target !== ref.current) {
          e.preventDefault();
          ref.current?.focus();
        }
      }}
    >
      {/* Textarea input */}
      <div className="comp-terminal-prompt-pane__input shrink-0 px-2 pt-2 pb-1">
        <textarea
          ref={ref}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={(e) => e.stopPropagation()}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          rows={1}
          className="comp-terminal-prompt-pane__textarea w-full resize-none bg-transparent border-none outline-none p-0 placeholder:opacity-70"
          placeholder="Type a command and press Enter..."
        />
      </div>

      {/* Submitted prompts — newest first */}
      {prompts.length > 0 && (
        <div
          ref={scrollRef}
          className="comp-terminal-prompt-pane__list flex-1 min-h-0 overflow-y-auto px-2 pt-1 pb-2 flex flex-col gap-1"
        >
          {prompts.map((text, i) => (
            <button
              key={`${i}-${text}`}
              className="comp-terminal-prompt-pane__entry flex items-start gap-1.5 px-2 py-1 rounded bg-foreground/[0.04] hover:bg-foreground/[0.07] text-left cursor-pointer border-none w-full"
              onClick={() => handleEntryClick(text)}
            >
              <ChevronRight size={12} className="shrink-0 opacity-70 mt-0.5" />
              <span className="comp-terminal-prompt-pane__entry-text break-all whitespace-pre-wrap">
                {text}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
