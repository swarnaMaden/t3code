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
  /**
   * Other versions of the screen: `<id>--<variant>.tsx` files next to it, opened with
   * `?variant=<variant>`. They share the screen's route and mocks.
   */
  variants: Schema.Array(TrimmedNonEmptyString),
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

/** Requests a screen made that no mock answered, so they failed: e.g. `GET https://api.test/me`. */
export const DesignUnmocked = Schema.Struct({
  /** URL path of the screen that reported them, e.g. `/prototype/checkout/cart`. */
  path: Schema.String,
  requests: Schema.Array(Schema.String),
});
export type DesignUnmocked = typeof DesignUnmocked.Type;

/** At most this many unmocked requests are kept per screen. */
export const DESIGN_UNMOCKED_LIMIT = 20;

/**
 * A value in a prototype that is not from the design system: an arbitrary Tailwind value
 * (`p-[13px]`), a raw hex color or a raw pixel length.
 */
export const DesignLintIssue = Schema.Struct({
  kind: Schema.Literals(["arbitrary", "hex", "px"]),
  /** Workspace-relative file. */
  file: Schema.String,
  line: Schema.Int,
  /** The value as written, e.g. `p-[13px]`. */
  text: Schema.String,
});
export type DesignLintIssue = typeof DesignLintIssue.Type;

/** At most this many lint issues are listed; `offSystemCount` still counts them all. */
export const DESIGN_LINT_LIMIT = 100;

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
  /** Screens whose last load made requests no mock answered. */
  unmocked: Schema.Array(DesignUnmocked),
  /** How many values in the prototypes are off the design system. */
  offSystemCount: Schema.Int,
  /** The first of them, by file. */
  offSystem: Schema.Array(DesignLintIssue),
});
export type DesignStudioState = typeof DesignStudioState.Type;

export const DesignStudioInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
});
export type DesignStudioInput = typeof DesignStudioInput.Type;

/** Makes a screen's variant its default (the old default is kept as a variant), or deletes it. */
export const DesignVariantInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  journey: TrimmedNonEmptyString,
  screen: TrimmedNonEmptyString,
  variant: TrimmedNonEmptyString,
  action: Schema.Literals(["promote", "delete"]),
});
export type DesignVariantInput = typeof DesignVariantInput.Type;

/** A component the project's screens should be built from. */
export const DesignComponent = Schema.Struct({
  /** Export name, e.g. `Button`. */
  name: Schema.String,
  /** Workspace-relative file, and how a screen imports it when the app has an alias (`@/components/ui/button`). */
  file: Schema.String,
  importPath: Schema.String,
  /** Props in short, e.g. `variant: default | destructive | outline; size: sm | lg; asChild`. */
  props: Schema.String,
  /** One line on what it is for: its doc comment, or empty. */
  use: Schema.String,
});
export type DesignComponent = typeof DesignComponent.Type;

/** A design-system value: a Tailwind theme entry, or a CSS custom property / design.json token. */
export const DesignSystemToken = Schema.Struct({
  /** What a class or picker calls it: `4`, `primary`, `lg`; `--space-4` for a CSS variable. */
  name: Schema.String.check(Schema.isMaxLength(200)),
  scale: Schema.Literals([
    "spacing",
    "color",
    "radius",
    "text",
    "weight",
    "leading",
    "opacity",
    "border",
    "shadow",
  ]),
  /** A CSS value a page can resolve: `calc(var(--spacing) * 4)`, `var(--color-primary)`, `0.5rem`. */
  value: Schema.String.check(Schema.isMaxLength(200)),
});
export type DesignSystemToken = typeof DesignSystemToken.Type;

/**
 * How the inspector writes styles: Tailwind classes when the app uses Tailwind (or design.json
 * says `"styling": "tailwind"`), inline style otherwise.
 */
export const DesignStyling = Schema.Literals(["tailwind", "inline"]);
export type DesignStyling = typeof DesignStyling.Type;

/** The project's design system: what screens should be built from. */
export const DesignSystem = Schema.Struct({
  styling: DesignStyling,
  components: Schema.Array(DesignComponent),
  tokens: Schema.Array(DesignSystemToken),
});
export type DesignSystem = typeof DesignSystem.Type;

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
  "display",
  "flex-direction",
  "align-items",
  "justify-content",
  "border-radius",
  "border-width",
  "border-style",
  "border-color",
  "font-size",
  "font-weight",
  "line-height",
  "background-color",
  "color",
  "opacity",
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

/**
 * A token the inspector offers: a Tailwind theme value, a CSS custom property the screen loads,
 * or one from design.json.
 */
export const DesignToken = Schema.Struct({
  /** `4` or `primary` in Tailwind, `--space-4` for CSS, `space.4` from design.json. */
  name: Schema.String.check(Schema.isMaxLength(200)),
  /** As the screen resolves it: `16px`, `#2563eb`. */
  value: Schema.String.check(Schema.isMaxLength(200)),
  /** The screen loads it, so an inline change writes `var(<name>)`; otherwise its value. */
  css: Schema.Boolean,
  /** Which properties it is for; guessed from the name when absent. */
  scale: Schema.optional(DesignSystemToken.fields.scale),
});
export type DesignToken = typeof DesignToken.Type;

/** An interaction state the inspector shows and edits, like DevTools' `:hov`. */
export const DesignForcedState = Schema.Literals(["hover", "focus", "active", "disabled"]);
export type DesignForcedState = typeof DesignForcedState.Type;

const DesignSourceLocation = Schema.Struct({
  file: Schema.String.check(Schema.isMaxLength(500)),
  line: Schema.NullOr(Schema.Int),
  column: Schema.NullOr(Schema.Int),
});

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
  source: Schema.NullOr(DesignSourceLocation),
  /**
   * Where the component that draws this element is used on the screen, e.g. `<Button>` in the
   * screen's file, when the element itself is written inside the component's file. Edits go
   * here (this one instance) unless `scope` is `component`.
   */
  instance: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        ...DesignSourceLocation.fields,
        component: Schema.String.check(Schema.isMaxLength(200)),
      }),
    ),
  ),
  /** Where edits go: the instance on the screen, or the component's own source. */
  scope: Schema.optional(Schema.Literals(["instance", "component"])),
  /** The interaction state shown and edited; null for the element at rest. */
  state: Schema.optional(Schema.NullOr(DesignForcedState)),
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
    /** How saves are written. Optional so a panel newer than the screen's editor still reads it. */
    styling: Schema.optional(DesignStyling),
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
    /** The token picked for a property, so two tokens with one value aren't confused. */
    tokens: Schema.optional(Schema.Record(DesignStyleProperty, Schema.optionalKey(Schema.String))),
  }),
  /** Shows and edits the selected element in an interaction state; null goes back to rest. */
  Schema.Struct({
    type: Schema.Literal("state"),
    selection: Schema.Int,
    state: Schema.NullOr(DesignForcedState),
  }),
  Schema.Struct({
    type: Schema.Literal("scope"),
    selection: Schema.Int,
    scope: Schema.Literals(["instance", "component"]),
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
