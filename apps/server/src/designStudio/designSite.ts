// @effect-diagnostics nodeBuiltinImport:off - a raw HTTP server keeps SSE responses open for live reload.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import {
  DESIGN_STUDIO_FOLDER,
  type DesignScreen,
  DesignStudioError,
  type DesignStudioState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { STUDIO_BOARD_HTML, STUDIO_EDITOR_JS } from "./templates.ts";
import {
  AppTextEdit,
  TextEdit,
  annotateScreen,
  applyTextEdit,
  findSourceText,
  replaceSourceText,
  type SourceText,
} from "./textEdit.ts";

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

const decodeEdit = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([TextEdit, AppTextEdit])),
);

/** The app a site forwards its other paths to, and the folders its pages' text may be written in. */
export interface AppTarget {
  readonly origin: string;
  readonly sources: ReadonlyArray<string>;
}

/** Write then rename, so watchers and readers never see half a file. */
const replaceFile = async (real: string, contents: string) => {
  const temp = NodePath.join(NodePath.dirname(real), `.${NodePath.basename(real)}.t3-edit`);
  await NodeFSP.writeFile(temp, contents);
  await NodeFSP.rename(temp, real);
};

/** The real path of a workspace file, or null when it is missing or leads out of the workspace. */
const resolveWorkspaceFile = async (cwd: string, relativePath: string) => {
  try {
    const real = await NodeFSP.realpath(NodePath.resolve(cwd, relativePath));
    return real.startsWith(cwd + NodePath.sep) ? real : null;
  } catch {
    return null;
  }
};

const SOURCE_FILE = /\.(tsx|jsx|ts|js|mjs)$/;

/** Workspace-relative source files under the given folders, skipping dot folders and node_modules. */
const listSources = async (cwd: string, folders: ReadonlyArray<string>) => {
  const files = new Set<string>();
  for (const folder of folders) {
    const entries = await NodeFSP.readdir(NodePath.join(cwd, folder), { recursive: true }).catch(
      () => [],
    );
    for (const entry of entries) {
      const path = NodePath.posix.join(folder, entry.split(NodePath.sep).join("/"));
      if (SOURCE_FILE.test(path) && !/(^|\/)(\.|node_modules\/)/.test(path)) files.add(path);
    }
  }
  return files;
};

type Reply = (status: number, message: string) => void;

/**
 * An app page's text edit: the text is looked up in the screen's source, then in the app's other
 * source folders, and replaced only where it is written exactly once. Vite's HMR shows the change.
 */
const editAppText = async (
  cwd: string,
  app: AppTarget,
  screen: DesignScreen,
  edit: AppTextEdit,
  reply: Reply,
) => {
  const candidates = [
    ...(SOURCE_FILE.test(screen.file) ? [screen.file] : []),
    ...[...(await listSources(cwd, app.sources))].filter((file) => file !== screen.file),
  ];
  const found: Array<{ real: string; file: string; source: string; at: SourceText }> = [];
  for (const file of candidates) {
    const real = await resolveWorkspaceFile(cwd, file);
    const source = real === null ? null : await NodeFSP.readFile(real, "utf8").catch(() => null);
    if (real === null || source === null) continue;
    for (const at of findSourceText(source, edit.from)) found.push({ real, file, source, at });
    // The screen's own file (first) wins: it is the page the designer clicked on.
    if (file === screen.file && found.length > 0) break;
  }
  const [hit] = found;
  if (!hit) {
    return reply(
      422,
      "This text isn't written as-is in the app's source (it may be built from data). Ask the agent to change it.",
    );
  }
  if (found.length > 1) {
    const files = [...new Set(found.map((each) => NodePath.posix.basename(each.file)))].join(", ");
    return reply(
      422,
      `This text is written in ${found.length} places (${files}). Ask the agent which one to change.`,
    );
  }
  await replaceFile(hit.real, replaceSourceText(hit.source, hit.at, edit.text));
  reply(200, "Saved");
};

/**
 * `POST /__studio/edit`: one text edit from the editor. Only from the site's own pages: the
 * Origin must be this host, and a JSON body makes any other origin's request need a CORS
 * preflight, which this server never grants. The file watcher reloads an HTML screen after the
 * write; an app page updates through its dev server.
 */
const handleEdit = async (
  site: { readonly cwd: string; readonly designRoot: string },
  current: { readonly app: AppTarget | null; readonly screens: ReadonlyArray<DesignScreen> },
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
) => {
  const reply: Reply = (status, message) =>
    response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(message);
  if (
    request.headers.origin !== `http://${request.headers.host}` ||
    !request.headers["content-type"]?.startsWith("application/json")
  ) {
    return reply(403, "Forbidden");
  }
  const body = await readBody(request, 64 * 1024);
  const decoded = body === null ? Option.none() : decodeEdit(body);
  if (Option.isNone(decoded)) return reply(400, "Bad edit");
  const edit = decoded.value;
  try {
    if (!("at" in edit)) {
      const screen = current.screens.find(
        (candidate) => !isHtml(candidate.file) && new URL(candidate.url).pathname === edit.path,
      );
      if (!current.app || !screen) return reply(404, "This page is not a Design Studio screen.");
      return await editAppText(site.cwd, current.app, screen, edit, reply);
    }
    const real = await resolveDesignFile(site.cwd, site.designRoot, edit.path);
    if (!real || !isHtml(real)) return reply(404, "Not found");
    const next = applyTextEdit(await NodeFSP.readFile(real, "utf8"), edit);
    if (next === "changed") return reply(409, "The screen changed since it loaded.");
    if (next === "not-text") return reply(422, "Only plain text can be edited here.");
    await replaceFile(real, next);
    reply(200, "Saved");
  } catch {
    reply(500, "Could not save the edit.");
  }
};

