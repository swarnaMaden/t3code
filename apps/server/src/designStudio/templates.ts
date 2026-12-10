/**
 * Files `design init` writes into a project. The bridge is ours and is refreshed on every init;
 * the guide and the example are written only when missing, so a team can edit them.
 */

/** Runtime every screen loads as a classic script in <head>. Keep its contract stable. */
export const STUDIO_BRIDGE_JS = String.raw`/* studio-bridge: written by T3 Code's Design Studio. Refreshed by "design init"; do not edit.
 *
 * Screen contract (stable):
 *   reads   data-go, data-screen, data-states, data-bind, named form controls
 *   reads   ?state= ?variant= ?theme=  ->  data-state / data-variant / data-theme on <html>
 *   exposes window.studio.{go, apply, data, screen, set} and the "studio:state" event
 * Live reload: when served by the studio, a CSS change swaps stylesheets in place and a change
 * to the open screen reloads it, keeping scroll. A framed screen gets changes from its board.
 */
(function () {
  var html = document.documentElement;
  var params = new URLSearchParams(location.search);
  var DIMS = ["state", "variant", "theme"];
  DIMS.forEach(function (d) {
    var v = params.get(d);
    if (v) html.dataset[d] = v;
  });
  if (html.dataset.state === undefined) html.dataset.state = "ready";
  // In a static journey the variant IS the file: detail--dense.html -> data-variant="dense".
  var fileName = (location.pathname.split("/").pop() || "").replace(/\.html$/, "");
  var fileVariant = fileName.split("--")[1];
  if (fileVariant && !html.dataset.variant) html.dataset.variant = fileVariant;

  var BAG = "studio.data";
  function readBag() {
    try { return JSON.parse(sessionStorage.getItem(BAG) || "{}"); } catch (e) { return {}; }
  }
  function writeBag(bag) {
    try { sessionStorage.setItem(BAG, JSON.stringify(bag)); } catch (e) {}
  }

  // "detail", "detail?state=error", "detail?variant=dense", "../other/entry" -> URL.
  // A named variant picks the variant file. The theme always rides along.
  function resolve(target) {
    var parts = target.split("?");
    var next = new URLSearchParams(parts[1] || "");
    var variant = next.get("variant");
    var base = parts[0].replace(/\.html$/, "");
    var url = new URL(base + (variant ? "--" + variant : "") + ".html", location.href);
    if (html.dataset.theme && !next.has("theme")) next.set("theme", html.dataset.theme);
    url.search = next.toString();
    return url.href;
  }

  function go(target) {
    if (target === "back") return history.back();
    if (target.charAt(0) === "#") {
      var dialog = document.getElementById(target.slice(1));
      if (dialog instanceof HTMLDialogElement) dialog.showModal();
      return;
    }
    location.assign(resolve(target));
  }

  document.addEventListener("click", function (e) {
    var el = e.target instanceof Element ? e.target.closest("[data-go]") : null;
    if (!el || el.tagName === "FORM") return;
    e.preventDefault();
    go(el.getAttribute("data-go"));
  });
  document.addEventListener("submit", function (e) {
    var form = e.target;
    if (!(form instanceof HTMLFormElement) || !form.dataset.go) return;
    e.preventDefault();
    go(form.dataset.go);
  });

  // Session bag: named controls persist across screens; data-bind reads them back.
  // Passwords and names starting with "_" are never stored.
  document.addEventListener("input", function (e) {
    var c = e.target;
    if (!(c instanceof HTMLInputElement || c instanceof HTMLSelectElement || c instanceof HTMLTextAreaElement)) return;
    if (!c.name || c.name.charAt(0) === "_" || c.type === "password") return;
    var bag = readBag();
    bag[c.name] = c.value;
    writeBag(bag);
  });

  var SCROLL = "studio.scroll";
  document.addEventListener("DOMContentLoaded", function () {
    var bag = readBag();
    document.querySelectorAll("[data-bind]").forEach(function (el) {
      var v = bag[el.getAttribute("data-bind")];
      if (v) el.textContent = v;
    });
    document.querySelectorAll("input[name], select[name], textarea[name]").forEach(function (c) {
      if (bag[c.name] !== undefined && c.type !== "password") c.value = bag[c.name];
    });
    var y = sessionStorage.getItem(SCROLL);
    if (y) { sessionStorage.removeItem(SCROLL); scrollTo(0, Number(y)); }
  });

  function apply(change) {
    if (change.kind === "css") {
      document.querySelectorAll('link[rel="stylesheet"]').forEach(function (link) {
        var u = new URL(link.href);
        u.searchParams.set("v", Date.now().toString(36));
        link.href = u.href;
      });
    } else if (change.kind === "page" && change.path === location.pathname) {
      sessionStorage.setItem(SCROLL, String(scrollY));
      location.reload();
    }
  }

  // A framed screen (a board card) gets changes from the board, which holds the one connection.
  if (window.top === window && location.protocol.indexOf("http") === 0 && "EventSource" in window) {
    var events = new EventSource("/__studio/events");
    events.onmessage = function (m) { apply(JSON.parse(m.data)); };
  }

  window.studio = {
    go: go,
    apply: apply,
    get data() { return readBag(); },
    get screen() {
      var root = document.querySelector("[data-screen]");
      return root ? root.getAttribute("data-screen") : null;
    },
    set: function (dim, value) {
      if (DIMS.indexOf(dim) === -1) return;
      if (value) html.dataset[dim] = value; else delete html.dataset[dim];
      dispatchEvent(new CustomEvent("studio:state", { detail: { dim: dim, value: value } }));
    },
  };
})();
`;

