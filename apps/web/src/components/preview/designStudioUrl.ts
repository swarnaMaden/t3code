import type { DesignJourney, DesignScreen, DesignStudioState } from "@t3tools/contracts";

import { randomUUID } from "~/lib/utils";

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
  /**
   * Edit mode's session: select elements on the screen and change their text and style, with
   * the design panel talking to the screen through this session. Null when not editing.
   */
  readonly edit: string | null;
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

/** A variant is its own file next to an HTML screen: `list.html` → `list--dense.html`. */
const variantUrl = (screen: DesignScreen, variant: string | null) =>
  variant === null ? screen.url : screen.url.replace(/\.html$/, `--${variant}.html`);

/**
 * An app page opens on the studio's own origin to edit its text: the site forwards it to the
 * app's dev server and adds the editor. Null for an HTML screen, which the site serves itself.
 */
const appEditUrl = (studio: DesignStudioState, screen: DesignScreen) => {
  if (screen.url.startsWith(`${studio.origin}/`)) return null;
  const located = urlBase(screen.url);
  return located ? `${studio.origin}${located.parsed.pathname}` : null;
};

/** The URL without query or hash, or null when it does not parse. */
const urlBase = (url: string) => {
  try {
    const parsed = new URL(url);
    return { parsed, base: `${parsed.origin}${parsed.pathname}` };
  } catch {
    return null;
  }
};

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
  const located = urlBase(url);
  if (located === null) return null;
  const { parsed, base } = located;
  const theme = parseTheme(parsed.searchParams.get("theme"));
  if (base === `${studio.origin}${BOARD_PATH}`) {
    const compareKey = parsed.searchParams.get("screen");
    const frame = DESIGN_FRAMES.find((name) => name === parsed.searchParams.get("frame"));
    return {
      view: "board",
      compare: compareKey === null ? null : findScreen(studio, compareKey),
      theme,
      frame: frame ?? "phone",
    };
  }
  for (const journey of studio.journeys) {
    for (const screen of journey.screens) {
      const variant =
        urlBase(screen.url)?.base === base || appEditUrl(studio, screen) === base
          ? null
          : (screen.variants.find((name) => urlBase(variantUrl(screen, name))?.base === base) ??
            undefined);
      if (variant === undefined) continue;
      return {
        view: "screen",
        journey,
        screen,
        variant,
        state: parsed.searchParams.get("state"),
        theme,
        edit: parsed.searchParams.get("edit") || null,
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

/** A new edit session for `?edit=`, named at random so only its own panel reaches the screen. */
export const newEditSession = () => randomUUID();

/** The URL for a screen; the bridge reads `state` and `theme`, the site and editor read `edit`. */
export function designScreenUrl(
  studio: DesignStudioState,
  target: {
    readonly screen: DesignScreen;
    readonly variant: string | null;
    readonly state: string | null;
    readonly theme: DesignTheme;
    readonly edit: string | null;
  },
): string {
  const base =
    (target.edit !== null ? appEditUrl(studio, target.screen) : null) ??
    variantUrl(target.screen, target.variant);
  return withQuery(base, [
    ["state", target.state],
    ["theme", target.theme === "system" ? null : target.theme],
    ["edit", target.edit],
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
    ? designScreenUrl(studio, { screen, variant: null, state: null, theme: "system", edit: null })
    : null;
}
