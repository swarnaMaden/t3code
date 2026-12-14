import { describe, expect, it } from "@effect/vitest";

import { parseMockExports, scanJourney } from "./scanJourney.ts";

const SITE = "http://localhost:4100";

describe("scanJourney", () => {
  it("lists journey.json routes as screens, with states from their mocks and variant files", () => {
    const journey = scanJourney({
      name: "remote-work",
      dir: "src/prototype/remote-work",
      files: [
        "JOURNEY.md",
        "journey.json",
        "overview.tsx",
        "overview--dense.tsx",
        "overview--card-grid.tsx",
        "request.tsx",
      ],
      journeyJson: JSON.stringify({
        title: "Remote work",
        entry: "missing",
        screens: {
          overview: { title: "My remote work", route: "/prototype/remote-work/overview" },
          request: { route: "/prototype/remote-work/request" },
          relative: { route: "no-leading-slash" },
          unrouted: { title: "No route" },
        },
      }),
      statesById: new Map([["overview", ["ready", "loading", "error"]]]),
      origin: SITE,
    });

    expect(journey).toEqual({
      name: "remote-work",
      title: "Remote work",
      entry: "overview",
      screens: [
        {
          id: "overview",
          title: "My remote work",
          file: "src/prototype/remote-work/overview.tsx",
          url: `${SITE}/prototype/remote-work/overview`,
          states: ["ready", "loading", "error"],
          variants: ["card-grid", "dense"],
        },
        {
          id: "request",
          title: null,
          file: "src/prototype/remote-work/request.tsx",
          url: `${SITE}/prototype/remote-work/request`,
          states: [],
          variants: [],
        },
      ],
    });
  });

  it("lists nothing from a half-written journey.json", () => {
    const journey = scanJourney({
      name: "x",
      dir: "src/prototype/x",
      files: ["a.tsx"],
      journeyJson: '{ "screens": { "a": ',
      statesById: new Map(),
      origin: SITE,
    });
    expect(journey).toEqual({ name: "x", title: null, entry: null, screens: [] });
  });
});

describe("parseMockExports", () => {
  it("lists exported values in source order, skipping types and default", () => {
    const source = `import { http, delay } from "msw";
export type Scenario = ReadonlyArray<unknown>;
export const ready = [http.get("/api/tasks", () => null)];
export let empty = [];
const failing = [];
export { failing as error, type Scenario as S };
export async function loading() {}
export default { ready };
`;
    expect(parseMockExports(source)).toEqual(["ready", "empty", "error", "loading"]);
  });
});
