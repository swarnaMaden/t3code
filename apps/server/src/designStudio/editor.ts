/**
 * The screen half of an edit session (`?edit=<session>`); the panel half is DesignStudioInspector.
 * An HTML save returns how far later `data-t3-at` offsets moved, so the page needn't reload.
 * Plain JS in a raw string: no backticks or dollar-brace in here.
 */
export const STUDIO_EDITOR_JS = String.raw`(function () {
  var tag = document.currentScript;
  var base = tag && tag.dataset.base;
  var app = !!tag && tag.hasAttribute("data-app");
  if (!base && !app) return;
  var sessionParam = new URLSearchParams(location.search).get("edit") || "";
  var session = /^[\w-]{16,64}$/.test(sessionParam) ? sessionParam : null;
  var PROPS = ["width", "height", "padding-top", "padding-right", "padding-bottom", "padding-left",
    "gap", "border-radius", "font-size", "background-color", "color"];
  var COLOR_PROPS = ["background-color", "color"];
  var NOT_TEXT = ["SCRIPT", "STYLE", "TEMPLATE", "TEXTAREA", "TITLE", "NOSCRIPT"];

  // ---- Overlay: boxes and a toast in a shadow root, so the page's CSS can't reach them.
  var host = document.createElement("t3-studio-editor");
  host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647";
  var shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML =
    "<style>" +
    ".box{position:fixed;box-sizing:border-box;display:none;pointer-events:none}" +
    ".hover{outline:1px dashed #3b82f6;outline-offset:-1px}" +
    ".selected{outline:2px solid #3b82f6;outline-offset:-1px}" +
    ".size{position:fixed;display:none;padding:1px 5px;border-radius:4px;background:#3b82f6;color:#fff;" +
    "font:500 11px/16px system-ui;white-space:nowrap;transform:translateX(-50%)}" +
    ".toast{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);padding:6px 12px;" +
    "border-radius:6px;background:#111;color:#fff;font:13px system-ui;display:none;max-width:80vw}" +
    "</style>" +
    "<div class='box hover'></div><div class='box selected'></div><div class='size'></div>" +
    "<div class='toast'></div>";
  var hoverBox = shadow.querySelector(".hover");
  var selectedBox = shadow.querySelector(".selected");
  var sizeLabel = shadow.querySelector(".size");
  var toast = shadow.querySelector(".toast");
  document.documentElement.appendChild(host);
  var toastTimer = 0;
  function say(text) {
    toast.textContent = text;
    toast.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.style.display = "none"; }, 4000);
  }

  function place(box, el) {
    if (!el || !el.isConnected) { box.style.display = "none"; return null; }
    var r = el.getBoundingClientRect();
    box.style.display = "block";
    box.style.left = r.left + "px";
    box.style.top = r.top + "px";
    box.style.width = r.width + "px";
    box.style.height = r.height + "px";
    return r;
  }

  var hovered = null;
  var selected = null;
  var selectionId = 0;
  var frame = 0;
  function redraw() {
    if (frame) return;
    frame = requestAnimationFrame(function () {
      frame = 0;
      if (selected && !selected.isConnected) return select(null);
      place(hoverBox, hovered !== selected ? hovered : null);
      var r = place(selectedBox, selected);
      if (!r) { sizeLabel.style.display = "none"; return; }
      sizeLabel.textContent = Math.round(r.width) + " × " + Math.round(r.height);
      sizeLabel.style.display = "block";
      sizeLabel.style.left = r.left + r.width / 2 + "px";
      sizeLabel.style.top = Math.min(r.bottom + 4, innerHeight - 20) + "px";
    });
  }
  addEventListener("scroll", redraw, { capture: true, passive: true });
  addEventListener("resize", redraw);
  var resizes = new ResizeObserver(redraw);

  // ---- Reading an element

  var canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  function hex(color) {
    if (!color || color === "transparent") return "#00000000";
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = "#000";
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    var d = canvas.getImageData(0, 0, 1, 1).data;
    var out = "#";
    for (var i = 0; i < (d[3] === 255 ? 3 : 4); i++) out += (d[i] < 16 ? "0" : "") + d[i].toString(16);
    return out;
  }

  // Where React 18 says the element was written: the host element itself, or (inside a library
  // component, whose elements carry no source) the nearest component written in the app.
  function reactSource(el) {
    var fiber = null;
    for (var key in el) if (key.indexOf("__reactFiber$") === 0) { fiber = el[key]; break; }
    if (!fiber) return null;
    var own = fiber._debugSource;
    if (own && own.fileName.indexOf("/node_modules/") === -1) return { fiber: fiber, source: own, host: true };
    for (var f = fiber.return; f; f = f.return) {
      var s = f._debugSource;
      if (s && s.fileName.indexOf("/node_modules/") === -1) return { fiber: f, source: s, host: false };
    }
    return { fiber: fiber, source: null, host: false };
  }

  function componentName(fiber) {
    var type = fiber && fiber.type;
    return type && typeof type !== "string" ? type.displayName || type.name || null : null;
  }

  function fileOfPath(path) { return decodeURIComponent(path).replace(/^\/+/, ""); }
  function baseName(file) { return file.split("/").pop(); }

  // Where a change to this element is saved, or why it can't be.
  function targetOf(el) {
    if (!app) {
      return el.hasAttribute("data-t3-at")
        ? { file: fileOfPath(location.pathname), line: null, column: null, save: true }
        : { reason: "not-in-file" };
    }
    var found = reactSource(el);
    if (!found || (!found.source && !found.host)) {
      return { reason: "no-source" };
    }
    var s = found.source;
    var where = { file: s.fileName, line: s.lineNumber, column: s.columnNumber };
    if (found.host) return Object.assign(where, { save: true });
    where.reason = "inside-component";
    return where;
  }

  function selectorOf(el) {
    var parts = [];
    for (var node = el; node && node.nodeType === 1 && parts.length < 5; node = node.parentElement) {
      if (node.id) { parts.unshift("#" + CSS.escape(node.id)); break; }
      var part = node.tagName.toLowerCase();
      var parent = node.parentElement;
      if (parent) {
        var same = Array.prototype.filter.call(parent.children, function (c) { return c.tagName === node.tagName; });
        if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(node) + 1) + ")";
      }
      parts.unshift(part);
    }
    return parts.join(" > ");
  }

  // Utility classes often set a value with !important, which inline style can't beat. An edit to
  // such a value drops the class and keeps the class's other values inline.
  var LONGHANDS = {
    "border-radius": ["border-top-left-radius", "border-top-right-radius",
      "border-bottom-right-radius", "border-bottom-left-radius"],
    gap: ["row-gap", "column-gap"],
  };
  var PROP_OF = {};
  PROPS.forEach(function (p) { (LONGHANDS[p] || [p]).forEach(function (l) { PROP_OF[l] = p; }); });

  // Rules that force one of PROPS: by class for a lone ".name", else by selector. Walking every
  // rule takes tens of ms on a big app, so the index is kept until the page's styles change.
  var forcing = null;
  new MutationObserver(function () { forcing = null; })
    .observe(document.head, { childList: true, subtree: true, characterData: true });
  if (window.requestIdleCallback) requestIdleCallback(function () { forcingRules(); });
  function forcingRules() {
    if (forcing) return forcing;
    var byClass = {};
    var other = [];
    function walk(rules) {
      for (var i = 0; i < rules.length; i++) {
        var rule = rules[i];
        if (rule.cssRules) walk(rule.cssRules);
        if (!rule.style || !rule.selectorText) continue;
        var props = {};
        var forced = false;
        var outside = false;
        for (var j = 0; j < rule.style.length; j++) {
          var name = rule.style[j];
          if (rule.style.getPropertyPriority(name) !== "important") continue;
          if (PROP_OF[name]) { props[PROP_OF[name]] = true; forced = true; } else outside = true;
        }
        if (!forced) continue;
        // ".p-4x" or ".gap-4x, .gap-x-4x": each a lone class, so dropping it undoes the rule.
        var names = rule.selectorText.split(",").map(function (part) {
          var lone = /^\.([\w-]+)$/.exec(part.trim());
          return lone ? lone[1] : null;
        });
        if (names.indexOf(null) === -1) {
          names.forEach(function (name) {
            var entry = byClass[name] || (byClass[name] = { props: {}, outside: false });
            Object.assign(entry.props, props);
            entry.outside = entry.outside || outside;
          });
        } else other.push({ selector: rule.selectorText, props: props });
      }
    }
    for (var i = 0; i < document.styleSheets.length; i++) {
      try { walk(document.styleSheets[i].cssRules); } catch (error) {}
    }
    forcing = { byClass: byClass, other: other };
    return forcing;
  }

  // Per property: the classes to drop for an edit to show, or "locked" when dropping can't help
  // (the rule isn't a lone class, or the class also forces something the panel doesn't edit).
  function forcedOn(el, rules) {
    var out = {};
    el.classList.forEach(function (name) {
      var entry = rules.byClass[name];
      if (!entry) return;
      Object.keys(entry.props).forEach(function (p) {
        if (entry.outside) out[p] = "locked";
        else if (out[p] !== "locked") (out[p] = out[p] || []).push(name);
      });
    });
    rules.other.forEach(function (rule) {
      var matches = false;
      try { matches = el.matches(rule.selector); } catch (error) {}
      if (matches) Object.keys(rule.props).forEach(function (p) { out[p] = "locked"; });
    });
    return out;
  }

  function valueOf(cs, p) {
    var v = cs.getPropertyValue(p).trim();
    return COLOR_PROPS.indexOf(p) !== -1 ? hex(v) : v;
  }

  function describe(el) {
    var cs = getComputedStyle(el);
    var values = {};
    var own = {};
    PROPS.forEach(function (p) {
      values[p] = valueOf(cs, p);
      var o = el.style.getPropertyValue(p).trim();
      if (o) own[p] = o;
    });
    var target = targetOf(el);
    var forced = forcedOn(el, forcingRules());
    var cls = typeof el.className === "string" ? el.className.trim().split(/\s+/)[0] : "";
    var found = app ? reactSource(el) : null;
    // A host element is labelled with the component that rendered it.
    var name = found ? componentName(found.host ? found.fiber._debugOwner : found.fiber) : null;
    return {
      id: selectionId,
      tag: el.tagName.toLowerCase(),
      label: (name ? name + " · " : "") + el.tagName.toLowerCase() + (cls ? "." + cls.slice(0, 40) : ""),
      target: target.save ? target.file : null,
      reason: target.save ? null : target.reason,
      component: name ? String(name).slice(0, 200) : null,
      source: target.file ? { file: target.file, line: target.line, column: target.column } : null,
      selector: selectorOf(el),
      htmlPreview: el.outerHTML.replace(/ data-t3-at="\d+"/g, "").slice(0, 2000),
      values: values,
      own: own,
      display: cs.display,
      locked: PROPS.filter(function (p) { return forced[p] === "locked"; }),
    };
  }

  // ---- Talking to the panel

  function report(event) {
    if (!session) return;
    fetch("/__studio/inspect?session=" + session, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(event),
    }).catch(function () {});
  }

  function isLength(v) { return /^-?[\d.]+(px|rem|em)$/.test(v); }
  function isColor(v) { return /^(#|rgb|hsl|oklch|oklab|lab|lch|color\()/.test(v); }
  var tokensSent = false;
  // CSS custom properties the page declares on :root / html, then design.json's tokens.
  function sendTokens() {
    if (tokensSent || !session) return;
    tokensSent = true;
    var names = {};
    function walk(rules) {
      for (var i = 0; i < rules.length; i++) {
        var rule = rules[i];
        if (rule.cssRules) walk(rule.cssRules);
        if (!rule.style || !/(^|,)\s*(:root|html)\b/.test(rule.selectorText || "")) continue;
        for (var j = 0; j < rule.style.length; j++) {
          if (rule.style[j].indexOf("--") === 0) names[rule.style[j]] = true;
        }
      }
    }
    // Skip library stylesheets (Vite dev tags each style with its source path).
    for (var i = 0; i < document.styleSheets.length; i++) {
      var sheet = document.styleSheets[i];
      var node = sheet.ownerNode;
      var from = sheet.href || (node && node.getAttribute && node.getAttribute("data-vite-dev-id")) || "";
      if (from.indexOf("/node_modules/") !== -1) continue;
      try { walk(sheet.cssRules); } catch (error) {}
    }
    var root = getComputedStyle(document.documentElement);
    var tokens = Object.keys(names).map(function (name) {
      return { name: name, value: root.getPropertyValue(name).trim(), css: true };
    }).filter(function (t) { return t.value.length <= 200 && (isLength(t.value) || isColor(t.value)); });
    fetch("/__studio/tokens.json", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : []; }, function () { return []; })
      .then(function (designTokens) {
        designTokens.forEach(function (t) { tokens.push({ name: t.name, value: t.value, css: false }); });
        report({ type: "tokens", tokens: tokens.slice(0, 2000) });
      });
  }

  function select(el) {
    if (selected) resizes.unobserve(selected);
    selected = el;
    selectionId += 1;
    gesture = {};
    if (el) { resizes.observe(el); sendTokens(); }
    redraw();
    report({ type: "selection", selection: el ? describe(el) : null });
  }
  function reportSelection() {
    if (selected) report({ type: "selection", selection: describe(selected) });
  }

  // ---- Saving

  // Saves run one at a time, so each HTML save uses the hash the one before it returned.
  var queue = Promise.resolve();
  var inflight = 0;
  var heard = null;
  function post(path, body) {
    inflight += 1;
    var run = queue.then(function () {
      if (!app) body.base = base;
      return fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }).then(function (r) {
        if (r.status === 409 && !app) { reload(); return new Promise(function () {}); }
        if (!r.ok) return r.text().then(function (message) { throw new Error(message); });
        if (app) return;
        return r.json().then(function (saved) {
          base = saved.base;
          shift(body.at, saved.delta);
        });
      }, function () { throw new Error("Could not reach the studio."); });
    });
    queue = run.catch(function () {}).then(function () {
      inflight -= 1;
      // Someone else changed the file while this was saving: show their change.
      if (inflight === 0 && heard !== null && heard !== base) reload();
      heard = null;
    });
    return run;
  }

  // An HTML save grew or shrank the file after the element's start tag.
  function shift(at, delta) {
    if (!delta) return;
    document.querySelectorAll("[data-t3-at]").forEach(function (node) {
      var value = Number(node.getAttribute("data-t3-at"));
      if (value > at) node.setAttribute("data-t3-at", String(value + delta));
    });
  }

  function reload() {
    sessionStorage.setItem("studio.scroll", String(scrollY));
    location.reload();
  }
  // The bridge asks before reloading for a change to this page: skip the ones this page made.
  if (window.studio && !app) {
    window.studio.keeps = function (change) {
      if (change.hash === base) return true;
      if (inflight === 0) return false;
      heard = change.hash || "unknown";
      return true;
    };
  }

  function saveStyle(el, style, classes) {
    var target = targetOf(el);
    if (!target.save) return Promise.reject(new Error("This element can't be changed by hand. Ask the agent."));
    var body = app
      ? { path: location.pathname, file: target.file, line: target.line, column: target.column, tag: el.tagName.toLowerCase(), style: style }
      : { path: location.pathname, at: Number(el.getAttribute("data-t3-at")), style: style };
    if (classes) body.classes = classes;
    return post("/__studio/style", body);
  }

  function saveText(el, from, text) {
    return post("/__studio/edit", app
      ? { path: location.pathname, from: from, text: text }
      : { path: location.pathname, at: Number(el.getAttribute("data-t3-at")), text: text });
  }

  // ---- Styles: live while dragging, saved on commit, undoable

  // !important so a value shows over a utility class until the save drops that class.
  function applyStyle(el, style) {
    Object.keys(style).forEach(function (p) {
      if (style[p] === null) el.style.removeProperty(p);
      else el.style.setProperty(p, style[p], "important");
    });
    redraw();
  }
  function changeClasses(el, classes) {
    if (!classes) return;
    classes.remove.forEach(function (name) { el.classList.remove(name); });
    classes.add.forEach(function (name) { el.classList.add(name); });
  }
  function reversed(classes) {
    return classes ? { remove: classes.add, add: classes.remove } : null;
  }

  // The classes a commit drops, and the other values they set, kept inline.
  function detachFor(el, style) {
    var rules = forcingRules();
    var forced = forcedOn(el, rules);
    var cs = getComputedStyle(el);
    var remove = [];
    var keep = {};
    Object.keys(style).forEach(function (p) {
      if (style[p] === null || !Array.isArray(forced[p])) return;
      forced[p].forEach(function (name) {
        if (remove.indexOf(name) !== -1) return;
        remove.push(name);
        Object.keys(rules.byClass[name].props).forEach(function (q) {
          if (!(q in style)) keep[q] = valueOf(cs, q);
        });
      });
    });
    return { keep: keep, classes: remove.length ? { remove: remove, add: [] } : null };
  }
  function ownStyle(el, props) {
    var out = {};
    props.forEach(function (p) { out[p] = el.style.getPropertyValue(p).trim() || null; });
    return out;
  }

  var undoStack = [];
  var redoStack = [];
  // What the element's own values were before the current drag started, per property.
  var gesture = {};

  function failed(error) {
    var message = error && error.message ? error.message : "Could not save the change.";
    say(message);
    report({ type: "notice", message: message.slice(0, 500) });
  }

  function styleCommand(command) {
    if (!selected || command.selection !== selectionId) return;
    var el = selected;
    var props = Object.keys(command.style).filter(function (p) { return PROPS.indexOf(p) !== -1; });
    var before = ownStyle(el, props);
    props.forEach(function (p) { if (!(p in gesture)) gesture[p] = before[p]; });
    applyStyle(el, command.style);
    if (!command.commit) return;
    var from = {};
    props.forEach(function (p) { from[p] = gesture[p]; delete gesture[p]; });
    var detach = detachFor(el, command.style);
    var keepBefore = ownStyle(el, Object.keys(detach.keep));
    Object.keys(keepBefore).forEach(function (p) { from[p] = keepBefore[p]; });
    var style = Object.assign({}, detach.keep, command.style);
    var step = { kind: "style", el: el, before: from, after: style, classes: detach.classes };
    saveStyle(el, style, detach.classes).then(function () {
      applyStyle(el, detach.keep);
      changeClasses(el, detach.classes);
      undoStack.push(step);
      redoStack = [];
      if (selected === el) reportSelection();
    }, function (error) {
      applyStyle(el, from);
      if (selected === el) reportSelection();
      failed(error);
    });
  }

  function replay(step, back) {
    var el = step.el;
    if (!el.isConnected) return say("That element is gone from the page.");
    if (step.kind === "style") {
      var style = back ? step.before : step.after;
      var classes = back ? reversed(step.classes) : step.classes;
      applyStyle(el, style);
      return saveStyle(el, style, classes).then(function () {
        changeClasses(el, classes);
        (back ? redoStack : undoStack).push(step);
        if (selected === el) reportSelection();
      }, function (error) {
        applyStyle(el, back ? step.after : step.before);
        failed(error);
      });
    }
    var from = back ? step.after : step.before;
    var text = back ? step.before : step.after;
    setText(el, text);
    return saveText(el, from, text).then(function () {
      (back ? redoStack : undoStack).push(step);
    }, function (error) {
      setText(el, from);
      failed(error);
    });
  }
  function undo() { var step = undoStack.pop(); if (step) replay(step, true); else say("Nothing to undo."); }
  function redo() { var step = redoStack.pop(); if (step) replay(step, false); }

  // ---- Text: double-click a text-only element

  function textOnly(el) {
    if (!el || NOT_TEXT.indexOf(el.tagName) !== -1 || el.closest("[data-bind]")) return false;
    if (!app && !el.hasAttribute("data-t3-at")) return false;
    if (!el.firstChild || !el.textContent.trim()) return false;
    for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType !== 3) return false;
    return true;
  }

  // React owns an app page's text nodes: change the text in them, never in new ones.
  function setText(el, text) {
    if (el.textContent === text) return;
    if (el.firstChild && el.firstChild === el.lastChild && el.firstChild.nodeType === 3) el.firstChild.data = text;
    else el.textContent = text;
  }

  var editing = null;
  var original = "";
  function startText(el) {
    editing = el;
    original = el.textContent;
    el.setAttribute("contenteditable", "plaintext-only");
    el.focus();
    var range = document.createRange();
    range.selectNodeContents(el);
    var selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  function stopText(save) {
    var el = editing;
    if (!el) return;
    editing = null;
    el.removeAttribute("contenteditable");
    var text = el.textContent;
    if (!save || text.trim() === original.trim()) return setText(el, original);
    var step = { kind: "text", el: el, before: original, after: text };
    saveText(el, original, text).then(function () {
      undoStack.push(step);
      redoStack = [];
      redraw();
    }, function (error) {
      setText(el, step.before);
      failed(error);
    });
  }

  // ---- Input. Capture on window runs before the page's own handlers (and the bridge's data-go).

  function elementAt(target) {
    var el = target instanceof Element ? target : null;
    return el && el !== host && el !== document.documentElement ? el : null;
  }
  addEventListener("mouseover", function (e) {
    if (editing) return;
    hovered = elementAt(e.target);
    redraw();
  }, true);
  addEventListener("mouseout", function (e) {
    if (!e.relatedTarget) { hovered = null; redraw(); }
  }, true);
  addEventListener("click", function (e) {
    e.preventDefault();
    e.stopPropagation();
    if (editing && editing.contains(e.target)) return;
    if (editing) stopText(true);
    var el = elementAt(e.target);
    if (el !== selected) select(el);
  }, true);
  addEventListener("dblclick", function (e) {
    e.preventDefault();
    e.stopPropagation();
    if (!editing && selected && textOnly(selected)) startText(selected);
  }, true);
  addEventListener("submit", function (e) { e.preventDefault(); e.stopPropagation(); }, true);
  addEventListener("focusout", function (e) { if (editing && e.target === editing) stopText(true); }, true);
  addEventListener("keydown", function (e) {
    if (editing) {
      if (e.key === "Escape") { e.preventDefault(); stopText(false); }
      else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); stopText(true); }
      // In a <button>, Space presses it instead of typing.
      else if (e.key === " ") { e.preventDefault(); document.execCommand("insertText", false, " "); }
      return;
    }
    var mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
    else if (e.key === "Escape" && selected) { e.preventDefault(); selectRelative("parent"); }
    else if (e.key === "Enter" && selected) {
      e.preventDefault();
      if (textOnly(selected)) startText(selected); else selectRelative("child");
    }
  }, true);

  function selectRelative(target) {
    if (!selected) return;
    if (target === "none") return select(null);
    var next = target === "parent" ? selected.parentElement : selected.firstElementChild;
    if (next === document.documentElement) next = null;
    if (target === "child" && !next) return;
    select(next);
  }

  if (session) {
    var commands = new EventSource("/__studio/inspect/events?session=" + session);
    commands.onmessage = function (m) {
      var command = JSON.parse(m.data);
      if (command.type === "style") styleCommand(command);
      else if (command.type === "select" && command.selection === selectionId) selectRelative(command.target);
      else if (command.type === "undo") undo();
      else if (command.type === "redo") redo();
    };
    // The panel learns the page loaded with nothing selected.
    report({ type: "selection", selection: null });
  }
})();
`;
