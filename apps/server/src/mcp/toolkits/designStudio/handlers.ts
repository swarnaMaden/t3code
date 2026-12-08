import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as DesignStudio from "../../../designStudio/DesignStudio.ts";
import { DESIGN_AGENTS_MD } from "../../../designStudio/templates.ts";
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

const toFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

export const layer = McpToolAccess.toLayer(DesignStudioToolkit, {
  design_state: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const designStudio = yield* DesignStudio.DesignStudio;
      const state = yield* designStudio
        .state({ cwd: yield* callerCwd })
        .pipe(Effect.mapError(toFailure));
      return { state, guide: DESIGN_AGENTS_MD };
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
