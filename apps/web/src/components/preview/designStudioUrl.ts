import type { DesignJourney, DesignScreen, DesignStudioState } from "@t3tools/contracts";

export const DESIGN_THEMES = ["system", "light", "dark"] as const;
export type DesignTheme = (typeof DESIGN_THEMES)[number];

/** Where a preview URL sits in the studio. Null when the URL is not one of its screens. */
export interface DesignLocation {
  readonly journey: DesignJourney;
  readonly screen: DesignScreen;
  readonly variant: string | null;
  readonly state: string | null;
  readonly theme: DesignTheme;
}

const variantFile = (screen: DesignScreen, variant: string | null) =>
  variant === null ? screen.file : screen.file.replace(/\.html$/, `--${variant}.html`);

export function locateDesignUrl(studio: DesignStudioState, url: string): DesignLocation | null {
  if (!url.startsWith(`${studio.origin}/`)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const file = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
  for (const journey of studio.journeys) {
    for (const screen of journey.screens) {
      const variant =
        screen.file === file
          ? null
          : (screen.variants.find((name) => variantFile(screen, name) === file) ?? undefined);
      if (variant === undefined) continue;
      const theme = parsed.searchParams.get("theme");
      return {
        journey,
        screen,
        variant,
        state: parsed.searchParams.get("state"),
        theme: theme === "light" || theme === "dark" ? theme : "system",
      };
    }
  }
  return null;
}

/** The URL for a screen; the bridge reads `state` and `theme` from the query. */
export function designScreenUrl(
  studio: DesignStudioState,
  target: {
    readonly screen: DesignScreen;
    readonly variant: string | null;
    readonly state: string | null;
    readonly theme: DesignTheme;
  },
): string {
  const query = new URLSearchParams();
  if (target.state !== null) query.set("state", target.state);
  if (target.theme !== "system") query.set("theme", target.theme);
  const search = query.toString();
  return `${studio.origin}/${variantFile(target.screen, target.variant)}${search ? `?${search}` : ""}`;
}

/** The first screen to open: the first journey's entry. */
export function designEntryUrl(studio: DesignStudioState): string | null {
  const journey = studio.journeys[0];
  const screen =
    journey?.screens.find((candidate) => candidate.id === journey.entry) ?? journey?.screens[0];
  return screen
    ? designScreenUrl(studio, { screen, variant: null, state: null, theme: "system" })
    : null;
}
