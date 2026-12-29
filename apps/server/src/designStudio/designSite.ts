// oxlint-disable effecttsgo/node-builtin-import -- a raw HTTP server keeps SSE responses open and proxies the app's HMR socket.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import {
  DESIGN_UNMOCKED_LIMIT,
  DesignCrash,
  DesignEditSession,
  type DesignInspectCommand,
  DesignInspectEvent,
  type DesignScreen,
  type DesignStyleProperty,
  DesignStudioError,
  type DesignStudioState,
  type DesignStyling,
  type DesignSystemToken,
  type DesignUnmocked,
} from "@t3tools/contracts/designStudio";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { flattenTokens } from "./designTokens.ts";
import { STUDIO_EDITOR_JS } from "./editor.ts";
import { childTextAt, editElementClasses, elementAt, elementName, parseJsx } from "./jsxSource.ts";
import { JsxStyleEdit, applyJsxStyleEdit } from "./styleEdit.ts";
import { type ClassChanges, classSuffix, stateVariant } from "./tailwindClasses.ts";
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

/** `POST /__studio/unmocked`: the requests a screen made that no mock answered; `[]` on load. */
const UnmockedReport = Schema.Struct({
  path: Schema.String.check(Schema.isMaxLength(2000)),
  at: Schema.Finite,
  requests: Schema.Array(Schema.String.check(Schema.isMaxLength(2000))).check(
    Schema.isMaxLength(DESIGN_UNMOCKED_LIMIT),
  ),
});
const decodeUnmockedReport = Schema.decodeUnknownOption(Schema.fromJsonString(UnmockedReport));

/** The app a site forwards its other paths to, and the folders its screens' text may be written in. */
export interface AppTarget {
  readonly origin: string;
  readonly sources: ReadonlyArray<string>;
}

/** How the inspector writes styles in the app, and the Tailwind theme's values when it uses classes. */
export interface AppStyling {
  readonly styling: DesignStyling;
  readonly tokens: ReadonlyArray<DesignSystemToken>;
}

/** The last edits made from edit mode, so undo and redo can put a file back exactly. */
const MAX_EDITS = 200;
interface Edit {
  readonly real: string;
  readonly before: string;
  readonly after: string;
}
const makeEditLog = () => {
  const edits = new Map<string, Edit>();
  let next = 0;
  return {
    /** Writes the file and remembers both versions; the id goes back to the page. */
    save: async (real: string, before: string, after: string) => {
      await replaceFile(real, after);
      next += 1;
      const id = `e${next}`;
      edits.set(id, { real, before, after });
      if (edits.size > MAX_EDITS) edits.delete(edits.keys().next().value!);
      return id;
    },
    get: (id: string) => edits.get(id),
  };
};
type EditLog = ReturnType<typeof makeEditLog>;

const RevertRequest = Schema.Struct({
  edit: Schema.String.check(Schema.isMaxLength(20)),
  undo: Schema.Boolean,
});
const decodeRevert = Schema.decodeUnknownOption(Schema.fromJsonString(RevertRequest));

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

const replySaved = (response: NodeHttp.ServerResponse, edit: string) =>
  response
    .writeHead(200, { "content-type": "application/json; charset=utf-8" })
    .end(JSON.stringify({ edit }));

/** The path a page reports (absolute, from the dev runtime) relative to the workspace. */
const relativeTo = (cwd: string, file: string) =>
  NodePath.isAbsolute(file) ? NodePath.relative(cwd, file) : file;

/**
 * A text edit where the element is written: its own text child, then the text the component
 * use around it passes in (`<Button>Save</Button>`). Null when neither holds the text.
 */
const textAtLocation = async (
  cwd: string,
  app: AppTarget,
  screen: DesignScreen,
  edit: TextEdit,
) => {
  for (const location of [edit.at, edit.instance]) {
    if (!location) continue;
    const target = await writableAppSource(cwd, app, screen, relativeTo(cwd, location.file));
    if (!target) continue;
    const source = await NodeFSP.readFile(target.real, "utf8");
    const ast = parseJsx(source);
    const element = ast === null ? null : elementAt(ast, location.line, location.column);
    const at = element === null ? null : childTextAt(element, edit.from);
    if (at) return { real: target.real, source, at };
  }
  return null;
};

/**
 * A screen's text edit: the text is looked up in the screen's source, then in the app's other
 * source folders, and replaced only where it is written exactly once. Vite's HMR shows the change.
 */
const editText = async (
  cwd: string,
  app: AppTarget,
  screen: DesignScreen,
  edit: TextEdit,
  log: EditLog,
  response: NodeHttp.ServerResponse,
) => {
  const reply = replyText(response);
  const located = await textAtLocation(cwd, app, screen, edit);
  if (located) {
    const next = replaceSourceText(located.source, located.at, edit.text);
    return replySaved(response, await log.save(located.real, located.source, next));
  }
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
  const next = replaceSourceText(hit.source, hit.at, edit.text);
  replySaved(response, await log.save(hit.real, hit.source, next));
};

