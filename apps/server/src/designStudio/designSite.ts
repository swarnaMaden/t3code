// @effect-diagnostics nodeBuiltinImport:off - a raw HTTP server keeps SSE responses open and proxies the app's HMR socket.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import {
  DesignCrash,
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
import { JsxStyleEdit, applyJsxStyleEdit } from "./styleEdit.ts";
import { STUDIO_BOARD_HTML } from "./templates.ts";
import { TextEdit, findSourceText, replaceSourceText, type SourceText } from "./textEdit.ts";

const STATE_PATH = "/__studio/state.json";
const EDITOR_PATH = "/__studio/edit.js";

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

const decodeEdit = Schema.decodeUnknownOption(Schema.fromJsonString(TextEdit));
const decodeStyleEdit = Schema.decodeUnknownOption(Schema.fromJsonString(JsxStyleEdit));
const decodeInspectEvent = Schema.decodeUnknownOption(Schema.fromJsonString(DesignInspectEvent));
const isEditSession = Schema.is(DesignEditSession);

/** What a screen's StudioRoot posts after each load (`crash: null`) or crash; `at` orders them. */
const CrashReport = Schema.Struct({
  path: Schema.String.check(Schema.isMaxLength(2000)),
  at: Schema.Finite,
  crash: Schema.NullOr(
    Schema.Struct({
      source: DesignCrash.fields.source,
      message: Schema.String.check(Schema.isMaxLength(8000)),
      file: Schema.NullOr(Schema.String.check(Schema.isMaxLength(2000))),
    }),
  ),
});
const decodeCrashReport = Schema.decodeUnknownOption(Schema.fromJsonString(CrashReport));

/** The app a site forwards its other paths to, and the folders its screens' text may be written in. */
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
 * A screen's text edit: the text is looked up in the screen's source, then in the app's other
 * source folders, and replaced only where it is written exactly once. Vite's HMR shows the change.
 */
