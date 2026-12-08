import { describe, expect, it } from "@effect/vitest";

import { parseScreenStates, scanJourney } from "./scanJourney.ts";

describe("scanJourney", () => {
  it("groups variants under their screen, orders by journey.json, and reads states", () => {
    const journey = scanJourney({
      name: "checkout",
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
      htmlByFile: new Map([
        ["cart.html", '<main data-screen="cart" data-states="ready  empty error">'],
      ]),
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
          variants: ["dense"],
          states: ["ready", "empty", "error"],
        },
        {
          id: "pay",
          title: null,
          file: "design/journeys/checkout/pay.html",
          variants: [],
          states: [],
        },
      ],
    });
  });

  it("survives a half-written journey.json and falls back to the first screen as entry", () => {
    const journey = scanJourney({
      name: "x",
      files: ["b.html", "a.html"],
      journeyJson: '{ "entry": "nope", ',
      htmlByFile: new Map(),
    });
    expect(journey.title).toBeNull();
    expect(journey.screens.map((screen) => screen.id)).toEqual(["a", "b"]);
    expect(journey.entry).toBe("a");
  });

  it("reads single-quoted states and ignores missing ones", () => {
    expect(parseScreenStates("<main data-states='a b'>")).toEqual(["a", "b"]);
    expect(parseScreenStates("<main>")).toEqual([]);
  });
});
