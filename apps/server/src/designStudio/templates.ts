/**
 * Files `design init` writes into a React project, and the pages the studio's site serves from
 * memory. StudioRoot and studioSource are ours: init refreshes them when their template changes,
 * while their first line is ours. The rest is written only when missing, so a team can edit it.
 */
// oxlint-disable effecttsgo/node-builtin-import -- a template's version is a plain content hash.
import * as NodeCrypto from "node:crypto";

/**
 * A generated file with its template's version on the second line, so init can tell a file that
 * needs a refresh from one the project's formatter, linter or team changed. Kept out of the
 * app's ESLint, whose rules we can't know.
 */
const generated = (marker: string, body: string) => {
  const version = NodeCrypto.createHash("sha256").update(body).digest("hex").slice(0, 12);
  return `${marker}\n// version: ${version}\n/* eslint-disable */\n${body}`;
};

/** Init writes a generated file when it is missing, or is ours and from another template version. */
export const needsRefresh = (existing: string | null, marker: string, next: string) =>
  existing === null ||
  (existing.startsWith(marker) && existing.split(/\r?\n/)[1] !== next.split("\n")[1]);

/** First line of StudioRoot.tsx; a team deletes it to own the file. */
export const STUDIO_ROOT_MARKER =
  '// studio-root: written by T3 Code\'s Design Studio. "design init" refreshes it; delete this line to keep your edits.';

/**
 * The repo's StudioRoot, at `<app>/src/prototype/StudioRoot.tsx`: loaded in dev for
 * `/prototype/<journey>/<screen>` paths only. `design` is the path from that folder to `design/`.
 */
