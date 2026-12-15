/**
 * The screen half of an edit session (`?edit=<session>`); the panel half is DesignStudioInspector.
 * The site appends it to an app screen it forwards; saves show through the app's dev server.
 * Plain JS in a raw string: no backticks or dollar-brace in here.
 */
export const STUDIO_EDITOR_JS = String.raw`(function () {
  var sessionParam = new URLSearchParams(location.search).get("edit") || "";
  var session = /^[\w-]{16,64}$/.test(sessionParam) ? sessionParam : null;
  var PROPS = ["width", "height", "padding-top", "padding-right", "padding-bottom", "padding-left",
    "gap", "display", "flex-direction", "align-items", "justify-content", "border-radius",
    "border-width", "border-style", "border-color", "font-size", "font-weight", "line-height",
    "background-color", "color", "opacity"];
  var COLOR_PROPS = ["background-color", "color", "border-color"];
  // Shorthands read from one side; the panel edits all four.
  var READ_AS = { "border-width": "border-top-width", "border-style": "border-top-style",
    "border-color": "border-top-color", "border-radius": "border-top-left-radius" };
  // Which token scales a property's values come from.
  var SCALES = { width: ["spacing"], height: ["spacing"], "padding-top": ["spacing"],
    "padding-right": ["spacing"], "padding-bottom": ["spacing"], "padding-left": ["spacing"],
    gap: ["spacing"], "border-radius": ["radius"], "border-width": ["border"], "font-size": ["text"],
    "font-weight": ["weight"], "line-height": ["leading", "spacing"], "background-color": ["color"],
    color: ["color"], "border-color": ["color"], opacity: ["opacity"] };
  var STATES = ["hover", "focus", "active", "disabled"];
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

  function fiberOf(el) {
    for (var key in el) if (key.indexOf("__reactFiber$") === 0) return el[key];
    return null;
  }

  function inApp(source) { return !!source && source.file.indexOf("/node_modules/") === -1; }

  // Where the element is written: data-t3-src from Design Studio's Vite plugin (any React), or
  // React 18's _debugSource.
  function hostSource(el) {
    var tag = /^(.*):(\d+):(\d+)$/.exec(el.getAttribute("data-t3-src") || "");
    if (tag) return { file: tag[1], line: Number(tag[2]), column: Number(tag[3]) };
    var fiber = fiberOf(el);
    var s = fiber && fiber._debugSource;
    return s ? { file: s.fileName, line: s.lineNumber, column: s.columnNumber } : null;
  }

  // Where a component's element (<Button>) was written: recorded by the plugin's JSX runtime
  // (keyed by the element's props), or React 18's _debugSource.
  function usageOf(fiber) {
    var map = window.__t3StudioSources;
    var props = fiber.memoizedProps;
    var s = map && props && typeof props === "object" ? map.get(props) : null;
    if (s) return { file: s.fileName, line: s.lineNumber, column: s.columnNumber };
    s = fiber._debugSource;
    return s ? { file: s.fileName, line: s.lineNumber, column: s.columnNumber } : null;
  }

  function componentName(fiber) {
    var type = fiber && fiber.type;
    if (type && type.render) type = type.render;
    if (type && type.type) type = type.type;
    return type && typeof type !== "string" ? type.displayName || type.name || null : null;
  }

  // The first DOM element a component renders.
  function rootElement(fiber) {
    for (var f = fiber.child; f; f = f.child) if (f.tag === 5) return f.stateNode;
    return null;
  }

  // The component use this element stands for on the page: when the element is a component's
  // root and is written in another file (or a library), the <Button> where the screen uses it.
  function instanceOf(el, host) {
    var fiber = fiberOf(el);
    var owner = fiber && fiber._debugOwner;
    for (var depth = 0; owner && typeof owner.tag === "number" && depth < 10; depth += 1) {
      if (rootElement(owner) !== el) return null;
      var usage = usageOf(owner);
      if (inApp(usage) && !/\/StudioRoot\.[jt]sx$/.test(usage.file) && (!host || usage.file !== host.file)) {
        return Object.assign(usage, { component: String(componentName(owner) || "Component").slice(0, 200) });
      }
      owner = owner._debugOwner;
    }
    return null;
  }

  // Where a change to this element is saved, or why it can't be.
  function targetOf(el) {
    var host = hostSource(el);
    var instance = instanceOf(el, inApp(host) ? host : null);
    if (inApp(host) && (scope === "component" || !instance)) {
      return Object.assign({ tag: el.tagName.toLowerCase(), save: true }, host);
    }
    if (instance) return Object.assign({ tag: null, save: true }, instance);
    return host ? Object.assign({ reason: "inside-component" }, host) : { reason: "no-source" };
  }
  var scope = "instance";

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
  function sides(pattern) {
    return ["top", "right", "bottom", "left"].map(function (side) { return pattern.replace("*", side); });
  }
  var LONGHANDS = {
    "border-radius": ["border-top-left-radius", "border-top-right-radius",
      "border-bottom-right-radius", "border-bottom-left-radius"],
    "border-width": sides("border-*-width"),
    "border-style": sides("border-*-style"),
    "border-color": sides("border-*-color"),
    gap: ["row-gap", "column-gap"],
  };
  var PROP_OF = {};
  PROPS.forEach(function (p) { (LONGHANDS[p] || [p]).forEach(function (l) { PROP_OF[l] = p; }); });

  // Rules that force one of PROPS: by class for a lone ".name", else by selector. Walking every
  // rule takes tens of ms on a big app, so the index is kept until the page's styles change.
  var forcing = null;
  new MutationObserver(function (records) {
    var own = records.every(function (r) {
      return forcedSheet !== null && (r.target === forcedSheet || r.target.parentNode === forcedSheet);
    });
    if (own) return;
    forcing = null;
    if (forcedState) { clearTimeout(forcedRebuild); forcedRebuild = setTimeout(buildForcedSheet, 100); }
  }).observe(document.head, { childList: true, subtree: true, characterData: true });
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
    var v = cs.getPropertyValue(READ_AS[p] || p).trim();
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
    var host = hostSource(el);
    var instance = instanceOf(el, inApp(host) ? host : null);
    var forced = styling === "inline" ? forcedOn(el, forcingRules()) : {};
    var cls = typeof el.className === "string" ? el.className.trim().split(/\s+/)[0] : "";
    var fiber = fiberOf(el);
    // An element is labelled with the component that rendered it.
    var name = instance ? instance.component : componentName(fiber && fiber._debugOwner);
    var where = host || target;
    return {
      id: selectionId,
      tag: el.tagName.toLowerCase(),
      label: (name ? name + " · " : "") + el.tagName.toLowerCase() + (cls ? "." + cls.slice(0, 40) : ""),
      target: target.save ? target.file : null,
      reason: target.save ? null : target.reason,
      component: name ? String(name).slice(0, 200) : null,
      source: where && where.file ? { file: where.file, line: where.line, column: where.column } : null,
      instance: instance,
      scope: instance && inApp(host) ? scope : instance ? "instance" : "component",
      state: forcedState,
      selector: selectorOf(el),
      htmlPreview: el.outerHTML.slice(0, 2000),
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

  // How saves are written ("tailwind" classes or "inline" style), and the design system's
  // values as this page resolves them: { name, scale, value: "16px" | "#2563eb" | "600" }.
  var styling = "inline";
  var system = [];
  var tokensSent = false;
  var probe = document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;width:0;height:0";
  shadow.appendChild(probe);
  function resolve(scale, value) {
    var p = scale === "color" ? "color" : scale === "weight" ? "font-weight"
      : scale === "opacity" ? "opacity" : scale === "leading" ? null : "width";
    if (p === null) return value;
    probe.style.setProperty(p, value);
    var out = getComputedStyle(probe).getPropertyValue(p).trim();
    probe.style.removeProperty(p);
    return scale === "color" ? hex(out) : out;
  }

  // CSS custom properties the page declares on :root / html, offered when saves are inline.
  function cssVariables() {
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
    return Object.keys(names).map(function (name) {
      return { name: name, value: root.getPropertyValue(name).trim(), css: true };
    }).filter(function (t) { return t.value.length <= 200 && (isLength(t.value) || isColor(t.value)); });
  }

  function sendTokens() {
    if (tokensSent || !session) return;
    tokensSent = true;
    fetch("/__studio/tokens.json", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; }, function () { return null; })
      .then(function (answer) {
        styling = answer && answer.styling === "tailwind" ? "tailwind" : "inline";
        var tokens;
        if (styling === "tailwind") {
          system = (answer.tokens || []).map(function (t) {
            return { name: t.name, scale: t.scale, value: resolve(t.scale, t.value) };
          });
          tokens = system.map(function (t) { return { name: t.name, value: t.value, css: false, scale: t.scale }; });
        } else {
          tokens = cssVariables();
          ((answer && answer.designTokens) || []).forEach(function (t) {
            tokens.push({ name: t.name, value: t.value, css: false });
          });
        }
        report({ type: "tokens", tokens: tokens.slice(0, 2000), styling: styling });
        reportSelection();
      });
  }

  // The theme token a value is: lengths compare in px, unitless line heights against font size.
  function px(value, el) {
    var n = parseFloat(value);
    if (/rem$/.test(value)) return n * parseFloat(getComputedStyle(document.documentElement).fontSize);
    if (/em$/.test(value) || /^[\d.]+$/.test(value)) return n * parseFloat(getComputedStyle(el).fontSize);
    return n;
  }
  function tokenFor(p, value, el) {
    var scales = SCALES[p];
    if (!scales) return null;
    for (var i = 0; i < system.length; i++) {
      var t = system[i];
      if (scales.indexOf(t.scale) === -1) continue;
      if (t.value === value) return t.name;
      var lengths = t.scale !== "color" && t.scale !== "weight" && t.scale !== "opacity";
      if (lengths && /\d/.test(value) && Math.abs(px(t.value, el) - px(value, el)) < 0.01) return t.name;
    }
    return null;
  }

  function select(el) {
    if (selected) { resizes.unobserve(selected); selected.removeAttribute("data-t3-force"); }
    forcedState = null;
    scope = "instance";
    selected = el;
    selectedHover = !!el && el.matches(":hover");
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

  // Saves run one at a time, in the order they were made. A save answers with its edit's id,
  // which undo and redo hand back to the studio.
  var queue = Promise.resolve();
  function post(path, body) {
    var run = queue.then(function () {
      return fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }).then(function (r) {
        if (!r.ok) return r.text().then(function (message) { throw new Error(message); });
        return r.json().catch(function () { return {}; });
      }, function () { throw new Error("Could not reach the studio."); });
    });
    queue = run.catch(function () {});
    return run;
  }

  function saveStyle(el, style, classes, picked) {
    var target = targetOf(el);
    if (!target.save) return Promise.reject(new Error("This element can't be changed by hand. Ask the agent."));
    var body = { path: location.pathname, file: target.file, line: target.line, column: target.column,
      tag: target.tag, style: style, state: forcedState };
    if (classes) body.classes = classes;
    if (styling === "tailwind") {
      var tokens = {};
      Object.keys(style).forEach(function (p) {
        var name = (picked && picked[p]) || (style[p] === null ? null : tokenFor(p, style[p], el));
        if (name) tokens[p] = name;
      });
      body.tokens = tokens;
    }
    return post("/__studio/style", body);
  }

  function saveText(el, from, text) {
    var host = hostSource(el);
    var instance = instanceOf(el, inApp(host) ? host : null);
    return post("/__studio/edit", { path: location.pathname, from: from, text: text,
      at: inApp(host) ? host : null, instance: instance });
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

  // In Tailwind mode the preview stays inline until the page shows the saved classes.
  function settle(el, props) {
    if (styling !== "tailwind") return;
    var done = false;
    function clear() {
      if (done) return;
      done = true;
      observer.disconnect();
      props.forEach(function (p) { el.style.removeProperty(p); });
      if (selected === el) reportSelection();
      redraw();
    }
    var observer = new MutationObserver(function () { setTimeout(clear, 120); });
    observer.observe(el, { attributes: true, attributeFilter: ["class"] });
    setTimeout(clear, 2500);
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
    var detach = styling === "inline" ? detachFor(el, command.style) : { keep: {}, classes: null };
    var keepBefore = ownStyle(el, Object.keys(detach.keep));
    Object.keys(keepBefore).forEach(function (p) { from[p] = keepBefore[p]; });
    var style = Object.assign({}, detach.keep, command.style);
    saveStyle(el, style, detach.classes, command.tokens).then(function (answer) {
      applyStyle(el, detach.keep);
      changeClasses(el, detach.classes);
      if (answer.edit) { undoStack.push(answer.edit); redoStack = []; }
      settle(el, Object.keys(style));
      if (selected === el) reportSelection();
    }, function (error) {
      applyStyle(el, from);
      if (selected === el) reportSelection();
      failed(error);
    });
  }

  // Undo and redo put a file back as the edit found it; the page shows it through the dev server.
  function revert(id, back) {
    return post("/__studio/revert", { edit: id, undo: back }).then(function () {
      (back ? redoStack : undoStack).push(id);
      setTimeout(reportSelection, 300);
    }, function (error) {
      (back ? undoStack : redoStack).push(id);
      failed(error);
    });
  }
  function undo() { var id = undoStack.pop(); if (id) revert(id, true); else say("Nothing to undo."); }
  function redo() { var id = redoStack.pop(); if (id) revert(id, false); }

  // ---- Interaction states: the page's :hover (etc.) rules, copied to also match
  // [data-t3-force=<state>], so the selected element shows and edits that state.
  var forcedState = null;
  var forcedSheet = null;
  var forcedRebuild = 0;
  var PSEUDO = /(?<!\(\s*hover\s*):(hover|focus-visible|focus|active|disabled)\b(?![-(])/g;
  function buildForcedSheet() {
    var text = [];
    for (var i = 0; i < document.styleSheets.length; i++) {
      var sheet = document.styleSheets[i];
      if (sheet.ownerNode === forcedSheet) continue;
      try {
        var css = Array.prototype.map.call(sheet.cssRules, function (r) { return r.cssText; }).join("\n");
        PSEUDO.lastIndex = 0;
        if (PSEUDO.test(css)) text.push(css);
      } catch (error) {}
    }
    PSEUDO.lastIndex = 0;
    if (!forcedSheet) {
      forcedSheet = document.createElement("style");
      forcedSheet.setAttribute("data-t3-studio-states", "");
    }
    forcedSheet.textContent = text.join("\n").replace(PSEUDO, function (_all, state) {
      var forced = state === "focus-visible" ? "focus" : state;
      return ":is(:" + state + ', [data-t3-force="' + forced + '"])';
    });
    if (!forcedSheet.isConnected) document.head.appendChild(forcedSheet);
  }
  function forceState(state) {
    if (!selected) return;
    forcedState = STATES.indexOf(state) === -1 ? null : state;
    if (forcedState) {
      buildForcedSheet();
      selected.setAttribute("data-t3-force", forcedState);
    } else selected.removeAttribute("data-t3-force");
    redraw();
    reportSelection();
  }

  // ---- Text: double-click a text-only element

  function textOnly(el) {
    if (!el || NOT_TEXT.indexOf(el.tagName) !== -1 || el.closest("[data-bind]")) return false;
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
    var before = original;
    saveText(el, original, text).then(function (answer) {
      if (answer.edit) { undoStack.push(answer.edit); redoStack = []; }
      redraw();
    }, function (error) {
      setText(el, before);
      failed(error);
    });
  }

  // ---- Input. Capture on window runs before the page's own handlers (and the bridge's data-go).

  function elementAt(target) {
    var el = target instanceof Element ? target : null;
    return el && el !== host && el !== document.documentElement ? el : null;
  }
  // The pointer is over an element when it is selected, so the panel first reads its :hover
  // styles. Read again once hover changes and the element's transition has ended.
  var selectedHover = false;
  var hoverReport = 0;
  function checkSelectedHover() {
    if (!selected || forcedState) return;
    var now = selected.matches(":hover");
    if (now === selectedHover) return;
    selectedHover = now;
    var longest = getComputedStyle(selected).transitionDuration.split(",").reduce(function (max, part) {
      return Math.max(max, parseFloat(part) * (/ms/.test(part) ? 1 : 1000) || 0);
    }, 0);
    clearTimeout(hoverReport);
    hoverReport = setTimeout(reportSelection, Math.min(longest, 1000) + 50);
  }
  addEventListener("mouseover", function (e) {
    checkSelectedHover();
    if (editing) return;
    hovered = elementAt(e.target);
    redraw();
  }, true);
  addEventListener("mouseout", function (e) {
    if (!e.relatedTarget) { hovered = null; redraw(); checkSelectedHover(); }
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
      else if (command.type === "state" && command.selection === selectionId) forceState(command.state);
      else if (command.type === "scope" && command.selection === selectionId) {
        scope = command.scope === "component" ? "component" : "instance";
        reportSelection();
      }
      else if (command.type === "undo") undo();
      else if (command.type === "redo") redo();
    };
    // The panel learns the page loaded with nothing selected.
    report({ type: "selection", selection: null });
  }
})();
`;
