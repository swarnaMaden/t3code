import { describe, expect, it } from "@effect/vitest";

import {
  annotateScreen,
  applyTextEdit,
  findSourceText,
  hashSource,
  replaceSourceText,
} from "./textEdit.ts";

const SCREEN = `<!doctype html>
<html>
<head><title>Menu</title></head>
<body>
  <main data-screen="menu">
    <h1 class="title">Our &amp; menu</h1>
    <button data-go="confirm">
      Add to order
    </button>
    <p>Mixed <b>bold</b></p>
    <img src="a.png" />
  </main>
</body>
</html>`;

/** The offset the served page would carry for the first element with this tag. */
const offsetOf = (tag: string) => SCREEN.indexOf(`<${tag}`);

describe("annotateScreen", () => {
  it("marks each source element with its offset and appends the editor with the file hash", () => {
    const served = annotateScreen(SCREEN, "/__studio/edit.js");
    expect(served).toContain(`<h1 data-t3-at="${offsetOf("h1")}" class="title">`);
    expect(served).toContain(`<img data-t3-at="${offsetOf("img")}" src="a.png" />`);
    expect(served).toContain(
      `<script src="/__studio/edit.js" data-base="${hashSource(SCREEN)}"></script>`,
    );
    // Only attributes are added: removing them gives the source back.
    expect(served.replace(/ data-t3-at="\d+"/g, "").startsWith(SCREEN)).toBe(true);
  });
});

describe("applyTextEdit", () => {
  const base = hashSource(SCREEN);

  it("replaces only the element's text, keeping the whitespace around it", () => {
    const next = applyTextEdit(SCREEN, { at: offsetOf("button"), base, text: " Add to cart " });
    expect(next).toBe(SCREEN.replace("Add to order", "Add to cart"));
  });

  it("escapes markup in the new text", () => {
    const next = applyTextEdit(SCREEN, { at: offsetOf("h1"), base, text: "Tea & <cake>" });
    expect(next).toBe(SCREEN.replace("Our &amp; menu", "Tea &amp; &lt;cake&gt;"));
  });

  it("refuses when the file changed since the page loaded", () => {
    expect(applyTextEdit(`${SCREEN} `, { at: offsetOf("h1"), base, text: "x" })).toBe("changed");
  });

  it("refuses elements that hold more than text, have no end tag, or are not elements", () => {
    expect(applyTextEdit(SCREEN, { at: offsetOf("p"), base, text: "x" })).toBe("not-text");
    expect(applyTextEdit(SCREEN, { at: offsetOf("img"), base, text: "x" })).toBe("not-text");
    expect(applyTextEdit(SCREEN, { at: offsetOf("title"), base, text: "x" })).toBe("not-text");
    expect(applyTextEdit(SCREEN, { at: offsetOf("h1") + 1, base, text: "x" })).toBe("not-text");
  });
});

describe("app page text in JSX source", () => {
  const PAGE = `export function Overview() {
  return (
    <Callout title={\`Days need a request\`}>
      <p>
        Request by Friday, or the
        first one becomes LWOP.
      </p>
      <Button label="Request" data-go="request" />
      <span>Request</span>
      <b>{count} Request</b>
    </Callout>
  );
}`;

  const edit = (from: string, text: string) => {
    const found = findSourceText(PAGE, from);
    expect(found).toHaveLength(1);
    return replaceSourceText(PAGE, found[0]!, text);
  };

  it("finds a whole text run across folded lines, or a whole string literal, and nothing partial", () => {
    expect(edit("Request by Friday, or the first one becomes LWOP.", "Ask by Friday.")).toContain(
      "<p>\n        Ask by Friday.\n      </p>",
    );
    expect(findSourceText(PAGE, "Request")).toHaveLength(3);
    expect(findSourceText(PAGE, "Request by Friday")).toHaveLength(0);
  });

  it("escapes the new text for where it is written", () => {
    expect(edit("Days need a request", "Pay `${x}` now")).toContain(
      "title={`Pay \\`\\${x}\\` now`}",
    );
    expect(edit("Request by Friday, or the first one becomes LWOP.", "a < b")).toContain(
      '<p>\n        {"a < b"}\n      </p>',
    );
  });
});
