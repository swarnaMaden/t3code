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
    "Read this thread's Design Studio prototypes in design/: journeys and screens with their files, plus the rules for writing screens. A screen's preview URL is `${origin}/${file}`. Call before creating or editing prototypes.",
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
    "Set up Design Studio in this thread's project: writes design/studio-bridge.js and, when missing, design/AGENTS.md and an example journey. Call when design_state says initialized is false.",
  success: Schema.Struct({ state: DesignStudioState }),
})
  .annotate(Tool.Title, "Set up design prototypes")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileDesignStudioOff);

export const DesignStudioToolkit = Toolkit.make(DesignStateTool, DesignInitTool);
