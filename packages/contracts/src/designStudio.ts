import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Design Studio: prototypes of a React app, shown in the preview. A screen is a `journey.json`
 * screen with a `route` into the app (under `/prototype/*`, dev only); `design/design.json`
 * declares the journey folders and the app's dev server. Scenarios are MSW handler lists in
 * `design/mocks/<journey>/<screen>.ts`, roles in `design/mocks/roles.ts`.
 */

export const DESIGN_STUDIO_FOLDER = "design";

export const DesignScreen = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.NullOr(Schema.String),
  /** Workspace-relative source of the screen, e.g. `src/prototype/checkout/cart.tsx`. */
  file: TrimmedNonEmptyString,
  /** Where the screen opens: its route on the studio's `origin`, which forwards to the app. */
  url: TrimmedNonEmptyString,
  /** The screen's mock exports (`ready`, `empty`, ...), in source order. Empty without mocks. */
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

/** A screen that crashed in the preview: a Vite error overlay or a React error boundary. */
export const DesignCrash = Schema.Struct({
  /** URL path of the screen that reported it, e.g. `/prototype/checkout/cart`. */
  path: Schema.String,
  source: Schema.Literals(["vite", "react"]),
  message: Schema.String,
  /** The file the error points at, as the app's dev server names it. Null when unknown. */
  file: Schema.NullOr(Schema.String),
});
export type DesignCrash = typeof DesignCrash.Type;

export const DesignStudioState = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  /** `design/design.json` declares the app's preview, so screens have somewhere to open. */
  initialized: Schema.Boolean,
  /** Loopback origin of the board, which also forwards screens to the app's dev server. */
  origin: TrimmedNonEmptyString,
  journeys: Schema.Array(DesignJourney),
  /** Mocked users from `design/mocks/roles.ts` exports, in source order; `?as=` picks one. */
  roles: Schema.Array(TrimmedNonEmptyString),
  /** Screens whose last load crashed and has not recovered. */
  crashes: Schema.Array(DesignCrash),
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
