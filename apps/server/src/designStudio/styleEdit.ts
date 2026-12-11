import { DesignStyleChanges } from "@t3tools/contracts";
import { type DefaultTreeAdapterTypes, parse } from "parse5";
import * as Schema from "effect/Schema";

import { hashSource } from "./textEdit.ts";

/**
 * Style edits from Design Studio's inspector. A change is written as inline style on the one
 * element it was made on: the `style` attribute of an HTML screen's element, or the `style`
 * prop of a JSX element (found by the source location React reports in dev). Only the
 * declarations the inspector offers are accepted, so an edit can't inject other markup.
 */

const ClassName = Schema.String.check(Schema.isPattern(/^[\w-]{1,100}$/));

/**
 * Classes to drop from or put back on the element. A utility class that sets a value with
 * `!important` beats inline style, so an edit to that value drops the class.
 */
const ClassChanges = Schema.Struct({
  remove: Schema.Array(ClassName).check(Schema.isMaxLength(20)),
  add: Schema.Array(ClassName).check(Schema.isMaxLength(20)),
});
type ClassChanges = typeof ClassChanges.Type;

/** A style edit on an HTML screen element, named like a text edit by its `data-t3-at` offset. */
export const HtmlStyleEdit = Schema.Struct({
  path: Schema.String,
  at: Schema.Int,
  base: Schema.String,
  style: DesignStyleChanges,
  classes: Schema.optional(ClassChanges),
});
export type HtmlStyleEdit = typeof HtmlStyleEdit.Type;

/** A style edit on a JSX element: where React says it was written, and its tag as a check. */
export const JsxStyleEdit = Schema.Struct({
  path: Schema.String,
  file: Schema.String,
  line: Schema.Int,
  column: Schema.Int,
  tag: Schema.String.check(Schema.isMaxLength(100)),
  style: DesignStyleChanges,
  classes: Schema.optional(ClassChanges),
});
export type JsxStyleEdit = typeof JsxStyleEdit.Type;

/**
 * Why a style edit was refused: the file moved on since the page loaded, the target is gone, its
 * style isn't editable, or its class list isn't plain text (or lacks a class to drop).
 */
export type StyleEditRefusal = "changed" | "not-found" | "unsupported" | "classes";

/** The edited file, plus how far everything after the element moved (for `data-t3-at`). */
export interface StyleEditResult {
  readonly source: string;
  readonly base: string;
  readonly delta: number;
}

/** `padding-top: 8px; color: red` → ordered `[property, value]` pairs. */
const parseDeclarations = (text: string) =>
  text
    .split(";")
    .map((part) => {
      const colon = part.indexOf(":");
      return colon === -1
        ? null
        : ([part.slice(0, colon).trim().toLowerCase(), part.slice(colon + 1).trim()] as const);
    })
    .filter((pair): pair is readonly [string, string] => pair !== null && pair[0] !== "");

/** Set or remove declarations, keeping the others and their order. */
function mergeDeclarations(
  current: ReadonlyArray<readonly [string, string]>,
  changes: DesignStyleChanges,
) {
  const next = new Map(current);
  for (const [property, value] of Object.entries(changes)) {
    if (value === null) next.delete(property);
    else next.set(property, value);
  }
  return [...next];
}

/** The class list with the changes made; null when a class to drop isn't in it. */
function changeClassList(value: string, changes: ClassChanges): string | null {
  const names = value.split(/\s+/).filter(Boolean);
  if (!changes.remove.every((name) => names.includes(name))) return null;
  const kept = names.filter((name) => !changes.remove.includes(name));
  return [...kept, ...changes.add.filter((name) => !kept.includes(name))].join(" ");
}

const hasClassChanges = (changes: ClassChanges | undefined): changes is ClassChanges =>
  changes !== undefined && changes.remove.length + changes.add.length > 0;

type Element = DefaultTreeAdapterTypes.Element;

function findElementAt(source: string, at: number): Element | null {
  let found: Element | null = null;
  const visit = (node: DefaultTreeAdapterTypes.ParentNode) => {
    for (const child of node.childNodes) {
      if (found) return;
      if (!("tagName" in child)) continue;
      if (child.sourceCodeLocation?.startTag?.startOffset === at) {
        found = child;
        return;
      }
      visit(
        child.tagName === "template" ? (child as DefaultTreeAdapterTypes.Template).content : child,
      );
    }
  };
  visit(parse(source, { sourceCodeLocationInfo: true }));
  return found;
}