export const studioRootTsx = (design: string) =>
  generated(
    STUDIO_ROOT_MARKER,
    String.raw`//
// Contract (stable): renders src/prototype/<journey>/<screen>.tsx for /prototype/<journey>/<screen>.
//   ?variant=<name>  renders <screen>--<name>.tsx instead, a variant of the screen
//   ?state=<name>  starts MSW with that export of design/mocks/<journey>/<screen>.ts ("ready" when missing)
//   ?as=<role>     adds that export of design/mocks/roles.ts (the mocked user; the first when missing)
//   ?theme=light|dark  applies the theme the way design/design.json "theme" says ("class" or an attribute)
// API calls no mock answers fail with 501 instead of reaching a real API.
// Crashes (Vite errors, render errors) are reported to Design Studio, which offers "Fix with agent".
import { Component, Suspense, lazy, useEffect, useState } from "react";
import type { ComponentType, ErrorInfo, ReactNode } from "react";
import { HttpResponse, http, passthrough, type RequestHandler } from "msw";
import { setupWorker } from "msw/browser";

type Module = Record<string, unknown>;
type Crash = { source: "vite" | "react"; message: string; file: string | null };

const screens = import.meta.glob<{ default: ComponentType }>("./*/*.tsx");
const mocks = import.meta.glob<Module>("${design}/mocks/*/*.ts");
const roles = import.meta.glob<Module>("${design}/mocks/roles.ts");
const config = import.meta.glob<Module>("${design}/design.json", { eager: true, import: "default" });

// The app's Vite base, "/" or e.g. "/teams/"; screen routes are written without it.
const BASE = import.meta.env.BASE_URL;
const params = new URLSearchParams(location.search);
const [, journey = "", screen = ""] = /^prototype\/([^/]+)\/([^/]+)\/?$/.exec(location.pathname.slice(BASE.length)) ?? [];
const variant = params.get("variant");
const screenFile = screen + (variant ? "--" + variant : "") + ".tsx";
const loadScreen = screens["./" + journey + "/" + screenFile];
const Screen = loadScreen ? lazy(loadScreen) : null;

/** Tells Design Studio how this screen is doing; the newest report per path wins. */
function report(crash: Crash | null) {
  void fetch("/__studio/crash", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: location.pathname, at: performance.timeOrigin + performance.now(), crash }),
  }).catch(() => undefined);
}
report(null);

// Requests no mock answered on this load, for Design Studio's bar; an empty list clears the last load's.
const missing = new Set<string>();
let missingTimer: ReturnType<typeof setTimeout> | undefined;
function reportUnmocked() {
  void fetch("/__studio/unmocked", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: location.pathname, at: performance.timeOrigin + performance.now(), requests: [...missing].slice(0, 20).map((request) => request.slice(0, 2000)) }),
  }).catch(() => undefined);
}
reportUnmocked();

// Screens link with plain, base-free hrefs ("/prototype/<journey>/<id>"): before the browser
// follows one, put it under the app's base and keep the role and theme.
document.addEventListener(
  "click",
  (event) => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (!link || link.origin !== location.origin) return;
    if (BASE !== "/" && link.pathname.startsWith("/prototype/")) link.pathname = BASE + link.pathname.slice(1);
    if (!link.pathname.startsWith(BASE + "prototype/")) return;
    for (const name of ["as", "theme"]) {
      const value = params.get(name);
      const search = new URLSearchParams(link.search);
      if (value === null || search.has(name)) continue;
      search.set(name, value);
      link.search = search.toString();
    }
  },
  true,
);

function applyTheme() {
  const theme = params.get("theme");
  if (theme !== "light" && theme !== "dark") return;
  const html = document.documentElement;
  const setting = Object.values(config)[0]?.theme;
  html.style.colorScheme = theme;
  if (typeof setting === "string" && setting !== "class") return html.setAttribute(setting, theme);
  html.classList.toggle("dark", theme === "dark");
  html.classList.toggle("light", theme === "light");
}
applyTheme();

function handlers(module: Module, name: string | null): Array<RequestHandler> {
  const value = name === null ? undefined : module[name];
  return Array.isArray(value) ? value : [];
}

/** The roles file's first export (named by studioSource; a module lists its exports A to Z). */
function defaultRole(people: Module): string | null {
  const first = people.__t3DefaultRole;
  return typeof first === "string" ? first : (Object.keys(people)[0] ?? null);
}

/**
 * Runs after every mock. A write, or a read that looks like an API call (it sends a token or
 * asks for JSON), would reach a real API with the developer's session, so it fails instead.
 * Anything else (modules, images, fonts, static files) goes to the network.
 */
const unmocked = http.all("*", ({ request }) => {
  const url = new URL(request.url);
  const read = request.method === "GET" || request.method === "HEAD";
  const asksForData = request.headers.has("authorization") || /json/.test(request.headers.get("accept") ?? "");
  // This page's own files and the studio's endpoints.
  const own = url.origin === location.origin && (url.pathname.startsWith("/__studio/") || (read && /\.\w+$/.test(url.pathname)));
  if (own || (read && !asksForData)) return passthrough();
  const message = "No mock for " + request.method + " " + request.url + ". Add a handler to design/mocks/" + journey + "/" + screen + ".ts or design/mocks/roles.ts.";
  console.warn("[Design Studio] " + message);
  missing.add(request.method + " " + request.url);
  clearTimeout(missingTimer);
  missingTimer = setTimeout(reportUnmocked, 300);
  return HttpResponse.json({ message }, { status: 501 });
});

/**
 * A page that loaded while another one (a board card) was installing the worker is not
 * controlled by it, so its requests would skip the mocks. Wait briefly, then reload once.
 */
async function controlledByWorker() {
  const key = "studio-root:reloaded:" + location.href;
  if (!navigator.serviceWorker.controller) {
    await new Promise((resolve) => {
      navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true });
      setTimeout(resolve, 1000);
    });
  }
  if (navigator.serviceWorker.controller) return sessionStorage.removeItem(key);
  if (sessionStorage.getItem(key)) throw new Error("The mock service worker does not control this page.");
  sessionStorage.setItem(key, "1");
  location.reload();
  await new Promise(() => undefined);
}

// MSW re-serializes every cookie the page can read and throws on a name the cookie spec forbids,
// e.g. "mp_<TOKEN>_mixpanel" left on this host by another app, failing every request. Cookies
// ignore the port, so hide such names from this page (and say which), instead of all screens failing.
const COOKIE_NAME = /^[!#$%&'*+\-.^_\x60|~0-9A-Za-z]+$/;
const cookieAccess = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
const hiddenCookies = new Set<string>();
if (cookieAccess?.get && cookieAccess.set) {
  const { get, set } = cookieAccess;
  Object.defineProperty(document, "cookie", {
    configurable: true,
    get: () =>
      String(get.call(document))
        .split(/;\s*/)
        .filter((pair) => {
          const name = pair.split("=")[0]?.trim() ?? "";
          if (name === "" || COOKIE_NAME.test(name)) return true;
          if (!hiddenCookies.has(name)) {
            hiddenCookies.add(name);
            console.warn("[Design Studio] Hiding cookie \"" + name + "\" from this prototype: its name is not valid, and MSW fails every request on it. Delete it for " + location.hostname + " in the browser's site data.");
          }
          return false;
        })
        .join("; "),
    set: (value: string) => set.call(document, value),
  });
}

/** MSW with the screen's state and the role. State handlers come first, so they win. */
const mocksReady = (async () => {
  const scenarios = (await mocks["${design}/mocks/" + journey + "/" + screen + ".ts"]?.()) ?? {};
  const people = (await roles["${design}/mocks/roles.ts"]?.()) ?? {};
  const worker = setupWorker(unmocked);
  await worker.start({
    onUnhandledRequest: "bypass",
    quiet: true,
    serviceWorker: { url: BASE + "mockServiceWorker.js" },
  });
  await controlledByWorker();
  const as = params.get("as");
  const role = as !== null && as in people ? as : defaultRole(people);
  worker.use(...handlers(scenarios, params.get("state") ?? "ready"), ...handlers(people, role));
})();

/** The first app file in an error's stack or message, e.g. "/src/prototype/example/tasks.tsx". */
function fileOf(error: Error): string | null {
  const text = (error.stack ?? "") + "\n" + error.message;
  for (const [, path = ""] of text.matchAll(/https?:\/\/[^/\s]+(\/[^?:\s)]+)/g)) {
    const file = path.startsWith(BASE) ? "/" + path.slice(BASE.length) : path;
    if (!/^\/(node_modules\/|@)/.test(file)) return file;
  }
  return null;
}

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const where = (info.componentStack ?? "").trim().split("\n").slice(0, 3).join("\n");
    report({ source: "react", message: error.message + (where ? "\n" + where : ""), file: fileOf(error) });
  }

  render() {
    if (this.state.error === null) return this.props.children;
    return (
      <pre data-studio-crashed style={{ margin: 16, padding: 16, whiteSpace: "pre-wrap", font: "13px ui-monospace, monospace", color: "#b91c1c", background: "#fef2f2", borderRadius: 8 }}>
        {this.state.error.message}
      </pre>
    );
  }
}

// A crashed screen reloads once Vite applies the fix; the Vite overlay is reported as it shows.
// Outside React: Vite drops these listeners itself, and Vite 4 has no hot.off.
if (import.meta.hot) {
  let crashed = false;
  import.meta.hot.on("vite:error", ({ err }: { err: { message: string; id?: string } }) => {
    crashed = true;
    report({ source: "vite", message: err.message, file: err.id ?? null });
  });
  import.meta.hot.on("vite:afterUpdate", () => {
    if (crashed || document.querySelector("[data-studio-crashed]")) location.reload();
  });
}

export default function StudioRoot() {
  const [started, setStarted] = useState<boolean | Error>(false);

  useEffect(() => {
    mocksReady.then(
      () => setStarted(true),
      (error: unknown) => setStarted(error instanceof Error ? error : new Error(String(error))),
    );
  }, []);

  if (Screen === null) {
    return <p style={{ margin: 16 }}>No screen at {location.pathname}. Add src/prototype/{journey || "<journey>"}/{screen ? screenFile : "<screen>.tsx"}.</p>;
  }
  if (started instanceof Error) {
    return <Boundary><Throw error={new Error("Mock Service Worker did not start: " + started.message)} /></Boundary>;
  }
  if (!started) return null;
  return (
    <Boundary>
      <Suspense fallback={null}>
        <Screen />
      </Suspense>
    </Boundary>
  );
}

// Returns null, not ReactNode: TypeScript before 5.1 takes only elements and null from a component.
function Throw(props: { error: Error }): null {
  throw props.error;
}
`,
  );

