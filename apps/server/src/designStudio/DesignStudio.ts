// oxlint-disable effecttsgo/node-builtin-import -- recursive fs.watch reports the changed file's path, and init picks a free port.
// oxlint-disable effecttsgo/global-fetch-in-effect -- probes whether a local dev server answers; any response counts.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import {
  DESIGN_LINT_LIMIT,
  DESIGN_STUDIO_FOLDER,
  type DesignComponent,
  type DesignInspectCommandInput,
  type DesignInspectEvent,
  type DesignInspectInput,
  type DesignJourney,
  type DesignLintIssue,
  DesignStudioError,
  type DesignStudioInput,
  type DesignStudioState,
  type DesignSystem,
  type DesignSystemToken,
  type DesignVariantInput,
} from "@t3tools/contracts/designStudio";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerSettings from "../serverSettings.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import {
  declaredPackageComponents,
  lintSource,
  packageTypesEntry,
  scanComponentFile,
} from "./designComponents.ts";
import { DESIGN_CONFIG_FILE, type DesignConfig, parseDesignConfig } from "./designConfig.ts";
import { type AppStyling, designSite, readTokens } from "./designSite.ts";
import * as ReactApp from "./reactApp.ts";
import { parseMockExports, scanJourney, screenVariant } from "./scanJourney.ts";
import {
  tailwind3ThemeTokens,
  tailwind3Tokens,
  tailwind4Tokens,
  tailwindMajor,
} from "./tailwindTheme.ts";
import type { DesignToken } from "./designTokens.ts";
import * as Templates from "./templates.ts";

type DesignSite = Effect.Success<ReturnType<typeof designSite>>;

export class DesignStudio extends Context.Service<
  DesignStudio,
  {
    /** Current prototypes; starts the project's loopback site on first use. */
    readonly state: (
      input: DesignStudioInput,
    ) => Effect.Effect<DesignStudioState, DesignStudioError>;
    /** The current state, then one value per change (screens, states, roles, titles, crashes, unmocked calls). */
    readonly changes: (
      input: DesignStudioInput,
    ) => Stream.Stream<DesignStudioState, DesignStudioError>;
    /**
     * Sets up prototypes in the project's Vite + React app: design.json, the guide, MSW, the
     * `/prototype/*` gate in the app's entry, StudioRoot, and an example when there are no
     * journeys. A design.json from another studio is left to it. Then starts the app preview
     * design.json declares, if nothing answers on its origin yet.
     */
    readonly init: (
      input: DesignStudioInput,
    ) => Effect.Effect<DesignStudioState, DesignStudioError>;
    /** The guide agents follow: the project's `design/AGENTS.md`, or the default one. */
    readonly guide: (input: DesignStudioInput) => Effect.Effect<string, DesignStudioError>;
    /** What an edit session's screen reports: its tokens and selected element, then each change. */
    readonly inspect: (
      input: DesignInspectInput,
    ) => Stream.Stream<DesignInspectEvent, DesignStudioError>;
    /** Sends a design panel command to an edit session's screen; dropped when none is open. */
    readonly inspectCommand: (
      input: DesignInspectCommandInput,
    ) => Effect.Effect<void, DesignStudioError>;
    /** The project's components and design tokens, rescanned only where files changed. */
    readonly components: (
      input: DesignStudioInput,
    ) => Effect.Effect<DesignSystem, DesignStudioError>;
    /** Tokens of the file design.json names (`"tokens"`), by dotted name; empty without one. */
    readonly designTokens: (
      input: DesignStudioInput,
    ) => Effect.Effect<ReadonlyArray<DesignToken>, DesignStudioError>;
    /**
     * Makes a screen variant its default (the old default stays as the `previous` variant), or
     * deletes it.
     */
    readonly variant: (input: DesignVariantInput) => Effect.Effect<void, DesignStudioError>;
  }
>()("t3/designStudio/DesignStudio") {}

interface Published {
  readonly seq: number;
  readonly state: DesignStudioState;
}

interface Site {
  readonly origin: string;
  readonly refresh: Effect.Effect<DesignStudioState>;
  readonly ensureWatching: Effect.Effect<void>;
  readonly ensurePreview: Effect.Effect<void, DesignStudioError>;
  readonly updates: PubSub.PubSub<Published>;
  readonly published: Ref.Ref<Published>;
  readonly inspect: DesignSite["inspect"];
  readonly command: DesignSite["command"];
}

const failure = (cwd: string, message: string) => (cause: unknown) =>
  new DesignStudioError({ cwd, message, cause });

const PREVIEW_START_TIMEOUT = Duration.seconds(90);
const INSTALL_TIMEOUT = Duration.minutes(5);
const OUTPUT_LINES = 20;
const MOCKS = `${DESIGN_STUDIO_FOLDER}/mocks`;
const ROLES_FILE = `${MOCKS}/roles.ts`;
const DEFAULT_PROTOTYPES = "src/prototype";

const answers = (origin: string) =>
  Effect.tryPromise({
    try: () => fetch(origin, { signal: AbortSignal.timeout(1500) }),
    catch: () => "no answer",
  }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

/** A loopback port nothing listens on right now, for the app's dev server. */
const freePort = Effect.callback<number>((resume) => {
  const server = NodeNet.createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 5173;
    server.close(() => resume(Effect.succeed(port)));
  });
  server.on("error", () => resume(Effect.succeed(5173)));
});

