import { describe, expect, it } from "@effect/vitest";

import { parseDesignConfig } from "./designConfig.ts";
import { flattenTokens } from "./designTokens.ts";

describe("parseDesignConfig", () => {
  it("adds design.json's screen folders and its app preview, opened on localhost", () => {
    const config = parseDesignConfig(
      JSON.stringify({
        tokens: "design/tokens.json",
        screens: [
          "app/src/prototype/journeys/",
          "design/journeys",
          "../outside",
          "/abs",
          "design/more",
        ],
        product: ["app/src", "app/src/prototype/journeys", "../nope"],
        preview: { command: "pnpm --dir app dev:mock", origin: "http://127.0.0.1:3000/ignored" },
      }),
    );
    expect(config).toEqual({
      declared: true,
      roots: [
        { dir: "design/journeys", served: true },
        { dir: "app/src/prototype/journeys", served: false },
        { dir: "design/more", served: true },
      ],
      preview: {
        command: "pnpm --dir app dev:mock",
        origin: "http://127.0.0.1:3000",
        screenOrigin: "http://localhost:3000",
      },
      sources: ["app/src/prototype/journeys", "app/src"],
      tokens: "design/tokens.json",
    });
  });

  it("falls back to design/journeys alone without a readable design.json", () => {
    const plain = {
      roots: [{ dir: "design/journeys", served: true }],
      preview: null,
      sources: [],
      tokens: null,
    };
    expect(parseDesignConfig('{"tokens":"../secrets.json"}').tokens).toBeNull();
    expect(parseDesignConfig(null)).toEqual({ declared: false, ...plain });
    expect(parseDesignConfig("{ half")).toEqual({ declared: true, ...plain });
    expect(parseDesignConfig('{"preview":{"origin":"file:///x"}}').preview).toBeNull();
  });
});

describe("flattenTokens", () => {
  it("keeps color and dimension tokens, inheriting group types and resolving aliases", () => {
    expect(
      flattenTokens({
        $description: "ignored",
        color: { $type: "color", fg: { $value: "#333" }, text: { $value: "{color.fg}" } },
        space: { $type: "dimension", "4": { $value: { value: 16, unit: "px" } } },
        text: { sm: { size: { $type: "dimension", $value: "14px" }, leading: { $value: 1.5 } } },
        loop: { $type: "color", a: { $value: "{loop.a}" } },
      }),
    ).toEqual([
      { name: "color.fg", type: "color", value: "#333" },
      { name: "color.text", type: "color", value: "#333" },
      { name: "space.4", type: "dimension", value: "16px" },
      { name: "text.sm.size", type: "dimension", value: "14px" },
    ]);
  });
});
