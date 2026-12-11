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

/**
 * The inspector: in edit mode, the client's design panel edits the element selected on a
 * screen. The screen and the panel talk through the studio's server, in an edit session named
 * by the screen URL's `?edit=<session>`, so it works wherever the preview renders.
 */

/** Longhand CSS properties the inspector sets, as written in CSS. */
const DESIGN_STYLE_PROPERTIES = [
  "width",
  "height",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "gap",
  "border-radius",
  "font-size",
  "background-color",
  "color",
] as const;
export const DesignStyleProperty = Schema.Literals(DESIGN_STYLE_PROPERTIES);
export type DesignStyleProperty = typeof DesignStyleProperty.Type;

/** A value like `16px`, `#fff`, `rgb(0 0 0 / 50%)` or `var(--space-4)`. */
export const DesignStyleValue = Schema.String.check(
  Schema.isMaxLength(200),
  Schema.isPattern(/^[#\w\s.,%()+\-/]+$/),
);

/** New values by property; null removes the element's own value. */
export const DesignStyleChanges = Schema.Record(
  DesignStyleProperty,
  Schema.optionalKey(Schema.NullOr(DesignStyleValue)),
);
export type DesignStyleChanges = typeof DesignStyleChanges.Type;

export const DesignEditSession = Schema.String.check(Schema.isPattern(/^[\w-]{16,64}$/));

/** A token the inspector offers: a CSS custom property the screen loads, or one from design.json. */
export const DesignToken = Schema.Struct({
  /** `--space-4` for CSS, `space.4` from design.json. */
  name: Schema.String.check(Schema.isMaxLength(200)),
  value: Schema.String.check(Schema.isMaxLength(200)),
  /** The screen loads it, so a change writes `var(<name>)`; otherwise its value is written. */
  css: Schema.Boolean,
});
export type DesignToken = typeof DesignToken.Type;

export const DesignSelection = Schema.Struct({
  /** Increments with each selection; a command for another one is ignored. */
  id: Schema.Int,
  tag: Schema.String.check(Schema.isMaxLength(100)),
  /** What the designer sees: the component's name, or `div.card`. */
  label: Schema.String.check(Schema.isMaxLength(200)),
  /** The file a change is written to, e.g. `app/src/Card.tsx`; null when it can't be. */
  target: Schema.NullOr(Schema.String.check(Schema.isMaxLength(500))),
  /**
   * Why it can't be changed by hand, when `target` is null: a script added it, the page
   * doesn't say where it is written (not React 18 in dev), or a component draws it.
   */
  reason: Schema.NullOr(Schema.Literals(["no-source", "inside-component"])),
  /** The component the element belongs to, when the page knows. */
  component: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200))),
  /** Where the element is written, for the agent. */
  source: Schema.NullOr(
    Schema.Struct({
      file: Schema.String.check(Schema.isMaxLength(500)),
      line: Schema.NullOr(Schema.Int),
      column: Schema.NullOr(Schema.Int),
    }),
  ),
  selector: Schema.NullOr(Schema.String.check(Schema.isMaxLength(500))),
  htmlPreview: Schema.String.check(Schema.isMaxLength(2000)),
  /** Computed values, colors as `#rrggbb` or `#rrggbbaa`. */
  values: Schema.Record(DesignStyleProperty, Schema.String.check(Schema.isMaxLength(200))),
  /** The element's own (inline) values: what undo and reset go back to. */
  own: DesignStyleChanges,
  /** `flex`, `grid`, `block`…: gap applies only to flex and grid. */
  display: Schema.String.check(Schema.isMaxLength(50)),
  /**
   * Values the page's CSS forces with `!important` in a way an edit can't undo. Optional so a
   * panel newer than the screen's editor still reads its selections.
   */
  locked: Schema.optional(Schema.Array(DesignStyleProperty)),
});
export type DesignSelection = typeof DesignSelection.Type;

/** From the screen to the panel. The server keeps the latest of each for a panel that joins later. */
export const DesignInspectEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("tokens"),
    tokens: Schema.Array(DesignToken).check(Schema.isMaxLength(2000)),
  }),
  Schema.Struct({ type: Schema.Literal("selection"), selection: Schema.NullOr(DesignSelection) }),
  /** A save failed; the screen has gone back to the saved value. */
  Schema.Struct({
    type: Schema.Literal("notice"),
    message: Schema.String.check(Schema.isMaxLength(500)),
  }),
]);
export type DesignInspectEvent = typeof DesignInspectEvent.Type;

/** From the panel to the screen. */
export const DesignInspectCommand = Schema.Union([
  /** Show new values; `commit` also saves them to the file (a drag commits once, on release). */
  Schema.Struct({
    type: Schema.Literal("style"),
    selection: Schema.Int,
    style: DesignStyleChanges,
    commit: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("select"),
    selection: Schema.Int,
    target: Schema.Literals(["parent", "child", "none"]),
  }),
  Schema.Struct({ type: Schema.Literals(["undo", "redo"]) }),
]);
export type DesignInspectCommand = typeof DesignInspectCommand.Type;

export const DesignInspectInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  session: DesignEditSession,
});
export type DesignInspectInput = typeof DesignInspectInput.Type;

export const DesignInspectCommandInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  session: DesignEditSession,
  command: DesignInspectCommand,
});
export type DesignInspectCommandInput = typeof DesignInspectCommandInput.Type;
