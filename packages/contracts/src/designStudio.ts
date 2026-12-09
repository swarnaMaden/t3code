import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Design Studio: prototypes shown in the preview, from `design/journeys/<journey>/` (shared
 * with Harbor's studio). A screen is `<id>.html` (`<id>--<variant>.html` a variant), or a
 * journey.json screen with a `route` into the app that `design/design.json` declares.
 */

export const DESIGN_STUDIO_FOLDER = "design";

export const DesignScreen = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.NullOr(Schema.String),
  /** Workspace-relative source of the screen, e.g. `design/journeys/x/list.html` or a `.tsx` page. */
  file: TrimmedNonEmptyString,
  /** Where the screen opens: on the studio's `origin` for HTML, on the app's preview for a route. */
  url: TrimmedNonEmptyString,
  /** Variant names with their own `<id>--<variant>.html` file. Empty for a route. */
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
  /** Loopback origin serving `design/` and the board, e.g. `http://localhost:41234`. */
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
