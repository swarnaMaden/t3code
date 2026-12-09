import { describe, expect, it } from "@effect/vitest";

import { parseScreenStates, scanJourney } from "./scanJourney.ts";

const SITE = "http://localhost:4100";
const APP = "http://localhost:3000";

describe("scanJourney", () => {
  it("groups variants under their screen, orders by journey.json, and reads states", () => {
    const journey = scanJourney({
      name: "checkout",
      dir: "design/journeys/checkout",
      files: [
        "journey.json",
        "pay.html",
        "cart.html",
        "cart--dense.html",
        "orphan--x.html",
        "notes.md",
        ".tmp.html",
      ],
      journeyJson: JSON.stringify({
        title: "Checkout",
        entry: "cart",
        screens: { cart: { title: "Your cart" }, missing: { title: "Gone" } },
      }),
      sourceByFile: new Map([
        ["cart.html", '<main data-screen="cart" data-states="ready  empty error">'],
      ]),
      origins: { site: SITE, app: null },
    });

    expect(journey).toEqual({
      name: "checkout",
      title: "Checkout",
      entry: "cart",
      screens: [
        {
          id: "cart",
          title: "Your cart",
          file: "design/journeys/checkout/cart.html",
          url: `${SITE}/design/journeys/checkout/cart.html`,
          variants: ["dense"],
          states: ["ready", "empty", "error"],
        },
        {
          id: "pay",
          title: null,
          file: "design/journeys/checkout/pay.html",
          url: `${SITE}/design/journeys/checkout/pay.html`,
          variants: [],
          states: [],
        },
      ],
    });
  });

  it("survives a half-written journey.json and falls back to the first screen as entry", () => {
    const journey = scanJourney({
      name: "x",
      dir: "design/journeys/x",
      files: ["b.html", "a.html"],
      journeyJson: '{ "entry": "nope", ',
      sourceByFile: new Map(),
      origins: { site: SITE, app: null },
    });
    expect(journey.title).toBeNull();
    expect(journey.screens.map((screen) => screen.id)).toEqual(["a", "b"]);
    expect(journey.entry).toBe("a");
  });

  it("lists journey.json routes as app screens, with states from the page named after each id", () => {
    const journey = scanJourney({
      name: "remote-work",
      dir: "app/src/prototype/journeys/remote-work",
      files: ["JOURNEY.md", "journey.json", "overview.tsx", "request.tsx", "stray.html"],
      journeyJson: JSON.stringify({
        entry: "overview",
        screens: {
          overview: {
            title: "My remote work",
            route: "/attendance/prototype/remote-work/overview",
          },
          request: { route: "/attendance/prototype/remote-work/request" },
          relative: { route: "no-leading-slash" },
        },
      }),
      sourceByFile: new Map([
        ["overview.tsx", '<Screen\n  data-screen="overview"\n  data-states="ready loading error">'],
      ]),
      origins: { site: null, app: APP },
    });

    expect(journey.screens).toEqual([
      {
        id: "overview",
        title: "My remote work",
        file: "app/src/prototype/journeys/remote-work/overview.tsx",
        url: `${APP}/attendance/prototype/remote-work/overview`,
        variants: [],
        states: ["ready", "loading", "error"],
      },
      {
        id: "request",
        title: null,
        file: "app/src/prototype/journeys/remote-work/request.tsx",
        url: `${APP}/attendance/prototype/remote-work/request`,
        variants: [],
        states: [],
      },
    ]);
    // Without a declared app preview, routes have nowhere to open.
    expect(scanJourney({ ...journeyInput(), origins: { site: null, app: null } }).screens).toEqual(
      [],
    );
  });

  it("reads single-quoted states and ignores missing ones", () => {
    expect(parseScreenStates("<main data-states='a b'>")).toEqual(["a", "b"]);
    expect(parseScreenStates("<main>")).toEqual([]);
  });
});

const journeyInput = () => ({
  name: "j",
  dir: "app/j",
  files: ["journey.json", "a.tsx"],
  journeyJson: JSON.stringify({ screens: { a: { route: "/a" } } }),
  sourceByFile: new Map<string, string>(),
});
