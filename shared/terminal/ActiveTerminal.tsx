// Bundle terminal view (RP-10 TJ-3): the shared `@rightplace/terminal-view`.
// In Core it uses Core's stream channel; in the browser the page passes a
// socket transport.
import { useState } from "react";
import {
  TerminalView,
  coreTransport,
  destroyTerminalView,
  type TerminalTransport,
} from "@rightplace/terminal-view";

/** Destroy a cached terminal. Called when the session is killed. */
export function destroyCachedTerminal(sessionId: string) {
  destroyTerminalView(sessionId);
}

interface ActiveTerminalProps {
  sessionId: string;
  /** Defaults to Core's stream channel for `sessionId`. */
  transport?: TerminalTransport;
  /** Kept for callers; the shared view has no FPS overlay. */
  hideFpsOverlay?: boolean;
  onExit?: () => void;
  onCwdChange?: (cwd: string) => void;
}

export default function ActiveTerminal({ sessionId, transport, onExit, onCwdChange }: ActiveTerminalProps) {
  const [chosen] = useState(() => transport ?? coreTransport(sessionId));
  return (
    <TerminalView
      className="comp-bundle-active-terminal"
      sessionId={sessionId}
      transport={chosen}
      onExit={onExit}
      onCwdChange={onCwdChange}
    />
  );
}
