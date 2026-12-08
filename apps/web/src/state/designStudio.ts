import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { type DesignStudioState, type EnvironmentId, WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironment } from "./environments";
import { useEnvironmentQuery } from "./query";

// Web only: Design Studio shows in the desktop preview, which mobile clients do not have.
export const designStudioEnvironment = {
  state: createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: "environment-data:design-studio:state",
    tag: WS_METHODS.designStudioSubscribe,
    idleTtlMs: 30_000,
  }),
  init: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:design-studio:init",
    tag: WS_METHODS.designStudioInit,
  }),
};

function useDesignStudioEnabled(environmentId: EnvironmentId): boolean {
  return useEnvironment(environmentId)?.serverConfig?.settings.designStudioEnabled === true;
}

/** Live design/ state for a workspace while Design Studio is on there; null otherwise. */
export function useDesignStudioState(
  environmentId: EnvironmentId,
  cwd: string | undefined,
): DesignStudioState | null {
  const enabled = useDesignStudioEnabled(environmentId);
  const query = useEnvironmentQuery(
    enabled && cwd ? designStudioEnvironment.state({ environmentId, input: { cwd } }) : null,
  );
  return query.data;
}
