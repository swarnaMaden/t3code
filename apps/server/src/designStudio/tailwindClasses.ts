import type { DesignForcedState, DesignStyleProperty } from "@t3tools/contracts/designStudio";

/**
 * Tailwind class edits for the design panel: which utilities in a class list set a property,
 * and the list with a property changed. A change replaces the utilities it conflicts with, in
 * place, and keeps everything else (other states, breakpoints, unrelated utilities) as written.
 */

type Values = Partial<Record<DesignStyleProperty, string>>;

/** A property's new class suffix (`4`, `primary`, `[13px]`), or null to drop its utilities. */
export type ClassChanges = Partial<Record<DesignStyleProperty, string | null>>;

const PADDING = ["padding-top", "padding-right", "padding-bottom", "padding-left"] as const;
const SIDE_PROPERTIES: Readonly<Record<string, ReadonlyArray<DesignStyleProperty>>> = {
  "": PADDING,
  x: ["padding-right", "padding-left"],
  y: ["padding-top", "padding-bottom"],
  t: ["padding-top"],
  r: ["padding-right"],
  b: ["padding-bottom"],
  l: ["padding-left"],
};

const DISPLAY = new Set([
  "flex",
  "inline-flex",
  "grid",
  "inline-grid",
  "block",
  "inline-block",
  "inline",
  "hidden",
  "contents",
  "flow-root",
  "table",
]);
const FONT_WEIGHTS = new Set([
  "thin",
  "extralight",
  "light",
  "normal",
  "medium",
  "semibold",
  "bold",
  "extrabold",
  "black",
]);
const TEXT_NOT_COLOR =
  /^(left|center|right|justify|start|end|ellipsis|clip|wrap|nowrap|balance|pretty)$/;
