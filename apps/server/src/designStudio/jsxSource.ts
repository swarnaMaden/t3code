import { parse } from "@babel/parser";
import type * as Babel from "@babel/types";

import { type ClassChanges, type ClassTheme, planClassEdit } from "./tailwindClasses.ts";

/**
 * Edits at an exact place in a JSX file: the element the screen's `data-t3-src` (or a component
 * instance's source) names by line and column. Parsed with Babel; every change is a splice of
 * the original text, so the rest of the file keeps its formatting.
 */

export const parseJsx = (source: string): Babel.File | null => {
  try {
    return parse(source, {
      sourceType: "module",
      plugins: ["jsx", "typescript"],
      errorRecovery: true,
    });
  } catch {
    return null;
  }
};

const isNode = (value: unknown): value is Babel.Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { type?: unknown }).type === "string";

/** Every node under `root`, depth first; `visit` returning true stops the walk. */
function walk(root: Babel.Node, visit: (node: Babel.Node) => boolean | void): boolean {
  if (visit(root)) return true;
  for (const key of Object.keys(root)) {
    if (key === "loc" || key === "leadingComments" || key === "trailingComments") continue;
    const value = (root as unknown as Record<string, unknown>)[key];
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item) && walk(item, visit)) return true;
    } else if (isNode(value) && walk(value, visit)) return true;
  }
  return false;
}

/** The element whose `<` is at 1-based `line` and `column`, as the JSX dev runtime reports it. */
export function elementAt(ast: Babel.File, line: number, column: number): Babel.JSXElement | null {
  let found: Babel.JSXElement | null = null;
  walk(ast.program, (node) => {
    const start = node.loc?.start;
    if (start && (start.line > line || node.loc!.end.line < line)) return false;
    if (node.type === "JSXElement" && start?.line === line && start.column === column - 1) {
      found = node;
      return true;
    }
    return false;
  });
  return found;
}

/** `div`, `Button`, `Card.Header`. */
export function elementName(element: Babel.JSXElement): string {
  const name = (node: Babel.JSXOpeningElement["name"]): string => {
    if (node.type === "JSXIdentifier") return node.name;
    if (node.type === "JSXNamespacedName") return `${node.namespace.name}:${node.name.name}`;
    return `${name(node.object)}.${node.property.name}`;
  };
  return name(element.openingElement.name);
}

/** A stretch of class text in the source that always applies: a string, or a literal argument. */
interface Segment {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const CLASS_HELPERS = new Set([
  "cn",
  "clsx",
  "cx",
  "classnames",
  "classNames",
  "twMerge",
  "twJoin",
  "tw",
]);

const literalSegment = (node: Babel.Node): Segment | null => {
  if (node.type === "StringLiteral") {
    return { start: node.start! + 1, end: node.end! - 1, text: node.value };
  }
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    const quasi = node.quasis[0]!;
    return { start: quasi.start!, end: quasi.end!, text: quasi.value.raw };
  }
  return null;
};

/** Where `className`'s classes are written, and where new ones go when none are. */
type ClassSite =
  | { readonly kind: "missing"; readonly insertAt: number }
  | {
      readonly kind: "segments";
      readonly segments: ReadonlyArray<Segment>;
      readonly insertArg: number | null;
    }
  | { readonly kind: "expression"; readonly start: number; readonly end: number };

function classSite(element: Babel.JSXElement): ClassSite {
  const opening = element.openingElement;
  const attribute = opening.attributes.find(
    (candidate): candidate is Babel.JSXAttribute =>
      candidate.type === "JSXAttribute" && candidate.name.name === "className",
  );
  if (!attribute)
    return {
      kind: "missing",
      insertAt: (opening.typeArguments ?? opening.typeParameters ?? opening.name).end!,
    };
  const value = attribute.value;
  if (value?.type === "StringLiteral") {
    return { kind: "segments", segments: [literalSegment(value)!], insertArg: null };
  }
  if (value?.type !== "JSXExpressionContainer" || value.expression.type === "JSXEmptyExpression") {
    return { kind: "expression", start: attribute.start!, end: attribute.end! };
  }
  const expression = value.expression;
  const own = literalSegment(expression);
  if (own) return { kind: "segments", segments: [own], insertArg: null };
  if (expression.type === "TemplateLiteral") {
    // Only whole words inside the literal parts; `px-${n}` stays as written.
    const segments = expression.quasis.map((quasi) => ({
      start: quasi.start!,
      end: quasi.end!,
      text: quasi.value.raw,
    }));
    return { kind: "segments", segments, insertArg: null };
  }
  if (
    expression.type === "CallExpression" &&
    expression.callee.type === "Identifier" &&
    CLASS_HELPERS.has(expression.callee.name)
  ) {
    const segments = expression.arguments.flatMap((argument) => {
      const segment = literalSegment(argument);
      return segment ? [segment] : [];
    });
    // New classes go before a trailing `className` from props, so the caller can still override.
    const last = expression.arguments.at(-1);
    const passesClassName =
      last !== undefined &&
      ((last.type === "Identifier" && last.name === "className") ||
        (last.type === "MemberExpression" &&
          last.property.type === "Identifier" &&
          last.property.name === "className"));
    const insertArg = passesClassName
      ? last.start!
      : (expression.arguments.at(-1)?.end ?? expression.callee.end! + 1);
    return { kind: "segments", segments, insertArg: segments.length > 0 ? null : insertArg };
  }
  return { kind: "expression", start: expression.start!, end: expression.end! };
}

