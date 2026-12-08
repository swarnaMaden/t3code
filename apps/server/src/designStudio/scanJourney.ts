import type { DesignJourney, DesignScreen } from "@t3tools/contracts";
import { DESIGN_STUDIO_FOLDER } from "@t3tools/contracts";

interface JourneyFile {
  readonly title?: unknown;
  readonly entry?: unknown;
  readonly screens?: unknown;
}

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

/** The first `data-states="a b c"` in a screen file, split on whitespace. */
export const parseScreenStates = (html: string): ReadonlyArray<string> => {
  const match = /\bdata-states\s*=\s*["']([^"']*)["']/.exec(html);
  return match?.[1]?.split(/\s+/).filter((state) => state !== "") ?? [];
};

/**
 * Builds one journey from its folder listing. `files` are bare names in
 * `design/journeys/<name>/`; `htmlByFile` holds the contents of the base `.html` screens.
 * Screen order follows `journey.json`, then the remaining files by name.
 */
export const scanJourney = (input: {
  readonly name: string;
  readonly files: ReadonlyArray<string>;
  readonly journeyJson: string | null;
  readonly htmlByFile: ReadonlyMap<string, string>;
}): DesignJourney => {
  const meta = parseJourneyJson(input.journeyJson);
  const titles =
    typeof meta.screens === "object" && meta.screens !== null
      ? (meta.screens as Record<string, { readonly title?: unknown } | undefined>)
      : {};

  const variantsById = new Map<string, Array<string>>();
  for (const file of input.files) {
    if (!file.endsWith(".html") || file.startsWith(".") || file.startsWith("_")) continue;
    const [id = "", variant] = file.slice(0, -".html".length).split("--", 2);
    if (id === "") continue;
    const variants = variantsById.get(id) ?? [];
    if (variant) variants.push(variant);
    variantsById.set(id, variants);
  }

  const listed = Object.keys(titles).filter((id) => variantsById.has(id));
  const rest = [...variantsById.keys()].filter((id) => !(id in titles)).toSorted();

  const screens = [...listed, ...rest].flatMap((id): ReadonlyArray<DesignScreen> => {
    const file = `${id}.html`;
    // A variant without its base screen has nothing to open by default.
    if (!input.files.includes(file)) return [];
    return [
      {
        id,
        title: asString(titles[id]?.title),
        file: `${DESIGN_STUDIO_FOLDER}/journeys/${input.name}/${file}`,
        variants: (variantsById.get(id) ?? []).toSorted(),
        states: parseScreenStates(input.htmlByFile.get(file) ?? ""),
      },
    ];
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
