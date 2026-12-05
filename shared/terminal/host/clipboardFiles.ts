import { invoke } from "@tauri-apps/api/core";

export async function copyFilesToClipboard(paths: string[]): Promise<void> {
  pendingCutPaths = null;
  await invoke("cmd_clipboard_copy_files", { paths });
}

export async function readFilesFromClipboard(): Promise<string[]> {
  return invoke<string[]>("cmd_clipboard_read_files");
}

// ── Cut/Paste support ─────────────────────────────────────────────

let pendingCutPaths: string[] | null = null;

export async function cutFilesToClipboard(paths: string[]): Promise<void> {
  await invoke("cmd_clipboard_copy_files", { paths });
  pendingCutPaths = paths;
}

export function consumeCutPaths(): string[] | null {
  const paths = pendingCutPaths;
  pendingCutPaths = null;
  return paths;
}