/**
 * `<app>/src/prototype/index.tsx`: the dev-only gate the app's entry wraps its root in. In a
 * build, `import.meta.env.DEV` is false, and studioSource swaps StudioRoot for an empty module.
 */
export const PROTOTYPE_INDEX_TSX = String.raw`// Design Studio prototypes: dev-only /prototype/* screens. Written by "design init"; yours to keep.
/* eslint-disable */
import { Suspense, lazy } from "react";
import type { ReactNode } from "react";

const StudioRoot = import.meta.env.DEV ? lazy(() => import("./StudioRoot")) : null;

/** In dev, /prototype/* paths show Design Studio screens; every other path shows the app. */
export function WithPrototypes(props: { children: ReactNode }) {
  const prototype = import.meta.env.BASE_URL + "prototype/";
  if (StudioRoot === null || !window.location.pathname.startsWith(prototype)) return <>{props.children}</>;
  return (
    <Suspense fallback={null}>
      <StudioRoot />
    </Suspense>
  );
}
`;

/** First line of studioSource.ts; a team deletes it to own the file. */
export const STUDIO_SOURCE_MARKER =
  '// studio-source: written by T3 Code\'s Design Studio. "design init" refreshes it; delete this line to keep your edits.';

/** Where studioSource serves the app's resolved Tailwind 3 theme on its dev server. */
export const TAILWIND_THEME_PATH = "/__t3-studio/tailwind-theme.json";