/** The app's resolved Tailwind 3 theme from its dev server's studioSource; null without an answer. */
const servedTailwindTheme = (origin: string) =>
  Effect.tryPromise({
    try: async (): Promise<unknown> => {
      const url = new URL(Templates.TAILWIND_THEME_PATH, origin);
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      return await response.json();
    },
    catch: () => "no theme",
  }).pipe(Effect.orElseSucceed(() => null));

const posixJoin = (...parts: ReadonlyArray<string>) => NodePath.posix.join(...parts);

/** How long a scan of the app's styling or components is reused before files are checked again. */
const SCAN_TTL_MS = 5_000;
const MAX_COMPONENT_FILES = 400;
const COMPONENT_FILE = /\.(tsx|jsx)$/;
/** The alias a tsconfig `paths` entry maps to the app's source: `"$/*": ["src/*"]` gives `$`. */
const SRC_ALIAS = /"([^"*]+)\/\*"\s*:\s*\[\s*"(?:\.\/)?src\/\*"/;
/** An npm package name, scoped or not. */
const PACKAGE_NAME = /^(@[\w.-]+\/)?[\w.-]+$/;
const NOT_COMPONENT_FILE = /\.(test|spec|stories)\.[jt]sx$/;
const SCREEN_FILE = /\.(tsx|jsx)$/;

