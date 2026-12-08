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
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { STUDIO_BOARD_HTML, STUDIO_EDITOR_JS } from "./templates.ts";
import { TextEdit, annotateScreen, applyTextEdit } from "./textEdit.ts";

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

/**
 * The real path of a file a screen may load, or null. Only files under design/, and symlinks
 * may not lead out of it.
 */
const resolveDesignFile = async (cwd: string, designRoot: string, urlPath: string) => {
  const relativePath = decodeURIComponent(urlPath).replace(/^\/+/, "");
  const requested = NodePath.resolve(cwd, relativePath);
  if (!requested.startsWith(designRoot + NodePath.sep) || !isServedFile(relativePath)) return null;
  try {
    const real = await NodeFSP.realpath(requested);
    return real.startsWith(designRoot + NodePath.sep) ? real : null;
  } catch {
    return null;
  }
};

const isHtml = (path: string) => NodePath.extname(path).toLowerCase() === ".html";

/** In edit mode (`?edit`) a screen is served marked for the editor; see `textEdit.ts`. */
const serveFile = async (
  cwd: string,
  designRoot: string,
  url: URL,
  response: NodeHttp.ServerResponse,
) => {
  const real = await resolveDesignFile(cwd, designRoot, url.pathname);
  if (!real) return response.writeHead(404).end("Not found");
  try {
    const raw = await NodeFSP.readFile(real);
    const body =
      url.searchParams.has("edit") && isHtml(real)
        ? annotateScreen(raw.toString("utf8"), EDITOR_PATH)
        : raw;
    response.writeHead(200, {
      "content-type":
        CONTENT_TYPES[NodePath.extname(real).toLowerCase()] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(body);
  } catch {
    response.writeHead(404).end("Not found");
  }
};

const readBody = (request: NodeHttp.IncomingMessage, limit: number) =>
  new Promise<string | null>((resolve) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
      if (body.length > limit) {
        resolve(null);
        request.destroy();
      }
    });
    request.on("end", () => resolve(body));
    request.on("error", () => resolve(null));
  });

const decodeTextEdit = Schema.decodeUnknownOption(Schema.fromJsonString(TextEdit));

/**
 * `POST /__studio/edit`: one text edit from the editor. Only from the site's own pages: the
 * Origin must be this host, and a JSON body makes any other origin's request need a CORS
 * preflight, which this server never grants. The file watcher reloads the page after the write.
 */
const handleEdit = async (
  cwd: string,
  designRoot: string,
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
) => {
  const reply = (status: number, message: string) =>
    response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(message);
  if (
    request.headers.origin !== `http://${request.headers.host}` ||
    !request.headers["content-type"]?.startsWith("application/json")
  ) {
    return reply(403, "Forbidden");
  }
  const body = await readBody(request, 64 * 1024);
  const edit = body === null ? Option.none() : decodeTextEdit(body);
  if (Option.isNone(edit)) return reply(400, "Bad edit");
  const real = await resolveDesignFile(cwd, designRoot, edit.value.path);
  if (!real || !isHtml(real)) return reply(404, "Not found");
  try {
    const next = applyTextEdit(await NodeFSP.readFile(real, "utf8"), edit.value);
    if (next === "changed") return reply(409, "The screen changed since it loaded.");
    if (next === "not-text") return reply(422, "Only plain text can be edited here.");
    // Write then rename, so the watcher and readers never see half a file.
    const temp = NodePath.join(NodePath.dirname(real), `.${NodePath.basename(real)}.t3-edit`);
    await NodeFSP.writeFile(temp, next);
    await NodeFSP.rename(temp, real);
    reply(200, "Saved");
  } catch {
    reply(500, "Could not save the edit.");
  }
};

const STATE_PATH = "/__studio/state.json";
const EDITOR_PATH = "/__studio/edit.js";
const EDIT_PATH = "/__studio/edit";

/**
 * Serves `<cwd>/design/` on a loopback port; URL paths equal workspace-relative paths.
 * `broadcast` tells open screens about a change (SSE). `publish` sets what the board lists.
 * `?edit` serves a screen with the text editor, which saves through `POST /__studio/edit`.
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
          if (url.pathname === EDIT_PATH && request.method === "POST") {
            void handleEdit(realCwd, designRoot, request, response);
            return;
          }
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
          if (url.pathname === EDITOR_PATH) {
            return sendText(response, "text/javascript; charset=utf-8", STUDIO_EDITOR_JS);
          }
          void serveFile(realCwd, designRoot, url, response);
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
