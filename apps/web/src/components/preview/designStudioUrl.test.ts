import type { DesignStudioState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { designEntryUrl, designScreenUrl, locateDesignUrl } from "./designStudioUrl";

const studio: DesignStudioState = {
  cwd: "/work",
  initialized: true,
  origin: "http://localhost:4100",
  journeys: [
    {
      name: "checkout",
      title: "Checkout",
      entry: "pay",
      screens: [
        {
          id: "cart",
          title: null,
          file: "design/journeys/checkout/cart.html",
          variants: ["dense"],
          states: ["ready", "empty"],
        },
        {
          id: "pay",
          title: null,
          file: "design/journeys/checkout/pay.html",
          variants: [],
          states: [],
        },
      ],
    },
  ],
};

describe("designStudioUrl", () => {
  it("locates a variant screen with its state and theme, and round-trips it", () => {
    const url =
      "http://localhost:4100/design/journeys/checkout/cart--dense.html?state=empty&theme=dark";
    const location = locateDesignUrl(studio, url);
    expect(location).toMatchObject({ variant: "dense", state: "empty", theme: "dark" });
    expect(location?.screen.id).toBe("cart");
    expect(designScreenUrl(studio, location!)).toBe(url);
  });

  it("ignores other origins, unknown files, and lookalike origins", () => {
    expect(
      locateDesignUrl(studio, "http://localhost:3000/design/journeys/checkout/cart.html"),
    ).toBeNull();
    expect(
      locateDesignUrl(studio, "http://localhost:41000/design/journeys/checkout/cart.html"),
    ).toBeNull();
    expect(
      locateDesignUrl(studio, "http://localhost:4100/design/journeys/checkout/gone.html"),
    ).toBeNull();
  });

  it("opens the first journey at its entry screen", () => {
    expect(designEntryUrl(studio)).toBe("http://localhost:4100/design/journeys/checkout/pay.html");
    expect(designEntryUrl({ ...studio, journeys: [] })).toBeNull();
  });
});