/** Words in a segment that are whole: not glued to a `${…}` at either end of a template part. */
function words(segment: Segment, source: string) {
  const out: Array<{ readonly start: number; readonly end: number; readonly text: string }> = [];
  const raw = source.slice(segment.start, segment.end);
  for (const match of raw.matchAll(/\S+/g)) {
    const start = segment.start + match.index;
    const end = start + match[0].length;
    const gluedBefore = match.index === 0 && source[segment.start - 1] === "}";
    const gluedAfter = end === segment.end && source.slice(end, end + 2) === "${";
    if (!gluedBefore && !gluedAfter) out.push({ start, end, text: match[0] });
  }
  return out;
}

/** Applies splices (non-overlapping ranges) from last to first. */
function splice(
  source: string,
  edits: ReadonlyArray<{ readonly start: number; readonly end: number; readonly text: string }>,
): string {
  let out = source;
  for (const edit of edits.toSorted((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

/** The file imports or declares `name`, so a new `cn(…)` call can use it. */
const hasBinding = (source: string, name: string) =>
  new RegExp(`(import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}|(const|function|let)\\s+${name}\\b)`).test(
    source,
  );

/**
 * The element's `className` with a Tailwind edit made at `variants` (`""` at rest, `hover:`).
 * A string is edited in place; in `cn(…)`/`clsx(…)` only the literal arguments are; anything
 * else is kept whole and the new classes are added beside it.
 */
export function editElementClasses(
  source: string,
  element: Babel.JSXElement,
  edit: {
    readonly changes: ClassChanges;
    readonly variants: (classes: ReadonlyArray<string>) => string;
    readonly theme: ClassTheme;
  },
): string {
  const site = classSite(element);
  if (site.kind === "missing") {
    const { add } = planClassEdit([], edit.changes, edit.variants([]), edit.theme);
    return add.length === 0
      ? source
      : splice(source, [
          { start: site.insertAt, end: site.insertAt, text: ` className="${add.join(" ")}"` },
        ]);
  }
  if (site.kind === "expression") {
    const { add } = planClassEdit([], edit.changes, edit.variants([]), edit.theme);
    if (add.length === 0) return source;
    const expression = source.slice(site.start, site.end);
    const helper = ["cn", "clsx"].find((name) => hasBinding(source, name));
    const wrapped = helper
      ? `${helper}(${expression}, "${add.join(" ")}")`
      : `\`\${${expression} ?? ""} ${add.join(" ")}\``;
    const isAttribute = expression.startsWith("className");
    return splice(source, [
      { start: site.start, end: site.end, text: isAttribute ? `className={${wrapped}}` : wrapped },
    ]);
  }
  const all = site.segments.flatMap((segment) =>
    words(segment, source).map((word) => ({ ...word, segment })),
  );
  const names = all.map((word) => word.text);
  const { remove, add } = planClassEdit(names, edit.changes, edit.variants(names), edit.theme);
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const text = add.join(" ");
  remove.forEach((index, position) => {
    const word = all[index]!;
    // The first replaced class makes room for the new ones, in its place.
    if (position === 0 && add.length > 0) {
      edits.push({ start: word.start, end: word.end, text });
      return;
    }
    // Take one space with the word so no double space is left behind.
    const before = source[word.start - 1] === " " && word.start - 1 >= word.segment.start;
    const after = source[word.end] === " " && word.end < word.segment.end;
    edits.push({
      start: before && !after ? word.start - 1 : word.start,
      end: after ? word.end + 1 : word.end,
      text: "",
    });
  });
  if (add.length > 0 && remove.length === 0) {
    if (site.insertArg !== null) {
      const at = site.insertArg;
      const isBeforeArg = /[\w.]/.test(source[at] ?? "");
      edits.push({ start: at, end: at, text: isBeforeArg ? `"${text}", ` : `, "${text}"` });
    } else {
      const segment = site.segments[0]!;
      const empty = segment.text.trim() === "";
      const end = source.slice(segment.start, segment.end).trimEnd().length + segment.start;
      edits.push({ start: end, end, text: empty ? text : ` ${text}` });
    }
  }
  // Two removed neighbours may both claim the space between them.
  const merged: typeof edits = [];
  for (const next of edits.toSorted((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && next.start < last.end) {
      merged[merged.length - 1] = {
        ...last,
        end: Math.max(last.end, next.end),
        text: last.text + next.text,
      };
    } else merged.push(next);
  }
  return splice(source, merged);
}

const normalize = (text: string) => text.trim().replaceAll(/\s+/g, " ");

/**
 * Where `text` is written as a direct child of the element: a JSX text run, or a string in
 * `{"…"}`. Null when the element's text comes from elsewhere (a prop, data, a translation).
 */
export function childTextAt(
  element: Babel.JSXElement,
  text: string,
): { readonly start: number; readonly end: number; readonly quote: string | null } | null {
  const wanted = normalize(text);
  for (const child of element.children) {
    if (child.type === "JSXText" && normalize(child.value) === wanted) {
      const lead = child.value.length - child.value.trimStart().length;
      const trail = child.value.length - child.value.trimEnd().length;
      return { start: child.start! + lead, end: child.end! - trail, quote: null };
    }
    if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type === "StringLiteral" &&
      normalize(child.expression.value) === wanted
    ) {
      const quote = child.expression.extra?.raw ? String(child.expression.extra.raw)[0]! : '"';
      return { start: child.expression.start! + 1, end: child.expression.end! - 1, quote };
    }
  }
  return null;
}
