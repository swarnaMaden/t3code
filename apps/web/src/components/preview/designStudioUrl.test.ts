import type { DesignStudioState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  designBoardUrl,
  designEntryUrl,
  designScreenUrl,
  locateDesignUrl,
} from "./designStudioUrl";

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
          url: "http://localhost:4100/design/journeys/checkout/cart.html",
          variants: ["dense"],
          states: ["ready", "empty"],
        },
        {
          id: "pay",
          title: null,
          file: "design/journeys/checkout/pay.html",
          url: "http://localhost:4100/design/journeys/checkout/pay.html",
          variants: [],
          states: [],
        },
      ],
    },
    {
      name: "remote-work",
      title: null,
      entry: "overview",
      screens: [
        {
          id: "overview",
          title: "My remote work",
          file: "app/src/prototype/journeys/remote-work/overview.tsx",
          url: "http://localhost:3000/attendance/prototype/remote-work/overview",
          variants: [],
          states: [],
        },
      ],
    },
  ],
};

describe("designStudioUrl", () => {
  it("locates a variant screen with its state, theme and edit mode, and round-trips it", () => {
    const url =
      "http://localhost:4100/design/journeys/checkout/cart--dense.html?state=empty&theme=dark&edit=session-0123456789abcdef";
    const location = locateDesignUrl(studio, url);
    expect(location).toMatchObject({
      view: "screen",
      variant: "dense",
      state: "empty",
      theme: "dark",
      edit: "session-0123456789abcdef",
    });
    if (location?.view !== "screen") throw new Error("expected a screen");
    expect(location.screen.id).toBe("cart");
    expect(designScreenUrl(studio, location)).toBe(url);
  });

  it("locates a screen of the project's app by its route, on the app's origin", () => {
    const url = "http://localhost:3000/attendance/prototype/remote-work/overview?state=empty";
    const location = locateDesignUrl(studio, url);
    if (location?.view !== "screen") throw new Error("expected a screen");
    expect(location.screen.id).toBe("overview");
    expect(location).toMatchObject({ variant: null, state: "empty" });
    expect(designScreenUrl(studio, location)).toBe(url);

    // Editing opens it on the studio's origin, which forwards to the app; off goes back.
    const editing = designScreenUrl(studio, { ...location, edit: "session-0123456789abcdef" });
    expect(editing).toBe(
      "http://localhost:4100/attendance/prototype/remote-work/overview?state=empty&edit=session-0123456789abcdef",
    );
    const located = locateDesignUrl(studio, editing);
    expect(located).toMatchObject({
      view: "screen",
      edit: "session-0123456789abcdef",
      state: "empty",
    });
    if (located?.view !== "screen") throw new Error("expected a screen");
    expect(located.screen.id).toBe("overview");
    expect(designScreenUrl(studio, { ...located, edit: null })).toBe(url);
  });

  it("locates the board and a comparison, and round-trips them", () => {
    const board = "http://localhost:4100/__studio/board";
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
