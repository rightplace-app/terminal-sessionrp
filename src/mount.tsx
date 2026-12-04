import { createRoot } from "react-dom/client";
import { Button, ConfirmProvider, ToastProvider } from "@rightplace/ui";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import TerminalPreferences from "./TerminalPreferences";
import BundleTerminalPage from "@shared/terminal/BundleTerminalPage";

const APPLET_ID = "@rightplace/terminal-session";

export interface MountReturn {
  unmount: () => void;
}

interface MountCtxLike extends AppletCtx {
  tabPath?: string;
}

interface Pane {
  container: HTMLElement;
  standby: HTMLDivElement;
  ctx: MountCtxLike;
}

interface SessionView {
  surface: HTMLDivElement;
  panes: Set<Pane>;
  owner?: Pane;
  render(ctx: MountCtxLike): void;
  dispose(): void;
}

// Core may import the same trusted Applet through a fresh blob URL per mount.
// Keep the live view with the document so those mounts share its React root.
const viewRegistry = Symbol.for("@rightplace/terminal-session/views");
type TerminalDocument = Document & { [viewRegistry]?: Map<string, SessionView> };

function createView(doc: Document): SessionView {
  const surface = doc.createElement("div");
  surface.className = "comp-terminal-session__surface relative h-full w-full";
  const root = createRoot(surface);
  const onUnhandled = (e: PromiseRejectionEvent) => {
    const r = e.reason;
    // Tauri's internal `unregisterListener` throws when called with a stale
    // eventId (HMR module re-eval, double-cleanup, mount-race). Filter out
    // — same swallow logic as defineApplet.
    const msg = r instanceof Error ? r.message : typeof r === "string" ? r : "";
    if (msg.includes("listeners[eventId].handlerId")) {
      console.debug(`[${APPLET_ID}] ignored stale Tauri unlisten:`, msg);
      e.preventDefault();
      return;
    }
    if (r instanceof Error) {
      console.error(`[${APPLET_ID}] unhandled rejection:`, r.message, r.stack);
    } else {
      console.error(`[${APPLET_ID}] unhandled rejection (non-Error):`, r);
    }
  };
  window.addEventListener("unhandledrejection", onUnhandled);

  return {
    surface,
    panes: new Set(),
    render(ctx) {
      root.render(
        <ConfirmProvider>
          <ToastProvider><BundleTerminalPage ctx={ctx} kind="pty" /></ToastProvider>
        </ConfirmProvider>,
      );
    },
    dispose() {
      window.removeEventListener("unhandledrejection", onUnhandled);
      root.unmount();
      surface.remove();
    },
  };
}

function showInPane(view: SessionView, pane: Pane, focus: boolean) {
  if (view.owner === pane || !view.panes.has(pane)) return;
  if (view.owner) view.owner.standby.hidden = false;
  view.owner = pane;
  pane.standby.hidden = true;
  pane.container.appendChild(view.surface);
  view.render(pane.ctx);
  if (focus) view.surface.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea")?.focus();
}

export function mount(container: HTMLElement, ctx: MountCtxLike): MountReturn {
  if (ctx.tabPath === "/settings/terminal") {
    const root = createRoot(container);
    root.render(<ToastProvider><TerminalPreferences ctx={ctx} /></ToastProvider>);
    return { unmount: () => root.unmount() };
  }
  if (ctx.tabPath === "settings" || ctx.tabPath === "agent" || ctx.tabPath === "automate") {
    return { unmount: () => {} };
  }
  const doc = container.ownerDocument as TerminalDocument;
  const views = doc[viewRegistry] ??= new Map();
  const key = JSON.stringify([ctx.projectId, ctx.resourceId]);
  const view = views.get(key) ?? createView(doc);
  views.set(key, view);

  const standby = doc.createElement("div");
  container.appendChild(standby);
  const pane: Pane = { container, standby, ctx };
  const controls = createRoot(standby);
  controls.render(
    <div className="comp-terminal-session__standby absolute inset-0 flex items-center justify-center">
      <Button className="comp-terminal-session__take-control" variant="outline"
        onClick={() => showInPane(view, pane, true)}>
        Take control
      </Button>
    </div>,
  );
  view.panes.add(pane);
  if (!view.owner) showInPane(view, pane, false);

  return {
    unmount() {
      if (!view.panes.delete(pane)) return;
      controls.unmount();
      standby.remove();
      if (view.owner !== pane) return;
      const next = [...view.panes].find(({ container }) => container.getClientRects().length > 0)
        ?? view.panes.values().next().value;
      if (next) showInPane(view, next, false);
      else {
        views.delete(key);
        view.dispose();
      }
    },
  };
}