/**
 * `<app>/src/prototype/studioSource.ts`, a Vite plugin the app's config adds. It answers what only
 * the app can: where JSX is written, its resolved Tailwind 3 theme, its copy of MSW's worker.
 */
export const studioSourceTs = (design: string) =>
  generated(
    STUDIO_SOURCE_MARKER,
    String.raw`//
// In dev (not tests): each DOM element written in the app gets data-t3-src="<file>:<line>:<column>",
// and each component element (<Button>) records where it is used, so Design Studio's design panel
// changes the exact place an element is written. It also lets the dev server read design/ (mocks,
// design.json) when that folder is outside the app, and serves MSW's worker and the app's
// Tailwind 3 theme. In a build: StudioRoot is an empty module, so no prototype code is bundled.
// @ts-ignore -- the app may not have @types/node
import { existsSync, readFileSync } from "node:fs";
// @ts-ignore -- the app may not have @types/node
import { createRequire } from "node:module";
import { searchForWorkspaceRoot, type Plugin } from "vite";

const here = (path: string) =>
  decodeURIComponent(new URL(path, import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1");
const DESIGN = here("${design}/");
const STUDIO_ROOT = here("./StudioRoot.tsx");

const RUNTIME = "\0t3-studio-jsx-dev-runtime";

const RUNTIME_CODE = [
  'import { Fragment, jsxDEV as reactJsxDEV } from "react/jsx-dev-runtime";',
  "export { Fragment };",
  "const sources = (window.__t3StudioSources ??= new WeakMap());",
  "export function jsxDEV(type, props, key, isStatic, source, self) {",
  "  const at = source && source.fileName ? source : null;",
  '  if (at && typeof type === "string" && props && !("data-t3-src" in props)) {',
  '    props = { ...props, "data-t3-src": at.fileName + ":" + at.lineNumber + ":" + at.columnNumber };',
  "  }",
  "  const element = reactJsxDEV(type, props, key, isStatic, source, self);",
  '  if (at && typeof type !== "string" && element && element.props) sources.set(element.props, at);',
  "  return element;",
  "}",
].join("\n");

/** The app's Tailwind 3 theme with presets, plugins and extend applied, as JSON. */
function tailwindTheme(root: string): string {
  const load = createRequire(root + "/package.json");
  const file = ["ts", "js", "cjs", "mjs"].map((ext) => root + "/tailwind.config." + ext).find((path) => existsSync(path));
  if (!file) throw new Error("No Tailwind config.");
  // Read again what the app's own config and presets say now; require keeps the first copy.
  for (const path of Object.keys(load.cache)) {
    if (path.startsWith(root + "/") && !path.includes("/node_modules/")) delete load.cache[path];
  }
  let config;
  try {
    config = load("tailwindcss/loadConfig")(file);
  } catch {
    // Tailwind before 3.3 has no loadConfig and reads its config with require.
    config = load(file);
  }
  const { colors, spacing, borderRadius, fontSize, fontWeight, lineHeight, opacity, borderWidth, boxShadow } =
    load("tailwindcss/resolveConfig")(config.default ?? config).theme;
  return JSON.stringify(
    { colors, spacing, borderRadius, fontSize, fontWeight, lineHeight, opacity, borderWidth, boxShadow },
    (_key, value) => (typeof value === "function" ? value({ opacityValue: "1" }) : value),
  );
}

export function studioSource(): Plugin {
  let root = ".";
  let base = "/";
  let build = false;
  return {
    name: "t3-studio-source",
    enforce: "pre",
    apply: (_config, env) => env.command === "build" || env.mode !== "test",
    // Setting fs.allow drops Vite's own workspace root, so it is kept beside design/.
    config: (config) => ({
      server: {
        fs: {
          allow: config.server?.fs?.allow
            ? [DESIGN]
            : [searchForWorkspaceRoot(config.root ?? "."), DESIGN],
        },
      },
    }),
    configResolved(resolved) {
      root = resolved.root;
      base = resolved.base;
      build = resolved.command === "build";
    },
    configureServer(server) {
      const files: Record<string, [type: string, read: () => string]> = {
        "${TAILWIND_THEME_PATH}": ["application/json", () => tailwindTheme(root)],
        [base + "mockServiceWorker.js"]: [
          "text/javascript",
          () => readFileSync(createRequire(root + "/package.json").resolve("msw/mockServiceWorker.js"), "utf8"),
        ],
      };
      server.middlewares.use((request, response, next) => {
        const file = files[(request.url ?? "").split("?")[0] ?? ""];
        if (!file) return next();
        try {
          const body = file[1]();
          response.setHeader("content-type", file[0]);
          response.setHeader("cache-control", "no-store");
          response.end(body);
        } catch {
          next();
        }
      });
    },
    resolveId(id, importer) {
      if (build) return null;
      // design/ may sit outside the app, above its node_modules: resolve its packages from the app.
      if (importer?.startsWith(DESIGN) && /^[\w@]/.test(id)) {
        return this.resolve(id, root + "/index.html", { skipSelf: true });
      }
      // Not for virtual importers ("\0…"): this runtime, and the proxy older versions of
      // @vitejs/plugin-react put in front of React's, which would import each other in a circle.
      if (id !== "react/jsx-dev-runtime" || !importer || importer.startsWith("\0")) return null;
      return importer.includes("/node_modules/") ? null : RUNTIME;
    },
    load(id) {
      if (build) return id === STUDIO_ROOT ? "export default () => null;" : null;
      return id === RUNTIME ? RUNTIME_CODE : null;
    },
    // A module lists its exports A to Z, so StudioRoot can't see which role is written first.
    transform(code, id) {
      if (build || id.split("?")[0] !== DESIGN + "mocks/roles.ts") return null;
      const first = /^\s*export\s+(?:const|let|var|(?:async\s+)?function)\s+([A-Za-z_$][\w$]*)/m.exec(code)?.[1];
      return first ? { code: code + "\nexport const __t3DefaultRole = " + JSON.stringify(first) + ";\n", map: null } : null;
    },
  };
}
`,
  );

