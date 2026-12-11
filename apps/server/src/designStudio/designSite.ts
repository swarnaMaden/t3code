// @effect-diagnostics nodeBuiltinImport:off - a raw HTTP server keeps SSE responses open for live reload.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import {
  DESIGN_STUDIO_FOLDER,
  DesignEditSession,
  type DesignInspectCommand,
  DesignInspectEvent,
  type DesignScreen,
  DesignStudioError,
  type DesignStudioState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { flattenTokens } from "./designTokens.ts";
import { STUDIO_EDITOR_JS } from "./editor.ts";
import { HtmlStyleEdit, JsxStyleEdit, applyHtmlStyleEdit, applyJsxStyleEdit } from "./styleEdit.ts";
import { STUDIO_BOARD_HTML } from "./templates.ts";
import {
  AppTextEdit,
  TextEdit,
  annotateScreen,
  applyTextEdit,
  findSourceText,
  hashSource,
  replaceSourceText,
  type SourceText,
} from "./textEdit.ts";

/**
 * What a screen does on a change: swap stylesheets, reload if it is the changed page, or nothing.
 * `state` tells boards the list of screens changed; screens ignore it. A page change carries the
 * file's new hash, so a screen in edit mode skips the reload its own edit caused.
 */
export type DesignChange = {
  readonly kind: "css" | "page" | "state" | "other";
  readonly path: string;
  readonly hash?: string;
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
const decodeStyleEdit = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([HtmlStyleEdit, JsxStyleEdit])),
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

/** After an edit to an HTML screen: its new hash, and how far later `data-t3-at` offsets moved. */
const replySaved = (response: NodeHttp.ServerResponse, saved: { base: string; delta: number }) =>
  response
    .writeHead(200, { "content-type": "application/json; charset=utf-8" })
    .end(JSON.stringify(saved));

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

interface SiteFiles {
  readonly cwd: string;
  readonly designRoot: string;
}

interface Current {
  readonly app: AppTarget | null;
  readonly screens: ReadonlyArray<DesignScreen>;
  /** Workspace-relative tokens file from design.json. */
  readonly tokens: string | null;
}

/** The app screen served at this path, when the site forwards to an app. */
const appScreen = (current: Current, path: string) =>
  current.app
    ? (current.screens.find(
        (candidate) => !isHtml(candidate.file) && new URL(candidate.url).pathname === path,
      ) ?? null)
    : null;

/**
 * Reads one JSON edit posted by the editor, or replies and returns null. Only from the site's
 * own pages: the Origin must be this host, and a JSON body makes any other origin's request
 * need a CORS preflight, which this server never grants.
 */
const readEdit = async <A>(
  request: NodeHttp.IncomingMessage,
  reply: Reply,
  decode: (body: string) => Option.Option<A>,
) => {
  if (
    request.headers.origin !== `http://${request.headers.host}` ||
    !request.headers["content-type"]?.startsWith("application/json")
  ) {
    reply(403, "Forbidden");
    return null;
  }
  const body = await readBody(request, 64 * 1024);
  const decoded = body === null ? Option.none() : decode(body);
  if (Option.isNone(decoded)) {
    reply(400, "Bad edit");
    return null;
  }
  return decoded.value;
};

const textReply =
  (response: NodeHttp.ServerResponse): Reply =>
  (status, message) =>
    response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(message);

/**
 * `POST /__studio/edit`: one text edit from the editor. The file watcher tells other open
 * views of an HTML screen; an app page updates through its dev server.
 */
const handleEdit = async (
  site: SiteFiles,
  current: Current,
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
) => {
  const reply = textReply(response);
  const edit = await readEdit(request, reply, decodeEdit);
  if (edit === null) return;
  try {
    if (!("at" in edit)) {
      const screen = appScreen(current, edit.path);
      if (!current.app || !screen) return reply(404, "This page is not a Design Studio screen.");
      return await editAppText(site.cwd, current.app, screen, edit, reply);
    }
    const real = await resolveDesignFile(site.cwd, site.designRoot, edit.path);
    if (!real || !isHtml(real)) return reply(404, "Not found");
    const source = await NodeFSP.readFile(real, "utf8");
    const next = applyTextEdit(source, edit);
    if (next === "changed") return reply(409, "The screen changed since it loaded.");
    if (next === "not-text") return reply(422, "Only plain text can be edited here.");
    await replaceFile(real, next);
    replySaved(response, { base: hashSource(next), delta: next.length - source.length });
  } catch {
    reply(500, "Could not save the edit.");
  }
};

