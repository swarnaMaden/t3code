// @effect-diagnostics nodeBuiltinImport:off - a short content hash for a file the site just read.
import * as NodeCrypto from "node:crypto";

import { type DefaultTreeAdapterTypes, parse } from "parse5";
import * as Schema from "effect/Schema";

/**
 * Text edits in Design Studio's edit mode. The site serves a screen with `data-t3-at="<offset>"`
 * on every element written in its source, and the file's hash. An edit names an element by that
 * offset and replaces only the text between its tags, so the rest of the file is never rewritten.
 */

export const TextEdit = Schema.Struct({
  /** URL path of the screen, e.g. `/design/journeys/x/list.html`. */
  path: Schema.String,
  /** Source offset of the element's start tag, from `data-t3-at`. */
  at: Schema.Int,
  /** Hash of the file the page was served from. */
  base: Schema.String,
  text: Schema.String.check(Schema.isMaxLength(10_000)),
});
export type TextEdit = typeof TextEdit.Type;

/** Why an edit was refused: the file changed since the page loaded, or the element can't take it. */
export type TextEditRefusal = "changed" | "not-text";

const AT_ATTRIBUTE = "data-t3-at";
/** Tags whose content is not text a designer edits. */
const NOT_TEXT = new Set(["script", "style", "template", "textarea", "title", "noscript"]);

export const hashSource = (source: string) =>
  NodeCrypto.createHash("sha256").update(source).digest("hex").slice(0, 16);

type Element = DefaultTreeAdapterTypes.Element;

/** Every element that has a start tag in the source, in document order. */
function sourceElements(source: string): Element[] {
  const found: Element[] = [];
  const visit = (node: DefaultTreeAdapterTypes.ParentNode) => {
    for (const child of node.childNodes) {
      if (!("tagName" in child)) continue;
      if (child.sourceCodeLocation?.startTag) found.push(child);
      visit(
        child.tagName === "template" ? (child as DefaultTreeAdapterTypes.Template).content : child,
      );
    }
  };
  visit(parse(source, { sourceCodeLocationInfo: true }));
  return found;
}

/**
 * The screen as served in edit mode: `data-t3-at` on each source element, and the editor
 * script, which reads the file's hash from its own tag. A script after `</html>` lands in body.
 */
export function annotateScreen(source: string, editorSrc: string): string {
  const inserts = sourceElements(source).map((element) => {
    const start = element.sourceCodeLocation!.startTag!.startOffset;
    // Right after `<tag`: valid for every start tag, self-closing or not.
    return { offset: start + 1 + element.tagName.length, text: ` ${AT_ATTRIBUTE}="${start}"` };
  });
  let out = source;
  for (const insert of inserts.toReversed()) {
    out = out.slice(0, insert.offset) + insert.text + out.slice(insert.offset);
  }
  return `${out}\n<script src="${editorSrc}" data-base="${hashSource(source)}"></script>\n`;
}

const escapeText = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * The file with one element's text replaced, keeping the whitespace around it. Refuses when the
 * file is not the one the page was served from, or the element holds anything but text.
 */
export function applyTextEdit(
  source: string,
  edit: Pick<TextEdit, "at" | "base" | "text">,
): string | TextEditRefusal {
  if (hashSource(source) !== edit.base) return "changed";
  const element = sourceElements(source).find(
    (candidate) => candidate.sourceCodeLocation!.startTag!.startOffset === edit.at,
  );
  const location = element?.sourceCodeLocation;
  if (
    !element ||
    !location?.startTag ||
    !location.endTag ||
    NOT_TEXT.has(element.tagName) ||
    element.childNodes.length === 0 ||
    !element.childNodes.every((child) => child.nodeName === "#text")
  ) {
    return "not-text";
  }
  const from = location.startTag.endOffset;
  const to = location.endTag.startOffset;
  const current = source.slice(from, to);
  const lead = /^\s*/.exec(current)![0];
  const trail = current.length > lead.length ? /\s*$/.exec(current)![0] : "";
  return source.slice(0, from) + lead + escapeText(edit.text.trim()) + trail + source.slice(to);
}