/** The HTML screen with the element's `style` attribute updated (added when missing). */
export function applyHtmlStyleEdit(
  original: string,
  edit: Pick<HtmlStyleEdit, "at" | "base" | "style" | "classes">,
): StyleEditResult | StyleEditRefusal {
  if (hashSource(original) !== edit.base) return "changed";
  const source = hasClassChanges(edit.classes)
    ? applyHtmlClassChanges(original, edit.at, edit.classes)
    : original;
  if (source === "not-found" || source === "classes") return source;
  const element = findElementAt(source, edit.at);
  if (!element) return "not-found";
  const current = element.attrs.find((attribute) => attribute.name === "style")?.value ?? "";
  const declarations = mergeDeclarations(parseDeclarations(current), edit.style);
  const value = declarations.map(([property, v]) => `${property}: ${v}`).join("; ");
  const attribute = value === "" ? "" : `style="${value.replaceAll('"', "&quot;")}"`;
  const location = element.sourceCodeLocation?.attrs?.["style"];
  let next: string;
  if (location) {
    // Drop the space before the attribute too when it goes away.
    const from = attribute === "" ? location.startOffset - 1 : location.startOffset;
    next = source.slice(0, from) + attribute + source.slice(location.endOffset);
  } else {
    if (attribute === "") {
      return { source, base: hashSource(source), delta: source.length - original.length };
    }
    // Right after `<tag`, the same place `data-t3-at` is served.
    const offset = edit.at + 1 + element.tagName.length;
    next = `${source.slice(0, offset)} ${attribute}${source.slice(offset)}`;
  }
  return { source: next, base: hashSource(next), delta: next.length - original.length };
}

function applyHtmlClassChanges(source: string, at: number, changes: ClassChanges) {
  const element = findElementAt(source, at);
  if (!element) return "not-found";
  const current = element.attrs.find((attribute) => attribute.name === "class");
  const next = changeClassList(current?.value ?? "", changes);
  if (next === null) return "classes";
  const attribute = next === "" ? "" : `class="${next}"`;
  const location = element.sourceCodeLocation?.attrs?.["class"];
  if (location) {
    const from = attribute === "" ? location.startOffset - 1 : location.startOffset;
    return source.slice(0, from) + attribute + source.slice(location.endOffset);
  }
  if (attribute === "") return source;
  const offset = at + 1 + element.tagName.length;
  return `${source.slice(0, offset)} ${attribute}${source.slice(offset)}`;
}

/** `padding-top` → `paddingTop`, the key React's style object uses. */
const camelCase = (property: string) =>
  property.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());

/** Offset of a 1-based line and column, as React's `_debugSource` reports them. */
const offsetOf = (source: string, line: number, column: number) => {
  let offset = 0;
  for (let current = 1; current < line; current += 1) {
    const newline = source.indexOf("\n", offset);
    if (newline === -1) return -1;
    offset = newline + 1;
  }
  return offset + column - 1;
};

const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);

/** One past the end of the string or template literal at `open`; -1 when it never closes. */
function literalEnd(text: string, open: number): number {
  const quote = text[open];
  let index = open + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") index += 2;
    else if (char === quote) return index + 1;
    else if (quote === "`" && char === "$" && text[index + 1] === "{") {
      index = skipBalanced(text, index + 1);
      if (index === -1) return -1;
    } else index += 1;
  }
  return -1;
}

const CLOSERS: Readonly<Record<string, string>> = { "{": "}", "(": ")", "[": "]" };
const isQuote = (char: string | undefined) => char === '"' || char === "'" || char === "`";

/**
 * One past the closing bracket of the balanced expression at `open` (a `{`, `(` or `[`).
 * Skips strings, template literals and comments; -1 when it never closes.
 */
