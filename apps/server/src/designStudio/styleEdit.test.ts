import { describe, expect, it } from "@effect/vitest";

import { applyHtmlStyleEdit, applyJsxStyleEdit } from "./styleEdit.ts";
import { hashSource } from "./textEdit.ts";

const SCREEN = `<main data-screen="menu">
  <section class="card">Hi</section>
  <p style="color: red; padding-top: 4px">Text</p>
</main>`;

describe("applyHtmlStyleEdit", () => {
  const base = hashSource(SCREEN);
  const at = (tag: string) => SCREEN.indexOf(`<${tag}`);

  it("adds a style attribute and reports how far later offsets moved", () => {
    const result = applyHtmlStyleEdit(SCREEN, {
      at: at("section"),
      base,
      style: { "padding-top": "var(--space-4)" },
    });
    if (typeof result === "string") throw new Error(result);
    expect(result.source).toContain(`<section style="padding-top: var(--space-4)" class="card">`);
    expect(result.delta).toBe(result.source.length - SCREEN.length);
    expect(result.base).toBe(hashSource(result.source));
  });

  it("sets and removes declarations, keeping the others in order", () => {
    const result = applyHtmlStyleEdit(SCREEN, {
      at: at("p"),
      base,
      style: { color: null, "padding-top": "8px", gap: "4px" },
    });
    if (typeof result === "string") throw new Error(result);
    expect(result.source).toContain(`<p style="padding-top: 8px; gap: 4px">`);
  });

  it("refuses a file that changed since the page loaded", () => {
    expect(applyHtmlStyleEdit(SCREEN, { at: at("p"), base: "stale", style: {} })).toBe("changed");
  });
});

const PAGE = `export function Page() {
  return (
    <Screen data-screen="overview">
      <div className={styles.row} data-x="a > b">
        <h1 style={{ color: "red", padding: 4 }}>Title</h1>
        <p
          style={{
            fontSize: 12,
            color: theme.fg,
          }}
        >
          Body
        </p>
        <span style={base} />
      </div>
    </Screen>
  );
}`;

/** 1-based line and column of the first `<tag`, as React's `_debugSource` reports them. */
const where = (tag: string) => {
  const offset = PAGE.indexOf(`<${tag}`);
  const before = PAGE.slice(0, offset).split("\n");
  return { line: before.length, column: before.at(-1)!.length + 1, tag };
};

describe("applyJsxStyleEdit", () => {
  it("adds a style prop after the tag name, past attributes holding `>`", () => {
    const next = applyJsxStyleEdit(PAGE, { ...where("div"), style: { gap: "12px" } });
    expect(next).toContain(`<div style={{ gap: "12px" }} className={styles.row} data-x="a > b">`);
  });

  it("updates an object literal's entry, adds new keys and removes others", () => {
    const next = applyJsxStyleEdit(PAGE, {
      ...where("h1"),
      style: { color: null, "padding-top": "8px" },
    });
    expect(next).toContain(`<h1 style={{ padding: 4, paddingTop: "8px" }}>`);
  });

  it("keeps a multi-line object multi-line", () => {
    const next = applyJsxStyleEdit(PAGE, { ...where("p"), style: { "font-size": "14px" } });
    expect(next).toContain(`style={{
            fontSize: "14px",
            color: theme.fg,
          }}`);
  });

  it("spreads a style expression into a new object", () => {
    const next = applyJsxStyleEdit(PAGE, { ...where("span"), style: { color: "#fff" } });
    expect(next).toContain(`<span style={{ ...base, color: "#fff" }} />`);
  });

  it("drops the prop when its last entry goes", () => {
    const once = applyJsxStyleEdit(PAGE, { ...where("div"), style: { gap: "12px" } });
    if (typeof once !== "string" || once === "changed") throw new Error(String(once));
    expect(applyJsxStyleEdit(once, { ...where("div"), style: { gap: null } })).toBe(PAGE);
  });

  it("refuses when the location no longer holds that tag", () => {
    expect(applyJsxStyleEdit(PAGE, { ...where("h1"), tag: "p", style: {} })).toBe("changed");
  });
});

describe("utility classes that force a value", () => {
  const CARD = `const Card = () => <div className="panel p-4x" data-slot="card">Hi</div>;`;
  const card = { line: 1, column: CARD.indexOf("<div") + 1, tag: "div" };

  it("drops the class and writes its values inline, and puts it back on undo", () => {
    const next = applyJsxStyleEdit(CARD, {
      ...card,
      style: { "padding-top": "32px", "padding-right": "16px" },
      classes: { remove: ["p-4x"], add: [] },
    });
    expect(next).toBe(
      `const Card = () => <div style={{ paddingTop: "32px", paddingRight: "16px" }} className="panel" data-slot="card">Hi</div>;`,
    );
    if (typeof next !== "string") throw new Error(next);
    const undone = applyJsxStyleEdit(next, {
      ...card,
      style: { "padding-top": null, "padding-right": null },
      classes: { remove: [], add: ["p-4x"] },
    });
    expect(undone).toBe(CARD);
  });

  it("refuses a computed class list", () => {
    const offset = PAGE.indexOf("<div");
    const before = PAGE.slice(0, offset).split("\n");
    const div = { line: before.length, column: before.at(-1)!.length + 1, tag: "div" };
    expect(
      applyJsxStyleEdit(PAGE, {
        ...div,
        style: { gap: "8px" },
        classes: { remove: ["row"], add: [] },
      }),
    ).toBe("classes");
  });

  it("drops the class from an HTML screen", () => {
    const result = applyHtmlStyleEdit(SCREEN, {
      at: SCREEN.indexOf("<section"),
      base: hashSource(SCREEN),
      style: { "border-radius": "12px" },
      classes: { remove: ["card"], add: [] },
    });
    if (typeof result === "string") throw new Error(result);
    expect(result.source).toContain(`<section style="border-radius: 12px">Hi</section>`);
    expect(result.delta).toBe(result.source.length - SCREEN.length);
  });
});