const editText = async (
  cwd: string,
  app: AppTarget,
  screen: DesignScreen,
  edit: TextEdit,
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

type Current = {
  readonly app: AppTarget | null;
  readonly screens: ReadonlyArray<DesignScreen>;
  /** Workspace-relative design tokens file from design.json, or null. */
  readonly tokens: string | null;
};

/**
 * Only the site's own pages may post: the Origin must be this host, and a JSON body makes any
 * other origin's request need a CORS preflight, which this server never grants.
 */
const isOwnJsonPost = (request: NodeHttp.IncomingMessage) =>
  request.headers.origin === `http://${request.headers.host}` &&
  request.headers["content-type"]?.startsWith("application/json") === true;

const replyText =
  (response: NodeHttp.ServerResponse): Reply =>
  (status, message) =>
    response.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(message);

/** `POST /__studio/edit`: one text edit from the editor; the app's dev server shows the change. */
const handleEdit = async (
  cwd: string,
  current: Current,
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
) => {
  const reply = replyText(response);
  if (!isOwnJsonPost(request)) return reply(403, "Forbidden");
  const body = await readBody(request, 64 * 1024);
  const decoded = body === null ? Option.none() : decodeEdit(body);
  if (Option.isNone(decoded)) return reply(400, "Bad edit");
  const edit = decoded.value;
  const screen = current.screens.find((candidate) => new URL(candidate.url).pathname === edit.path);
  if (!current.app || !screen) return reply(404, "This page is not a Design Studio screen.");
  try {
    await editText(cwd, current.app, screen, edit, reply);
  } catch {
    reply(500, "Could not save the edit.");
  }
};

/**
 * The real and workspace-relative path of the file an element was written in, when the studio
 * may write it: the screen's own file or one under the app's source folders.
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

/**
 * `POST /__studio/style`: one style edit from the design panel, written as inline style at the
 * JSX location React reports for the element. The app's dev server shows the change.
 */
const handleStyleEdit = async (
  cwd: string,
  current: Current,
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
) => {
  const reply = replyText(response);
  if (!isOwnJsonPost(request)) return reply(403, "Forbidden");
  const body = await readBody(request, 64 * 1024);
  const decoded = body === null ? Option.none() : decodeStyleEdit(body);
  if (Option.isNone(decoded)) return reply(400, "Bad edit");
  const edit = decoded.value;
  const screen = current.screens.find((candidate) => new URL(candidate.url).pathname === edit.path);
  if (!current.app || !screen) return reply(404, "This page is not a Design Studio screen.");
  try {
    const target = await writableAppSource(cwd, current.app, screen, edit.file);
    if (!target) {
      return reply(
        422,
        "This element is written outside the app's source. Ask the agent to change it.",
      );
    }
    const next = applyJsxStyleEdit(await NodeFSP.readFile(target.real, "utf8"), edit);
    if (next === "changed") return reply(409, `${target.relative} changed. Reload to edit.`);
    if (next === "classes") {
      return reply(
        422,
        "A class forces this value with !important, and the class list is computed, so the studio can't drop it. Ask the agent.",
      );
    }
    if (next === "unsupported") {
      return reply(
        422,
        "This element's style is written in a way the studio can't edit. Ask the agent.",
      );
    }
    await replaceFile(target.real, next);
    reply(200, "Saved");
  } catch {
    reply(500, "Could not save the edit.");
  }
};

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
 * One edit session: the screen's open event streams, the panels listening, and the latest
 * tokens and selection the screen reported, replayed to a panel that subscribes later.
 */
interface InspectSession {
  readonly screens: Set<NodeHttp.ServerResponse>;
  readonly panels: Set<(event: DesignInspectEvent) => void>;
  readonly latest: Map<DesignInspectEvent["type"], DesignInspectEvent>;
}

/** The screen's half of an edit session: `GET …/events` for commands, `POST` for what it reports. */
const INSPECT_PATH = "/__studio/inspect";

const MAX_CRASH_PATHS = 200;

/**
 * Crashes by screen path, from `POST /__studio/crash`. A report older than the path's last one
 * is dropped, so a slow "loaded fine" cannot clear a newer crash.
 */
const makeCrashes = (onChange: () => void) => {
  const byPath = new Map<string, { readonly at: number; readonly crash: DesignCrash | null }>();
  const handle = async (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
    const reply = replyText(response);
    if (!isOwnJsonPost(request)) return reply(403, "Forbidden");
    const body = await readBody(request, 16 * 1024);
    const decoded = body === null ? Option.none() : decodeCrashReport(body);
    if (Option.isNone(decoded)) return reply(400, "Bad report");
    const { path, at, crash } = decoded.value;
    reply(200, "");
    const previous = byPath.get(path);
    if (previous && previous.at > at) return;
    byPath.delete(path);
    if (byPath.size >= MAX_CRASH_PATHS) byPath.delete(byPath.keys().next().value!);
    byPath.set(path, { at, crash: crash === null ? null : { path, ...crash } });
    if ((previous?.crash ?? null) !== null || crash !== null) onChange();
  };
  const list = () => [...byPath.values()].flatMap((entry) => (entry.crash ? [entry.crash] : []));
  return { handle, list };
};

/**
 * Forwards a request to the app's dev server, so screens open on this site's origin and can
 * post here. With `?edit`, a page comes back with the editor appended.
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
          `${Buffer.concat(chunks).toString("utf8")}\n<script src="${EDITOR_PATH}"></script>\n`,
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

/**
 * Serves the board on a loopback port and forwards other paths to the app, so screens open on
 * this origin and can post edits and crashes to it. `publish` sets what the board lists;
 * `onCrash` runs when `crashes()` changes.
 */
export const designSite = (cwd: string, onCrash: () => void) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        // realpath so the containment check holds when the project path has a symlink in it.
        const realCwd = await NodeFSP.realpath(cwd);
        const listeners = new Set<NodeHttp.ServerResponse>();
        const upgraded = new Set<NodeNet.Socket>();
        const crashes = makeCrashes(onCrash);
        let stateJson = '{"journeys":[],"roles":[]}';
        let current: Current = { app: null, screens: [], tokens: null };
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
        const sendText = (response: NodeHttp.ServerResponse, type: string, body: string) =>
          response.writeHead(200, { "content-type": type, "cache-control": "no-store" }).end(body);
        const server = NodeHttp.createServer((request, response) => {
          const url = new URL(request.url ?? "/", "http://localhost");
          if (!url.pathname.startsWith("/__studio/")) {
            if (current.app) return proxyToApp(current.app, url, request, response);
            return void response
              .writeHead(404, { "content-type": "text/plain; charset=utf-8" })
              .end("design/design.json declares no app preview.");
          }
          if (request.method === "POST" && url.pathname === "/__studio/edit") {
            return void handleEdit(realCwd, current, request, response);
          }
          if (request.method === "POST" && url.pathname === "/__studio/crash") {
            return void crashes.handle(request, response);
          }
          if (request.method === "POST" && url.pathname === "/__studio/style") {
            return void handleStyleEdit(realCwd, current, request, response);
          }
          const sessionId = url.searchParams.get("session");
          if (url.pathname.startsWith(INSPECT_PATH) && !isEditSession(sessionId)) {
            return void response.writeHead(400).end();
          }
          if (request.method === "POST" && url.pathname === INSPECT_PATH && sessionId) {
            if (!isOwnJsonPost(request)) return void response.writeHead(403).end();
            void readBody(request, 64 * 1024).then((body) => {
              const event = body === null ? Option.none() : decodeInspectEvent(body);
              if (Option.isNone(event)) return void response.writeHead(400).end();
              const session = sessionFor(sessionId);
              session.latest.set(event.value.type, event.value);
              for (const panel of session.panels) panel(event.value);
              response.writeHead(204).end();
            });
            return;
          }
          if (request.method !== "GET" && request.method !== "HEAD") {
            return void response.writeHead(405).end();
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
          if (url.pathname === `${INSPECT_PATH}/events` && sessionId) {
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
          if (url.pathname === "/__studio/tokens.json") {
            void readTokens(realCwd, current.tokens).then((tokens) =>
              sendText(response, "application/json; charset=utf-8", JSON.stringify(tokens)),
            );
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
          response.writeHead(404).end("Not found");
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
          publish: (state: DesignStudioState) => {
            current = { ...current, screens: state.journeys.flatMap((journey) => journey.screens) };
            stateJson = JSON.stringify({ journeys: state.journeys, roles: state.roles });
            for (const listener of listeners) listener.write("data: state\n\n");
          },
          setApp: (app: AppTarget | null, tokens: string | null) => {
            current = { ...current, app, tokens };
          },
          crashes: crashes.list,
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
    Effect.map(({ origin, publish, setApp, crashes, inspect, command }) => ({
      origin,
      publish,
      setApp,
      crashes,
      inspect,
      command,
    })),
  );
