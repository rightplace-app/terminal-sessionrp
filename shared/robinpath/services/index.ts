// RobinPath service barrel.
//
// Two runtimes live behind this folder:
//
//   - `RobinPathCli`      — external `robinpath` binary (Tauri `cmd_rp_*` bridge)
//   - `RobinPathFrontend` — in-process `@robinpath/core` runtime, with
//                           the rightplace-robinpath-bridge module loaded
//
// Methods on each carry an explicit `Cli` / no-suffix marker so that
// every call site reads unambiguously. See `./cli.ts` and `./frontend.ts`.

export { robinpathCli, type RobinPathCli } from "./cli";
export { robinpathFrontend, type RobinPathFrontend } from "./frontend";
export type { RobinPathHost } from "./frontend";
export { registerBridge } from "./bridge";
export type * from "./types";
