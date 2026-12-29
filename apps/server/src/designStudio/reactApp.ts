// oxlint-disable effecttsgo/node-builtin-import -- pure posix path math on workspace-relative paths.
import * as NodePath from "node:path";

/**
 * How `design init` reads and wires a Vite + React app. Pure: the service reads the files.
 */

const VITE_CONFIGS = ["ts", "mts", "js", "mjs", "cts", "cjs"].map((ext) => `vite.config.${ext}`);

/** Vite config files that mark a folder as a Vite app. */
export const viteConfigFiles = VITE_CONFIGS;

interface PackageJson {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const parsePackageJson = (text: string): PackageJson | null => {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as PackageJson) : null;
  } catch {
    return null;
  }
};

/** The package.json lists `name` in its dependencies or devDependencies. */
export const dependsOn = (packageJson: string, name: string): boolean => {
  const parsed = parsePackageJson(packageJson);
  return (
    parsed?.dependencies?.[name] !== undefined || parsed?.devDependencies?.[name] !== undefined
  );
};

/** The app's entry module from its index.html, relative to the app folder: `src/main.tsx`. */
export const entryFromIndexHtml = (html: string): string | null => {
  for (const tag of html.matchAll(/<script\b[^>]*>/g)) {
    if (!/\btype=["']module["']/.test(tag[0])) continue;
    const src = /\bsrc=["']([^"']+)["']/.exec(tag[0])?.[1];
    // Vite replaces %BASE_URL% with the base path, which the app folder is served under.
    const path = src?.replace(/^%BASE_URL%\/?/, "/");
    if (path && !/^(https?:)?\/\//.test(path)) return path.replace(/^\.?\//, "");
  }
  return null;
};

/**
 * `source` with an import line after its other imports, where import-order lint rules expect a
 * relative one. Without any, after the leading `//` lines: `/// <reference>` and `// @ts-check`
 * only work at the top of a file.
 */
const addImport = (source: string, line: string): string => {
  const last = [...source.matchAll(/^import\b[^;"'(]*["'][^"']+["'];?[^\n]*\n/gm)].at(-1);
  const at =
    last === undefined
      ? /^(?:[^\S\n]*(?:\/\/[^\n]*)?\n)*/.exec(source)![0].length
      : last.index + last[0].length;
  return `${source.slice(0, at)}${line}\n${source.slice(at)}`;
};

/**
 * The entry with its root element wrapped in `<WithPrototypes>`, the dev-only gate. Unchanged
 * when it is wired already; null when it does not render `<App />` (or its default import from
 * `./App`) in a form this can wrap safely.
 */
export const wireEntry = (source: string, importPath: string): string | null => {
  if (source.includes("WithPrototypes")) return source;
  const name =
    /import\s+([A-Z]\w*)\s+from\s+["']\.\/App(?:\.[jt]sx?)?["']/.exec(source)?.[1] ?? "App";
  const elements = [...source.matchAll(new RegExp(`<${name}\\s*/>`, "g"))];
  const [element] = elements;
  if (elements.length !== 1 || !element) return null;
  const wrapped = `<WithPrototypes><${name} /></WithPrototypes>`;
  const body =
    source.slice(0, element.index) + wrapped + source.slice(element.index + element[0].length);
  return addImport(body, `import { WithPrototypes } from "${importPath}";`);
};

/**
 * The Vite config with `studioSource()` first in its plugins, imported from `importPath`.
 * Unchanged when it has it; null when it has no single `plugins: [` list to add it to.
 */
export const wireViteConfig = (source: string, importPath: string): string | null => {
  if (source.includes("studioSource")) return source;
  const lists = [...source.matchAll(/\bplugins\s*:\s*\[/g)];
  const [list] = lists;
  if (lists.length !== 1 || !list) return null;
  const at = list.index + list[0].length;
  const body = `${source.slice(0, at)}studioSource(), ${source.slice(at)}`;
  return addImport(body, `import { studioSource } from "${importPath}";`);
};

/**
 * The path a Vite config serves the app under, as `"/teams/"`, from a literal `base: "/teams"`.
 * `"/"` without one, or when it is relative or not a literal: Vite serves dev from `/` then.
 */
export const viteBase = (source: string): string => {
  const base = /\bbase\s*:\s*(["'`])(\/[^"'`$]*)\1/.exec(source)?.[2];
  if (base === undefined) return "/";
  return base.endsWith("/") ? base : `${base}/`;
};

/** `./prototype` from `src/main.tsx` to `src/prototype`; both workspace-relative. */
export const relativeImport = (fromFile: string, toDir: string): string => {
  const relative = NodePath.posix.relative(NodePath.posix.dirname(fromFile), toDir);
  return relative.startsWith(".") ? relative : `./${relative}`;
};

/** The command that adds msw 2 (the API StudioRoot uses) as a dev dependency, by lockfile. */
export const addMswCommand = (lockfiles: ReadonlyArray<string>): string => {
  if (lockfiles.includes("pnpm-lock.yaml")) return "pnpm add -D msw@^2";
  if (lockfiles.includes("yarn.lock")) return "yarn add -D msw@^2";
  if (lockfiles.includes("bun.lock") || lockfiles.includes("bun.lockb")) return "bun add -d msw@^2";
  return "npm install -D msw@^2";
};

/** Formats files (relative to the app) with the app's own Prettier. */
export const formatCommand = (files: ReadonlyArray<string>): string =>
  `npx --no-install prettier --ignore-unknown --write ${files.map(shellQuote).join(" ")}`;

export const LOCKFILES = [
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
];

/** How StudioRoot applies `?theme=`: an attribute the app's CSS reads, or `class` (`.dark`). */
export const themeSetting = (css: string): string =>
  /\[data-theme[\]=~|^$*\s]/.test(css) ? "data-theme" : "class";

/**
 * design.json for an app `design init` set up: its journeys, and a Vite dev server on a port of
 * its own (`--strictPort`, so the origin is the one declared).
 */
export const designJsonText = (input: {
  readonly app: string;
  readonly prototypes: string;
  readonly port: number;
  readonly theme: string;
}): string => {
  const cd = input.app === "." ? "" : `cd ${shellQuote(input.app)} && `;
  const config = {
    app: input.app,
    screens: [input.prototypes],
    preview: {
      command: `${cd}npx vite --host 127.0.0.1 --port ${input.port} --strictPort`,
      origin: `http://127.0.0.1:${input.port}`,
    },
    theme: input.theme,
  };
  return `${JSON.stringify(config, null, 2)}\n`;
};
