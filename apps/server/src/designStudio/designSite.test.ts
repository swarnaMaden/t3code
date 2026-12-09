// @effect-diagnostics nodeBuiltinImport:off - the test builds a real folder tree with a symlink.
// @effect-diagnostics globalFetchInEffect:off - a browser fetches these URLs; plain fetch is the honest client.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { classifyChange, designSite } from "./designSite.ts";

const makeProject = () => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-design-site-"));
  NodeFS.mkdirSync(NodePath.join(cwd, "design/journeys/a"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(cwd, "design/journeys/a/start.html"),
    "<main data-screen=start>",
  );
  NodeFS.writeFileSync(NodePath.join(cwd, "secret.html"), "secret");
  NodeFS.symlinkSync(NodePath.join(cwd, "secret.html"), NodePath.join(cwd, "design/leak.html"));
  return cwd;
};

it.effect("serves files under design/ only, by their workspace-relative path", () =>
  Effect.gen(function* () {
    const cwd = makeProject();
    const site = yield* designSite(cwd);
    const get = (path: string) =>
      Effect.promise(() => fetch(`${site.origin.replace("localhost", "127.0.0.1")}${path}`));

    const screen = yield* get("/design/journeys/a/start.html");
    expect(screen.status).toBe(200);
    expect(screen.headers.get("content-type")).toContain("text/html");

    expect((yield* get("/secret.html")).status).toBe(404);
    expect((yield* get("/design/../secret.html")).status).toBe(404);
    expect((yield* get("/design/%2e%2e/secret.html")).status).toBe(404);
    // A symlink inside design/ may not lead out of it.
    expect((yield* get("/design/leak.html")).status).toBe(404);
  }),
);

it.effect("serves the board and the journeys it lists, without the project path", () =>
  Effect.gen(function* () {
    const cwd = makeProject();
    const site = yield* designSite(cwd);
    const get = (path: string) =>
      Effect.promise(() => fetch(`${site.origin.replace("localhost", "127.0.0.1")}${path}`));

    const board = yield* get("/__studio/board");
    expect(board.status).toBe(200);
    expect(board.headers.get("content-type")).toContain("text/html");

    const journeys = [
      {
        name: "a",
        title: null,
        entry: "start",
        screens: [
          {
            id: "start",
            title: null,
            file: "design/journeys/a/start.html",
            url: `${site.origin}/design/journeys/a/start.html`,
            variants: [],
            states: [],
          },
        ],
      },
    ];
    site.publish({ cwd, initialized: true, origin: site.origin, journeys });
    const state = yield* get("/__studio/state.json");
    expect(yield* Effect.promise(() => state.json())).toEqual({ journeys });
  }),
);

it("classifies changes for live reload", () => {
  expect(classifyChange("design/styles.css")).toEqual({ kind: "css", path: "/design/styles.css" });
  expect(classifyChange("design/journeys/a/start.html").kind).toBe("page");
  expect(classifyChange("design/logo.svg").kind).toBe("other");
});

it.effect("edit mode: serves marked screens and saves text edits from its own pages only", () =>
  Effect.gen(function* () {
    const cwd = makeProject();
    const file = NodePath.join(cwd, "design/journeys/a/start.html");
    NodeFS.writeFileSync(file, "<main data-screen=start><h1>Hello</h1></main>");
    const site = yield* designSite(cwd);
    const origin = site.origin.replace("localhost", "127.0.0.1");
    const page = yield* Effect.promise(() =>
      fetch(`${origin}/design/journeys/a/start.html?edit=1`).then((r) => r.text()),
    );
    const at = Number(/<h1 data-t3-at="(\d+)"/.exec(page)?.[1]);
    const base = /data-base="(\w+)"/.exec(page)?.[1];
    expect(page).toContain('src="/__studio/edit.js"');

    const post = (body: object, from = origin) =>
      Effect.promise(() =>
        fetch(`${origin}/__studio/edit`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: from },
          body: JSON.stringify({ path: "/design/journeys/a/start.html", ...body }),
        }).then((r) => r.status),
      );

    expect(yield* post({ at, base, text: "Hi" }, "http://evil.test")).toBe(403);
    expect(yield* post({ at, base, text: "Hi" })).toBe(200);
    expect(NodeFS.readFileSync(file, "utf8")).toBe("<main data-screen=start><h1>Hi</h1></main>");
    // The page still holds the old hash, so a second edit from it is refused.
    expect(yield* post({ at, base, text: "Hey" })).toBe(409);
    expect(yield* post({ path: "/secret.html", at, base, text: "x" })).toBe(404);
  }),
);