/**
 * Forwards a request to the app's dev server, so its pages can open on this site's origin and
 * save edits here. With `?edit`, a page comes back with the editor appended.
 */
const proxyToApp = (
  app: AppTarget,
  url: URL,
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
) => {
  const target = new URL(app.origin);
  const editing = url.searchParams.has("edit");
  const headers = { ...request.headers, host: target.host };
  // The editor is appended to the page as text, and a cached page would come back without it.
  delete headers["accept-encoding"];
  if (editing) {
    delete headers["if-none-match"];
    delete headers["if-modified-since"];
  }
  const upstream = NodeHttp.request(
    {
      hostname: target.hostname,
      port: target.port,
      method: request.method,
      path: request.url,
      headers,
    },
    (answer) => {
      const answerHeaders = { ...answer.headers };
      const location = answerHeaders.location;
      if (location?.startsWith(target.origin)) {
        answerHeaders.location = `http://${request.headers.host}${location.slice(target.origin.length)}`;
      }
      if (!editing || !answer.headers["content-type"]?.startsWith("text/html")) {
        response.writeHead(answer.statusCode ?? 502, answerHeaders);
        answer.pipe(response);
        return;
      }
      const chunks: Array<Buffer> = [];
      answer.on("data", (chunk: Buffer) => chunks.push(chunk));
      answer.on("end", () => {
        delete answerHeaders["content-length"];
        response.writeHead(answer.statusCode ?? 502, answerHeaders);
        response.end(
          `${Buffer.concat(chunks).toString("utf8")}\n<script src="${EDITOR_PATH}" data-app></script>\n`,
        );
      });
    },
  );
  upstream.on("error", () => {
    if (response.headersSent) return response.destroy();
    response.writeHead(502).end("The app's preview server does not answer.");
  });
  request.pipe(upstream);
};

/** Forwards a WebSocket upgrade (the dev server's HMR) to the app, byte for byte. */
const proxyUpgrade = (
  app: AppTarget,
  request: NodeHttp.IncomingMessage,
  socket: NodeNet.Socket,
  head: Buffer,
) => {
  const target = new URL(app.origin);
  const upstream = NodeNet.connect(Number(target.port || 80), target.hostname, () => {
    const lines = [`${request.method} ${request.url} HTTP/1.1`];
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      const name = request.rawHeaders[index]!;
      lines.push(
        `${name}: ${name.toLowerCase() === "host" ? target.host : request.rawHeaders[index + 1]}`,
      );
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
  socket.on("close", () => upstream.destroy());
};

const STATE_PATH = "/__studio/state.json";
const EDITOR_PATH = "/__studio/edit.js";
const EDIT_PATH = "/__studio/edit";

/**
 * Serves `<cwd>/design/` on a loopback port; URL paths equal workspace-relative paths. Other
 * paths go to the app design.json declares, so its pages can be edited here too.
 * `broadcast` tells open screens about a change (SSE); `publish` sets what the board lists.
 * `?edit` adds the text editor to a screen, which saves through `POST /__studio/edit`.
 */
export const designSite = (cwd: string) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        // realpath so the containment check holds when the project path has a symlink in it.
        const realCwd = await NodeFSP.realpath(cwd);
        const designRoot = NodePath.join(realCwd, DESIGN_STUDIO_FOLDER);
        const listeners = new Set<NodeHttp.ServerResponse>();
        const upgraded = new Set<NodeNet.Socket>();
        let stateJson = '{"journeys":[]}';
        let current: Parameters<typeof handleEdit>[1] = { app: null, screens: [] };
        const sendText = (response: NodeHttp.ServerResponse, type: string, body: string) =>
          response.writeHead(200, { "content-type": type, "cache-control": "no-store" }).end(body);
        const server = NodeHttp.createServer((request, response) => {
          const url = new URL(request.url ?? "/", "http://localhost");
          if (url.pathname === EDIT_PATH && request.method === "POST") {
            void handleEdit({ cwd: realCwd, designRoot }, current, request, response);
            return;
          }
          const isStudioPath =
            url.pathname.startsWith("/__studio/") ||
            url.pathname.startsWith(`/${DESIGN_STUDIO_FOLDER}/`);
          if (!isStudioPath && current.app) return proxyToApp(current.app, url, request, response);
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
        server.on("upgrade", (request: NodeHttp.IncomingMessage, socket: NodeNet.Socket, head) => {
          if (!current.app) return socket.destroy();
          upgraded.add(socket);
          socket.on("close", () => upgraded.delete(socket));
          proxyUpgrade(current.app, request, socket, head);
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
          upgraded,
          // `localhost`, not 127.0.0.1: desktop previews of remote environments tunnel localhost.
          origin: `http://localhost:${port}`,
          broadcast,
          publish: (state: DesignStudioState) => {
            current = { ...current, screens: state.journeys.flatMap((journey) => journey.screens) };
            stateJson = JSON.stringify({ journeys: state.journeys });
            broadcast({ kind: "state", path: STATE_PATH });
          },
          setApp: (app: AppTarget | null) => {
            current = { ...current, app };
          },
        };
      },
      catch: (cause) =>
        new DesignStudioError({ cwd, message: "Could not start the Design Studio server.", cause }),
    }),
    ({ server, listeners, upgraded }) =>
      Effect.callback<void>((resume) => {
        for (const listener of listeners) listener.end();
        for (const socket of upgraded) socket.destroy();
        server.close(() => resume(Effect.void));
        server.closeAllConnections();
      }),
  ).pipe(
    Effect.map(({ origin, broadcast, publish, setApp }) => ({
      origin,
      broadcast,
      publish,
      setApp,
    })),
  );
