import { DesignStudioState, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as DesignStudio from "../../../designStudio/DesignStudio.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    DesignStudio.DesignStudio,
  ],
};

const DesignStateTool = Tool.make("design_state", {
  ...shared,
  description:
    "Read this thread's Design Studio prototypes: React screens under the app's dev-only `/prototype/*` routes, by journey, with their files, mock states and roles, screens that crashed in the preview, and the guide for writing them. A screen opens at its `url`; `?state=`, `?as=` and `?theme=` pick its mock state, role and theme. Call before creating or editing prototypes.",
  success: Schema.Struct({ state: DesignStudioState, guide: Schema.String }),
})
  .annotate(Tool.Title, "Read design prototypes")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileDesignStudioOff);

const DesignInitTool = Tool.make("design_init", {
  ...shared,
  description:
    "Set up Design Studio in this thread's Vite + React app: design/design.json and its guide, MSW, a dev-only `/prototype/*` gate in the app's entry, StudioRoot, and an example journey. Then starts the app's dev server. Call when design_state says initialized is false. If it fails naming one manual step, do that step and call it again.",
  success: Schema.Struct({ state: DesignStudioState }),
})
  .annotate(Tool.Title, "Set up design prototypes")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileDesignStudioOff);

export const DesignStudioToolkit = Toolkit.make(DesignStateTool, DesignInitTool);