const BG_NOT_COLOR =
  /^(none|fixed|local|scroll|cover|contain|auto|center|top|bottom|left|right|repeat|no-repeat|origin-.*|clip-.*|repeat-.*|left-.*|right-.*|gradient-.*|linear-.*|radial.*|conic.*|blend-.*|\[url\(.*)$/;
const BORDER_STYLES = new Set(["solid", "dashed", "dotted", "double", "hidden", "none"]);
const ARBITRARY_LENGTH = /^\[(length:)?-?[\d.]+(px|rem|em|%|vh|vw|ch)?\]$/;

/** A class split into its variants (`hover:`, `md:`), the utility, and the important flag. */
export interface ParsedClass {
  readonly variants: string;
  readonly utility: string;
  readonly important: boolean;
}

function parseClass(raw: string): ParsedClass {
  let depth = 0;
  let split = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (char === "[" || char === "(") depth += 1;
    else if (char === "]" || char === ")") depth -= 1;
    else if (char === ":" && depth === 0) split = index + 1;
  }
  let utility = raw.slice(split);
  let important = false;
  if (utility.startsWith("!")) {
    important = true;
    utility = utility.slice(1);
  } else if (utility.endsWith("!")) {
    important = true;
    utility = utility.slice(0, -1);
  }
  return { variants: raw.slice(0, split), utility, important };
}

/** What a theme adds to Tailwind's built-in names: its font sizes, so `text-display` is a size. */
export interface ClassTheme {
  readonly textSizes: ReadonlySet<string>;
}

/** The properties a utility sets, each with its class suffix; null for anything else. */
function utilityValues(utility: string, theme: ClassTheme): Values | null {
  if (DISPLAY.has(utility)) return { display: utility };
  let match = /^p([xytrbl]?)-(.+)$/.exec(utility);
  if (match) {
    const values: Values = {};
    for (const property of SIDE_PROPERTIES[match[1]!]!) values[property] = match[2]!;
    return values;
  }
  if ((match = /^(w|h|size)-(.+)$/.exec(utility))) {
    const value = match[2]!;
    if (match[1] === "w") return { width: value };
    if (match[1] === "h") return { height: value };
    return { width: value, height: value };
  }
  if ((match = /^gap-(?:[xy]-)?(.+)$/.exec(utility))) return { gap: match[1]! };
  if (/^rounded-(t|r|b|l|s|e|tl|tr|br|bl|ss|se|es|ee)(-|$)/.test(utility)) return null;
  if ((match = /^rounded(?:-(.+))?$/.exec(utility))) {
    return { "border-radius": match[1] ?? "DEFAULT" };
  }
  if ((match = /^text-(.+)$/.exec(utility))) {
    const value = match[1]!;
    if (TEXT_NOT_COLOR.test(value)) return null;
    const [size, leading] = value.startsWith("[") ? [value, undefined] : value.split("/");
    if (theme.textSizes.has(size!) || ARBITRARY_LENGTH.test(size!)) {
      return leading === undefined
        ? { "font-size": size! }
        : { "font-size": size!, "line-height": leading };
    }
    return { color: value };
  }
  if ((match = /^bg-(.+)$/.exec(utility))) {
    return BG_NOT_COLOR.test(match[1]!) ? null : { "background-color": match[1]! };
  }
  if (utility === "border") return { "border-width": "DEFAULT" };
  if ((match = /^border-(.+)$/.exec(utility))) {
    const value = match[1]!;
    if (/^(x|y|t|r|b|l|s|e)(-|$)|^(collapse|separate|spacing)/.test(value)) return null;
    if (BORDER_STYLES.has(value)) return { "border-style": value };
    if (/^\d+$/.test(value) || ARBITRARY_LENGTH.test(value)) return { "border-width": value };
    return { "border-color": value };
  }
  if ((match = /^opacity-(.+)$/.exec(utility))) return { opacity: match[1]! };
  if ((match = /^font-(.+)$/.exec(utility))) {
    const value = match[1]!;
    return FONT_WEIGHTS.has(value) || /^\[\d+\]$/.test(value) ? { "font-weight": value } : null;
  }
  if ((match = /^leading-(.+)$/.exec(utility))) return { "line-height": match[1]! };
  if ((match = /^items-(.+)$/.exec(utility))) return { "align-items": match[1]! };
  if ((match = /^justify-(.+)$/.exec(utility)) && !/^(items|self)-/.test(match[1]!)) {
    return { "justify-content": match[1]! };
  }
  if ((match = /^flex-(row|col|row-reverse|col-reverse)$/.exec(utility))) {
    return { "flex-direction": match[1]! };
  }
  return null;
}

const PREFIX: Readonly<Partial<Record<DesignStyleProperty, string>>> = {
  width: "w",
  height: "h",
  gap: "gap",
  "border-radius": "rounded",
  "border-width": "border",
  "border-style": "border",
  "border-color": "border",
  "font-size": "text",
  "font-weight": "font",
  "line-height": "leading",
  "background-color": "bg",
  color: "text",
  opacity: "opacity",
  "align-items": "items",
  "justify-content": "justify",
  "flex-direction": "flex",
};

/** The utility for a property and suffix: `pt-4`, `rounded` (DEFAULT), `flex` (display). */
const utilityFor = (property: DesignStyleProperty, suffix: string): string => {
  if (property === "display") return suffix;
  const prefix = PREFIX[property] ?? "";
  return suffix === "DEFAULT" ? prefix : `${prefix}-${suffix}`;
};

/** Padding as few utilities as say it: `p-4`, `px-4 py-2`, or single sides. */
function paddingUtilities(sides: Values): Array<string> {
  const [top, right, bottom, left] = PADDING.map((property) => sides[property]);
  if (top !== undefined && top === right && top === bottom && top === left) return [`p-${top}`];
  const out: Array<string> = [];
  if (top !== undefined && top === bottom) out.push(`py-${top}`);
  else {
    if (top !== undefined) out.push(`pt-${top}`);
    if (bottom !== undefined) out.push(`pb-${bottom}`);
  }
  if (left !== undefined && left === right) out.push(`px-${left}`);
  else {
    if (right !== undefined) out.push(`pr-${right}`);
    if (left !== undefined) out.push(`pl-${left}`);
  }
  return out;
}

/** A width and height said once with `size-` when they match. */
function sizeUtilities(values: Values): Array<string> {
  const { width, height } = values;
  if (width !== undefined && width === height) return [`size-${width}`];
  return [
    ...(width === undefined ? [] : [`w-${width}`]),
    ...(height === undefined ? [] : [`h-${height}`]),
  ];
}

const isPadding = (property: DesignStyleProperty) =>
  (PADDING as ReadonlyArray<string>).includes(property);
const isSize = (property: DesignStyleProperty) => property === "width" || property === "height";

/** The variant a state's utilities carry: `hover:`, or `focus-visible:` where the list uses it. */
export function stateVariant(state: DesignForcedState | null, classes: ReadonlyArray<string>) {
  if (state === null) return "";
  if (state === "focus" && classes.some((name) => name.startsWith("focus-visible:"))) {
    return "focus-visible:";
  }
  return `${state}:`;
}

/**
 * What a class edit does to a list: the indexes of the classes it replaces, and the classes to
 * put where the first of them was (or at the end). Only classes with exactly `variants` are
 * read, so `md:p-8` and `hover:bg-muted` survive an edit at rest.
 */
export function planClassEdit(
  classes: ReadonlyArray<string>,
  changes: ClassChanges,
  variants: string,
  theme: ClassTheme,
): { readonly remove: ReadonlyArray<number>; readonly add: ReadonlyArray<string> } {
  const changed = Object.keys(changes) as Array<DesignStyleProperty>;
  if (changed.length === 0) return { remove: [], add: [] };
  // A padding or size change rewrites its whole group, so `p-4` + a top change keeps the rest.
  const groups = new Set<DesignStyleProperty>(changed);
  if (changed.some(isPadding)) for (const property of PADDING) groups.add(property);
  if (changed.some(isSize))
    for (const property of ["width", "height"] as const) groups.add(property);

  const remove: Array<number> = [];
  const kept: Values = {};
  let important = false;
  // Tailwind orders `p` before `px` before `pt` in its CSS, so the more specific one wins.
  const specificity = (utility: string) =>
    /^p[trbl]-/.test(utility) ? 2 : /^p[xy]-/.test(utility) ? 1 : 0;
  const touching = classes
    .map((raw, index) => ({ index, ...parseClass(raw) }))
    .filter((entry) => entry.variants === variants)
    .map((entry) => ({ ...entry, values: utilityValues(entry.utility, theme) }))
    .filter(
      (entry) =>
        entry.values && Object.keys(entry.values).some((p) => groups.has(p as DesignStyleProperty)),
    )
    .toSorted((a, b) => specificity(a.utility) - specificity(b.utility));
  for (const entry of touching) {
    remove.push(entry.index);
    important ||= entry.important;
    for (const [property, value] of Object.entries(entry.values!)) {
      kept[property as DesignStyleProperty] = value;
    }
  }
  const next: Values = { ...kept };
  for (const property of changed) {
    const value = changes[property];
    if (value === null || value === undefined) delete next[property];
    else next[property] = value;
  }
  // Values another utility set beside the edited ones (`text-sm/6` sets line height) stay.
  const emitted = new Set<DesignStyleProperty>();
  const add: Array<string> = [];
  const push = (utilities: ReadonlyArray<string>) =>
    add.push(...utilities.map((utility) => `${variants}${utility}${important ? "!" : ""}`));
  if ([...groups].some(isPadding)) {
    push(paddingUtilities(next));
    for (const property of PADDING) emitted.add(property);
  }
  if ([...groups].some(isSize)) {
    push(sizeUtilities(next));
    emitted.add("width").add("height");
  }
  for (const [property, value] of Object.entries(next) as Array<[DesignStyleProperty, string]>) {
    if (emitted.has(property)) continue;
    // Tailwind's preflight gives every element a solid border, so a style class is redundant.
    if (property === "border-style" && value === "solid" && !(property in kept)) continue;
    push([utilityFor(property, value)]);
  }
  return { remove: remove.toSorted((a, b) => a - b), add };
}

const KEYWORD_SUFFIX: Readonly<Partial<Record<DesignStyleProperty, Record<string, string>>>> = {
  "flex-direction": {
    row: "row",
    column: "col",
    "row-reverse": "row-reverse",
    "column-reverse": "col-reverse",
  },
  "align-items": {
    "flex-start": "start",
    start: "start",
    center: "center",
    "flex-end": "end",
    end: "end",
    stretch: "stretch",
    baseline: "baseline",
  },
  "justify-content": {
    "flex-start": "start",
    start: "start",
    center: "center",
    "flex-end": "end",
    end: "end",
    "space-between": "between",
    "space-around": "around",
    "space-evenly": "evenly",
    stretch: "stretch",
  },
  "border-style": {
    solid: "solid",
    dashed: "dashed",
    dotted: "dotted",
    double: "double",
    none: "none",
  },
};

/**
 * The class suffix for a value: the token's name when one was picked or matched, a keyword's
 * name, or an arbitrary value (`[13px]`, `[#ff0000]`), which the panel marks as off-system.
 */
export function classSuffix(
  property: DesignStyleProperty,
  value: string,
  token: string | undefined,
): string | null {
  if (token !== undefined) return token;
  if (property === "display")
    return DISPLAY.has(value) ? value : value === "none" ? "hidden" : null;
  const keywords = KEYWORD_SUFFIX[property];
  if (keywords) return keywords[value] ?? null;
  if (property === "border-width" && value === "1px") return "DEFAULT";
  return `[${value.trim().replaceAll(/\s+/g, "_")}]`;
}
