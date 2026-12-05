import { atom } from "jotai";
import type { InstalledModuleInfo } from "@robinpath/core-react";

// Written by ResourceRobinPathPage, read by the widget
export const rpAIScriptAtom = atom<string>("");
export const rpAIModulesAtom = atom<InstalledModuleInfo[]>([]);
export const rpAIAutoApplyAtom = atom<boolean>(true);
export const rpAILastExecutionErrorAtom = atom<{ error: string } | null>(null);

// Callbacks — set by ResourceRobinPathPage
export const rpAIApplyCallbackAtom = atom<((code: string) => void) | null>(null);
export const rpAITriggerRunCallbackAtom = atom<(() => void) | null>(null);
export const rpAIFormatScriptCallbackAtom = atom<(() => Promise<void>) | null>(null);
export const rpAIClearExecutionErrorCallbackAtom = atom<(() => void) | null>(null);

// Session persistence — managed by the widget, persisted by ResourceRobinPathPage via viewState
export const rpAISessionsAtom = atom<any[] | null>(null);
export const rpAIActiveSessionIdAtom = atom<string | null>(null);
export const rpAISessionsChangeCallbackAtom = atom<((sessions: any[], activeId: string | null) => void) | null>(null);