/**
 * The board, served at `/__studio/board` from memory (never written to the project). Every
 * screen as a live thumbnail; `?screen=<journey>/<id>` compares one screen's variants and
 * states. Also `?journey=`, `?theme=` and `?frame=phone|tablet|desktop`. Holds the only live
 * reload connection and hands each change to its frames, which skip their own.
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

  function screenUrl(screen, variant, state) {
    var url = variant ? screen.url.replace(/\.html$/, "--" + variant + ".html") : screen.url;
    var params = new URLSearchParams();
    if (state) params.set("state", state);
    if (theme === "light" || theme === "dark") params.set("theme", theme);
    var search = params.toString();
    return url + (search ? "?" + search : "");
  }

  function card(screen, variant, state, detail) {
    var url = screenUrl(screen, variant, state);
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
    state.journeys.forEach(function (journey) {
      if (journeyOnly && journey.name !== journeyOnly) return;
      var cards = [];
      journey.screens.forEach(function (screen) {
        if (only && only !== journey.name + "/" + screen.id) return;
        if (!only) return cards.push(card(screen, null, null, ""));
        var states = screen.states.length > 0 ? screen.states : [null];
        [null].concat(screen.variants).forEach(function (variant) {
          states.forEach(function (s) {
            var parts = [variant || "default"];
            if (s) parts.push(s);
            cards.push(card(screen, variant, s, parts.join(" · ")));
          });
        });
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
  var events = new EventSource("/__studio/events");
  events.onmessage = function (m) {
    var change = JSON.parse(m.data);
    if (change.kind === "state") return load();
    document.querySelectorAll("iframe").forEach(function (iframe) {
      try { iframe.contentWindow.studio.apply(change); } catch (error) {}
    });
  };
})();
</script>
</body>
</html>
`;

/** Read by agents working in design/. Short on purpose: it is loaded into context. */
export const DESIGN_AGENTS_MD = `# Design prototypes

This folder holds clickable HTML prototypes, shown live in T3 Code's Design Studio.

## Layout

- \`design/journeys/<journey>/journey.json\`: \`{ "title", "entry", "screens": { "<id>": { "title" } } }\`
- \`design/journeys/<journey>/<id>.html\`: one screen. \`<id>--<variant>.html\` is a variant of it.
- Shared CSS lives in \`design/\` (for example \`design/styles.css\`); link it with a relative path.

## Every screen

- Load the runtime first in \`<head>\`, as a classic script: \`<script src="../../studio-bridge.js"></script>\`.
- Wrap the screen in one root: \`<main data-screen="<id>" data-states="ready empty error">\`.
- Link screens with \`data-go\`, always a string literal: \`data-go="detail"\`,
  \`data-go="detail?state=error"\`, \`data-go="detail?variant=dense"\`, \`data-go="back"\`,
  \`data-go="#dialog-id"\` (opens a \`<dialog>\`).
- Style states and themes from \`<html>\`: \`html[data-state="empty"] …\`, \`html[data-theme="dark"] …\`.
- A named form control is remembered across screens; \`<span data-bind="name">\` shows it.
- No build step, no frameworks, no network calls. Never edit \`studio-bridge.js\`.

## Feedback from the preview

A preview URL path is the file's path in the project:
\`http://localhost:<port>/design/journeys/x/list.html\` is \`design/journeys/x/list.html\`.
Edit that file; the open preview reloads by itself. Look at the result before you finish.
`;

