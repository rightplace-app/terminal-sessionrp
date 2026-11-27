# Terminal Session — Pending

The bundle ports the AddForm + History page, but the main session page
(`pages/TerminalSessionPage.tsx`) depends on the host's GPU-backed
`SidecarTerminal` and `TerminalPromptPane`, which are not bundle-addressable
today (per `apps/rightplace-core/CLAUDE.md` — SidecarTerminal.tsx and
WindowsTerminal.tsx must stay in sync as native components).

## Current state

- `compat/SidecarTerminal.tsx`, `compat/TerminalPromptPane.tsx`,
  `compat/PaneContent.tsx` are placeholders. When the bundle is mounted
  inside an iframe-tier bundle host, the live PTY UI cannot render.
- The host keeps `registerResourceType("terminal_session", { ... })`
  active, so the regular project tab continues to render the in-core
  `ResourceTerminalSessionPage` (with the real GPU terminal) unchanged.

## To finish the port

- Land an SDK terminal surface (`ctx.sdk.terminal.spawn({ cwd, command })`
  returning handles compatible with the existing `SidecarInfo` shape).
- Replace stubs with the SDK call, drop `compat/SidecarTerminal.tsx`,
  `compat/TerminalPromptPane.tsx`, `compat/PaneContent.tsx`.
- Disable the in-core registration in `builtinRegistrations.ts`.
