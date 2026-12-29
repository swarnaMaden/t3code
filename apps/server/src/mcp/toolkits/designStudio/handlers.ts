import { type DesignSystemToken } from "@t3tools/contracts/designStudio";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as DesignStudio from "../../../designStudio/DesignStudio.ts";
import { paletteHues } from "../../../designStudio/tailwindTheme.ts";
import { threadWorkspaceRoot } from "../../../project/threadWorkspaceRoot.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { DesignStudioToolkit } from "./tools.ts";

const callerCwd = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "Design Studio");
  const cwd = yield* threadWorkspaceRoot(thread.threadId);
  if (cwd === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "This thread has no project folder.",
    });
  }
  return cwd;
});

/**
 * Token names by scale, short enough for an agent's context: Tailwind's palette (`red-500`) is
 * named once per hue, after the app's own colors. A hue with its own steps (`grey-80`) is
 * listed in full, so an agent never guesses a step that does not exist.
 */
const summarizeTokens = (tokens: ReadonlyArray<DesignSystemToken>): Record<string, string> => {
  const byScale = new Map<string, Array<string>>();
  const hues = paletteHues(tokens);
  for (const token of tokens) {
    if (token.scale === "color" && hues.has(token.name.replace(/-\d+$/, ""))) continue;
    const names = byScale.get(token.scale) ?? [];
    names.push(token.name);
    byScale.set(token.scale, names);
  }
  const out = Object.fromEntries([...byScale].map(([scale, names]) => [scale, names.join(", ")]));
  if (hues.size > 0) {
    out.palette = `${[...hues].join(", ")}; each 50, 100 … 900, 950 (e.g. red-500)`;
  }
  return out;
};

const toFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

export const layer = McpToolAccess.toLayer(DesignStudioToolkit, {
  design_state: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const designStudio = yield* DesignStudio.DesignStudio;
      const cwd = yield* callerCwd;
      const state = yield* designStudio.state({ cwd }).pipe(Effect.mapError(toFailure));
      const guide = yield* designStudio.guide({ cwd }).pipe(Effect.mapError(toFailure));
      return { state, guide };
    }),
  ),
  design_components: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const designStudio = yield* DesignStudio.DesignStudio;
      const cwd = yield* callerCwd;
      const system = yield* designStudio.components({ cwd }).pipe(Effect.mapError(toFailure));
      const tokens = summarizeTokens(system.tokens);
      // A Tailwind app writes classes, so raw values would lead away from its theme.
      const designTokens =
        system.styling === "tailwind"
          ? []
          : yield* designStudio.designTokens({ cwd }).pipe(Effect.mapError(toFailure));
      if (designTokens.length === 0) return { ...system, tokens };
      return {
        ...system,
        tokens,
        designTokens: Object.fromEntries(designTokens.map(({ name, value }) => [name, value])),
      };
    }),
  ),
  design_init: McpToolAccess.actsAsCaller(() =>
    Effect.gen(function* () {
      const designStudio = yield* DesignStudio.DesignStudio;
      const state = yield* designStudio
        .init({ cwd: yield* callerCwd })
        .pipe(Effect.mapError(toFailure));
      return { state };
    }),
  ),
});
