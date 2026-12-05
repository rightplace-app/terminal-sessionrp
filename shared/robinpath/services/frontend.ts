// RobinPathFrontend — in-process RobinPath runtime living inside the
// renderer.  Distinct from `RobinPathCli` which talks to the external
// `robinpath` binary over Tauri commands.  This service owns the single
// long-lived `RobinPath` instance and is where the
// `rightplace-robinpath-bridge` module gets loaded.

import { RobinPath } from "@robinpath/core";
import type { Value } from "@robinpath/core";

import { registerBridge } from "./bridge";
import type { RpAstNode } from "./types";

/** Host handlers — a subset of what the RobinPath class accepts. */
export interface RobinPathHost {
  onLog?: (entry: unknown) => void;
  onBlock?: (event: unknown) => void;
  onStreamToken?: (delta: string) => void;
}

class RobinPathFrontend {
  private rp: RobinPath | null = null;
  private ready: Promise<void> | null = null;

  /** Idempotent boot: create the interpreter + load the bridge module. */
  async init(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      this.rp = new RobinPath({ threadControl: false });
      await registerBridge(this.rp);
    })();
    return this.ready;
  }

  /** Throw-if-uninitialised accessor for the underlying interpreter. */
  private get instance(): RobinPath {
    if (!this.rp) {
      throw new Error("RobinPathFrontend.init() must be called before use");
    }
    return this.rp;
  }

  async parseAst(script: string): Promise<RpAstNode[]> {
    await this.init();
    const ast = await this.instance.getAST(script);
    return Array.isArray(ast) ? (ast as RpAstNode[]) : [];
  }

  async execute(script: string): Promise<Value> {
    await this.init();
    return this.instance.executeScript(script);
  }

  async executeLine(line: string): Promise<Value> {
    await this.init();
    return this.instance.executeLine(line);
  }

  cancel(): void {
    this.rp?.cancel();
  }

  pause(): void {
    this.rp?.pause();
  }

  resume(): void {
    this.rp?.resume();
  }

  step(): void {
    this.rp?.step();
  }

  get isPaused(): boolean {
    return this.rp?.isPaused ?? false;
  }

  get isCancelled(): boolean {
    return this.rp?.isCancelled ?? false;
  }

  setHost(host: RobinPathHost): void {
    const rp = this.instance;
    if (host.onLog) rp.setLogCallback((entry) => host.onLog!(entry));
    if (host.onBlock) rp.setBlockCallback((event) => host.onBlock!(event));
    if (host.onStreamToken) rp.setOnStreamToken(host.onStreamToken);
  }

  clearExecutionState(): void {
    this.rp?.clearExecutionState();
  }
}

export const robinpathFrontend = new RobinPathFrontend();
export type { RobinPathFrontend };
