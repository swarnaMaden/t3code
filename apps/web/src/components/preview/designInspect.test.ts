import { describe, expect, it } from "vite-plus/test";

import { tokenKind, tokenOf, tokensFor } from "./designInspect";

const css = (name: string, value: string) => ({ name, value, css: true });
const file = (name: string, value: string) => ({ name, value, css: false });

describe("tokenKind", () => {
  it("reads what a token is for from its name and value", () => {
    expect(tokenKind(css("--ds-space-4", "16px"))).toBe("space");
    expect(tokenKind(file("text.sm.size", "14px"))).toBe("font-size");
    expect(tokenKind(css("--ds-text-sm-leading", "1.5"))).toBeNull();
    expect(tokenKind(css("--radius-lg", "12px"))).toBe("radius");
    expect(tokenKind(css("--ds-breakpoint-md", "768px"))).toBeNull();
    expect(tokenKind(file("color.accent", "#102b7b"))).toBe("color");
  });
});

describe("tokensFor", () => {
  it("offers a field only its kinds of tokens, smallest first", () => {
    const tokens = [
      css("--space-8", "32px"),
      css("--space-2", "8px"),
      css("--radius-md", "8px"),
      css("--fg", "#333"),
    ];
    expect(tokensFor("padding-left", tokens).map((token) => token.name)).toEqual([
      "--space-2",
      "--space-8",
    ]);
    expect(tokensFor("color", tokens).map((token) => token.name)).toEqual(["--fg"]);
  });
});

describe("tokenOf", () => {
  it("finds the token an own value was written with", () => {
    const tokens = [css("--space-4", "16px"), file("space.4", "16px")];
    expect(tokenOf("var(--space-4)", tokens)?.name).toBe("--space-4");
    expect(tokenOf("16px", tokens)?.name).toBe("space.4");
    expect(tokenOf(undefined, tokens)).toBeNull();
  });
});
