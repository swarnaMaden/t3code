import { describe, expect, it } from "@effect/vitest";

import { parseDesignConfig } from "./designConfig.ts";

describe("parseDesignConfig", () => {
  it("reads design.json's journey folders, source folders and app preview", () => {
    const config = parseDesignConfig(
      JSON.stringify({
        tokens: "design/tokens.json",
        screens: [
          "app/src/prototype/journeys/",
          "../outside",
          "/abs",
          "app/src/prototype/journeys",
        ],
        product: ["app/src", "app/src/prototype/journeys", "../nope"],
        preview: { command: "pnpm --dir app dev:mock", origin: "http://127.0.0.1:3000/ignored" },
      }),
    );
    expect(config).toEqual({
      declared: true,
      app: null,
      roots: ["app/src/prototype/journeys"],
      preview: { command: "pnpm --dir app dev:mock", origin: "http://127.0.0.1:3000" },
      sources: ["app/src/prototype/journeys", "app/src"],
    });
  });

  it("has no journeys and no preview without a readable design.json", () => {
    const plain = { app: null, roots: [], preview: null, sources: [] };
    expect(parseDesignConfig(null)).toEqual({ declared: false, ...plain });
    expect(parseDesignConfig("{ half")).toEqual({ declared: true, ...plain });
    expect(parseDesignConfig('{"preview":{"origin":"file:///x"}}').preview).toBeNull();
    expect(parseDesignConfig('{"app":"."}').app).toBe(".");
    expect(parseDesignConfig('{"app":"../x"}').app).toBeNull();
  });
});