function skipBalanced(text: string, open: number): number {
  const stack: Array<string> = [];
  let index = open;
  while (index < text.length) {
    const char = text[index]!;
    if (isQuote(char)) {
      index = literalEnd(text, index);
      if (index === -1) return -1;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      index = text.indexOf("\n", index);
      if (index === -1) return -1;
    } else if (char === "/" && text[index + 1] === "*") {
      index = text.indexOf("*/", index + 2) + 1;
      if (index === 0) return -1;
    } else if (char in CLOSERS) {
      stack.push(CLOSERS[char]!);
    } else if (char === stack.at(-1)) {
      stack.pop();
      if (stack.length === 0) return index + 1;
    }
    index += 1;
  }
  return -1;
}

interface JsxAttribute {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  /** The expression inside `{…}`, or null for a string value or a bare attribute. */
  readonly expression: { readonly start: number; readonly end: number } | null;
}

/** The opening tag at `open` (its `<`): its name, attributes, and where the name ends. */
function readOpeningTag(source: string, open: number) {
  if (source[open] !== "<") return null;
  const name = /^[A-Za-z_$][\w$.:-]*/.exec(source.slice(open + 1))?.[0];
  if (!name) return null;
  const nameEnd = open + 1 + name.length;
  const attributes: Array<JsxAttribute> = [];
  let index = nameEnd;
  while (index < source.length) {
    while (isSpace(source[index])) index += 1;
    const char = source[index];
    if (char === ">" || (char === "/" && source[index + 1] === ">")) {
      return { name, nameEnd, attributes };
    }
    if (char === "/" && (source[index + 1] === "/" || source[index + 1] === "*")) {
      index =
        source[index + 1] === "/"
          ? source.indexOf("\n", index)
          : source.indexOf("*/", index + 2) + 2;
      if (index < 2) return null;
      continue;
    }
    if (char === "{") {
      // A spread: `{...props}`.
      const end = skipBalanced(source, index);
      if (end === -1) return null;
      index = end;
      continue;
    }
    const attribute = /^[A-Za-z_$][\w$.:-]*/.exec(source.slice(index))?.[0];
    if (!attribute) return null;
    const start = index;
    index += attribute.length;
    let lookahead = index;
    while (isSpace(source[lookahead])) lookahead += 1;
    if (source[lookahead] !== "=") {
      attributes.push({ name: attribute, start, end: index, expression: null });
      continue;
    }
    index = lookahead + 1;
    while (isSpace(source[index])) index += 1;
    const quote = source[index];
    if (quote === '"' || quote === "'") {
      const close = source.indexOf(quote, index + 1);
      if (close === -1) return null;
      index = close + 1;
      attributes.push({ name: attribute, start, end: index, expression: null });
    } else if (quote === "{") {
      const end = skipBalanced(source, index);
      if (end === -1) return null;
      attributes.push({
        name: attribute,
        start,
        end,
        expression: { start: index + 1, end: end - 1 },
      });
      index = end;
    } else {
      return null;
    }
  }
  return null;
}

/** The top-level entries of an object literal's body, as trimmed source text. */
function objectEntries(body: string): Array<string> | null {
  const entries: Array<string> = [];
  let start = 0;
  let index = 0;
  while (index <= body.length) {
    const char = body[index];
    if (char !== undefined && (char in CLOSERS || isQuote(char))) {
      index = char in CLOSERS ? skipBalanced(body, index) : literalEnd(body, index);
      if (index === -1) return null;
      continue;
    }
    if (char === "," || index === body.length) {
      const entry = body.slice(start, index).trim();
      if (entry !== "") entries.push(entry);
      start = index + 1;
    }
    index += 1;
  }
  return entries;
}

/**
 * The opening tag's `className` changed, when it is plain text: `className="a b"` or
 * `className={"a b"}`. Anything computed (`clsx(…)`, a template) is refused.
 */
