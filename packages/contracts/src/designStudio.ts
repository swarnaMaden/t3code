import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Design Studio: HTML prototypes in a project's `design/` folder, served with live reload and
 * shown in the preview. Folder layout (shared with Harbor's studio):
 *   design/journeys/<journey>/journey.json   { title, entry, screens: { <id>: { title } } }
 *   design/journeys/<journey>/<id>.html      a screen; `<id>--<variant>.html` is a variant
 */

export const DESIGN_STUDIO_FOLDER = "design";

export const DesignScreen = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.NullOr(Schema.String),
  /** Workspace-relative path of the base screen file, e.g. `design/journeys/x/list.html`. */
  file: TrimmedNonEmptyString,
  /** Variant names with their own `<id>--<variant>.html` file. */
  variants: Schema.Array(TrimmedNonEmptyString),
  /** From the screen root's `data-states`, in source order. Empty when it declares none. */
  states: Schema.Array(TrimmedNonEmptyString),
});
export type DesignScreen = typeof DesignScreen.Type;

export const DesignJourney = Schema.Struct({
  name: TrimmedNonEmptyString,
  title: Schema.NullOr(Schema.String),
  entry: Schema.NullOr(TrimmedNonEmptyString),
  screens: Schema.Array(DesignScreen),
});
export type DesignJourney = typeof DesignJourney.Type;

export const DesignStudioState = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  /** `design/studio-bridge.js` exists, so screens can navigate and live-reload. */
  initialized: Schema.Boolean,
  /** Loopback origin serving `design/`, e.g. `http://localhost:41234`. A screen's URL is `${origin}/${file}`, so a URL names its file. */
  origin: TrimmedNonEmptyString,
  journeys: Schema.Array(DesignJourney),
});
export type DesignStudioState = typeof DesignStudioState.Type;

export const DesignStudioInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
});
export type DesignStudioInput = typeof DesignStudioInput.Type;

export class DesignStudioError extends Schema.TaggedError<DesignStudioError>()(
  "DesignStudioError",
  {
    cwd: Schema.String,
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