type Current = {
  readonly app: AppTarget | null;
  readonly screens: ReadonlyArray<DesignScreen>;
  /** Workspace-relative design tokens file from design.json, or null. */
  readonly tokens: string | null;
  readonly styling: AppStyling;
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
  log: EditLog,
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
    await editText(cwd, current.app, screen, edit, log, response);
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
 * The element's Tailwind classes with the edit made: each value as the theme token it matches,
 * or an arbitrary value. Null when the element is not where the page says.
 */
const applyClassEdit = (source: string, edit: JsxStyleEdit, styling: AppStyling) => {
  const ast = parseJsx(source);
  const element = ast === null ? null : elementAt(ast, edit.line, edit.column);
  if (element === null) return null;
  if (edit.tag !== null && elementName(element).toLowerCase() !== edit.tag) return null;
  const changes: ClassChanges = {};
  for (const [property, value] of Object.entries(edit.style) as Array<
    [DesignStyleProperty, string | null | undefined]
  >) {
    if (value === undefined) continue;
    const suffix = value === null ? null : classSuffix(property, value, edit.tokens?.[property]);
    if (value !== null && suffix === null) continue;
    changes[property] = suffix;
  }
  const textSizes = new Set(
    styling.tokens.filter((token) => token.scale === "text").map((token) => token.name),
  );
  return editElementClasses(source, element, {
    changes,
    variants: (classes) => stateVariant(edit.state ?? null, classes),
    theme: { textSizes },
  });
};

/**
 * `POST /__studio/style`: one style edit from the design panel, written at the JSX location the
 * page reports for the element: as Tailwind classes in a Tailwind app, else as inline style.
 * The app's dev server shows the change.
 */
const handleStyleEdit = async (
  cwd: string,
  current: Current,
  log: EditLog,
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
    const target = await writableAppSource(cwd, current.app, screen, relativeTo(cwd, edit.file));
    if (!target) {
      return reply(
        422,
        "This element is written outside the app's source. Ask the agent to change it.",
      );
    }
    const source = await NodeFSP.readFile(target.real, "utf8");
    if (current.styling.styling === "tailwind") {
      const written = applyClassEdit(source, edit, current.styling);
      if (written === null) return reply(409, `${target.relative} changed. Reload to edit.`);
      return replySaved(response, await log.save(target.real, source, written));
    }
    if (edit.state) {
      return reply(422, "Inline style can't target a state like hover. Ask the agent.");
    }
    const next = applyJsxStyleEdit(source, edit);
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
    replySaved(response, await log.save(target.real, source, next));
  } catch {
    reply(500, "Could not save the edit.");
  }
};

/**
 * `POST /__studio/revert`: undo (or redo) one edit, when its file is still as the edit left it
 * (or found it). Anything else changed the file since, so the edit is no longer the last word.
 */
const handleRevert = async (
  log: EditLog,
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
) => {
  const reply = replyText(response);
  if (!isOwnJsonPost(request)) return reply(403, "Forbidden");
  const body = await readBody(request, 1024);
  const decoded = body === null ? Option.none() : decodeRevert(body);
  if (Option.isNone(decoded)) return reply(400, "Bad request");
  const edit = log.get(decoded.value.edit);
  if (!edit) return reply(404, "That change is too old to undo here.");
  const [expected, next] = decoded.value.undo
    ? [edit.after, edit.before]
    : [edit.before, edit.after];
  try {
    const current = await NodeFSP.readFile(edit.real, "utf8");
    if (current !== expected) {
      return reply(409, "The file changed since. Undo it in the file, or ask the agent.");
    }
    await replaceFile(edit.real, next);
    reply(200, "{}");
  } catch {
    reply(500, "Could not undo the change.");
  }
};