/**
 * The workspace-relative path of a JSX file an app page's element was written in, when the
 * studio may write it: the screen's own file or one under the app's source folders.
 */
const writableAppSource = async (
  cwd: string,
  app: AppTarget,
  screen: DesignScreen,
  file: string,
) => {
  const real = await resolveWorkspaceFile(cwd, file);
  if (real === null || !SOURCE_FILE.test(real)) return null;
  const relative = NodePath.relative(cwd, real).split(NodePath.sep).join("/");
  if (/(^|\/)node_modules\//.test(relative)) return null;
  const allowed =
    relative === screen.file ||
    app.sources.some((folder) => relative.startsWith(`${folder.replace(/\/+$/, "")}/`));
  return allowed ? { real, relative } : null;
};

const CLASSES_REFUSED =
  "A class forces this value with !important, and the class list is computed, so the studio can't drop it. Ask the agent.";

/**
 * `POST /__studio/style`: one style edit from the inspector, written as inline style on the
 * element. An HTML screen replies with its new hash, as a text edit does.
 */
const handleStyleEdit = async (
  site: SiteFiles,
  current: Current,
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
) => {
  const reply = textReply(response);
  const edit = await readEdit(request, reply, decodeStyleEdit);
  if (edit === null) return;
  try {
    if ("file" in edit) {
      const screen = appScreen(current, edit.path);
      if (!current.app || !screen) return reply(404, "This page is not a Design Studio screen.");
      const target = await writableAppSource(site.cwd, current.app, screen, edit.file);
      if (!target) {
        return reply(
          422,
          "This element is written outside the app's source. Ask the agent to change it.",
        );
      }
      const next = applyJsxStyleEdit(await NodeFSP.readFile(target.real, "utf8"), edit);
      if (next === "changed") return reply(409, `${target.relative} changed. Reload to edit.`);
      if (next === "classes") return reply(422, CLASSES_REFUSED);
      if (next !== "not-found" && next !== "unsupported") {
        await replaceFile(target.real, next);
        return reply(200, "Saved");
      }
      return reply(
        422,
        "This element's style is written in a way the studio can't edit. Ask the agent.",
      );
    }
    const real = await resolveDesignFile(site.cwd, site.designRoot, edit.path);
    if (!real || !isHtml(real)) return reply(404, "Not found");
    const result = applyHtmlStyleEdit(await NodeFSP.readFile(real, "utf8"), edit);
    if (result === "changed") return reply(409, "The screen changed since it loaded.");
    if (result === "classes") return reply(422, CLASSES_REFUSED);
    if (typeof result === "string") return reply(422, "This element can't be styled here.");
    await replaceFile(real, result.source);
    replySaved(response, { base: result.base, delta: result.delta });
  } catch {
    reply(500, "Could not save the edit.");
  }
};

/**
 * One edit session: the screen's open event streams, the panels listening, and the latest
 * tokens and selection the screen reported, replayed to a panel that subscribes later.
 */
interface InspectSession {
  readonly screens: Set<NodeHttp.ServerResponse>;
  readonly panels: Set<(event: DesignInspectEvent) => void>;
  readonly latest: Map<DesignInspectEvent["type"], DesignInspectEvent>;
}

const decodeInspectEvent = Schema.decodeUnknownOption(Schema.fromJsonString(DesignInspectEvent));
const isEditSession = Schema.is(DesignEditSession);

/** `GET /__studio/tokens.json`: design.json's tokens, flattened; `[]` without any. */
const readTokens = async (cwd: string, tokens: string | null) => {
  const real = tokens === null ? null : await resolveWorkspaceFile(cwd, tokens);
  if (real === null) return [];
  try {
    return flattenTokens(JSON.parse(await NodeFSP.readFile(real, "utf8")));
  } catch {
    return [];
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
const STYLE_PATH = "/__studio/style";
const TOKENS_PATH = "/__studio/tokens.json";
/** The screen's half of an edit session: `GET …/events` for commands, `POST` for what it reports. */
const INSPECT_PATH = "/__studio/inspect";

/**
 * Serves `<cwd>/design/` on a loopback port; URL paths equal workspace-relative paths. Other
 * paths go to the app design.json declares. `?edit` adds the editor to a screen, which saves
 * through `POST /__studio/edit` (text) and `POST /__studio/style` (inspector).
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
        const sessions = new Map<string, InspectSession>();
        const sessionFor = (id: string) => {
          let session = sessions.get(id);
          if (!session) {
            session = { screens: new Set(), panels: new Set(), latest: new Map() };
            sessions.set(id, session);
          }
          return session;
        };
        const dropIfIdle = (id: string) => {
          const session = sessions.get(id);
          if (session && session.screens.size === 0 && session.panels.size === 0) {
            sessions.delete(id);
          }
        };
        let stateJson = '{"journeys":[]}';
        let current: Current = { app: null, screens: [], tokens: null };
        const sendText = (response: NodeHttp.ServerResponse, type: string, body: string) =>
          response.writeHead(200, { "content-type": type, "cache-control": "no-store" }).end(body);
        const server = NodeHttp.createServer((request, response) => {
          const url = new URL(request.url ?? "/", "http://localhost");
          if (url.pathname === EDIT_PATH && request.method === "POST") {
            void handleEdit({ cwd: realCwd, designRoot }, current, request, response);
            return;
          }
          if (url.pathname === STYLE_PATH && request.method === "POST") {
            void handleStyleEdit({ cwd: realCwd, designRoot }, current, request, response);
            return;
          }
          const sessionId = url.searchParams.get("session");
          if (url.pathname.startsWith(INSPECT_PATH) && !isEditSession(sessionId)) {
            response.writeHead(400).end();
            return;
          }
          if (
            url.pathname === INSPECT_PATH &&
            request.method === "POST" &&
            isEditSession(sessionId)
          ) {
            void readEdit(request, textReply(response), decodeInspectEvent).then((event) => {
              if (event === null) return;
              const session = sessionFor(sessionId);
              session.latest.set(event.type, event);
              for (const panel of session.panels) panel(event);
              response.writeHead(204).end();
            });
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
          if (url.pathname === `${INSPECT_PATH}/events` && isEditSession(sessionId)) {
            response.writeHead(200, {
              "content-type": "text/event-stream",
              "cache-control": "no-store",
              connection: "keep-alive",
            });
            response.write(": ready\n\n");
            const session = sessionFor(sessionId);
            // A new page load starts with nothing selected.
            session.latest.clear();
            session.screens.add(response);
            request.on("close", () => {
              session.screens.delete(response);
              dropIfIdle(sessionId);
            });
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
          if (url.pathname === TOKENS_PATH) {
            void readTokens(realCwd, current.tokens).then((tokens) =>
              sendText(response, "application/json; charset=utf-8", JSON.stringify(tokens)),
            );
            return;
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
        /** A served file changed: a page change goes out with the file's new hash. */
        const changed = async (relativePath: string) => {
          const change = classifyChange(relativePath);
          if (change.kind !== "page") return broadcast(change);
          const source = await NodeFSP.readFile(NodePath.join(realCwd, relativePath), "utf8").catch(
            () => null,
          );
          broadcast(source === null ? change : { ...change, hash: hashSource(source) });
        };
        return {
          server,
          listeners,
          sessions,
          upgraded,
          /** Listens to an edit session's screen, starting with what it last reported. */
          inspect: (id: string, panel: (event: DesignInspectEvent) => void) => {
            const session = sessionFor(id);
            for (const event of session.latest.values()) panel(event);
            session.panels.add(panel);
            return () => {
              session.panels.delete(panel);
              dropIfIdle(id);
            };
          },
          /** Sends a command to an edit session's screen. */
          command: (id: string, command: DesignInspectCommand) => {
            const message = `data: ${JSON.stringify(command)}\n\n`;
            for (const screen of sessions.get(id)?.screens ?? []) screen.write(message);
          },
          // `localhost`, not 127.0.0.1: desktop previews of remote environments tunnel localhost.
          origin: `http://localhost:${port}`,
          changed,
          publish: (state: DesignStudioState) => {
            current = { ...current, screens: state.journeys.flatMap((journey) => journey.screens) };
            stateJson = JSON.stringify({ journeys: state.journeys });
            broadcast({ kind: "state", path: STATE_PATH });
          },
          configure: (config: {
            readonly app: AppTarget | null;
            readonly tokens: string | null;
          }) => {
            current = { ...current, ...config };
          },
        };
      },
      catch: (cause) =>
        new DesignStudioError({ cwd, message: "Could not start the Design Studio server.", cause }),
    }),
    ({ server, listeners, sessions, upgraded }) =>
      Effect.callback<void>((resume) => {
        for (const listener of listeners) listener.end();
        for (const session of sessions.values()) {
          for (const screen of session.screens) screen.end();
        }
        for (const socket of upgraded) socket.destroy();
        server.close(() => resume(Effect.void));
        server.closeAllConnections();
      }),
  ).pipe(
    Effect.map(({ origin, changed, publish, configure, inspect, command }) => ({
      origin,
      changed,
      publish,
      configure,
      inspect,
      command,
    })),
  );