/** Read by agents working on prototypes. Short on purpose: it is loaded into context. */
export const designAgentsMd = (prototypes: string) => `# Design prototypes

Prototypes are React screens inside this app, shown live in T3 Code's Design Studio. They run in
dev only, under \`/prototype/*\`. APIs and logins are mocked with MSW. To hand a screen to the
product, move its component into a real route and its mocks into the app's tests or fixtures.

## Layout

- \`${prototypes}/<journey>/journey.json\`:
  \`{ "title", "entry", "screens": { "<id>": { "title", "route": "/prototype/<journey>/<id>" } } }\`
- \`${prototypes}/<journey>/<id>.tsx\`: one screen, a default-exported component.
- \`${prototypes}/<journey>/<id>--<variant>.tsx\`: a variant of the screen, opened with
  \`?variant=<variant>\`. Same route and mocks.
- \`design/mocks/<journey>/<id>.ts\`: the screen's states. Each named export is a state, a list of
  MSW handlers: \`export const ready = [http.get("*/api/tasks", () => HttpResponse.json(tasks))]\`.
  \`*/\` matches the API on any origin. Mock every call the screen makes: one without a mock fails
  with 501 and is named in the browser console; it never reaches a real API.
  Use \`ready\`, \`empty\`, \`error\` and \`loading\` (\`await delay("infinite")\`) where they fit.
  \`ready\` is the default; the studio lists the exports in source order.
- \`design/mocks/roles.ts\`: mocked users, one named export per role, each a list of handlers for
  the app's auth or user endpoint. The first is the default. Replace the example's
  \`*/api/me\` with the endpoints this app really reads its user and permissions from.
- \`design/design.json\` \`"components"\`: where \`design_components\` looks. Without it, the app's
  \`src/components\`. If the app's screens import their UI from a package, list it, with the folder
  when both apply: \`["@acme/ui", "src/components"]\`.
- \`${prototypes}/StudioRoot.tsx\`, \`index.tsx\` and \`studioSource.ts\` run the screens. Don't edit them.

## Every screen

- Build from the design system. Call \`design_components\` first: use its components (import them
  by \`importPath\`, pick their props and variants) instead of raw markup, and its tokens for
  spacing, color, radius and type (in Tailwind, classes such as \`p-4\`, \`text-muted-foreground\`).
  No arbitrary values (\`p-[13px]\`), raw hex or raw px: the studio counts them as off-system.
- Fetch real API paths with the app's own data code; never hard-code data in the screen. A state
  changes what the mocks return, not what the screen renders.
- A screen renders outside the app's root component, so wrap it in any provider it needs.
- Link screens with plain links: \`<a href="/prototype/<journey>/<id>">\`. The role and theme carry
  over; add \`?state=\` to open a state.
- Add the screen to \`journey.json\` and give it a mocks file, then check every state.

## Variants

Asked for N variants of a screen, or of one element on it: write one \`<id>--<variant>.tsx\` per
variant, copied from \`<id>.tsx\`, each with a short kebab-case name saying what it tries
(\`dense\`, \`card-grid\`). Change only what the variant explores and leave \`<id>.tsx\` as it is.
The designer compares them side by side in the studio and makes one the default there.

## Feedback from the preview

A preview URL's path is the screen's route; \`?variant=\`, \`?state=\`, \`?as=\` and \`?theme=\` pick
the variant, state, role and theme. Edit the screen's file; the open preview updates by itself.
Look at the result before you finish.
`;