/** CSS custom properties on `:root` with a length or color, for an app without Tailwind. */
const rootVariables = (css: string): Array<DesignSystemToken> => {
  const tokens: Array<DesignSystemToken> = [];
  for (const block of css.matchAll(/(?:^|[\s,}]):root\s*\{([^}]*)\}/g)) {
    for (const match of block[1]!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      const [, name, raw] = match;
      const value = raw!.trim();
      const isColor = /^(#|rgb|hsl|oklch|oklab|lab|lch|color\()/.test(value);
      if (!isColor && !/^-?[\d.]+(px|rem|em)$/.test(value)) continue;
      const lower = name!.toLowerCase();
      const scale = isColor
        ? "color"
        : /radius|rounded/.test(lower)
          ? "radius"
          : /font|text/.test(lower)
            ? "text"
            : "spacing";
      tokens.push({ name: name!, scale, value });
    }
  }
  return tokens;
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const settings = yield* ServerSettings.ServerSettingsService;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  // Sites live as long as the server; each holds one loopback port and its watchers.
  const sitesScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(sitesScope, Exit.void));
  const sites = new Map<string, Site>();
  const sitesLock = yield* Semaphore.make(1);

  const guard = Effect.fn("DesignStudio.guard")(function* (cwd: string) {
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(failure(cwd, "Could not read server settings.")),
    );
    if (!current.designStudioEnabled) {
      return yield* new DesignStudioError({
        cwd,
        message:
          "Design Studio is off on this server. Turn it on in Settings → Labs → Design Studio.",
      });
    }
    yield* knownWorkspaces
      .assertContains(cwd)
      .pipe(
        Effect.mapError((cause) => new DesignStudioError({ cwd, message: cause.message, cause })),
      );
  });

  const readText = (cwd: string, relativePath: string) =>
    fs.readFileString(NodePath.join(cwd, relativePath)).pipe(Effect.orElseSucceed(() => null));

  const listDirectory = (cwd: string, relativePath: string) =>
    fs.readDirectory(NodePath.join(cwd, relativePath)).pipe(Effect.orElseSucceed(() => null));

  const exists = (cwd: string, relativePath: string) =>
    fs.exists(NodePath.join(cwd, relativePath)).pipe(Effect.orElseSucceed(() => false));

  const readConfig = (cwd: string) =>
    readText(cwd, DESIGN_CONFIG_FILE).pipe(Effect.map(parseDesignConfig));

  /** A mocks module's exports: a screen's states, or the roles. */
  const readExports = (cwd: string, relativePath: string) =>
    readText(cwd, relativePath).pipe(
      Effect.map((source) => (source === null ? [] : parseMockExports(source))),
    );

  const readJourneys = Effect.fn("DesignStudio.readJourneys")(function* (
    cwd: string,
    config: DesignConfig,
    siteOrigin: string,
    lint: Array<DesignLintIssue> = [],
  ) {
    const journeys: Array<DesignJourney> = [];
    // Routes in journey.json leave out the app's Vite base; its URLs carry it.
    let base = "/";
    for (const file of ReactApp.viteConfigFiles) {
      const source = yield* readText(cwd, posixJoin(appOf(config), file));
      if (source === null) continue;
      base = ReactApp.viteBase(source);
      break;
    }
    const origin = siteOrigin + base.slice(0, -1);
    for (const root of config.roots) {
      const names = (yield* listDirectory(cwd, root)) ?? [];
      for (const name of names.toSorted()) {
        if (name.startsWith(".") || journeys.some((journey) => journey.name === name)) continue;
        const files = yield* listDirectory(cwd, posixJoin(root, name));
        if (files === null || !files.includes("journey.json")) continue;
        const journeyJson = yield* readText(cwd, posixJoin(root, name, "journey.json"));
        const statesById = new Map<string, ReadonlyArray<string>>();
        for (const file of (yield* listDirectory(cwd, posixJoin(MOCKS, name))) ?? []) {
          if (!file.endsWith(".ts")) continue;
          const states = yield* readExports(cwd, posixJoin(MOCKS, name, file));
          statesById.set(file.slice(0, -".ts".length), states);
        }
        const journey = scanJourney({
          name,
          dir: posixJoin(root, name),
          files,
          journeyJson,
          statesById,
          origin,
        });
        if (journey.screens.length > 0) journeys.push(journey);
        for (const file of files.toSorted()) {
          if (!SCREEN_FILE.test(file)) continue;
          const path = posixJoin(root, name, file);
          const text = yield* readText(cwd, path);
          if (text !== null) lint.push(...lintSource(path, text));
        }
      }
    }
    return journeys;
  });

  /** The app folder design.json names, or the project folder. */
  const appOf = (config: DesignConfig) => config.app ?? ".";

  /** The first installed copy of a package's file, from the app's node_modules or the project's. */
  const readInstalled = Effect.fn("DesignStudio.readInstalled")(function* (
    cwd: string,
    app: string,
    file: string,
  ) {
    return (
      (yield* readText(cwd, posixJoin(app, "node_modules", file))) ??
      (yield* readText(cwd, posixJoin("node_modules", file)))
    );
  });

  const stylingCache = new Map<string, { readonly at: number; readonly value: AppStyling }>();

  /**
   * How the inspector writes styles in the app (Tailwind when it has Tailwind, unless design.json
   * says otherwise) and the design-system values it offers. Reused for a few seconds.
   */
  const readStyling = Effect.fn("DesignStudio.readStyling")(function* (
    cwd: string,
    config: DesignConfig,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const cached = stylingCache.get(cwd);
    if (cached && now - cached.at < SCAN_TTL_MS) return cached.value;
    const app = appOf(config);
    const installed = yield* readInstalled(cwd, app, "tailwindcss/package.json");
    const installedVersion = (() => {
      try {
        return installed === null ? null : String(JSON.parse(installed).version ?? "") || null;
      } catch {
        return null;
      }
    })();
    const packageJson =
      ((yield* readText(cwd, posixJoin(app, "package.json"))) ?? "") +
      ((yield* readText(cwd, "package.json")) ?? "");
    const spec = /"tailwindcss"\s*:\s*"([^"]+)"/.exec(packageJson)?.[1] ?? null;
    const major = tailwindMajor(installedVersion, spec);
    const css = yield* readAppCss(cwd, app);
    let tokens: ReadonlyArray<DesignSystemToken>;
    if (major !== null && major >= 4) {
      tokens = tailwind4Tokens(
        css,
        (yield* readInstalled(cwd, app, "tailwindcss/theme.css")) ?? "",
      );
    } else if (major !== null) {
      let configText = "";
      for (const ext of ["ts", "js", "cjs", "mjs"]) {
        configText ||= (yield* readText(cwd, posixJoin(app, `tailwind.config.${ext}`))) ?? "";
      }
      // Only the running app can resolve presets and plugins; the config's text is the fallback.
      const theme =
        config.preview === null ? null : yield* servedTailwindTheme(config.preview.origin);
      tokens = tailwind3ThemeTokens(theme) ?? tailwind3Tokens(configText);
    } else tokens = rootVariables(css);
    const styling = config.styling ?? (major !== null ? "tailwind" : "inline");
    const value: AppStyling = { styling, tokens: styling === "tailwind" ? tokens : [] };
    stylingCache.set(cwd, { at: now, value });
    // The components list shows inline apps' :root variables too.
    inlineTokens.set(cwd, tokens);
    return value;
  });
  const inlineTokens = new Map<string, ReadonlyArray<DesignSystemToken>>();

  const scan = Effect.fn("DesignStudio.scan")(function* (cwd: string, site: DesignSite) {
    const config = yield* readConfig(cwd);
    // The site forwards to a plain-http dev server only; screens open and post through it.
    const { preview } = config;
    site.setApp(
      preview?.origin.startsWith("http:")
        ? { origin: preview.origin, sources: config.sources }
        : null,
      config.tokens,
      yield* readStyling(cwd, config),
    );
    const lint: Array<DesignLintIssue> = [];
    const journeys = yield* readJourneys(cwd, config, site.origin, lint);
    return {
      cwd,
      initialized: preview !== null,
      origin: site.origin,
      journeys,
      roles: yield* readExports(cwd, ROLES_FILE),
      crashes: site.crashes(),
      unmocked: site.unmocked(),
      offSystemCount: lint.length,
      offSystem: lint.slice(0, DESIGN_LINT_LIMIT),
    } satisfies DesignStudioState;
  });

  /** Recursive watch of a workspace-relative folder: relative paths of changed source files. */
  const watchFolder = (cwd: string, folder: string) =>
    Stream.callback<string, never>(
      (events) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const watcher = NodeFS.watch(
              NodePath.join(cwd, folder),
              { recursive: true },
              (_event, filename) => {
                if (filename === null) return;
                const relativePath = posixJoin(folder, filename.split(NodePath.sep).join("/"));
                if (/\.(json|[jt]sx?)$/.test(relativePath)) Queue.offerUnsafe(events, relativePath);
              },
            );
            watcher.on("error", () => Queue.endUnsafe(events));
            watcher.on("close", () => Queue.endUnsafe(events));
            return watcher;
          }),
          (watcher) => Effect.sync(() => watcher.close()),
        ),
      { bufferSize: 256, strategy: "dropping" },
    );

  /** Runs a shell command in the current scope, keeping its last lines of output in `output`. */
  const spawnShell = Effect.fn("DesignStudio.spawnShell")(function* (
    cwd: string,
    command: string,
    output: Ref.Ref<ReadonlyArray<string>>,
  ) {
    const child = yield* spawner.spawn(
      ChildProcess.make(command, [], {
        cwd,
        shell: true,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      }),
    );
    yield* child.all.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) =>
        Ref.update(output, (lines) => [...lines.slice(1 - OUTPUT_LINES), line]),
      ),
      Effect.ignore,
      Effect.forkScoped,
    );
    return child;
  });

  /**
   * Runs the app's preview command in its own scope under the sites scope, so it stops with the
   * server. Waits until its origin answers; if it exits or never answers, stops it and fails
   * with the end of its output.
   */
  const startPreview = Effect.fn("DesignStudio.startPreview")(function* (
    cwd: string,
    command: string,
    origin: string,
    slot: Ref.Ref<Scope.Closeable | null>,
  ) {
    const scope = yield* Scope.fork(sitesScope, "sequential");
    const output = yield* Ref.make<ReadonlyArray<string>>([]);
    const outcome = yield* Effect.gen(function* () {
      const child = yield* spawnShell(cwd, command, output);
      const exited = yield* child.exitCode.pipe(
        Effect.ignore,
        Effect.andThen(Ref.set(slot, null)),
        Effect.forkScoped,
      );
      const ready = Effect.gen(function* () {
        while (!(yield* answers(origin))) yield* Effect.sleep(Duration.millis(250));
        return "ready" as const;
      });
      return yield* Effect.raceFirst(
        ready,
        Fiber.join(exited).pipe(Effect.as("exited" as const)),
      ).pipe(
        Effect.timeoutOption(PREVIEW_START_TIMEOUT),
        Effect.map(Option.getOrElse(() => "timeout" as const)),
      );
    }).pipe(
      Scope.provide(scope),
      Effect.orElseSucceed(() => "failed" as const),
    );
    if (outcome === "ready") return yield* Ref.set(slot, scope);
    yield* Scope.close(scope, Exit.void);
    const why = {
      exited: "stopped before it answered",
      timeout: `did not answer within ${Duration.toSeconds(PREVIEW_START_TIMEOUT)}s`,
      failed: "could not start",
    }[outcome];
    const tail = (yield* Ref.get(output)).join("\n");
    return yield* new DesignStudioError({
      cwd,
      message: `The app preview (${command}) ${why} at ${origin}.${tail ? `\n${tail}` : ""}`,
    });
  });

  /** Runs a setup command to the end; fails with the end of its output unless it exits 0. */
  const runSetupCommand = Effect.fn("DesignStudio.runSetupCommand")(function* (
    cwd: string,
    command: string,
  ) {
    const output = yield* Ref.make<ReadonlyArray<string>>([]);
    const code = yield* spawnShell(cwd, command, output).pipe(
      Effect.flatMap((child) => child.exitCode),
      Effect.scoped,
      Effect.timeoutOption(INSTALL_TIMEOUT),
      Effect.map(Option.getOrElse(() => -1)),
      Effect.orElseSucceed(() => -1),
    );
    if (code === 0) return;
    const tail = (yield* Ref.get(output)).join("\n");
    return yield* new DesignStudioError({
      cwd,
      message: `Setup command failed in ${cwd}: ${command}${tail ? `\n${tail}` : ""}`,
    });
  });

  const openSite = Effect.fn("DesignStudio.openSite")(function* (cwd: string) {
    const crashReports = yield* Queue.unbounded<void>();
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    const site = yield* designSite(
      cwd,
      () => Queue.offerUnsafe(crashReports, undefined),
      () =>
        runPromise(
          Effect.suspend(() => ensurePreview).pipe(
            Effect.as(null),
            Effect.catch((error) => Effect.succeed(error.message)),
          ),
        ),
    ).pipe(Scope.provide(sitesScope));
    const updates = yield* PubSub.sliding<Published>(1);
    const initial = yield* scan(cwd, site);
    yield* Effect.sync(() => site.publish(initial));
    const published = yield* Ref.make<Published>({ seq: 0, state: initial });
    const refreshLock = yield* Semaphore.make(1);

    // Serialized so a slow older scan cannot publish after a newer one.
    const refresh = refreshLock.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* scan(cwd, site);
        const previous = yield* Ref.get(published);
        if (Equal.equals(previous.state, state)) return previous.state;
        const next = { seq: previous.seq + 1, state };
        yield* Ref.set(published, next);
        yield* Effect.sync(() => site.publish(state));
        yield* PubSub.publish(updates, next);
        return state;
      }),
    );

    yield* Stream.fromQueue(crashReports).pipe(
      Stream.debounce(Duration.millis(50)),
      Stream.runForEach(() => refresh),
      Effect.forkIn(sitesScope),
    );

    // design/ (design.json, mocks) and each journey root, rewatched when design.json moves them.
    const watchLock = yield* Semaphore.make(1);
    const watching = yield* Ref.make<{
      readonly key: string;
      readonly fiber: Fiber.Fiber<void>;
    } | null>(null);
    const ensureWatching: Effect.Effect<void> = watchLock.withPermits(1)(
      Effect.gen(function* () {
        const { roots } = yield* readConfig(cwd);
        const folders = yield* Effect.filter(
          [
            DESIGN_STUDIO_FOLDER,
            ...roots.filter((root) => !root.startsWith(`${DESIGN_STUDIO_FOLDER}/`)),
          ],
          (folder) => exists(cwd, folder),
        );
        const key = folders.join("\n");
        const current = yield* Ref.get(watching);
        if (current?.key === key) return;
        if (current) yield* Fiber.interrupt(current.fiber);
        if (folders.length === 0) return yield* Ref.set(watching, null);
        const fiber = yield* Stream.mergeAll(
          folders.map((folder) => watchFolder(cwd, folder)),
          { concurrency: "unbounded" },
        ).pipe(
          Stream.debounce(Duration.millis(100)),
          Stream.runForEach(() =>
            // design.json may have moved the journey roots.
            refresh.pipe(Effect.andThen(Effect.forkIn(ensureWatching, sitesScope))),
          ),
          Effect.ensuring(Ref.update(watching, (entry) => (entry?.key === key ? null : entry))),
          Effect.forkIn(sitesScope),
        );
        yield* Ref.set(watching, { key, fiber });
      }),
    );

    // The app preview this site started, while it runs. Serialized so two opens start one.
    const previewLock = yield* Semaphore.make(1);
    const previewProcess = yield* Ref.make<Scope.Closeable | null>(null);
    const ensurePreview: Effect.Effect<void, DesignStudioError> = previewLock.withPermits(1)(
      Effect.gen(function* () {
        const { preview } = yield* readConfig(cwd);
        if (preview === null || (yield* answers(preview.origin))) return;
        if (preview.command === null) {
          return yield* new DesignStudioError({
            cwd,
            message: `Nothing answers at ${preview.origin}. Start the app's preview server, then open Design Studio again.`,
          });
        }
        const running = yield* Ref.get(previewProcess);
        if (running !== null) yield* Scope.close(running, Exit.void);
        yield* startPreview(cwd, preview.command, preview.origin, previewProcess);
        // The running app knows its Tailwind 3 theme; the last scan had only the config's text.
        stylingCache.delete(cwd);
        yield* refresh;
      }),
    );

    yield* ensureWatching;
    return {
      origin: site.origin,
      refresh,
      ensureWatching,
      ensurePreview,
      updates,
      published,
      inspect: site.inspect,
      command: site.command,
    } satisfies Site;
  });

  const siteFor = (cwd: string) =>
    sitesLock.withPermits(1)(
      Effect.gen(function* () {
        const existing = sites.get(cwd);
        if (existing) return existing;
        const site = yield* openSite(cwd);
        sites.set(cwd, site);
        return site;
      }),
    );

  const state: DesignStudio["Service"]["state"] = Effect.fn("DesignStudio.state")(
    function* (input) {
      yield* guard(input.cwd);
      const site = yield* siteFor(input.cwd);
      yield* site.ensureWatching;
      return yield* site.refresh;
    },
  );

  const changes: DesignStudio["Service"]["changes"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* guard(input.cwd);
        const site = yield* siteFor(input.cwd);
        yield* site.ensureWatching;
        // Subscribe before the snapshot so no change falls between them.
        const subscription = yield* PubSub.subscribe(site.updates);
        yield* site.refresh;
        const snapshot = yield* Ref.get(site.published);
        return Stream.concat(
          Stream.make(snapshot.state),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((update) => update.seq > snapshot.seq),
            Stream.map((update) => update.state),
          ),
        );
      }),
    );

  /** Whether it wrote: not when the file exists and `overwrite` is off. */
  const writeFile = Effect.fn("DesignStudio.writeFile")(
    function* (cwd: string, relativePath: string, contents: string, overwrite: boolean) {
      const target = NodePath.join(cwd, relativePath);
      if (!overwrite && (yield* fs.exists(target))) return false;
      yield* fs.makeDirectory(NodePath.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, contents);
      return true;
    },
    (effect, cwd, relativePath) =>
      effect.pipe(Effect.mapError(failure(cwd, `Could not write ${relativePath}.`))),
  );

  const notReactApp = (cwd: string) =>
    new DesignStudioError({
      cwd,
      message:
        "Design Studio needs a Vite + React app in this project: a vite.config file and react in its package.json. Next.js support comes later.",
    });

  /** The project folder or one folder below it (or below apps/, packages/) with a Vite + React app. */
  const findReactApp = Effect.fn("DesignStudio.findReactApp")(function* (cwd: string) {
    const children = (parent: string) =>
      listDirectory(cwd, parent).pipe(
        Effect.map((names) =>
          (names ?? [])
            .filter((name) => !name.startsWith(".") && name !== "node_modules")
            .toSorted()
            .map((name) => (parent === "." ? name : posixJoin(parent, name))),
        ),
      );
    const candidates = [
      ".",
      ...(yield* children("apps")),
      ...(yield* children("packages")),
      ...(yield* children(".")),
    ];
    for (const dir of candidates) {
      const configs = yield* Effect.filter(ReactApp.viteConfigFiles, (file) =>
        exists(cwd, posixJoin(dir, file)),
      );
      const packageJson =
        configs.length > 0 ? yield* readText(cwd, posixJoin(dir, "package.json")) : null;
      if (packageJson !== null && ReactApp.dependsOn(packageJson, "react")) return dir;
    }
    return null;
  });

  /** CSS under the app's src/, to tell how the app switches themes. */
  const readAppCss = Effect.fn("DesignStudio.readAppCss")(function* (cwd: string, app: string) {
    const entries = yield* fs
      .readDirectory(NodePath.join(cwd, app, "src"), { recursive: true })
      .pipe(Effect.orElseSucceed(() => []));
    const sheets: Array<string> = [];
    for (const entry of entries.filter((name) => name.endsWith(".css")).slice(0, 50)) {
      sheets.push((yield* readText(cwd, posixJoin(app, "src", entry))) ?? "");
    }
    return sheets.join("\n");
  });

  /**
   * MSW in the app, installed with the project's package manager. studioSource serves its
   * service worker script in dev, so nothing is written to public/ and shipped.
   */
  const ensureMsw = Effect.fn("DesignStudio.ensureMsw")(function* (cwd: string, app: string) {
    const packageJson = (yield* readText(cwd, posixJoin(app, "package.json"))) ?? "";
    if (!ReactApp.dependsOn(packageJson, "msw")) {
      const lockfiles = new Set<string>();
      for (const dir of [app, "."]) {
        for (const file of ReactApp.LOCKFILES) {
          if (yield* exists(cwd, posixJoin(dir, file))) lockfiles.add(file);
        }
      }
      yield* runSetupCommand(NodePath.join(cwd, app), ReactApp.addMswCommand([...lockfiles]));
    }
    if ((yield* readInstalled(cwd, app, "msw/package.json")) === null) {
      return yield* new DesignStudioError({
        cwd,
        message: `msw is in ${posixJoin(app, "package.json")} but not installed. Install the app's dependencies, then set up Design Studio again.`,
      });
    }
  });

  type WriteFile = (
    path: string,
    contents: string,
    overwrite: boolean,
  ) => Effect.Effect<void, DesignStudioError>;

  /** What init wrote in the app, in the project's own Prettier style when it has one. */
  const formatWritten = Effect.fn("DesignStudio.formatWritten")(function* (
    cwd: string,
    app: string,
    written: ReadonlyArray<string>,
  ) {
    const files = written
      .map((path) => NodePath.posix.relative(app, path))
      .filter((path) => !path.startsWith(".."));
    const manifests = [
      yield* readText(cwd, posixJoin(app, "package.json")),
      yield* readText(cwd, "package.json"),
    ];
    const usesPrettier = manifests.some((text) => ReactApp.dependsOn(text ?? "", "prettier"));
    if (files.length === 0 || !usesPrettier) return;
    // Style only: setup works without it.
    yield* runSetupCommand(NodePath.join(cwd, app), ReactApp.formatCommand(files)).pipe(
      Effect.ignore,
    );
  });

  /** Wraps the app's root in the dev-only `/prototype/*` gate, once. */
  const wireApp = Effect.fn("DesignStudio.wireApp")(function* (
    cwd: string,
    app: string,
    prototypes: string,
    write: WriteFile,
  ) {
    const indexHtml = (yield* readText(cwd, posixJoin(app, "index.html"))) ?? "";
    const entryInApp = ReactApp.entryFromIndexHtml(indexHtml);
    const entry = entryInApp === null ? null : posixJoin(app, entryInApp);
    const source = entry === null ? null : yield* readText(cwd, entry);
    const importPath = entry === null ? "" : ReactApp.relativeImport(entry, prototypes);
    const wired = source === null ? null : ReactApp.wireEntry(source, importPath);
    if (entry === null || wired === null) {
      return yield* new DesignStudioError({
        cwd,
        message: `Design Studio is set up, except one step: wrap the app's root element in <WithPrototypes> from "${posixJoin(prototypes, "index.tsx")}" in ${entry ?? "the app's entry file"}, e.g. <WithPrototypes><App /></WithPrototypes>. Then set up Design Studio again.`,
      });
    }
    if (wired !== source) yield* write(entry, wired, true);
  });

  /** Adds the dev-only source plugin to the app's Vite config, once. */
  const wireVite = Effect.fn("DesignStudio.wireVite")(function* (
    cwd: string,
    app: string,
    pluginPath: string,
    write: WriteFile,
  ) {
    for (const file of ReactApp.viteConfigFiles) {
      const path = posixJoin(app, file);
      const source = yield* readText(cwd, path);
      if (source === null) continue;
      // Where the config is checked as a Node ES module (create-vite), TypeScript wants the extension.
      const nodeTsconfig = (yield* readText(cwd, posixJoin(app, "tsconfig.node.json"))) ?? "";
      const withExtension = /"allowImportingTsExtensions"\s*:\s*true/.test(nodeTsconfig);
      const wired = ReactApp.wireViteConfig(
        source,
        ReactApp.relativeImport(path, withExtension ? pluginPath : pluginPath.replace(/\.ts$/, "")),
      );
      if (wired === null) {
        return yield* new DesignStudioError({
          cwd,
          message: `Design Studio is set up, except one step: add studioSource() from "${pluginPath}" to the plugins in ${path}, e.g. plugins: [studioSource(), react()]. It tags elements with their source in dev so the design panel edits the right place. Then set up Design Studio again.`,
        });
      }
      if (wired !== source) yield* write(path, wired, true);
      return;
    }
  });

  /** Everything `init` writes for a Vite + React app; see the service's `init`. */
  const setUpReactApp = Effect.fn("DesignStudio.setUpReactApp")(function* (
    cwd: string,
    config: DesignConfig,
    siteOrigin: string,
  ) {
    const app = config.app ?? (yield* findReactApp(cwd));
    if (app === null) return yield* notReactApp(cwd);
    const written: Array<string> = [];
    const write: WriteFile = (path, contents, overwrite) =>
      writeFile(cwd, path, contents, overwrite).pipe(
        Effect.map((wrote) => {
          if (wrote) written.push(path);
        }),
      );
    const prototypes = config.roots[0] ?? posixJoin(app, DEFAULT_PROTOTYPES);
    if (!config.declared) {
      const designJson = ReactApp.designJsonText({
        app,
        prototypes,
        port: yield* freePort,
        theme: ReactApp.themeSetting(yield* readAppCss(cwd, app)),
      });
      yield* write(DESIGN_CONFIG_FILE, designJson, false);
    }
    // Also in a clone of a set-up project: many repos ignore AGENTS.md, so it has no guide.
    yield* write("design/AGENTS.md", Templates.designAgentsMd(prototypes), false);
    yield* write("design/CLAUDE.md", Templates.DESIGN_CLAUDE_MD, false);
    yield* ensureMsw(cwd, app);

    const studioRootPath = posixJoin(prototypes, "StudioRoot.tsx");
    const design = NodePath.posix.relative(prototypes, DESIGN_STUDIO_FOLDER);
    const pluginPath = posixJoin(prototypes, "studioSource.ts");
    for (const [path, marker, next] of [
      [studioRootPath, Templates.STUDIO_ROOT_MARKER, Templates.studioRootTsx(design)],
      [pluginPath, Templates.STUDIO_SOURCE_MARKER, Templates.studioSourceTs(design)],
    ] as const) {
      const existing = yield* readText(cwd, path);
      if (Templates.needsRefresh(existing, marker, next)) yield* write(path, next, true);
    }
    yield* write(posixJoin(prototypes, "index.tsx"), Templates.PROTOTYPE_INDEX_TSX, false);
    yield* write(ROLES_FILE, Templates.ROLES_TS, false);

    const hasJourneys = (yield* readJourneys(cwd, yield* readConfig(cwd), siteOrigin)).length > 0;
    if (!hasJourneys) {
      const example = posixJoin(prototypes, "example");
      yield* write(posixJoin(example, "journey.json"), Templates.EXAMPLE_JOURNEY_JSON, false);
      yield* write(posixJoin(example, "tasks.tsx"), Templates.EXAMPLE_TASKS_TSX, false);
      yield* write(posixJoin(example, "task.tsx"), Templates.EXAMPLE_TASK_TSX, false);
      yield* write(`${MOCKS}/example/tasks.ts`, Templates.EXAMPLE_TASKS_MOCKS_TS, false);
      yield* write(`${MOCKS}/example/task.ts`, Templates.EXAMPLE_TASK_MOCKS_TS, false);
    }
    yield* wireApp(cwd, app, prototypes, write).pipe(
      Effect.andThen(wireVite(cwd, app, pluginPath, write)),
      Effect.ensuring(Effect.suspend(() => formatWritten(cwd, app, written))),
    );
  });

  const init: DesignStudio["Service"]["init"] = Effect.fn("DesignStudio.init")(function* (input) {
    yield* guard(input.cwd);
    const { cwd } = input;
    const config = yield* readConfig(cwd);
    const site = yield* siteFor(cwd);
    // Another studio's design.json (no `app`) comes with its own runtime and guide.
    if (!config.declared || config.app !== null) {
      yield* setUpReactApp(cwd, config, site.origin);
    }
    yield* site.ensureWatching;
    const state = yield* site.refresh;
    yield* site.ensurePreview;
    return state;
  });

  const guide: DesignStudio["Service"]["guide"] = Effect.fn("DesignStudio.guide")(
    function* (input) {
      yield* guard(input.cwd);
      const own = yield* readText(input.cwd, "design/AGENTS.md");
      if (own !== null) return own;
      const { roots } = yield* readConfig(input.cwd);
      return Templates.designAgentsMd(roots[0] ?? DEFAULT_PROTOTYPES);
    },
  );

  const inspect: DesignStudio["Service"]["inspect"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* guard(input.cwd);
        const site = yield* siteFor(input.cwd);
        return Stream.callback<DesignInspectEvent>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() =>
              site.inspect(input.session, (event) => Queue.offerUnsafe(queue, event)),
            ),
            (unsubscribe) => Effect.sync(unsubscribe),
          ),
        );
      }),
    );

  const inspectCommand: DesignStudio["Service"]["inspectCommand"] = Effect.fn(
    "DesignStudio.inspectCommand",
  )(function* (input) {
    yield* guard(input.cwd);
    const site = yield* siteFor(input.cwd);
    site.command(input.session, input.command);
  });

  /** Components by file, kept while the file's modification time is the same. */
  const componentCache = new Map<
    string,
    Map<string, { readonly mtime: number; readonly components: ReadonlyArray<DesignComponent> }>
  >();

  /** `@/components/ui/button` when the app maps an alias such as `@/*` to `src/*`, else the workspace path. */
  const importPathFor = (file: string, app: string, alias: string | null) => {
    const bare = file.replace(COMPONENT_FILE, "");
    const src = posixJoin(app, "src") + "/";
    return alias !== null && bare.startsWith(src) ? `${alias}/${bare.slice(src.length)}` : bare;
  };

  /**
   * A design.json `components` entry that names an installed package (`@acme/ui`, `@acme/ui/v2`):
   * where it is, its manifest, and its declaration entry. Null for a folder entry.
   */
  const installedPackage = Effect.fn("DesignStudio.installedPackage")(function* (
    cwd: string,
    app: string,
    entry: string,
  ) {
    const parts = entry.split("/");
    const size = entry.startsWith("@") ? 2 : 1;
    const name = parts.slice(0, size).join("/");
    if (parts.length < size || !PACKAGE_NAME.test(name)) return null;
    const subpath = parts.length > size ? `./${parts.slice(size).join("/")}` : ".";
    for (const root of [posixJoin(app, "node_modules", name), posixJoin("node_modules", name)]) {
      const manifest = yield* readText(cwd, posixJoin(root, "package.json"));
      if (manifest === null) continue;
      const types = packageTypesEntry(manifest, subpath);
      return types === null ? null : { importPath: entry, manifest, types: posixJoin(root, types) };
    }
    return null;
  });

  /** A package's components, kept while its installed manifest is the same. */
  const packageCache = new Map<
    string,
    { readonly manifest: string; readonly components: ReadonlyArray<DesignComponent> }
  >();
  const packageComponents = Effect.fn("DesignStudio.packageComponents")(function* (
    cwd: string,
    pkg: { readonly importPath: string; readonly manifest: string; readonly types: string },
  ) {
    const key = NodePath.join(cwd, pkg.types);
    const hit = packageCache.get(key);
    if (hit && hit.manifest === pkg.manifest) return hit.components;
    const components = yield* declaredPackageComponents(pkg.types, pkg.importPath, (file) =>
      readText(cwd, file),
    );
    packageCache.set(key, { manifest: pkg.manifest, components });
    return components;
  });

  const components: DesignStudio["Service"]["components"] = Effect.fn("DesignStudio.components")(
    function* (input) {
      yield* guard(input.cwd);
      const { cwd } = input;
      const config = yield* readConfig(cwd);
      const app = appOf(config);
      const folders =
        config.components.length > 0 ? config.components : [posixJoin(app, "src", "components")];
      let alias: string | null = null;
      for (const tsconfig of ["tsconfig.json", "tsconfig.app.json"]) {
        const text = (yield* readText(cwd, posixJoin(app, tsconfig))) ?? "";
        alias ??= SRC_ALIAS.exec(text)?.[1] ?? null;
      }
      const cache = componentCache.get(cwd) ?? new Map();
      componentCache.set(cwd, cache);
      const found: Array<DesignComponent> = [];
      const seen = new Set<string>();
      for (const folder of folders) {
        const pkg = yield* installedPackage(cwd, app, folder);
        if (pkg !== null) {
          found.push(...(yield* packageComponents(cwd, pkg)));
          continue;
        }
        const entries = yield* fs
          .readDirectory(NodePath.join(cwd, folder), { recursive: true })
          .pipe(Effect.orElseSucceed(() => []));
        for (const entry of entries.toSorted()) {
          const file = posixJoin(folder, entry.split(NodePath.sep).join("/"));
          if (!COMPONENT_FILE.test(file) || NOT_COMPONENT_FILE.test(file)) continue;
          if (/(^|\/)(node_modules|\.)/.test(entry) || seen.size >= MAX_COMPONENT_FILES) continue;
          seen.add(file);
          const info = yield* fs.stat(NodePath.join(cwd, file)).pipe(Effect.option);
          const mtime = Option.match(info, {
            onNone: () => -1,
            onSome: (stat) =>
              Option.match(stat.mtime, { onNone: () => -1, onSome: (d) => d.getTime() }),
          });
          const hit = cache.get(file);
          if (hit && hit.mtime === mtime) {
            found.push(...hit.components);
            continue;
          }
          const text = (yield* readText(cwd, file)) ?? "";
          const scanned = scanComponentFile(text, {
            file,
            importPath: importPathFor(file, app, alias),
          });
          cache.set(file, { mtime, components: scanned });
          found.push(...scanned);
        }
      }
      for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file);
      if (config.preview !== null) {
        // The app's own Tailwind 3 theme comes from its dev server; without it, see readStyling.
        yield* (yield* siteFor(cwd)).ensurePreview.pipe(Effect.ignore);
      }
      const styling = yield* readStyling(cwd, config);
      return {
        styling: styling.styling,
        components: found,
        tokens: styling.styling === "tailwind" ? styling.tokens : (inlineTokens.get(cwd) ?? []),
      } satisfies DesignSystem;
    },
  );

  const designTokens: DesignStudio["Service"]["designTokens"] = Effect.fn(
    "DesignStudio.designTokens",
  )(function* ({ cwd }) {
    yield* guard(cwd);
    const { tokens } = yield* readConfig(cwd);
    const realCwd = yield* fs
      .realPath(cwd)
      .pipe(Effect.mapError(failure(cwd, "Could not read the design tokens.")));
    return yield* Effect.promise(() => readTokens(realCwd, tokens));
  });

  const variant: DesignStudio["Service"]["variant"] = Effect.fn("DesignStudio.variant")(
    function* (input) {
      yield* guard(input.cwd);
      const { cwd } = input;
      const site = yield* siteFor(cwd);
      const state = yield* site.refresh;
      const journey = state.journeys.find((entry) => entry.name === input.journey);
      const screen = journey?.screens.find((entry) => entry.id === input.screen);
      if (!journey || !screen || !screen.variants.includes(input.variant)) {
        return yield* new DesignStudioError({
          cwd,
          message: `There is no variant "${input.variant}" of that screen.`,
        });
      }
      const variantFile = screenVariant(screen.file, input.variant);
      const fail = failure(cwd, `Could not change ${variantFile}.`);
      if (input.action === "delete") {
        yield* fs.remove(NodePath.join(cwd, variantFile)).pipe(Effect.mapError(fail));
      } else {
        const previous = [
          "previous",
          ...Array.from({ length: 50 }, (_, index) => `previous-${index + 2}`),
        ].find((name) => !screen.variants.includes(name) || name === input.variant)!;
        const current = yield* fs
          .readFileString(NodePath.join(cwd, screen.file))
          .pipe(Effect.mapError(fail));
        const chosen = yield* fs
          .readFileString(NodePath.join(cwd, variantFile))
          .pipe(Effect.mapError(fail));
        yield* writeFile(cwd, screenVariant(screen.file, previous), current, true);
        yield* writeFile(cwd, screen.file, chosen, true);
        if (previous !== input.variant) {
          yield* fs.remove(NodePath.join(cwd, variantFile)).pipe(Effect.mapError(fail));
        }
      }
      yield* site.refresh;
    },
  );

  return DesignStudio.of({
    state,
    changes,
    init,
    guide,
    inspect,
    inspectCommand,
    components,
    designTokens,
    variant,
  });
});

export const layer = Layer.effect(DesignStudio, make);
