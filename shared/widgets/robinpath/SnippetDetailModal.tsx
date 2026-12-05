import { useState, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, Modal } from "@rightplace/ui";
import { Copy, Star, Plus, Check } from "lucide-react";
import { CodeEditor } from "@rightplace/code-editor";
import { registerRobinPathLanguage } from "@robinpath/core-react";
import type { PublicSnippet, RpAuthStatus } from "./types";

interface SnippetDetailModalProps {
  snippet: PublicSnippet | null;
  open: boolean;
  onClose: () => void;
  onCreateFromSnippet: (name: string, code: string) => void;
}

export default function SnippetDetailModal({ snippet, open, onClose, onCreateFromSnippet }: SnippetDetailModalProps) {
  const [starring, setStarring] = useState(false);
  const [starred, setStarred] = useState(false);
  const [copied, setCopied] = useState(false);

  registerRobinPathLanguage();

  const handleCopy = useCallback(async () => {
    if (!snippet?.code) return;
    await navigator.clipboard.writeText(snippet.code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [snippet]);

  const handleUseAsTemplate = useCallback(() => {
    if (!snippet) return;
    onCreateFromSnippet(snippet.name || "Untitled Snippet", snippet.code || "");
    onClose();
  }, [snippet, onCreateFromSnippet, onClose]);

  const handleStar = useCallback(async () => {
    if (!snippet?.id) return;
    setStarring(true);
    try {
      await invoke<void>("cmd_rp_snippet_star", { id: snippet.id });
      setStarred(true);
    } catch (err) {
      const msg = String(err);
      if (msg.includes("Not authenticated")) {
        alert("Run `robinpath login` in your terminal to star snippets.");
      } else {
        console.error("Star failed:", err);
      }
    } finally {
      setStarring(false);
    }
  }, [snippet]);

  if (!snippet) return null;

  const authorName = snippet.author?.name || snippet.author?.username || "Unknown";

  return (
    <Modal open={open} onClose={onClose} maxWidth={800}>
      <Modal.Header>{snippet.name || "Snippet"}</Modal.Header>
      <div className="flex flex-col" style={{ height: 560 }}>
        {/* Metadata */}
        <div className="flex items-center gap-3 px-6 py-3 border-b border-border/30">
          <span className="text-sm opacity-70 tracking-tight">by {authorName}</span>
          {snippet.category && (
            <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-foreground/[0.06] capitalize">
              {snippet.category}
            </span>
          )}
          {snippet.tags && snippet.tags.length > 0 && (
            <div className="flex gap-1">
              {snippet.tags.slice(0, 5).map((tag) => (
                <span key={tag} className="text-[10px] px-1.5 py-0.5 rounded bg-foreground/[0.04] opacity-70">
                  {tag}
                </span>
              ))}
            </div>
          )}
          <div className="flex items-center gap-1 ml-auto text-xs opacity-70">
            <Star size={11} />
            {snippet.starCount ?? 0}
          </div>
        </div>

        {/* Description */}
        {snippet.description && (
          <div className="px-6 py-3 border-b border-border/30">
            <p className="text-sm opacity-70 tracking-tight leading-relaxed">{snippet.description}</p>
          </div>
        )}

        {/* Code preview */}
        <div className="flex-1 min-h-0 overflow-hidden">
          <CodeEditor
            value={snippet.code || "# No code available"}
            language="robinpath"
            theme="vs-dark"
            minimap={false}
            readOnly
            hideStatusBar
          />
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2 px-6 py-3 border-t border-border/30">
          <Button onClick={handleUseAsTemplate}>
            <Plus size={14} />
            Use as Template
          </Button>
          <Button variant="ghost" onClick={handleCopy}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? "Copied" : "Copy Code"}
          </Button>
          <Button
            variant="ghost"
            onClick={handleStar}
            disabled={starring || starred}
            className="ml-auto"
          >
            <Star size={14} className={starred ? "fill-current text-yellow-500" : ""} />
            {starred ? "Starred" : "Star"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
