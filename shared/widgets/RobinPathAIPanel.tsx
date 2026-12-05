import { useAtomValue, useSetAtom } from "jotai";
import { rightPanelOpenAtom } from "@rightplace/applet-host-compat/host-stubs";
import {
  rpAIScriptAtom,
  rpAIModulesAtom,
  rpAIAutoApplyAtom,
  rpAILastExecutionErrorAtom,
  rpAIApplyCallbackAtom,
  rpAITriggerRunCallbackAtom,
  rpAIFormatScriptCallbackAtom,
  rpAIClearExecutionErrorCallbackAtom,
  rpAISessionsAtom,
  rpAIActiveSessionIdAtom,
  rpAISessionsChangeCallbackAtom,
} from "@shared/robinpath/robinpathAIAtoms";
import AIPanelContainer from "./robinpath/AIPanelContainer";

export default function RobinPathAIPanel() {
  const setRightPanel = useSetAtom(rightPanelOpenAtom);
  const script = useAtomValue(rpAIScriptAtom);
  const rpModules = useAtomValue(rpAIModulesAtom);
  const autoApply = useAtomValue(rpAIAutoApplyAtom);
  const lastExecutionError = useAtomValue(rpAILastExecutionErrorAtom);
  const onApply = useAtomValue(rpAIApplyCallbackAtom);
  const onTriggerRun = useAtomValue(rpAITriggerRunCallbackAtom);
  const onFormatScript = useAtomValue(rpAIFormatScriptCallbackAtom);
  const onClearExecutionError = useAtomValue(rpAIClearExecutionErrorCallbackAtom);
  const persistedSessions = useAtomValue(rpAISessionsAtom);
  const persistedActiveSessionId = useAtomValue(rpAIActiveSessionIdAtom);
  const onSessionsChange = useAtomValue(rpAISessionsChangeCallbackAtom);

  if (!onApply) {
    return (
      <div className="widget-robinpath-ai flex h-full items-center justify-center text-muted-foreground">
        Open a RobinPath automation to use AI
      </div>
    );
  }

  return (
    <div className="widget-robinpath-ai flex flex-col h-full">
      <AIPanelContainer
        script={script}
        onApply={onApply}
        rpModules={rpModules}
        autoApply={autoApply}
        onAutoApplyChange={() => {}}
        onClose={() => setRightPanel(false)}
        persistedSessions={persistedSessions}
        persistedActiveSessionId={persistedActiveSessionId}
        onSessionsChange={onSessionsChange ?? (() => {})}
        lastExecutionError={lastExecutionError}
        onClearExecutionError={onClearExecutionError ?? (() => {})}
        onTriggerRun={onTriggerRun ?? (() => {})}
        onFormatScript={onFormatScript ?? (async () => {})}
        embedded
      />
    </div>
  );
}
