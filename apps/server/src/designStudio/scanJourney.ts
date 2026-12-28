import type { DesignJourney, DesignScreen } from "@t3tools/contracts/designStudio";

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
    // A half-written journey.json lists nothing until it parses again.
    return {};
  }
};

const EXPORT_DECLARATION =
  /^\s*export\s+(?:const|let|var|(?:async\s+)?function\*?)\s+([A-Za-z_$][\w$]*)/gm;
const EXPORT_LIST = /^\s*export\s*\{([^}]*)\}/gm;

/**
 * Value names a mocks module exports (`export const ready = [...]`, `export { a, b as c }`), in
 * source order: a screen's scenarios, or the roles in `roles.ts`. Types and `default` are skipped.
 */
export const parseMockExports = (source: string): ReadonlyArray<string> => {
  const found: Array<{ readonly at: number; readonly name: string }> = [];
  for (const match of source.matchAll(EXPORT_DECLARATION)) {
    found.push({ at: match.index, name: match[1]! });
  }
  for (const match of source.matchAll(EXPORT_LIST)) {
    for (const part of match[1]!.split(",")) {
      const words = part.trim().split(/\s+/);
      if (words[0] === "type") continue;
      const name = words.at(-1) ?? "";
      if (/^[A-Za-z_$][\w$]*$/.test(name)) found.push({ at: match.index, name });
    }
  }
  const names = found.toSorted((a, b) => a.at - b.at).map((entry) => entry.name);
  return [...new Set(names)].filter((name) => name !== "default");
};

const VARIANT_FILE = /^(.+)--([\w-]+)\.(tsx|jsx)$/;

/** A variant's file beside its screen: `checkout/cart.tsx` + `dense` → `checkout/cart--dense.tsx`. */
export const screenVariant = (screenFile: string, variant: string) =>
  screenFile.replace(/\.(tsx|jsx)$/, `--${variant}.$1`);

/**
 * Builds one journey from its folder's bare file names: every `journey.json` screen with a
 * `route` (starting with `/`), opened at `origin`. States come from the screen's mocks;
 * variants are `<id>--<variant>.tsx` files beside it.
 */
export const scanJourney = (input: {
  readonly name: string;
  readonly dir: string;
  readonly files: ReadonlyArray<string>;
  readonly journeyJson: string | null;
  readonly statesById: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly origin: string;
}): DesignJourney => {
  const meta = parseJourneyJson(input.journeyJson);
  const listed =
    typeof meta.screens === "object" && meta.screens !== null
      ? (meta.screens as Record<string, ScreenMeta>)
      : {};

  const screens: Array<DesignScreen> = [];
  for (const [id, screen] of Object.entries(listed)) {
    const route = asString(screen?.route);
    if (route === null || !route.startsWith("/")) continue;
    const source = input.files.find(
      (file) => file.startsWith(`${id}.`) && !/\.(json|md)$/.test(file),
    );
    const variants = input.files
      .flatMap((file) => {
        const match = VARIANT_FILE.exec(file);
        return match && match[1] === id ? [match[2]!] : [];
      })
      .toSorted();
    screens.push({
      id,
      title: asString(screen?.title),
      file: `${input.dir}/${source ?? "journey.json"}`,
      url: `${input.origin}${route}`,
      states: input.statesById.get(id) ?? [],
      variants,
    });
  }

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