export const EXAMPLE_JOURNEY_JSON = `{
  "title": "Example",
  "entry": "start",
  "screens": {
    "start": { "title": "Start" },
    "done": { "title": "Done" }
  }
}
`;

const exampleScreen = (id: string, title: string, body: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title} · example</title>
    <script src="../../studio-bridge.js"></script>
    <link rel="stylesheet" href="../../styles.css" />
  </head>
  <body>
    <main data-screen="${id}" data-states="ready empty">
${body}
    </main>
  </body>
</html>
`;

export const EXAMPLE_START_HTML = exampleScreen(
  "start",
  "Start",
  `      <h1>Welcome</h1>
      <label for="name">Your name</label>
      <input id="name" name="name" placeholder="Bijen" />
      <p data-when="empty">Nothing here yet.</p>
      <button data-go="done" type="button">Continue</button>`,
);

export const EXAMPLE_DONE_HTML = exampleScreen(
  "done",
  "Done",
  `      <h1>Thanks, <span data-bind="name">friend</span>.</h1>
      <button data-go="back" type="button">Back</button>`,
);

export const EXAMPLE_STYLES_CSS = `:root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif; }
html[data-theme="light"] { color-scheme: light; }
html[data-theme="dark"] { color-scheme: dark; }
body { margin: 0; }
main { display: grid; gap: 12px; max-width: 480px; margin: 48px auto; padding: 0 16px; }
input, button { font: inherit; padding: 10px 14px; border-radius: 8px; }
button { cursor: pointer; }
[data-when] { display: none; }
html[data-state="empty"] [data-when~="empty"], html[data-state="ready"] [data-when~="ready"] { display: block; }
`;

/** Claude Code reads nested CLAUDE.md files, not AGENTS.md; this imports the same guide. */
export const DESIGN_CLAUDE_MD = "@AGENTS.md\n";

/**
 * The text editor, served at `/__studio/edit.js` from memory. The site adds its tag to a screen
 * served with `?edit`: with the file's hash in `data-base` for HTML, `data-app` for an app page,
 * whose text the site finds in the source. Click a text element to change it; Enter or leaving
 * it saves, Escape cancels. Links and `data-go` don't navigate while editing.
 */
export const STUDIO_EDITOR_JS = String.raw`(function () {
  var tag = document.currentScript;
  var base = tag && tag.dataset.base;
  var app = tag && tag.hasAttribute("data-app");
  if (!base && !app) return;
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

  // Editable: holds only text, the bridge doesn't fill it, and on HTML it has a source offset.
  function editableAt(node) {
    var el = !(node instanceof Element) ? null : app ? node : node.closest("[data-t3-at]");
    if (!el || el === toast || SKIP.indexOf(el.tagName) !== -1 || el.closest("[data-bind]")) return null;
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

  function reload() {
    sessionStorage.setItem("studio.scroll", String(scrollY));
    location.reload();
  }

  function stop(save) {
    var el = editing;
    if (!el) return;
    editing = null;
    el.removeAttribute("contenteditable");
    el.removeAttribute("data-t3-editing");
    var text = el.textContent;
    // React owns an app page's text nodes: put the text back in them, never in new ones.
    function restore() {
      if (el.textContent === original) return;
      if (app && el.firstChild && el.firstChild === el.lastChild) el.firstChild.data = original;
      else el.textContent = original;
    }
    if (!save || text.trim() === original.trim()) return restore();
    var edit = app
      ? { path: location.pathname, from: original, text: text }
      : { path: location.pathname, at: Number(el.getAttribute("data-t3-at")), base: base, text: text };
    fetch("/__studio/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(edit),
    }).then(function (r) {
      // On success the file watcher reloads an HTML screen; the dev server updates an app page.
      if (r.ok) return;
      if (r.status === 409) return reload();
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

  // Capture on window runs before the bridge's data-go handler on document.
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
