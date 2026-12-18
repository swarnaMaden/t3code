// oxlint-disable effecttsgo/node-builtin-import -- the test runs a real app server for the site to forward to.
// oxlint-disable effecttsgo/global-fetch-in-effect -- a browser fetches these URLs; plain fetch is the honest client.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { designSite } from "./designSite.ts";

const makeProject = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-design-site-"));

const neverStarts = () => Promise.resolve("The app did not start.");

/** A stand-in dev server that echoes the path it was asked for. */
const appServer = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<NodeHttp.Server>((resolve) => {
        const server = NodeHttp.createServer((request, response) =>
          response.writeHead(200, { "content-type": "text/html" }).end(`app:${request.url}`),
        );
        server.listen(0, "127.0.0.1", () => resolve(server));
      }),
  ),
  (server) => Effect.promise(() => new Promise<void>((resolve) => server.close(() => resolve()))),
);

it.effect("serves the board and its state, and forwards every other path to the app", () =>
  Effect.gen(function* () {
    const cwd = makeProject();
    const site = yield* designSite(cwd, () => undefined, neverStarts);
    const origin = site.origin.replace("localhost", "127.0.0.1");
    const get = (path: string) => Effect.promise(() => fetch(`${origin}${path}`));

    const board = yield* get("/__studio/board");
    expect(board.headers.get("content-type")).toContain("text/html");
    expect((yield* get("/prototype/a/start")).status).toBe(404);

    // A page opened while the app is down says why it did not start.
    site.setApp({ origin: "http://127.0.0.1:1", sources: [] }, null, {
      styling: "inline",
      tokens: [],
    });
    const down = yield* Effect.promise(() =>
      fetch(`${origin}/prototype/a/start`, { headers: { accept: "text/html" } }),
    );
    expect([down.status, yield* Effect.promise(() => down.text())]).toEqual([
      502,
      "The app did not start.",
    ]);

    const app = yield* appServer;
    const address = app.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    site.setApp({ origin: `http://127.0.0.1:${port}`, sources: [] }, null, {
      styling: "inline",
      tokens: [],
    });
    const page = yield* get("/prototype/a/start?state=empty");
    expect(yield* Effect.promise(() => page.text())).toBe("app:/prototype/a/start?state=empty");
    const editing = yield* get("/prototype/a/start?edit=1");
    expect(yield* Effect.promise(() => editing.text())).toContain('src="/__studio/edit.js"');

    const journeys = [
      {
        name: "a",
        title: null,
        entry: "start",
        screens: [
          {
            id: "start",
            title: null,
            file: "src/prototype/a/start.tsx",
            url: `${site.origin}/prototype/a/start`,
            states: ["ready", "empty"],
            variants: [],
          },
        ],
      },
    ];
    site.publish({
      cwd,
      initialized: true,
      origin: site.origin,
      journeys,
      roles: [],
      crashes: [],
      unmocked: [],
      offSystemCount: 0,
      offSystem: [],
    });
    const state = yield* get("/__studio/state.json");
    // The board needs no project path.
    expect(yield* Effect.promise(() => state.json())).toEqual({ journeys, roles: [] });
  }),
);

it.effect("keeps the newest crash and unmocked report per screen, from its own pages only", () =>
  Effect.gen(function* () {
    let changes = 0;
    const site = yield* designSite(makeProject(), () => changes++, neverStarts);
    const origin = site.origin.replace("localhost", "127.0.0.1");
    const report = (body: object, from = origin, kind = "crash") =>
      Effect.promise(() =>
        fetch(`${origin}/__studio/${kind}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: from },
          body: JSON.stringify({ path: "/prototype/a/start", ...body }),
        }).then((response) => response.status),
      );
    const crash = { source: "react", message: "boom", file: "/src/prototype/a/start.tsx" };

    expect(yield* report({ at: 1, crash }, "http://evil.test")).toBe(403);
    expect(site.crashes()).toEqual([]);

    expect(yield* report({ at: 2, crash })).toBe(200);
    expect(site.crashes()).toEqual([{ path: "/prototype/a/start", ...crash }]);
    // A slower "loaded fine" from before the crash does not clear it.
    expect(yield* report({ at: 1, crash: null })).toBe(200);
    expect(site.crashes()).toHaveLength(1);

    expect(yield* report({ at: 3, crash: null })).toBe(200);
    expect(site.crashes()).toEqual([]);
    expect(changes).toBe(2);

    // Unmocked requests follow the same rules, and an empty list on the next load clears them.
    const requests = ["GET http://app.test/api/me"];
    expect(yield* report({ at: 4, requests }, origin, "unmocked")).toBe(200);
    expect(site.unmocked()).toEqual([{ path: "/prototype/a/start", requests }]);
    expect(yield* report({ at: 5, requests: [] }, origin, "unmocked")).toBe(200);
    expect(site.unmocked()).toEqual([]);
  }),
);
