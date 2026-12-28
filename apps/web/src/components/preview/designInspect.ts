import type { DesignStyleProperty, DesignToken } from "@t3tools/contracts/designStudio";

/** What a token is for, guessed from its name and value; a field offers tokens of its kinds. */
export type TokenKind =
  | "space"
  | "size"
  | "radius"
  | "font-size"
  | "color"
  | "weight"
  | "leading"
  | "opacity"
  | "border";

/** A Tailwind theme scale, as the screen reports it, and the kind of field that offers it. */
const SCALE_KIND: Record<NonNullable<DesignToken["scale"]>, TokenKind | null> = {
  spacing: "space",
  color: "color",
  radius: "radius",
  text: "font-size",
  weight: "weight",
  leading: "leading",
  opacity: "opacity",
  border: "border",
  // No field sets a shadow; agents use these.
  shadow: null,
};

const LENGTH = /^-?[\d.]+(px|rem|em)$/;
const COLOR = /^(#|rgb|hsl|oklch|oklab|lab|lch|color\()/;

export function tokenKind(token: DesignToken): TokenKind | null {
  if (token.scale) return SCALE_KIND[token.scale];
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
  display: [],
  "flex-direction": [],
  "align-items": [],
  "justify-content": [],
  "border-radius": ["radius"],
  "border-width": ["border"],
  "border-style": [],
  "border-color": ["color"],
  "font-size": ["font-size"],
  "font-weight": ["weight"],
  "line-height": ["leading"],
  "background-color": ["color"],
  color: ["color"],
  opacity: ["opacity"],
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
  const ordered = kinds.some((kind) => kind === "color" || kind === "weight" || kind === "opacity");
  return ordered
    ? offered
    : offered.toSorted((a, b) => (parsePx(a.value) ?? 0) - (parsePx(b.value) ?? 0));
}

/** The token an element's own inline value was written with, if any. */
export function tokenOf(
  own: string | undefined,
  tokens: ReadonlyArray<DesignToken>,
): DesignToken | null {
  if (own === undefined) return null;
  return tokens.find((token) => writtenValue(token) === own) ?? null;
}

/** The theme token with this computed value, for a Tailwind field; null when it is off-system. */
export function tokenForValue(
  property: DesignStyleProperty,
  value: string,
  tokens: ReadonlyArray<DesignToken>,
): DesignToken | null {
  const offered = tokensFor(property, tokens);
  const px = parsePx(value);
  return (
    offered.find((token) => token.value === value) ??
    (px === null ? null : (offered.find((token) => parsePx(token.value) === px) ?? null))
  );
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
  token.name === "DEFAULT" ? "1" : token.name.replace(/^--/, "").replace(/^(ds|t3|app|theme)-/, "");
