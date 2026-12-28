import type {
  DesignCrash,
  DesignJourney,
  DesignScreen,
  DesignStudioState,
  DesignUnmocked,
} from "@t3tools/contracts/designStudio";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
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

/** One screen, as the preview shows it. Null state or role: the screen's default. */
export interface DesignScreenLocation extends DesignScreenRef {
  readonly view: "screen";
  /** A variant of the screen (`?variant=`), or null for its default. */
  readonly variant: string | null;
  readonly state: string | null;
  readonly role: string | null;
  readonly theme: DesignTheme;
  /** The edit session (`?edit=<id>`), or null outside edit mode. */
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
    const screen = journey.screens.find((candidate) => urlBase(candidate.url)?.base === base);
    if (!screen) continue;
    return {
      view: "screen",
      journey,
      screen,
      variant: screen.variants.find((name) => name === parsed.searchParams.get("variant")) ?? null,
      state: parsed.searchParams.get("state"),
      role: parsed.searchParams.get("as"),
      theme,
      edit: parsed.searchParams.get("edit") || null,
    };
  }
  return null;
}

/** The crash the screen at this location reported last, if it has not recovered. */
export function screenCrash(studio: DesignStudioState, screen: DesignScreen): DesignCrash | null {
  const path = urlBase(screen.url)?.parsed.pathname;
  return studio.crashes.find((crash) => crash.path === path) ?? null;
}

/** The requests no mock answered on the screen's last load, if any. */
export function screenUnmocked(
  studio: DesignStudioState,
  screen: DesignScreen,
): DesignUnmocked | null {
  const path = urlBase(screen.url)?.parsed.pathname;
  return studio.unmocked.find((entry) => entry.path === path) ?? null;
}

/** "Add mocks with agent": the failed requests as a preview annotation for the composer. */
export function designUnmockedAnnotation(input: {
  readonly id: string;
  readonly unmocked: DesignUnmocked;
  readonly location: DesignScreenLocation;
  readonly url: string;
  readonly createdAt: string;
}): PreviewAnnotationPayload {
  const { unmocked, location } = input;
  const mocks = location.screen.file.replace(
    /^.*?([^/]+)\/([^/]+?)(--[\w-]+)?\.[jt]sx$/,
    "design/mocks/$1/$2.ts",
  );
  const comment = [
    "Mock these requests for this Design Studio screen. No mock answered them, so they failed and the app showed an error:",
    ...unmocked.requests.map((request) => `- ${request}`),
    `Add handlers to the screen's states in ${mocks}, or to design/mocks/roles.ts when every screen makes the call.`,
    `Screen file: ${location.screen.file}`,
    `Screen: ${input.url}`,
  ].join("\n");
  return {
    id: input.id,
    pageUrl: input.url,
    pageTitle: `${location.journey.title ?? location.journey.name} › ${location.screen.title ?? location.screen.id}`,
    comment,
    elements: [],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt: input.createdAt,
  };
}

/**
 * "Fix with agent": the crash as a preview annotation for the composer, like a picked element.
 * Its comment is what the agent reads, so it stays English.
 */
export function designCrashAnnotation(input: {
  readonly id: string;
  readonly crash: DesignCrash;
  readonly location: DesignScreenLocation;
  readonly url: string;
  readonly createdAt: string;
}): PreviewAnnotationPayload {
  const { crash, location } = input;
  const name = `${location.journey.title ?? location.journey.name} › ${location.screen.title ?? location.screen.id}`;
  const comment = [
    `Fix this Design Studio screen: it crashed (${crash.source === "vite" ? "Vite error" : "React error"}).`,
    crash.message,
    `Error file: ${crash.file ?? "unknown"}`,
    `Screen file: ${location.screen.file}`,
    `Screen: ${input.url}`,
  ].join("\n");
  return {
    id: input.id,
    pageUrl: input.url,
    pageTitle: name,
    comment,
    elements: [],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt: input.createdAt,
  };
}

const withQuery = (base: string, entries: ReadonlyArray<readonly [string, string | null]>) => {
  const query = new URLSearchParams();
  for (const [key, value] of entries) if (value !== null) query.set(key, value);
  const search = query.toString();
  return search ? `${base}?${search}` : base;
};

/** A new edit session for `?edit=`, named at random so only its own panel reaches the screen. */
export const newEditSession = () => randomUUID();

/**
 * The URL for a screen; the app's StudioRoot reads `variant`, `state`, `as` and `theme`, the
 * studio's site reads `edit`. The default state and role are spelled out, since StudioRoot can't tell which
 * export came first.
 */
export function designScreenUrl(
  studio: DesignStudioState,
  target: {
    readonly screen: DesignScreen;
    readonly variant?: string | null;
    readonly state: string | null;
    readonly role: string | null;
    readonly theme: DesignTheme;
    readonly edit: string | null;
  },
): string {
  return withQuery(target.screen.url, [
    ["variant", target.variant ?? null],
    ["state", target.state ?? target.screen.states[0] ?? null],
    ["as", target.role ?? studio.roles[0] ?? null],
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
    ? designScreenUrl(studio, { screen, state: null, role: null, theme: "system", edit: null })
    : null;
}
