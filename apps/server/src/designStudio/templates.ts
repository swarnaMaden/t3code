/**
 * Files `design init` writes into a React project, and the pages the studio's site serves from
 * memory. StudioRoot is ours and is refreshed on every init while its first line is ours; the
 * rest is written only when missing, so a team can edit it.
 */

/** First line of StudioRoot.tsx. Init refreshes the file only while it starts with this line. */
export const STUDIO_ROOT_MARKER =
  '// studio-root: written by T3 Code\'s Design Studio. "design init" refreshes it; delete this line to keep your edits.';

/**
 * The repo's StudioRoot, at `<app>/src/prototype/StudioRoot.tsx`: loaded in dev for
 * `/prototype/<journey>/<screen>` paths only. `design` is the path from that folder to `design/`.
 */
export const studioRootTsx = (design: string) => String.raw`${STUDIO_ROOT_MARKER}
//
// Contract (stable): renders src/prototype/<journey>/<screen>.tsx for /prototype/<journey>/<screen>.
//   ?state=<name>  starts MSW with that export of design/mocks/<journey>/<screen>.ts ("ready" when missing)
//   ?as=<role>     adds that export of design/mocks/roles.ts (the mocked user)
//   ?theme=light|dark  applies the theme the way design/design.json "theme" says ("class" or an attribute)
// Crashes (Vite errors, render errors) are reported to Design Studio, which offers "Fix with agent".
import { Component, Suspense, lazy, useEffect, useState } from "react";
import type { ComponentType, ErrorInfo, ReactNode } from "react";
import type { RequestHandler } from "msw";
import { setupWorker } from "msw/browser";

type Module = Record<string, unknown>;
type Crash = { source: "vite" | "react"; message: string; file: string | null };

const screens = import.meta.glob<{ default: ComponentType }>("./*/*.tsx");
const mocks = import.meta.glob<Module>("${design}/mocks/*/*.ts");
const roles = import.meta.glob<Module>("${design}/mocks/roles.ts");
const config = import.meta.glob<Module>("${design}/design.json", { eager: true, import: "default" });

const params = new URLSearchParams(location.search);
const [, journey = "", screen = ""] = /^\/prototype\/([^/]+)\/([^/]+)\/?$/.exec(location.pathname) ?? [];
const loadScreen = screens["./" + journey + "/" + screen + ".tsx"];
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

/** MSW with the screen's state and the role. State handlers come first, so they win. */
const mocksReady = (async () => {
  const scenarios = (await mocks["${design}/mocks/" + journey + "/" + screen + ".ts"]?.()) ?? {};
  const people = (await roles["${design}/mocks/roles.ts"]?.()) ?? {};
  const worker = setupWorker();
  await worker.start({ onUnhandledRequest: "bypass", quiet: true });
  await controlledByWorker();
  worker.use(...handlers(scenarios, params.get("state") ?? "ready"), ...handlers(people, params.get("as")));
})();

/** The first app file in an error's stack or message, e.g. "/src/prototype/example/tasks.tsx". */
function fileOf(error: Error): string | null {
  const match = /https?:\/\/[^/\s]+(\/(?!node_modules\/|@)[^?:\s)]+)/.exec((error.stack ?? "") + "\n" + error.message);
  return match?.[1] ?? null;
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

export default function StudioRoot() {
  const [started, setStarted] = useState<boolean | Error>(false);

  useEffect(() => {
    mocksReady.then(
      () => setStarted(true),
      (error: unknown) => setStarted(error instanceof Error ? error : new Error(String(error))),
    );
  }, []);

  // A crashed screen reloads once Vite applies the fix; the Vite overlay is reported as it shows.
  useEffect(() => {
    const hot = import.meta.hot;
    if (!hot) return;
    let crashed = false;
    const onError = (payload: { err: { message: string; id?: string } }) => {
      crashed = true;
      report({ source: "vite", message: payload.err.message, file: payload.err.id ?? null });
    };
    const onUpdate = () => {
      if (crashed || document.querySelector("[data-studio-crashed]")) location.reload();
    };
    hot.on("vite:error", onError);
    hot.on("vite:afterUpdate", onUpdate);
    return () => {
      hot.off("vite:error", onError);
      hot.off("vite:afterUpdate", onUpdate);
    };
  }, []);

  if (Screen === null) {
    return <p style={{ margin: 16 }}>No screen at {location.pathname}. Add src/prototype/{journey || "<journey>"}/{screen || "<screen>"}.tsx.</p>;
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

function Throw(props: { error: Error }): ReactNode {
  throw props.error;
}
`;

/**
 * `<app>/src/prototype/index.tsx`: the dev-only gate the app's entry wraps its root in. In a
 * build, `import.meta.env.DEV` is false and the StudioRoot import is dropped.
 */
