import type { DesignJourney, DesignScreen, DesignStudioState } from "@t3tools/contracts";

export const DESIGN_THEMES = ["system", "light", "dark"] as const;
export type DesignTheme = (typeof DESIGN_THEMES)[number];

/** Card size on the board. Matches the board page's `?frame=`. */
export const DESIGN_FRAMES = ["phone", "tablet", "desktop"] as const;
export type DesignFrame = (typeof DESIGN_FRAMES)[number];

export interface DesignScreenRef {
  readonly journey: DesignJourney;
  readonly screen: DesignScreen;
}

/** One screen, as the preview shows it. */
export interface DesignScreenLocation extends DesignScreenRef {
  readonly view: "screen";
  readonly variant: string | null;
  readonly state: string | null;
  readonly theme: DesignTheme;
  /** Edit mode: click text on the screen to change it in the file. */
  readonly edit: boolean;
}

/** The board: every screen, or with `compare`, one screen's variants and states. */
export interface DesignBoardLocation {
  readonly view: "board";
  readonly compare: DesignScreenRef | null;
  readonly theme: DesignTheme;
  readonly frame: DesignFrame;
}

/** Where a preview URL sits in the studio. Null when the URL is not one of its pages. */
export type DesignLocation = DesignScreenLocation | DesignBoardLocation;

const BOARD_PATH = "/__studio/board";

const variantFile = (screen: DesignScreen, variant: string | null) =>
  variant === null ? screen.file : screen.file.replace(/\.html$/, `--${variant}.html`);

const parseTheme = (value: string | null): DesignTheme =>
  value === "light" || value === "dark" ? value : "system";

/** `checkout/cart` for that screen; the board's `?screen=` and the bar's select values. */
export const screenKey = (ref: DesignScreenRef) => `${ref.journey.name}/${ref.screen.id}`;

export function findScreen(studio: DesignStudioState, key: string): DesignScreenRef | null {
  for (const journey of studio.journeys) {
    for (const screen of journey.screens) {
      if (screenKey({ journey, screen }) === key) return { journey, screen };
    }
  }
  return null;
}

export function locateDesignUrl(studio: DesignStudioState, url: string): DesignLocation | null {
  if (!url.startsWith(`${studio.origin}/`)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const theme = parseTheme(parsed.searchParams.get("theme"));
  if (parsed.pathname === BOARD_PATH) {
    const compareKey = parsed.searchParams.get("screen");
    const frame = DESIGN_FRAMES.find((name) => name === parsed.searchParams.get("frame"));
    return {
      view: "board",
      compare: compareKey === null ? null : findScreen(studio, compareKey),
      theme,
      frame: frame ?? "phone",
    };
  }
  const file = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
  for (const journey of studio.journeys) {
    for (const screen of journey.screens) {
      const variant =
        screen.file === file
          ? null
          : (screen.variants.find((name) => variantFile(screen, name) === file) ?? undefined);
      if (variant === undefined) continue;
      return {
        view: "screen",
        journey,
        screen,
        variant,
        state: parsed.searchParams.get("state"),
        theme,
        edit: parsed.searchParams.has("edit"),
      };
    }
  }
  return null;
}

const withQuery = (base: string, entries: ReadonlyArray<readonly [string, string | null]>) => {
  const query = new URLSearchParams();
  for (const [key, value] of entries) if (value !== null) query.set(key, value);
  const search = query.toString();
  return search ? `${base}?${search}` : base;
};

/** The URL for a screen; the bridge reads `state` and `theme`, the site reads `edit`. */
export function designScreenUrl(
  studio: DesignStudioState,
  target: {
    readonly screen: DesignScreen;
    readonly variant: string | null;
    readonly state: string | null;
    readonly theme: DesignTheme;
    readonly edit: boolean;
  },
): string {
  return withQuery(`${studio.origin}/${variantFile(target.screen, target.variant)}`, [
    ["state", target.state],
    ["theme", target.theme === "system" ? null : target.theme],
    ["edit", target.edit ? "1" : null],
  ]);
}

/** The URL for the board, or for comparing one screen's variants and states. */
export function designBoardUrl(
  studio: DesignStudioState,
  target: {
    readonly compare: DesignScreenRef | null;
    readonly theme: DesignTheme;
    readonly frame: DesignFrame;
  },
): string {
  return withQuery(`${studio.origin}${BOARD_PATH}`, [
    ["screen", target.compare === null ? null : screenKey(target.compare)],
    ["theme", target.theme === "system" ? null : target.theme],
    ["frame", target.frame === "phone" ? null : target.frame],
  ]);
}

/** The first screen to open: the first journey's entry. */
export function designEntryUrl(studio: DesignStudioState): string | null {
  const journey = studio.journeys[0];
  const screen =
    journey?.screens.find((candidate) => candidate.id === journey.entry) ?? journey?.screens[0];
  return screen
    ? designScreenUrl(studio, { screen, variant: null, state: null, theme: "system", edit: false })
    : null;
}
