import { invoke } from "@tauri-apps/api/core";
import { openPath } from "@tauri-apps/plugin-opener";
import { useAtomValue } from "jotai";
import { Copy, ExternalLink, FileText, FolderOpen, Paintbrush, Pencil } from "lucide-react";
import { selectedFileInfoAtom } from "@rightplace/applet-host-compat/host-stubs";
import { activeTabAtom } from "@rightplace/applet-host-compat/host-stubs";
import { usePaneActions } from "@rightplace/applet-host-compat/host-stubs";
import { getPreferredEditor } from "@rightplace/applet-host-compat/host-stubs";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg"]);
const VIDEO_EXTS = new Set(["mp4", "mov", "webm"]);
const CODE_TEXT_EXTS = new Set([
  "js", "jsx", "ts", "tsx", "json", "html", "css", "scss", "md",
  "yaml", "yml", "xml", "sql", "py", "rs", "go", "toml", "sh", "bash",
  "php", "rb", "java", "c", "cpp", "h", "hpp", "swift", "kt", "lua",
  "r", "svg", "txt", "log", "env", "gitignore", "dockerignore",
  "makefile", "cmake", "gradle", "ini", "cfg", "conf", "csv", "tsv",
]);

function formatSize(bytes?: number): string {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(ms?: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const month = d.toLocaleString("en-US", { month: "short" });
  const day = d.getDate();
  const time = d.toLocaleString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
  if (sameYear) return `${month} ${day}, ${time}`;
  return `${month} ${day}, ${d.getFullYear()}`;
}

export default function FilesPanel() {
  const info = useAtomValue(selectedFileInfoAtom);
  const activeTab = useAtomValue(activeTabAtom);
  const { openTab, newTab } = usePaneActions();

  if (!info) {
    return (
      <div className="h-full flex flex-col items-center justify-center px-4 text-center">
        <FileText size={32} className="opacity-15 mb-2" />
        <p className="text-xs opacity-70">Select a file to see details</p>
      </div>
    );
  }

  const isImage = IMAGE_EXTS.has(info.ext);
  const isVideo = VIDEO_EXTS.has(info.ext);
  const isCode = CODE_TEXT_EXTS.has(info.ext);
  const hasPreview = (isImage || isVideo) && info.fileUrl;
  const parentPath = info.id.substring(0, info.id.lastIndexOf("/"));

  const handleCopyPath = () => {
    navigator.clipboard.writeText(info.id);
  };

  const handleOpenInExternalEditor = async () => {
    const editor = await getPreferredEditor();
    if (editor) {
      await invoke("cmd_open_with_app", { path: info.id, appName: editor });
    } else {
      openPath(info.id).catch(() => {});
    }
  };

  const handleOpenInEditor = () => {
    const project = activeTab?.project;
    openTab(`/tab/project/${project?.id ?? "none"}/editor/${Date.now()}`, {
      title: info.name,
      project: project ?? undefined,
      origin: "core/sidebar",
    });
  };

  const handleOpenInImageEditor = async () => {
    const project = activeTab?.project;
    const sessionId = Date.now().toString();
    await invoke("cmd_appcache_set", { namespace: "tab_seed", key: `image-editor:${sessionId}`, value: JSON.stringify({ filePath: info.id }) });
    newTab(`/tab/project/${project?.id ?? "none"}/imageeditor/${sessionId}`, {
      title: info.name,
      project: project ?? undefined,
      origin: "core/sidebar",
    });
  };

  return (
    <div className="h-full flex flex-col overflow-y-auto">
      {/* Preview */}
      {hasPreview && (
        <div className="shrink-0 px-3 pt-3 pb-2">
          <div className="rounded-md overflow-hidden border border-border/30 bg-foreground/[0.03]">
            {isImage && (
              <img
                src={info.fileUrl}
                alt={info.name}
                className="w-full h-auto max-h-40 object-contain"
              />
            )}
            {isVideo && (
              <video
                src={info.fileUrl}
                className="w-full h-auto max-h-40 object-contain"
                muted
                playsInline
              />
            )}
          </div>
        </div>
      )}

      {/* Filename */}
      <div className="px-3 pt-2 pb-1">
        <p className="font-medium tracking-tight text-sm truncate">{info.name}</p>
      </div>

      {/* Path with copy button */}
      <div className="px-3 pb-2 flex items-center gap-1 min-w-0">
        <p className="text-xs opacity-70 truncate flex-1">{parentPath}</p>
        <button
          onClick={handleCopyPath}
          title="Copy full path"
          className="shrink-0 flex items-center justify-center w-5 h-5 rounded opacity-50 hover:opacity-80 hover:bg-foreground/5"
        >
          <Copy size={11} />
        </button>
      </div>

      {/* Info table */}
      <div className="px-3 py-2 border-t border-border/30">
        <table className="w-full text-xs">
          <tbody>
            <tr>
              <td className="py-0.5 pr-3 opacity-70">Type</td>
              <td className="py-0.5 text-right">{info.ext.toUpperCase() || "—"}</td>
            </tr>
            <tr>
              <td className="py-0.5 pr-3 opacity-70">Size</td>
              <td className="py-0.5 text-right">{formatSize(info.size)}</td>
            </tr>
            <tr>
              <td className="py-0.5 pr-3 opacity-70">Modified</td>
              <td className="py-0.5 text-right">{formatDate(info.modifiedAt)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Actions */}
      <div className="px-3 py-2 border-t border-border/30 flex flex-col gap-1">
        {isImage && (
          <button
            onClick={handleOpenInImageEditor}
            className="flex items-center gap-2 px-2 py-1.5 rounded-md text-xs hover:bg-foreground/[0.06] w-full text-left"
          >
            <Paintbrush size={13} className="opacity-70" />
            Edit in Image Editor
          </button>
        )}
        {isCode && (
          <button
            onClick={handleOpenInExternalEditor}
            className="flex items-center gap-2 px-2 py-1.5 rounded-md text-xs hover:bg-foreground/[0.06] w-full text-left"
          >
            <ExternalLink size={13} className="opacity-70" />
            Open in External Editor
          </button>
        )}
        <button
          onClick={handleOpenInEditor}
          className="flex items-center gap-2 px-2 py-1.5 rounded-md text-xs hover:bg-foreground/[0.06] w-full text-left"
        >
          <Pencil size={13} className="opacity-70" />
          Open in Editor
        </button>
        <button
          onClick={() => {
            const project = activeTab?.project;
            if (!project?.id) return;
            // Reveal parent folder in file navigator
            openTab(`/tab/project/${project.id}/files/${Date.now()}`, {
              title: "Files",
              project,
              origin: "core/sidebar",
            });
          }}
          className="flex items-center gap-2 px-2 py-1.5 rounded-md text-xs hover:bg-foreground/[0.06] w-full text-left"
        >
          <FolderOpen size={13} className="opacity-70" />
          Reveal in Files
        </button>
      </div>
    </div>
  );
}