/** Claude Code reads nested CLAUDE.md files, not AGENTS.md; this imports the same guide. */
export const DESIGN_CLAUDE_MD = "@AGENTS.md\n";

export const EXAMPLE_JOURNEY_JSON = `{
  "title": "Example",
  "entry": "tasks",
  "screens": {
    "tasks": { "title": "Tasks", "route": "/prototype/example/tasks" },
    "task": { "title": "Task", "route": "/prototype/example/task" }
  }
}
`;

export const EXAMPLE_TASKS_TSX = String.raw`import { useEffect, useState } from "react";

type Task = { id: string; title: string; owner: string; done: boolean };
type Me = { name: string; role: string };

export default function Tasks() {
  const [me, setMe] = useState<Me | null>(null);
  const [tasks, setTasks] = useState<Array<Task> | "failed" | null>(null);

  useEffect(() => {
    fetch("/api/me")
      .then((response) => (response.ok ? response.json() : null))
      .then(setMe, () => setMe(null));
    fetch("/api/tasks")
      .then((response) => {
        if (!response.ok) throw new Error(response.statusText);
        return response.json();
      })
      .then(setTasks, () => setTasks("failed"));
  }, []);

  return (
    <main style={{ maxWidth: "30rem", margin: "3rem auto", padding: "0 1rem", fontFamily: "system-ui" }}>
      {me ? <p>Signed in as {me.name} ({me.role})</p> : <p>Signed out</p>}
      <h1>Tasks</h1>
      {tasks === null ? <p>Loading tasks…</p> : null}
      {tasks === "failed" ? <p role="alert">Could not load tasks. Try again.</p> : null}
      {Array.isArray(tasks) && tasks.length === 0 ? <p>No tasks yet.</p> : null}
      {Array.isArray(tasks) && tasks.length > 0 ? (
        <ul>
          {tasks.map((task) => (
            <li key={task.id}>
              <a href="/prototype/example/task">{task.title}</a> · {task.owner}
            </li>
          ))}
        </ul>
      ) : null}
    </main>
  );
}
`;

