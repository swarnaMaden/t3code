import { describe, expect, it } from "@effect/vitest";

import { findSourceText, replaceSourceText } from "./textEdit.ts";

describe("screen text in JSX source", () => {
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
