import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";

import { useRightPanelStore } from "../../rightPanelStore";
import { designStudioEnvironment } from "../../state/designStudio";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { designEntryUrl } from "./designStudioUrl";
import { openPreviewSession } from "./openPreviewSession";

/**
 * Sets up design/ in the thread's folder if needed (refreshing the runtime), then opens its
 * first screen in a preview tab, where the Design Studio bar takes over.
 */
export function useOpenDesignStudio() {
  const gt = useGT();
  const messages = useMessages();
  const init = useAtomCommand(designStudioEnvironment.init);
  const openPreview = useAtomCommand(previewEnvironment.open);

  return async (threadRef: ScopedThreadRef, cwd: string) => {
    const setUp = await init({ environmentId: threadRef.environmentId, input: { cwd } });
    if (setUp._tag === "Failure") return;
    const url = designEntryUrl(setUp.value);
    if (url === null) {
      toastManager.add({
        type: "info",
        title: gt`No design screens yet`,
        description: gt`Ask the agent for a prototype; its screens open here.`,
      });
      return;
    }
    const opened = await openPreviewSession({ openPreview, threadRef, url });
    if (opened._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Unable to open Design Studio`,
        description:
          thrownErrorMessage(squashAtomCommandFailure(opened), messages) ?? gt`An error occurred.`,
      });
      return;
    }
    useRightPanelStore.getState().openBrowser(threadRef, opened.value.tabId);
  };
}