/** The tokens file design.json names, flattened; `[]` without any. `cwd` is a real path. */
export const readTokens = async (cwd: string, tokens: string | null) => {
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

const MAX_REPORT_PATHS = 200;

/**
 * What screens last reported, by path: a crash, or their unmocked requests. A report older than
 * the path's last one is dropped, so a slow "loaded fine" cannot clear a newer crash.
 */
const makeReports = <R extends { readonly path: string; readonly at: number }, A>(
  decode: (body: string) => Option.Option<R>,
  value: (report: R) => A | null,
  onChange: () => void,
) => {
  const byPath = new Map<string, { readonly at: number; readonly value: A | null }>();
  const handle = async (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
    const reply = replyText(response);
    if (!isOwnJsonPost(request)) return reply(403, "Forbidden");
    const body = await readBody(request, 16 * 1024);
    const decoded = body === null ? Option.none() : decode(body);
    if (Option.isNone(decoded)) return reply(400, "Bad report");
    const { path, at } = decoded.value;
    reply(200, "");
    const previous = byPath.get(path);
    if (previous && previous.at > at) return;
    const next = value(decoded.value);
    byPath.delete(path);
    if (byPath.size >= MAX_REPORT_PATHS) byPath.delete(byPath.keys().next().value!);
    byPath.set(path, { at, value: next });
    if ((previous?.value ?? null) !== null || next !== null) onChange();
  };
  const list = () => [...byPath.values()].flatMap((entry) => (entry.value ? [entry.value] : []));
  return { handle, list };
};

const makeCrashes = (onChange: () => void) =>
  makeReports(
    decodeCrashReport,
    (report): DesignCrash | null =>
      report.crash === null ? null : { path: report.path, ...report.crash },
    onChange,
  );

const makeUnmocked = (onChange: () => void) =>
  makeReports(
    decodeUnmockedReport,
    (report): DesignUnmocked | null =>
      report.requests.length === 0
        ? null
        : { path: report.path, requests: report.requests.slice(0, DESIGN_UNMOCKED_LIMIT) },
    onChange,
  );

/**
 * Forwards a request to the app's dev server, so screens open on this site's origin and can
 * post here. With `?edit`, a page comes back with the editor appended. A page opened while the
 * dev server is down waits for `start`, then loads again, or shows why it did not start.
 */
const proxyToApp = (
  app: AppTarget,
  url: URL,
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  start: () => Promise<string | null>,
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
    const reply = replyText(response);
    const isPage = request.method === "GET" && request.headers.accept?.includes("text/html");
    if (!isPage) return reply(502, "The app's preview server does not answer.");
    void start().then(
      (problem) => {
        if (problem !== null) return reply(502, problem);
        response.writeHead(307, { location: `${url.pathname}${url.search}` }).end();
      },
      () => reply(502, "The app's preview server could not be started."),
    );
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
 * `onCrash` runs when `crashes()` changes; `startApp` starts the app's dev server when a page is
 * opened while it is down, and answers with the problem when it can't.
 */
export const designSite = (
  cwd: string,
  onCrash: () => void,
  startApp: () => Promise<string | null>,
) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        // realpath so the containment check holds when the project path has a symlink in it.
        const realCwd = await NodeFSP.realpath(cwd);
        const listeners = new Set<NodeHttp.ServerResponse>();
        const upgraded = new Set<NodeNet.Socket>();
        const crashes = makeCrashes(onCrash);
        const unmocked = makeUnmocked(onCrash);
        let stateJson = '{"journeys":[],"roles":[]}';
        let current: Current = {
          app: null,
          screens: [],
          tokens: null,
          styling: { styling: "inline", tokens: [] },
        };
        const log = makeEditLog();
        // The board opens many pages at once; they wait for one start.
        let starting: Promise<string | null> | null = null;
        const start = () =>
          (starting ??= startApp().finally(() => {
            starting = null;
          }));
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
            if (current.app) return proxyToApp(current.app, url, request, response, start);
            return void response
              .writeHead(404, { "content-type": "text/plain; charset=utf-8" })
              .end("design/design.json declares no app preview.");
          }
          if (request.method === "POST" && url.pathname === "/__studio/edit") {
            return void handleEdit(realCwd, current, log, request, response);
          }
          if (request.method === "POST" && url.pathname === "/__studio/revert") {
            return void handleRevert(log, request, response);
          }
          if (request.method === "POST" && url.pathname === "/__studio/crash") {
            return void crashes.handle(request, response);
          }
          if (request.method === "POST" && url.pathname === "/__studio/unmocked") {
            return void unmocked.handle(request, response);
          }
          if (request.method === "POST" && url.pathname === "/__studio/style") {
            return void handleStyleEdit(realCwd, current, log, request, response);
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
            const { styling } = current.styling;
            const tokens = current.styling.tokens.filter((token) => token.scale !== "shadow");
            void readTokens(realCwd, current.tokens).then((designTokens) =>
              sendText(
                response,
                "application/json; charset=utf-8",
                JSON.stringify({ styling, tokens, designTokens }),
              ),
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
          setApp: (app: AppTarget | null, tokens: string | null, styling: AppStyling) => {
            current = { ...current, app, tokens, styling };
          },
          crashes: crashes.list,
          unmocked: unmocked.list,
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
    Effect.map(({ origin, publish, setApp, crashes, unmocked, inspect, command }) => ({
      origin,
      publish,
      setApp,
      crashes,
      unmocked,
      inspect,
      command,
    })),
  );
