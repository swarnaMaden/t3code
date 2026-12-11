import type { DesignStyleProperty, DesignToken } from "@t3tools/contracts";

/** What a token is for, guessed from its name and value; a field offers tokens of its kinds. */
export type TokenKind = "space" | "size" | "radius" | "font-size" | "color";

const LENGTH = /^-?[\d.]+(px|rem|em)$/;
const COLOR = /^(#|rgb|hsl|oklch|oklab|lab|lch|color\()/;

export function tokenKind(token: DesignToken): TokenKind | null {
  if (COLOR.test(token.value)) return "color";
  if (!LENGTH.test(token.value)) return null;
  const name = token.name.toLowerCase();
  if (/radius|rounded|corner/.test(name)) return "radius";
  if (/(font|text|type)/.test(name) && !/leading|line|tracking|letter/.test(name)) {
    return "font-size";
  }
  if (/space|spacing|gap|gutter|inset|padding|margin/.test(name)) return "space";
  if (/breakpoint|screen|media|shadow|blur/.test(name)) return null;
  if (/size|width|height/.test(name)) return "size";
  return null;
}

const KINDS: Record<DesignStyleProperty, ReadonlyArray<TokenKind>> = {
  width: ["size", "space"],
  height: ["size", "space"],
  "padding-top": ["space"],
  "padding-right": ["space"],
  "padding-bottom": ["space"],
  "padding-left": ["space"],
  gap: ["space"],
  "border-radius": ["radius"],
  "font-size": ["font-size"],
  "background-color": ["color"],
  color: ["color"],
};

/** How a token is written into the file: `var(--x)` when the screen loads it, else its value. */
export const writtenValue = (token: DesignToken) =>
  token.css ? `var(${token.name})` : token.value;

/** The tokens a property's field offers, smallest first for lengths. */
export function tokensFor(
  property: DesignStyleProperty,
  tokens: ReadonlyArray<DesignToken>,
): ReadonlyArray<DesignToken> {
  const kinds = KINDS[property];
  const offered = tokens.filter((token) => {
    const kind = tokenKind(token);
    return kind !== null && kinds.includes(kind);
  });
  return kinds.includes("color")
    ? offered
    : offered.toSorted((a, b) => (parsePx(a.value) ?? 0) - (parsePx(b.value) ?? 0));
}

/** The token an element's own value was written with, if any. */
export function tokenOf(
  own: string | undefined,
  tokens: ReadonlyArray<DesignToken>,
): DesignToken | null {
  if (own === undefined) return null;
  return tokens.find((token) => writtenValue(token) === own) ?? null;
}

/** `16px` → 16, `1rem` → 16, rounded to 2 decimals like Figma. Null for anything else (`auto`, `8px 4px`). */
export function parsePx(value: string): number | null {
  const match = /^(-?[\d.]+)(px|rem|em)?$/.exec(value.trim());
  if (!match) return null;
  const number = Number(match[1]) * (match[2] === "rem" || match[2] === "em" ? 16 : 1);
  return Math.round(number * 100) / 100;
}

/** A token's short name for a field: `--ds-space-4` → `space-4`, `space.4` stays. */
export const tokenLabel = (token: DesignToken) =>
  token.name.replace(/^--/, "").replace(/^(ds|t3|app|theme)-/, "");
