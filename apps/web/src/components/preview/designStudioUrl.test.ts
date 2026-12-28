import type { DesignStudioState } from "@t3tools/contracts/designStudio";
import { describe, expect, it } from "vite-plus/test";

import {
  designBoardUrl,
  designEntryUrl,
  designScreenUrl,
  locateDesignUrl,
  screenCrash,
} from "./designStudioUrl";

const SITE = "http://localhost:4100";

const studio: DesignStudioState = {
  cwd: "/work",
  initialized: true,
  origin: SITE,
  journeys: [
    {
      name: "checkout",
      title: "Checkout",
      entry: "pay",
      screens: [
        {
          id: "cart",
          title: null,
          file: "src/prototype/checkout/cart.tsx",
          url: `${SITE}/prototype/checkout/cart`,
          states: ["ready", "empty"],
          variants: ["dense"],
        },
        {
          id: "pay",
          title: null,
          file: "src/prototype/checkout/pay.tsx",
          url: `${SITE}/prototype/checkout/pay`,
          states: [],
          variants: [],
        },
      ],
    },
  ],
  roles: ["member", "admin"],
  crashes: [{ path: "/prototype/checkout/cart", source: "react", message: "boom", file: null }],
  unmocked: [],
  offSystemCount: 0,
  offSystem: [],
};

describe("designStudioUrl", () => {
  it("locates a screen with its variant, state, role, theme and edit mode, and round-trips it", () => {
    const url = `${SITE}/prototype/checkout/cart?variant=dense&state=empty&as=admin&theme=dark&edit=session-0123456789abcdef`;
    const location = locateDesignUrl(studio, url);
    expect(location).toMatchObject({
      view: "screen",
      variant: "dense",
      state: "empty",
      role: "admin",
      theme: "dark",
      edit: "session-0123456789abcdef",
    });
    if (location?.view !== "screen") throw new Error("expected a screen");
    expect(location.screen.id).toBe("cart");
    expect(designScreenUrl(studio, location)).toBe(url);
    expect(screenCrash(studio, location.screen)?.message).toBe("boom");
  });

  it("spells out the default state and role, which StudioRoot cannot tell", () => {
    expect(designEntryUrl(studio)).toBe(`${SITE}/prototype/checkout/pay?as=member`);
    const cart = studio.journeys[0]!.screens[0]!;
    expect(
      designScreenUrl(studio, {
        screen: cart,
        state: null,
        role: null,
        theme: "light",
        edit: null,
      }),
    ).toBe(`${SITE}/prototype/checkout/cart?state=ready&as=member&theme=light`);
    expect(designEntryUrl({ ...studio, journeys: [] })).toBeNull();
  });

  it("locates the board and a comparison, and round-trips them", () => {
    const board = `${SITE}/__studio/board`;
    expect(locateDesignUrl(studio, board)).toEqual({
      view: "board",
      compare: null,
      theme: "system",
      frame: "phone",
    });
    expect(designBoardUrl(studio, { compare: null, theme: "system", frame: "phone" })).toBe(board);

    const compare = `${board}?screen=checkout%2Fcart&theme=dark&frame=desktop`;
    const location = locateDesignUrl(studio, compare);
    if (location?.view !== "board") throw new Error("expected the board");
    expect(location.compare?.screen.id).toBe("cart");
    expect(location).toMatchObject({ theme: "dark", frame: "desktop" });
    expect(designBoardUrl(studio, location)).toBe(compare);
  });

  it("ignores other origins and unknown paths", () => {
    expect(locateDesignUrl(studio, "http://localhost:3000/prototype/checkout/cart")).toBeNull();
    expect(locateDesignUrl(studio, `${SITE}/prototype/checkout/gone`)).toBeNull();
  });
});
