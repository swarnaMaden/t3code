import { describe, expect, it } from "@effect/vitest";

import { parseDesignConfig } from "./designConfig.ts";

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
    });
  });

  it("falls back to design/journeys alone without a readable design.json", () => {
    const plain = { roots: [{ dir: "design/journeys", served: true }], preview: null, sources: [] };
    expect(parseDesignConfig(null)).toEqual({ declared: false, ...plain });
    expect(parseDesignConfig("{ half")).toEqual({ declared: true, ...plain });
    expect(parseDesignConfig('{"preview":{"origin":"file:///x"}}').preview).toBeNull();
  });
});