function applyJsxClassChanges(
  source: string,
  tag: NonNullable<ReturnType<typeof readOpeningTag>>,
  changes: ClassChanges,
): string | "classes" {
  const attribute = tag.attributes.find((candidate) => candidate.name === "className");
  if (!attribute) {
    const next = changeClassList("", changes);
    if (next === null) return "classes";
    return next === ""
      ? source
      : `${source.slice(0, tag.nameEnd)} className="${next}"${source.slice(tag.nameEnd)}`;
  }
  const text = attribute.expression
    ? source.slice(attribute.expression.start, attribute.expression.end).trim()
    : source.slice(source.indexOf("=", attribute.start) + 1, attribute.end).trim();
  const literal = /^(["'])([\w\s-]*)\1$/.exec(text);
  if (!literal) return "classes";
  const next = changeClassList(literal[2]!, changes);
  if (next === null) return "classes";
  const replacement = next === "" ? "" : `className="${next}"`;
  const from =
    replacement === "" && isSpace(source[attribute.start - 1])
      ? attribute.start - 1
      : attribute.start;
  return source.slice(0, from) + replacement + source.slice(attribute.end);
}

/** The key an object entry sets: `paddingTop: 1`, `"paddingTop": 1`, or shorthand `paddingTop`. */
const entryKey = (entry: string) =>
  /^(?:["']([\w-]+)["']|([A-Za-z_$][\w$]*))\s*(?::|$)/.exec(entry)?.slice(1).find(Boolean) ?? null;

/**
 * The JSX element at `line`/`column` with its `style` prop updated. An object literal keeps its
 * other entries; any other expression is spread into a new object; no prop adds one.
 */
export function applyJsxStyleEdit(
  original: string,
  edit: Pick<JsxStyleEdit, "line" | "column" | "tag" | "style" | "classes">,
): string | StyleEditRefusal {
  const open = offsetOf(original, edit.line, edit.column);
  const found = open < 0 ? null : readOpeningTag(original, open);
  if (!found) return "changed";
  if (found.name.toLowerCase() !== edit.tag.toLowerCase()) return "changed";
  const source = hasClassChanges(edit.classes)
    ? applyJsxClassChanges(original, found, edit.classes)
    : original;
  if (source === "classes") return source;
  // The class change is after the tag name, so the tag still starts at `open`.
  const tag = readOpeningTag(source, open);
  if (!tag) return "changed";
  const changes = Object.entries(edit.style).map(
    ([property, value]) => [camelCase(property), value] as const,
  );
  const written = (key: string, value: string) => `${key}: ${JSON.stringify(value)}`;
  const style = tag.attributes.find((attribute) => attribute.name === "style");
  if (!style) {
    const entries = changes.flatMap(([key, value]) =>
      value === null ? [] : [written(key, value)],
    );
    if (entries.length === 0) return source;
    return `${source.slice(0, tag.nameEnd)} style={{ ${entries.join(", ")} }}${source.slice(tag.nameEnd)}`;
  }
  if (!style.expression) return "unsupported";
  const expression = source.slice(style.expression.start, style.expression.end);
  const trimmed = expression.trim();
  const isObject = trimmed.startsWith("{") && skipBalanced(trimmed, 0) === trimmed.length;
  const current = isObject ? objectEntries(trimmed.slice(1, -1)) : [`...${trimmed}`];
  if (current === null) return "unsupported";
  const next = [...current];
  for (const [key, value] of changes) {
    const index = next.findIndex((entry) => entryKey(entry) === key);
    if (value === null) {
      if (index !== -1) next.splice(index, 1);
    } else if (index === -1) next.push(written(key, value));
    else next[index] = written(key, value);
  }
  // Keep a multi-line object multi-line, indented like its first entry.
  const multiline = isObject && trimmed.includes("\n");
  const lineStart = source.lastIndexOf("\n", style.start) + 1;
  const closeIndent = /^\s*/.exec(source.slice(lineStart))![0];
  const entryIndent = multiline ? (/\n([ \t]*)\S/.exec(trimmed)?.[1] ?? `${closeIndent}  `) : "";
  const body =
    next.length === 0
      ? "{}"
      : multiline
        ? `{\n${next.map((entry) => `${entryIndent}${entry},`).join("\n")}\n${closeIndent}}`
        : `{ ${next.join(", ")} }`;
  const replacement = next.length === 0 ? "" : `style={${body}}`;
  // Removing the whole prop takes the space before it too.
  const from =
    replacement === "" && isSpace(source[style.start - 1]) ? style.start - 1 : style.start;
  return source.slice(0, from) + replacement + source.slice(style.end);
}
