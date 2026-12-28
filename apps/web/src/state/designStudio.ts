import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type DesignInspectEvent,
  type DesignSelection,
  type DesignStudioState,
  type DesignStyling,
  type DesignToken,
} from "@t3tools/contracts/designStudio";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Stream from "effect/Stream";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironment } from "./environments";
import { useEnvironmentQuery } from "./query";

/** What the design panel shows for an edit session: the screen's tokens and selected element. */
export interface DesignInspectState {
  readonly tokens: ReadonlyArray<DesignToken>;
  /** How saves are written: Tailwind classes, or inline style when no class system applies. */
  readonly styling: DesignStyling;
  readonly selection: DesignSelection | null;
  /** Why the latest change didn't save; cleared by the next selection report. */
  readonly notice: string | null;
}

const NO_INSPECT: DesignInspectState = {
  tokens: [],
  styling: "inline",
  selection: null,
  notice: null,
};

const foldInspectEvent = (
  state: DesignInspectState,
  event: DesignInspectEvent,
): DesignInspectState => {
  switch (event.type) {
    case "tokens":
      return { ...state, tokens: event.tokens, styling: event.styling ?? "inline" };
    case "selection":
      return { ...state, selection: event.selection, notice: null };
    case "notice":
      return { ...state, notice: event.message };
  }
};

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
  inspect: createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: "environment-data:design-studio:inspect",
    tag: WS_METHODS.designStudioInspect,
    idleTtlMs: 5_000,
    transform: (stream) => stream.pipe(Stream.scan(() => NO_INSPECT, foldInspectEvent)),
  }),
  inspectCommand: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:design-studio:inspect-command",
    tag: WS_METHODS.designStudioInspectCommand,
  }),
  components: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:design-studio:components",
    tag: WS_METHODS.designStudioComponents,
  }),
  variant: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:design-studio:variant",
    tag: WS_METHODS.designStudioVariant,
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

/** The edit session's tokens and selection while its screen is open; null before it reports. */
export function useDesignInspect(
  environmentId: EnvironmentId,
  cwd: string | undefined,
  session: string | null,
): DesignInspectState | null {
  const enabled = useDesignStudioEnabled(environmentId);
  const query = useEnvironmentQuery(
    enabled && cwd && session
      ? designStudioEnvironment.inspect({ environmentId, input: { cwd, session } })
      : null,
  );
  return query.data;
}
