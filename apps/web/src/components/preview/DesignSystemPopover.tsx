import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignComponent, DesignStudioState } from "@t3tools/contracts/designStudio";
import { T, Var, useGT } from "gt-react";
import { ShapesIcon } from "lucide-react";
import { useState } from "react";

import { designStudioEnvironment } from "../../state/designStudio";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

/**
 * The project's design system at a glance, from the bar: values in the prototypes that are off
 * it (counted on the button), and the components screens should be built from. Components load
 * when it opens.
 */
export function DesignSystemPopover(props: {
  readonly environmentId: EnvironmentId;
  readonly studio: DesignStudioState;
}) {
  const gt = useGT();
  const loadComponents = useAtomCommand(designStudioEnvironment.components);
  const [components, setComponents] = useState<ReadonlyArray<DesignComponent> | null>(null);
  const count = props.studio.offSystemCount;

  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) return;
        void loadComponents({
          environmentId: props.environmentId,
          input: { cwd: props.studio.cwd },
        }).then((result) => {
          if (result._tag === "Success") setComponents(result.value.components);
        });
      }}
    >
      <PopoverTrigger
        render={
          <Button
            size="compact"
            variant="ghost"
            aria-label={gt`Design system: ${{ count }} off-system values`}
            title={gt`Components and off-system values`}
          >
            <ShapesIcon />
            {count > 0 ? (
              <span className="rounded-full bg-warning/15 px-1.5 font-medium text-warning-foreground tabular-nums">
                {count}
              </span>
            ) : null}
          </Button>
        }
      />
      <PopoverPopup align="end" className="w-80" padding="none">
        <div className="grid max-h-[28rem] gap-3 overflow-y-auto p-3 text-xs">
          <section className="grid gap-1">
            <h3 className="font-medium">
              <T>
                Off-system values: <Var>{count}</Var>
              </T>
            </h3>
            {count === 0 ? (
              <p className="text-muted-foreground">
                <T>Every value in the prototypes comes from the design system.</T>
              </p>
            ) : (
              <ul className="grid gap-0.5">
                {props.studio.offSystem.map((issue) => (
                  <li
                    key={`${issue.file}:${issue.line}:${issue.text}`}
                    className="flex min-w-0 gap-2"
                  >
                    <code className="shrink-0 text-warning-foreground">{issue.text}</code>
                    <span className="truncate text-muted-foreground">
                      {issue.file.split("/").pop()}:{issue.line}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="grid gap-1">
            <h3 className="font-medium">
              <T>
                Components: <Var>{components?.length ?? "…"}</Var>
              </T>
            </h3>
            {components !== null && components.length === 0 ? (
              <p className="text-muted-foreground">
                <T>
                  No components found in src/components. List other folders in design.json
                  "components".
                </T>
              </p>
            ) : null}
            <ul className="grid gap-1.5">
              {(components ?? []).map((component) => (
                <li key={`${component.file}#${component.name}`} className="grid min-w-0">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <code className="font-medium">{component.name}</code>
                    <span className="truncate text-muted-foreground">{component.importPath}</span>
                  </span>
                  {component.use ? (
                    <span className="text-muted-foreground">{component.use}</span>
                  ) : null}
                  {component.props ? (
                    <span className="font-mono break-words text-muted-foreground">
                      {component.props}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