export const PROTOTYPE_INDEX_TSX = String.raw`// Design Studio prototypes: dev-only /prototype/* screens. Written by "design init"; yours to keep.
import { Suspense, lazy } from "react";
import type { ReactNode } from "react";

const StudioRoot = import.meta.env.DEV ? lazy(() => import("./StudioRoot")) : null;

/** In dev, /prototype/* paths show Design Studio screens; every other path shows the app. */
export function WithPrototypes(props: { children: ReactNode }) {
  if (StudioRoot === null || !location.pathname.startsWith("/prototype/")) return props.children;
  return (
    <Suspense fallback={null}>
      <StudioRoot />
    </Suspense>
  );
}
`;

/** Read by agents working on prototypes. Short on purpose: it is loaded into context. */
export const designAgentsMd = (prototypes: string) => `# Design prototypes

Prototypes are React screens inside this app, shown live in T3 Code's Design Studio. They run in
dev only, under \`/prototype/*\`. APIs and logins are mocked with MSW. To hand a screen to the
product, move its component into a real route and its mocks into the app's tests or fixtures.

## Layout

- \`${prototypes}/<journey>/journey.json\`:
  \`{ "title", "entry", "screens": { "<id>": { "title", "route": "/prototype/<journey>/<id>" } } }\`
- \`${prototypes}/<journey>/<id>.tsx\`: one screen, a default-exported component.
- \`design/mocks/<journey>/<id>.ts\`: the screen's states. Each named export is a state, a list of
  MSW handlers: \`export const ready = [http.get("/api/tasks", () => HttpResponse.json(tasks))]\`.
  Use \`ready\`, \`empty\`, \`error\` and \`loading\` (\`await delay("infinite")\`) where they fit.
  \`ready\` is the default; the studio lists the exports in source order.
- \`design/mocks/roles.ts\`: mocked users, one named export per role, each a list of handlers for
  the app's auth or user endpoint. The first is the default.
- \`${prototypes}/StudioRoot.tsx\` and \`index.tsx\` run the screens. Don't edit them.

## Every screen

- Fetch real API paths with the app's own data code; never hard-code data in the screen. A state
  changes what the mocks return, not what the screen renders.
- Reuse the app's components and styles. A screen renders outside the app's root component, so
  wrap it in any provider it needs.
- Link screens with plain links: \`<a href="/prototype/<journey>/<id>">\`.
- Add the screen to \`journey.json\` and give it a mocks file, then check every state.

## Feedback from the preview

A preview URL's path is the screen's route; \`?state=\`, \`?as=\` and \`?theme=\` pick the state, role
and theme. Edit the screen's file; the open preview updates by itself. Look at the result before
you finish.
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
    <main style={{ maxWidth: 480, margin: "48px auto", padding: "0 16px", fontFamily: "system-ui" }}>
      <p>{me ? "Signed in as " + me.name + " (" + me.role + ")" : "Signed out"}</p>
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
    <main style={{ maxWidth: 480, margin: "48px auto", padding: "0 16px", fontFamily: "system-ui" }}>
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

export const ready = [http.get("/api/tasks", () => HttpResponse.json(tasks))];

export const empty = [http.get("/api/tasks", () => HttpResponse.json([]))];

export const error = [
  http.get("/api/tasks", () => HttpResponse.json({ message: "Server error" }, { status: 500 })),
];

export const loading = [
  http.get("/api/tasks", async () => {
    await delay("infinite");
    return HttpResponse.json([]);
  }),
];
`;

export const EXAMPLE_TASK_MOCKS_TS = String.raw`import { HttpResponse, http } from "msw";

export const ready = [
  http.get("/api/tasks/:id", () =>
    HttpResponse.json({ id: "1", title: "Review onboarding copy", owner: "Palistha Shrestha", done: false }),
  ),
];
`;

export const ROLES_TS = String.raw`import { HttpResponse, http } from "msw";

// Mocked users: ?as=<export> picks one, and the first is the default. Point these handlers at
// the endpoint the app reads its user from.

export const member = [
  http.get("/api/me", () => HttpResponse.json({ name: "Bijen Shrestha", role: "member" })),
];

export const admin = [
  http.get("/api/me", () => HttpResponse.json({ name: "Swarna Jang Maden", role: "admin" })),
];

export const signedOut = [http.get("/api/me", () => new HttpResponse(null, { status: 401 }))];
`;

