// Minimal bundle export: the only piece resource-level pages need from
// the host's TerminalPane is the ForceWebTerminalContext, used to force
// xterm.js (ActiveTerminal) instead of the GPU SidecarTerminal in dev
// inspectors. Cp-ing the full multi-session pane (16 KB, project-only)
// into the bundle isn't useful — those flows stay in core.
import { createContext } from "react";

export const ForceWebTerminalContext = createContext(false);
