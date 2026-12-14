import type { DesignSystemToken } from "@t3tools/contracts";

/**
 * The design-system values of a Tailwind app, as class names: `4` (spacing), `primary`, `lg`.
 * Tailwind 4 keeps its theme in CSS (`@theme { --color-primary: … }`), read from the app's CSS
 * and Tailwind's own `theme.css`. Tailwind 3 keeps it in a JS config, which is never run: its
 * default scales are built in, and colors are read as shadcn writes them (`hsl(var(--primary))`).
 */

/** `--name: value` declarations inside `@theme` blocks; `--color-*: initial` clears a namespace. */
function themeVariables(css: string): Map<string, string> {
  const variables = new Map<string, string>();
  for (const block of css.matchAll(/@theme\b[^{]*\{/g)) {
    let depth = 1;
    let index = block.index + block[0].length;
    const start = index;
    while (index < css.length && depth > 0) {
      if (css[index] === "{") depth += 1;
      else if (css[index] === "}") depth -= 1;
      index += 1;
    }
    const body = css.slice(start, index - 1).replaceAll(/\/\*[\s\S]*?\*\//g, "");
    for (const declaration of body.matchAll(/(--[\w-]+(?:\*)?)\s*:\s*([^;]+);/g)) {
      const name = declaration[1]!;
      const value = declaration[2]!.trim();
      if (value === "initial") {
        const prefix = name.endsWith("-*") ? name.slice(0, -1) : null;
        if (prefix === null) variables.delete(name);
        else for (const key of variables.keys()) if (key.startsWith(prefix)) variables.delete(key);
        continue;
      }
      variables.set(name, value);
    }
  }
  return variables;
}

const SPACING_STEPS = [
  0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44,
  48, 52, 56, 60, 64, 72, 80, 96,
];
const OPACITY_STEPS = [0, 5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 95, 100];
const BORDER_WIDTHS: ReadonlyArray<readonly [string, string]> = [
  ["0", "0px"],
  ["DEFAULT", "1px"],
  ["2", "2px"],
  ["4", "4px"],
  ["8", "8px"],
];
const FIXED_RADII: ReadonlyArray<readonly [string, string]> = [
  ["none", "0px"],
  ["full", "9999px"],
];

const token = (
  scale: DesignSystemToken["scale"],
  name: string,
  value: string,
): DesignSystemToken => ({ scale, name, value });

const shared = (): Array<DesignSystemToken> => [
  ...OPACITY_STEPS.map((step) => token("opacity", String(step), String(step / 100))),
  ...BORDER_WIDTHS.map(([name, value]) => token("border", name, value)),
];

/**
 * Tailwind 4 tokens from `@theme` variables: the app's CSS first, so its own names (shadcn's
 * `primary`, `muted-foreground`) come before Tailwind's palette.
 */
export function tailwind4Tokens(appCss: string, defaultThemeCss: string): Array<DesignSystemToken> {
  const own = themeVariables(appCss);
  const all = new Map([...themeVariables(defaultThemeCss), ...own]);
  const ordered = [...own.keys(), ...[...all.keys()].filter((name) => !own.has(name))];
  // Tailwind emits only the theme variables a page uses (none from `@theme inline`), so values
  // are written out; variables outside the theme (shadcn's `--primary` on :root) stay.
  const resolve = (value: string, depth = 0): string =>
    depth > 5
      ? value
      : value.replaceAll(/var\((--[\w-]+)\)/g, (whole, name: string) => {
          const inner = all.get(name);
          return inner === undefined ? whole : resolve(inner, depth + 1);
        });
  const tokens: Array<DesignSystemToken> = [];
  const spacing = all.get("--spacing");
  if (spacing !== undefined) {
    tokens.push(token("spacing", "px", "1px"));
    for (const step of SPACING_STEPS) {
      tokens.push(token("spacing", String(step), `calc(${resolve(spacing)} * ${step})`));
    }
  }
  for (const name of ordered) {
    if (name.includes("--", 2) || !all.has(name)) continue;
    const reference = resolve(all.get(name)!);
    const match = /^--(color|spacing|radius|text|font-weight|leading)-(.+)$/.exec(name);
    if (!match) continue;
    const scale = (
      {
        color: "color",
        spacing: "spacing",
        radius: "radius",
        text: "text",
        "font-weight": "weight",
        leading: "leading",
      } as const
    )[match[1] as "color"];
    tokens.push(token(scale, match[2]!, reference));
  }
  if (tokens.some((entry) => entry.scale === "radius")) {
    tokens.push(...FIXED_RADII.map(([name, value]) => token("radius", name, value)));
  }
  return [...tokens, ...shared()];
}

const V3_RADII: ReadonlyArray<readonly [string, string]> = [
  ["none", "0px"],
  ["sm", "0.125rem"],
  ["DEFAULT", "0.25rem"],
  ["md", "0.375rem"],
  ["lg", "0.5rem"],
  ["xl", "0.75rem"],
  ["2xl", "1rem"],
  ["3xl", "1.5rem"],
  ["full", "9999px"],
];
const V3_TEXT: ReadonlyArray<readonly [string, string]> = [
  ["xs", "0.75rem"],
  ["sm", "0.875rem"],
  ["base", "1rem"],
  ["lg", "1.125rem"],
  ["xl", "1.25rem"],
  ["2xl", "1.5rem"],
  ["3xl", "1.875rem"],
  ["4xl", "2.25rem"],
  ["5xl", "3rem"],
  ["6xl", "3.75rem"],
];
const WEIGHTS: ReadonlyArray<readonly [string, string]> = [
  ["thin", "100"],
  ["extralight", "200"],
  ["light", "300"],
  ["normal", "400"],
  ["medium", "500"],
  ["semibold", "600"],
  ["bold", "700"],
  ["extrabold", "800"],
  ["black", "900"],
];
const LEADING: ReadonlyArray<readonly [string, string]> = [
  ["none", "1"],
  ["tight", "1.25"],
  ["snug", "1.375"],
  ["normal", "1.5"],
  ["relaxed", "1.625"],
  ["loose", "2"],
];

/** Tailwind 3: built-in scales, plus colors and radii a shadcn-style config maps to CSS variables. */
export function tailwind3Tokens(configText: string): Array<DesignSystemToken> {
  const colors = new Set<string>();
  for (const match of configText.matchAll(/(?:hsl|rgb|oklch)\(\s*var\(--([\w-]+)\)/g)) {
    colors.add(match[1]!);
  }
  const radii = new Map(V3_RADII);
  for (const match of configText.matchAll(
    /["']?(\w+)["']?\s*:\s*["'`]((?:calc\()?var\(--radius\)[^"'`]*)["'`]/g,
  )) {
    radii.set(match[1]!, match[2]!);
  }
  return [
    token("spacing", "px", "1px"),
    ...SPACING_STEPS.map((step) => token("spacing", String(step), `${step * 0.25}rem`)),
    ...[...colors].map((name) =>
      token(
        "color",
        name,
        configText.includes(`hsl(var(--${name}))`) ? `hsl(var(--${name}))` : `var(--${name})`,
      ),
    ),
    token("color", "black", "#000"),
    token("color", "white", "#fff"),
    ...[...radii].map(([name, value]) => token("radius", name, value)),
    ...V3_TEXT.map(([name, value]) => token("text", name, value)),
    ...WEIGHTS.map(([name, value]) => token("weight", name, value)),
    ...LEADING.map(([name, value]) => token("leading", name, value)),
    ...shared(),
  ];
}

/** The major version of the Tailwind the app has installed or depends on, or null. */
export function tailwindMajor(installedVersion: string | null, dependencySpec: string | null) {
  const version = installedVersion ?? dependencySpec?.replace(/^[^\d]*/, "") ?? null;
  const major = version === null ? Number.NaN : Number.parseInt(version, 10);
  return Number.isFinite(major) ? major : null;
}
