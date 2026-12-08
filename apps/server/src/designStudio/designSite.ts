// @effect-diagnostics nodeBuiltinImport:off - a raw HTTP server keeps SSE responses open for live reload.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import {
  DESIGN_STUDIO_FOLDER,
  DesignStudioError,
  type DesignStudioState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { STUDIO_BOARD_HTML } from "./templates.ts";

/**
 * What a screen does on a change: swap stylesheets, reload if it is the changed page, or nothing.
 * `state` tells boards the list of screens changed; screens ignore it.
 */
export type DesignChange = {
  readonly kind: "css" | "page" | "state" | "other";
  readonly path: string;
};

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

/** Files a screen can load. Anything else under design/ (editor temp files, dotfiles) is ignored. */
export const isServedFile = (relativePath: string): boolean => {
  const name = NodePath.posix.basename(relativePath);
  return !name.startsWith(".") && NodePath.posix.extname(name).toLowerCase() in CONTENT_TYPES;
};

/** `design/journeys/x/a.css` → `{ kind: "css", path: "/design/journeys/x/a.css" }`. */
export const classifyChange = (relativePath: string): DesignChange => {
  const extension = NodePath.posix.extname(relativePath).toLowerCase();
  return {
    kind: extension === ".css" ? "css" : extension === ".html" ? "page" : "other",
    path: `/${relativePath}`,
  };
};

const serveFile = async (
  cwd: string,
  designRoot: string,
  urlPath: string,
  response: NodeHttp.ServerResponse,
) => {
  const relativePath = decodeURIComponent(urlPath).replace(/^\/+/, "");
  const requested = NodePath.resolve(cwd, relativePath);
  const notFound = () => response.writeHead(404).end("Not found");
  if (!requested.startsWith(designRoot + NodePath.sep) || !isServedFile(relativePath)) {
    return notFound();
  }
  try {
    // Symlinks may not lead out of design/.
    const real = await NodeFSP.realpath(requested);
    if (!real.startsWith(designRoot + NodePath.sep)) return notFound();
    const body = await NodeFSP.readFile(real);
    response.writeHead(200, {
      "content-type":
        CONTENT_TYPES[NodePath.extname(real).toLowerCase()] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(body);
  } catch {
    notFound();
  }
};

const STATE_PATH = "/__studio/state.json";

/**
 * Serves `<cwd>/design/` on a loopback port. URL paths equal workspace-relative paths, so
 * `/design/journeys/x/list.html` is `design/journeys/x/list.html`. `broadcast` tells open
 * screens about a change over SSE (`/__studio/events`). `publish` sets what the board lists
 * (`/__studio/board`, reading `/__studio/state.json`) and tells open boards. Closed with the scope.
 */
export const designSite = (cwd: string) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        // realpath so the containment check holds when the project path has a symlink in it.
        const realCwd = await NodeFSP.realpath(cwd);
        const designRoot = NodePath.join(realCwd, DESIGN_STUDIO_FOLDER);
        const listeners = new Set<NodeHttp.ServerResponse>();
        let stateJson = '{"journeys":[]}';
        const sendText = (response: NodeHttp.ServerResponse, type: string, body: string) =>
          response.writeHead(200, { "content-type": type, "cache-control": "no-store" }).end(body);
        const server = NodeHttp.createServer((request, response) => {
          const url = new URL(request.url ?? "/", "http://localhost");
          if (request.method !== "GET" && request.method !== "HEAD") {
            response.writeHead(405).end();
            return;
          }
          if (url.pathname === "/__studio/events") {
            response.writeHead(200, {
              "content-type": "text/event-stream",
              "cache-control": "no-store",
              connection: "keep-alive",
            });
            response.write(": ready\n\n");
            listeners.add(response);
            request.on("close", () => listeners.delete(response));
            return;
          }
          if (url.pathname === "/__studio/board") {
            return sendText(response, "text/html; charset=utf-8", STUDIO_BOARD_HTML);
          }
          if (url.pathname === STATE_PATH) {
            return sendText(response, "application/json; charset=utf-8", stateJson);
          }
          void serveFile(realCwd, designRoot, url.pathname, response);
        });
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", () => resolve());
        });
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        const broadcast = (change: DesignChange) => {
          const message = `data: ${JSON.stringify(change)}\n\n`;
          for (const listener of listeners) listener.write(message);
        };
        return {
          server,
          listeners,
          // `localhost`, not 127.0.0.1: desktop previews of remote environments tunnel localhost.
          origin: `http://localhost:${port}`,
          broadcast,
          publish: (state: DesignStudioState) => {
            stateJson = JSON.stringify({ journeys: state.journeys });
            broadcast({ kind: "state", path: STATE_PATH });
          },
        };
      },
      catch: (cause) =>
        new DesignStudioError({ cwd, message: "Could not start the Design Studio server.", cause }),
    }),
    ({ server, listeners }) =>
      Effect.callback<void>((resume) => {
        for (const listener of listeners) listener.end();
        server.close(() => resume(Effect.void));
        server.closeAllConnections();
      }),
  ).pipe(Effect.map(({ origin, broadcast, publish }) => ({ origin, broadcast, publish })));