export const EXAMPLE_TASK_TSX = String.raw`import { useEffect, useState } from "react";

type Task = { id: string; title: string; owner: string; done: boolean };

export default function TaskDetail() {
  const [task, setTask] = useState<Task | null>(null);

  useEffect(() => {
    fetch("/api/tasks/1")
      .then((response) => response.json())
      .then(setTask, () => setTask(null));
  }, []);

  return (
    <main style={{ maxWidth: "30rem", margin: "3rem auto", padding: "0 1rem", fontFamily: "system-ui" }}>
      <a href="/prototype/example/tasks">Back to tasks</a>
      <h1>{task ? task.title : "Task"}</h1>
      {task ? <p>{task.owner} · {task.done ? "Done" : "Open"}</p> : null}
    </main>
  );
}
`;

export const EXAMPLE_TASKS_MOCKS_TS = String.raw`import { HttpResponse, delay, http } from "msw";

const tasks = [
  { id: "1", title: "Review onboarding copy", owner: "Palistha Shrestha", done: false },
  { id: "2", title: "Ship the empty state", owner: "Bibek Shrestha", done: true },
];

export const ready = [http.get("*/api/tasks", () => HttpResponse.json(tasks))];

export const empty = [http.get("*/api/tasks", () => HttpResponse.json([]))];

export const error = [
  http.get("*/api/tasks", () => HttpResponse.json({ message: "Server error" }, { status: 500 })),
];

export const loading = [
  http.get("*/api/tasks", async () => {
    await delay("infinite");
    return HttpResponse.json([]);
  }),
];
`;

export const EXAMPLE_TASK_MOCKS_TS = String.raw`import { HttpResponse, http } from "msw";

export const ready = [
  http.get("*/api/tasks/:id", () =>
    HttpResponse.json({ id: "1", title: "Review onboarding copy", owner: "Palistha Shrestha", done: false }),
  ),
];
`;

export const ROLES_TS = String.raw`import { HttpResponse, http } from "msw";

// Mocked users: ?as=<export> picks one, and the first is the default. Point these handlers at
// the endpoints the app reads its user and permissions from; "*/" matches any origin.

export const member = [
  http.get("*/api/me", () => HttpResponse.json({ name: "Bijen Shrestha", role: "member" })),
];

export const admin = [
  http.get("*/api/me", () => HttpResponse.json({ name: "Swarna Jang Maden", role: "admin" })),
];

export const signedOut = [http.get("*/api/me", () => new HttpResponse(null, { status: 401 }))];
`;

/**
 * The board, served at `/__studio/board` from memory (never written to the project). Every
 * screen as a live thumbnail; `?screen=<journey>/<id>` compares one screen's variants and states. Also
 * `?journey=`, `?theme=` and `?frame=phone|tablet|desktop`. Reloads its list when the studio's
 * state changes; screens update themselves through the app's dev server.
 */
