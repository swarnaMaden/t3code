import type { DesignJourney, DesignScreen } from "@t3tools/contracts";

interface JourneyFile {
  readonly title?: unknown;
  readonly entry?: unknown;
  readonly screens?: unknown;
}

type ScreenMeta = { readonly title?: unknown; readonly route?: unknown } | undefined;

const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const parseJourneyJson = (text: string | null): JourneyFile => {
  if (text === null) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as JourneyFile) : {};
  } catch {
    // A half-written journey.json still lists its screens from the files on disk.
    return {};
  }
};

/** The first `data-states="a b c"` in a screen's source (HTML or JSX), split on whitespace. */
export const parseScreenStates = (html: string): ReadonlyArray<string> => {
  const match = /\bdata-states\s*=\s*["']([^"']*)["']/.exec(html);
  return match?.[1]?.split(/\s+/).filter((state) => state !== "") ?? [];
};

/**
 * Builds one journey from the bare file names in `dir`. A screen is an HTML file served at
 * `origins.site`, or a journey.json `route` into the app at `origins.app`; a null origin turns
 * that kind off. Order follows `journey.json`, then the remaining files by name.
 */
export const scanJourney = (input: {
  readonly name: string;
  readonly dir: string;
  readonly files: ReadonlyArray<string>;
  readonly journeyJson: string | null;
  readonly sourceByFile: ReadonlyMap<string, string>;
  readonly origins: { readonly site: string | null; readonly app: string | null };
}): DesignJourney => {
  const meta = parseJourneyJson(input.journeyJson);
  const listed =
    typeof meta.screens === "object" && meta.screens !== null
      ? (meta.screens as Record<string, ScreenMeta>)
      : {};
  const { site, app } = input.origins;
  const pathOf = (file: string) => `${input.dir}/${file}`;

  const routed = new Map<string, DesignScreen>();
  if (app !== null) {
    for (const [id, screen] of Object.entries(listed)) {
      const route = asString(screen?.route);
      if (route === null || !route.startsWith("/")) continue;
      const source = input.files.find(
        (file) => file.startsWith(`${id}.`) && !/\.(json|md)$/.test(file),
      );
      routed.set(id, {
        id,
        title: asString(screen?.title),
        file: pathOf(source ?? "journey.json"),
        url: `${app}${route}`,
        variants: [],
        states: source ? parseScreenStates(input.sourceByFile.get(source) ?? "") : [],
      });
    }
  }

  const variantsById = new Map<string, Array<string>>();
  if (site !== null) {
    for (const file of input.files) {
      if (!file.endsWith(".html") || file.startsWith(".") || file.startsWith("_")) continue;
      const [id = "", variant] = file.slice(0, -".html".length).split("--", 2);
      if (id === "" || routed.has(id)) continue;
      const variants = variantsById.get(id) ?? [];
      if (variant) variants.push(variant);
      variantsById.set(id, variants);
    }
  }

  const htmlScreen = (id: string): DesignScreen | null => {
    const file = `${id}.html`;
    // A variant without its base screen has nothing to open by default.
    if (site === null || !variantsById.has(id) || !input.files.includes(file)) return null;
    return {
      id,
      title: asString(listed[id]?.title),
      file: pathOf(file),
      url: `${site}/${pathOf(file)}`,
      variants: (variantsById.get(id) ?? []).toSorted(),
      states: parseScreenStates(input.sourceByFile.get(file) ?? ""),
    };
  };

  const ordered = [
    ...Object.keys(listed),
    ...[...variantsById.keys()].filter((id) => !(id in listed)).toSorted(),
  ];
  const screens = ordered.flatMap((id) => {
    const screen = routed.get(id) ?? htmlScreen(id);
    return screen ? [screen] : [];
  });

  const entry = asString(meta.entry);
  return {
    name: input.name,
    title: asString(meta.title),
    entry:
      entry !== null && screens.some((screen) => screen.id === entry)
        ? entry
        : (screens[0]?.id ?? null),
    screens,
  };
};
