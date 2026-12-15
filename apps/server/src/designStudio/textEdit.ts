import * as Schema from "effect/Schema";

/**
 * Text edits in Design Studio's edit mode: the designer clicks text on a screen and types. The
 * text is changed where the element is written; without a location it is looked up in the
 * screen's JSX source and replaced only where it is written whole.
 */
const Location = Schema.Struct({
  file: Schema.String.check(Schema.isMaxLength(2000)),
  line: Schema.Int,
  column: Schema.Int,
});

export const TextEdit = Schema.Struct({
  /** URL path of the screen, e.g. `/prototype/remote-work/overview`. */
  path: Schema.String,
  /** The text as the page showed it. */
  from: Schema.String.check(Schema.isMaxLength(10_000)),
  text: Schema.String.check(Schema.isMaxLength(10_000)),
  /** Where the element is written (`data-t3-src`); its own text is changed there first. */
  at: Schema.optional(Schema.NullOr(Location)),
  /** The component use it stands for, whose children may hold the text (`<Button>Save</Button>`). */
  instance: Schema.optional(Schema.NullOr(Location)),
});
export type TextEdit = typeof TextEdit.Type;

/** Where a text sits in JSX/TS source: a whole JSX text run, or a whole string literal (`quote`). */
export interface SourceText {
  readonly start: number;
  readonly end: number;
  readonly quote: string | null;
}

const QUOTES = ["'", '"', "`"];
const escapeRegExp = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Every place `text` is written whole in the source. Whitespace may differ, since JSX folds a
 * text run's line breaks into spaces; text built from expressions or translations isn't found.
 */
export function findSourceText(source: string, text: string): SourceText[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const found: SourceText[] = [];
  for (const match of source.matchAll(new RegExp(words.map(escapeRegExp).join("\\s+"), "g"))) {
    const start = match.index;
    const end = start + match[0].length;
    const quote = source[start - 1] ?? "";
    if (QUOTES.includes(quote) && source[end] === quote) {
      found.push({ start, end, quote });
      continue;
    }
    const before = source.slice(0, start).trimEnd().at(-1);
    const after = source.slice(end).trimStart()[0];
    if ((before === ">" || before === "}") && (after === "<" || after === "{")) {
      found.push({ start, end, quote: null });
    }
  }
  return found;
}

const escapeLiteral = (text: string, quote: string) => {
  const escaped = text.replaceAll("\\", "\\\\").replaceAll(quote, `\\${quote}`);
  return quote === "`" ? escaped.replaceAll("${", "\\${") : escaped;
};

/** The source with the text at `at` replaced, escaped for the string literal or JSX it sits in. */
export function replaceSourceText(source: string, at: SourceText, text: string): string {
  const flat = text.trim().replaceAll(/\s+/g, " ");
  const written =
    at.quote !== null
      ? escapeLiteral(flat, at.quote)
      : /[{}<>]/.test(flat)
        ? `{${JSON.stringify(flat)}}`
        : flat;
  return source.slice(0, at.start) + written + source.slice(at.end);
}
