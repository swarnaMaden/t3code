// @effect-diagnostics nodeBuiltinImport:off - recursive fs.watch reports the changed file's path, which live reload needs.
// @effect-diagnostics globalFetchInEffect:off - probes whether a local dev server answers; any response counts.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  DESIGN_STUDIO_FOLDER,
  type DesignInspectCommandInput,
  type DesignInspectEvent,
  type DesignInspectInput,
  type DesignJourney,
  DesignStudioError,
  type DesignStudioInput,
  type DesignStudioState,
} from "@t3tools/contracts";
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
import { DESIGN_CONFIG_FILE, type DesignConfig, parseDesignConfig } from "./designConfig.ts";
import { designSite, isServedFile } from "./designSite.ts";
import { scanJourney } from "./scanJourney.ts";
import * as Templates from "./templates.ts";

type DesignSite = Effect.Success<ReturnType<typeof designSite>>;

export class DesignStudio extends Context.Service<
  DesignStudio,
  {
    /** Current design/ state; starts the project's loopback site on first use. */
    readonly state: (
      input: DesignStudioInput,
    ) => Effect.Effect<DesignStudioState, DesignStudioError>;
    /** The current state, then one value per structural change (screens, variants, states, titles). */
    readonly changes: (
      input: DesignStudioInput,
    ) => Stream.Stream<DesignStudioState, DesignStudioError>;
    /**
     * Writes the runtime (unless another studio's is there) and, in a project without
     * design.json, the guide and example when missing. Then starts the app preview design.json
     * declares, if nothing answers on its origin yet.
     */
    readonly init: (
      input: DesignStudioInput,
    ) => Effect.Effect<DesignStudioState, DesignStudioError>;
    /** What an edit session's screen reports: its tokens and selected element, then each change. */
    readonly inspect: (
      input: DesignInspectInput,
    ) => Stream.Stream<DesignInspectEvent, DesignStudioError>;
    /** Sends an inspector command to an edit session's screen; dropped when none is open. */
    readonly inspectCommand: (
      input: DesignInspectCommandInput,
    ) => Effect.Effect<void, DesignStudioError>;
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

/** First line of the runtime this studio writes; another studio's runtime is left alone. */
const OWN_BRIDGE_MARKER = Templates.STUDIO_BRIDGE_JS.slice(
  0,
  Templates.STUDIO_BRIDGE_JS.indexOf("\n"),
);
const PREVIEW_START_TIMEOUT = Duration.seconds(90);
const PREVIEW_OUTPUT_LINES = 20;

const answers = (origin: string) =>
  Effect.tryPromise({
    try: () => fetch(origin, { signal: AbortSignal.timeout(1500) }),
    catch: () => "no answer",
  }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const settings = yield* ServerSettings.ServerSettingsService;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  // Sites live as long as the server; each holds one loopback port and one watcher.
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

  const readConfig = (cwd: string) =>
    fs.readFileString(NodePath.join(cwd, DESIGN_CONFIG_FILE)).pipe(
      Effect.orElseSucceed(() => null),
      Effect.map(parseDesignConfig),
    );

  const readJourneys = Effect.fn("DesignStudio.readJourneys")(function* (
    cwd: string,
    config: DesignConfig,
    siteOrigin: string,
  ) {
    const journeys: Array<DesignJourney> = [];
    for (const root of config.roots) {
      const names = yield* fs
        .readDirectory(NodePath.join(cwd, root.dir))
        .pipe(Effect.orElseSucceed(() => []));
      for (const name of names.toSorted()) {
        if (name.startsWith(".") || journeys.some((journey) => journey.name === name)) continue;
        const dir = NodePath.join(cwd, root.dir, name);
        const files = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => null));
        if (files === null) continue;
        const journeyJson = files.includes("journey.json")
          ? yield* fs
              .readFileString(NodePath.join(dir, "journey.json"))
              .pipe(Effect.orElseSucceed(() => null))
          : null;
        // Screens declare their states in source: base HTML screens, or an app journey's pages.
        const sourceByFile = new Map<string, string>();
        for (const file of files) {
          const isScreenSource = root.served
            ? file.endsWith(".html") && !file.includes("--")
            : !file.startsWith(".") && !/\.(json|md)$/.test(file);
          if (!isScreenSource) continue;
          const source = yield* fs
            .readFileString(NodePath.join(dir, file))
            .pipe(Effect.orElseSucceed(() => ""));
          sourceByFile.set(file, source);
        }
        const journey = scanJourney({
          name,
          dir: `${root.dir}/${name}`,
          files,
          journeyJson,
          sourceByFile,
          origins: {
            site: root.served ? siteOrigin : null,
            app: config.preview?.screenOrigin ?? null,
          },
        });
        if (journey.screens.length > 0) journeys.push(journey);
      }
    }
    return journeys;
  });

  const scan = Effect.fn("DesignStudio.scan")(function* (cwd: string, site: DesignSite) {
    const initialized = yield* fs
      .exists(NodePath.join(cwd, DESIGN_STUDIO_FOLDER, "studio-bridge.js"))
      .pipe(Effect.orElseSucceed(() => false));
    const config = yield* readConfig(cwd);
    // The site forwards to a plain-http dev server only; its pages' text is edited through it.
    const { preview } = config;
    site.configure({
      app: preview?.origin.startsWith("http:")
        ? { origin: preview.origin, sources: config.sources }
        : null,
      tokens: config.tokens,
    });
    const journeys = yield* readJourneys(cwd, config, site.origin);
    return { cwd, initialized, origin: site.origin, journeys } satisfies DesignStudioState;
  });

  /** Recursive watch of a workspace-relative folder: relative paths of changed files the site serves. */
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
                const relativePath = NodePath.posix.join(
                  folder,
                  filename.split(NodePath.sep).join("/"),
                );
                if (isServedFile(relativePath)) Queue.offerUnsafe(events, relativePath);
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

  /**
   * Runs the app's preview command in its own scope under the sites scope, so it stops with the
   * server (the spawner kills the whole process group). Waits until its origin answers; if it
   * exits or never answers, stops it and fails with the end of its output.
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
          Ref.update(output, (lines) => [...lines.slice(1 - PREVIEW_OUTPUT_LINES), line]),
        ),
        Effect.ignore,
        Effect.forkScoped,
      );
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

  const openSite = Effect.fn("DesignStudio.openSite")(function* (cwd: string) {
    const site = yield* designSite(cwd).pipe(Scope.provide(sitesScope));
    const updates = yield* PubSub.sliding<Published>(1);
    const initial = yield* scan(cwd, site);
    yield* Effect.sync(() => site.publish(initial));
    const published = yield* Ref.make<Published>({ seq: 0, state: initial });
    const refreshLock = yield* Semaphore.make(1);
    const watching = yield* Ref.make(false);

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

    const ensureWatching = Effect.gen(function* () {
      const exists = yield* fs
        .exists(NodePath.join(cwd, DESIGN_STUDIO_FOLDER))
        .pipe(Effect.orElseSucceed(() => false));
      if (!exists || (yield* Ref.getAndSet(watching, true))) return;
      const changes = watchFolder(cwd, DESIGN_STUDIO_FOLDER).pipe(
        // Editors write in bursts (truncate, then write): tell screens once per file per window.
        Stream.groupedWithin(256, Duration.millis(25)),
        Stream.map((paths) => [...new Set(paths)]),
        Stream.tap((paths) =>
          Effect.promise(() => Promise.all(paths.map((path) => site.changed(path)))),
        ),
        // Only screens and journey.json change what the studio lists.
        Stream.filter((paths) =>
          paths.some((path) => path.endsWith(".html") || path.endsWith(".json")),
        ),
        Stream.debounce(Duration.millis(100)),
      );
      // App journeys live outside design/; only their journey.json changes what is listed.
      const config = yield* readConfig(cwd);
      const appRoots = yield* Effect.filter(
        config.roots.filter((root) => !root.dir.startsWith(`${DESIGN_STUDIO_FOLDER}/`)),
        (root) => fs.exists(NodePath.join(cwd, root.dir)).pipe(Effect.orElseSucceed(() => false)),
      );
      const appJourneyChanges = appRoots.map((root) =>
        watchFolder(cwd, root.dir).pipe(
          Stream.filter((path) => path.endsWith("/journey.json")),
          Stream.map((path) => [path]),
          Stream.debounce(Duration.millis(100)),
        ),
      );
      yield* Stream.runForEach(
        Stream.mergeAll([changes, ...appJourneyChanges], { concurrency: "unbounded" }),
        () => refresh,
      ).pipe(Effect.ensuring(Ref.set(watching, false)), Effect.forkIn(sitesScope));
    });

    // The app preview this site started, while it runs. Serialized so two opens start one.
    const previewLock = yield* Semaphore.make(1);
    const previewProcess = yield* Ref.make<Scope.Closeable | null>(null);
    const ensurePreview = previewLock.withPermits(1)(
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

  const writeFile = Effect.fn("DesignStudio.writeFile")(
    function* (cwd: string, relativePath: string, contents: string, overwrite: boolean) {
      const target = NodePath.join(cwd, relativePath);
      if (!overwrite && (yield* fs.exists(target))) return;
      yield* fs.makeDirectory(NodePath.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, contents);
    },
    (effect, cwd, relativePath) =>
      effect.pipe(Effect.mapError(failure(cwd, `Could not write ${relativePath}.`))),
  );

  const init: DesignStudio["Service"]["init"] = Effect.fn("DesignStudio.init")(function* (input) {
    yield* guard(input.cwd);
    const { cwd } = input;
    const config = yield* readConfig(cwd);
    const site = yield* siteFor(cwd);
    const bridge = yield* fs
      .readFileString(NodePath.join(cwd, "design/studio-bridge.js"))
      .pipe(Effect.orElseSucceed(() => null));
    if (bridge === null || bridge.startsWith(OWN_BRIDGE_MARKER)) {
      yield* writeFile(cwd, "design/studio-bridge.js", Templates.STUDIO_BRIDGE_JS, true);
    }
    // A project with design.json follows its own design guide; ours would contradict it.
    if (!config.declared) {
      const hasJourneys = (yield* readJourneys(cwd, config, site.origin)).length > 0;
      yield* writeFile(cwd, "design/AGENTS.md", Templates.DESIGN_AGENTS_MD, false);
      yield* writeFile(cwd, "design/CLAUDE.md", Templates.DESIGN_CLAUDE_MD, false);
      if (!hasJourneys) {
        yield* writeFile(cwd, "design/styles.css", Templates.EXAMPLE_STYLES_CSS, false);
        yield* writeFile(
          cwd,
          "design/journeys/example/journey.json",
          Templates.EXAMPLE_JOURNEY_JSON,
          false,
        );
        yield* writeFile(
          cwd,
          "design/journeys/example/start.html",
          Templates.EXAMPLE_START_HTML,
          false,
        );
        yield* writeFile(
          cwd,
          "design/journeys/example/done.html",
          Templates.EXAMPLE_DONE_HTML,
          false,
        );
      }
    }
    yield* site.ensureWatching;
    const state = yield* site.refresh;
    yield* site.ensurePreview;
    return state;
  });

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

  return DesignStudio.of({ state, changes, init, inspect, inspectCommand });
});

export const layer = Layer.effect(DesignStudio, make);