export const STUDIO_BOARD_HTML = String.raw`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Board</title>
<style>
  :root { color-scheme: light dark; font: 13px/1.4 system-ui, sans-serif; }
  body { margin: 0; padding: 16px; background: Canvas; color: CanvasText; }
  h2 { margin: 0 0 10px; font-size: 13px; font-weight: 600; }
  section + section { margin-top: 24px; }
  .grid { display: flex; flex-wrap: wrap; gap: 16px; }
  .card { display: block; color: inherit; text-decoration: none; }
  .frame { position: relative; overflow: hidden; border-radius: 8px; background: #fff;
    outline: 1px solid color-mix(in srgb, CanvasText 14%, transparent); }
  .card:hover .frame { outline: 2px solid Highlight; }
  .frame iframe { position: absolute; inset: 0 auto auto 0; border: 0; transform-origin: 0 0;
    pointer-events: none; }
  .label { margin-top: 6px; }
  .muted { opacity: 0.6; }
  .empty { opacity: 0.6; }
</style>
</head>
<body>
<main id="board"></main>
<script>
(function () {
  var FRAMES = {
    phone: { width: 390, height: 844, thumb: 180 },
    tablet: { width: 1024, height: 768, thumb: 300 },
    desktop: { width: 1440, height: 900, thumb: 360 },
  };
  var query = new URLSearchParams(location.search);
  var theme = query.get("theme");
  var frame = FRAMES[query.get("frame")] || FRAMES.phone;
  var only = query.get("screen");
  var journeyOnly = query.get("journey");
  if (theme === "light" || theme === "dark") document.documentElement.style.colorScheme = theme;
  var root = document.getElementById("board");

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) { node.setAttribute(key, attrs[key]); });
    (children || []).forEach(function (child) {
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    });
    return node;
  }

  function screenUrl(screen, state, role, variant) {
    var params = new URLSearchParams();
    if (variant) params.set("variant", variant);
    if (state) params.set("state", state);
    if (role) params.set("as", role);
    if (theme === "light" || theme === "dark") params.set("theme", theme);
    var search = params.toString();
    return screen.url + (search ? "?" + search : "");
  }

  function card(screen, state, role, detail, variant) {
    var url = screenUrl(screen, state, role, variant);
    var scale = frame.thumb / frame.width;
    var iframe = el("iframe", {
      src: url, loading: "lazy", tabindex: "-1", scrolling: "no", "aria-hidden": "true",
    });
    iframe.style.width = frame.width + "px";
    iframe.style.height = frame.height + "px";
    iframe.style.transform = "scale(" + scale + ")";
    var box = el("div", { class: "frame" }, [iframe]);
    box.style.width = frame.thumb + "px";
    box.style.height = Math.round(frame.height * scale) + "px";
    var label = el("div", { class: "label" }, [screen.title || screen.id]);
    if (detail) label.appendChild(el("span", { class: "muted" }, [" · " + detail]));
    return el("a", { class: "card", href: url }, [box, label]);
  }

  function render(state) {
    root.textContent = "";
    var shown = 0;
    var role = state.roles[0] || null;
    state.journeys.forEach(function (journey) {
      if (journeyOnly && journey.name !== journeyOnly) return;
      var cards = [];
      var variantCards = [];
      journey.screens.forEach(function (screen) {
        if (only && only !== journey.name + "/" + screen.id) return;
        if (!only) return cards.push(card(screen, screen.states[0] || null, role, ""));
        var first = screen.states[0] || null;
        var variants = screen.variants || [];
        if (variants.length > 0) {
          variantCards.push(card(screen, first, role, "default", null));
          variants.forEach(function (v) { variantCards.push(card(screen, first, role, v, v)); });
        }
        var states = screen.states.length > 0 ? screen.states : [null];
        states.forEach(function (s) { cards.push(card(screen, s, role, s || "")); });
      });
      if (cards.length === 0) return;
      shown += cards.length + variantCards.length;
      var title = journey.title || journey.name;
      if (variantCards.length > 0) {
        root.appendChild(el("section", {}, [
          el("h2", {}, [title + " · variants"]),
          el("div", { class: "grid" }, variantCards),
        ]));
      }
      root.appendChild(el("section", {}, [
        el("h2", {}, [variantCards.length > 0 ? title + " · states" : title]),
        el("div", { class: "grid" }, cards),
      ]));
    });
    if (shown === 0) root.appendChild(el("p", { class: "empty" }, ["No screens yet."]));
    document.title = only ? "Compare" : "Board";
  }

  function load() {
    fetch("/__studio/state.json", { cache: "no-store" })
      .then(function (response) { return response.json(); })
      .then(render);
  }

  load();
  new EventSource("/__studio/events").onmessage = load;
})();
</script>
</body>
</html>
`;