/**
 * The board, served at `/__studio/board` from memory (never written to the project). Every
 * screen as a live thumbnail; `?screen=<journey>/<id>` compares one screen's states. Also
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

  function screenUrl(screen, state, role) {
    var params = new URLSearchParams();
    if (state) params.set("state", state);
    if (role) params.set("as", role);
    if (theme === "light" || theme === "dark") params.set("theme", theme);
    var search = params.toString();
    return screen.url + (search ? "?" + search : "");
  }

  function card(screen, state, role, detail) {
    var url = screenUrl(screen, state, role);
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
      journey.screens.forEach(function (screen) {
        if (only && only !== journey.name + "/" + screen.id) return;
        if (!only) return cards.push(card(screen, screen.states[0] || null, role, ""));
        var states = screen.states.length > 0 ? screen.states : [null];
        states.forEach(function (s) { cards.push(card(screen, s, role, s || "")); });
      });
      if (cards.length === 0) return;
      shown += cards.length;
      root.appendChild(el("section", {}, [
        el("h2", {}, [journey.title || journey.name]),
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

/**
 * The text editor, served at `/__studio/edit.js` from memory. The site adds its tag to a screen
 * opened with `?edit`; the site finds the clicked text in the screen's source. Click a text
 * element to change it; Enter or leaving it saves, Escape cancels. Links don't navigate.
 */
export const STUDIO_EDITOR_JS = String.raw`(function () {
  var SKIP = ["SCRIPT", "STYLE", "TEMPLATE", "TEXTAREA", "TITLE", "NOSCRIPT"];
  var style = document.createElement("style");
  style.textContent =
    "[data-t3-hover]{outline:2px dashed #3b82f6;outline-offset:2px;cursor:text}" +
    "[data-t3-editing]{outline:2px solid #3b82f6;outline-offset:2px;cursor:text}" +
    "#t3-edit-toast{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483647;" +
    "padding:6px 12px;border-radius:6px;background:#111;color:#fff;font:13px system-ui;display:none}";
  document.head.appendChild(style);
  var toast = document.createElement("div");
  toast.id = "t3-edit-toast";
  document.body.appendChild(toast);
  function say(text) {
    toast.textContent = text;
    toast.style.display = "block";
    setTimeout(function () { toast.style.display = "none"; }, 3000);
  }

  // Editable: an element that holds only text.
  function editableAt(node) {
    var el = node instanceof Element ? node : null;
    if (!el || el === toast || SKIP.indexOf(el.tagName) !== -1) return null;
    if (!el.firstChild || !el.textContent.trim()) return null;
    for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType !== 3) return null;
    return el;
  }

  var hovered = null;
  var editing = null;
  var original = "";
  document.addEventListener("mouseover", function (e) {
    var el = editing ? null : editableAt(e.target);
    if (hovered && hovered !== el) hovered.removeAttribute("data-t3-hover");
    hovered = el;
    if (el) el.setAttribute("data-t3-hover", "");
  });

  function stop(save) {
    var el = editing;
    if (!el) return;
    editing = null;
    el.removeAttribute("contenteditable");
    el.removeAttribute("data-t3-editing");
    var text = el.textContent;
    // React owns the page's text nodes: put the text back in them, never in new ones.
    function restore() {
      if (el.textContent === original) return;
      if (el.firstChild && el.firstChild === el.lastChild) el.firstChild.data = original;
      else el.textContent = original;
    }
    if (!save || text.trim() === original.trim()) return restore();
    fetch("/__studio/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: location.pathname, from: original, text: text }),
    }).then(function (r) {
      // On success the dev server updates the page.
      if (r.ok) return;
      restore();
      return r.text().then(say);
    }, function () {
      restore();
      say("Could not reach the studio.");
    });
  }

  function start(el) {
    if (hovered) hovered.removeAttribute("data-t3-hover");
    hovered = null;
    editing = el;
    original = el.textContent;
    el.setAttribute("data-t3-editing", "");
    el.setAttribute("contenteditable", "plaintext-only");
    el.focus();
    var range = document.createRange();
    range.selectNodeContents(el);
    var selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  // Capture on window runs before the page's own handlers.
  // Clicks inside the edited element are stopped too: Space in a <button> fires one.
  addEventListener("click", function (e) {
    e.preventDefault();
    e.stopPropagation();
    if (editing && editing.contains(e.target)) return;
    if (editing) stop(true);
    var el = editableAt(e.target);
    if (el) start(el);
  }, true);
  addEventListener("submit", function (e) { e.preventDefault(); e.stopPropagation(); }, true);
  addEventListener("focusout", function (e) { if (editing && e.target === editing) stop(true); }, true);
  addEventListener("keydown", function (e) {
    if (!editing) return;
    if (e.key === "Escape") { e.preventDefault(); stop(false); }
    else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); stop(true); }
    // In a <button>, Space presses it instead of typing.
    else if (e.key === " ") { e.preventDefault(); document.execCommand("insertText", false, " "); }
  }, true);
})();
`;
