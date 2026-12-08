// @effect-diagnostics nodeBuiltinImport:off - recursive fs.watch reports the changed file's path, which live reload needs.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  DESIGN_STUDIO_FOLDER,
  type DesignJourney,
  DesignStudioError,
  type DesignStudioInput,
  type DesignStudioState,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import { classifyChange, designSite, isServedFile } from "./designSite.ts";
import { scanJourney } from "./scanJourney.ts";
import * as Templates from "./templates.ts";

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
    /** Writes the runtime (always) and the guide and example (when missing). */
    readonly init: (
      input: DesignStudioInput,
    ) => Effect.Effect<DesignStudioState, DesignStudioError>;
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
  readonly updates: PubSub.PubSub<Published>;
  readonly published: Ref.Ref<Published>;
}

const failure = (cwd: string, message: string) => (cause: unknown) =>
  new DesignStudioError({ cwd, message, cause });

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const settings = yield* ServerSettings.ServerSettingsService;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;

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

  const readJourneys = Effect.fn("DesignStudio.readJourneys")(function* (cwd: string) {
    const journeysDir = NodePath.join(cwd, DESIGN_STUDIO_FOLDER, "journeys");
    const names = yield* fs.readDirectory(journeysDir).pipe(Effect.orElseSucceed(() => []));
    const journeys: Array<DesignJourney> = [];
    for (const name of names.toSorted()) {
      if (name.startsWith(".")) continue;
      const dir = NodePath.join(journeysDir, name);
      const files = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => null));
      if (files === null) continue;
      const journeyJson = files.includes("journey.json")
        ? yield* fs
            .readFileString(NodePath.join(dir, "journey.json"))
            .pipe(Effect.orElseSucceed(() => null))
        : null;
      const htmlByFile = new Map<string, string>();
      for (const file of files) {
        if (!file.endsWith(".html") || file.includes("--")) continue;
        const html = yield* fs
          .readFileString(NodePath.join(dir, file))
          .pipe(Effect.orElseSucceed(() => ""));
        htmlByFile.set(file, html);
      }
      const journey = scanJourney({ name, files, journeyJson, htmlByFile });
      if (journey.screens.length > 0) journeys.push(journey);
    }
    return journeys;
  });

  const scan = Effect.fn("DesignStudio.scan")(function* (cwd: string, origin: string) {
    const initialized = yield* fs
      .exists(NodePath.join(cwd, DESIGN_STUDIO_FOLDER, "studio-bridge.js"))
      .pipe(Effect.orElseSucceed(() => false));
    const journeys = yield* readJourneys(cwd);
    return { cwd, initialized, origin, journeys } satisfies DesignStudioState;
  });

  /** Recursive watch of design/: relative paths of changed files the site serves. */
  const watchDesign = (cwd: string) =>
    Stream.callback<string, never>(
      (events) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const designRoot = NodePath.join(cwd, DESIGN_STUDIO_FOLDER);
            const watcher = NodeFS.watch(designRoot, { recursive: true }, (_event, filename) => {
              if (filename === null) return;
              const relativePath = NodePath.posix.join(
                DESIGN_STUDIO_FOLDER,
                filename.split(NodePath.sep).join("/"),
              );
              if (isServedFile(relativePath)) Queue.offerUnsafe(events, relativePath);
            });
            watcher.on("error", () => Queue.endUnsafe(events));
            watcher.on("close", () => Queue.endUnsafe(events));
            return watcher;
          }),
          (watcher) => Effect.sync(() => watcher.close()),
        ),
      { bufferSize: 256, strategy: "dropping" },
    );

  const openSite = Effect.fn("DesignStudio.openSite")(function* (cwd: string) {
    const site = yield* designSite(cwd).pipe(Scope.provide(sitesScope));
    const updates = yield* PubSub.sliding<Published>(1);
    const initial = yield* scan(cwd, site.origin);
    yield* Effect.sync(() => site.publish(initial));
    const published = yield* Ref.make<Published>({ seq: 0, state: initial });
    const refreshLock = yield* Semaphore.make(1);
    const watching = yield* Ref.make(false);

    // Serialized so a slow older scan cannot publish after a newer one.
    const refresh = refreshLock.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* scan(cwd, site.origin);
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
      const changes = watchDesign(cwd).pipe(
        // Editors write in bursts (truncate, then write): tell screens once per file per window.
        Stream.groupedWithin(256, Duration.millis(25)),
        Stream.map((paths) => [...new Set(paths)]),
        Stream.tap((paths) =>
          Effect.sync(() => {
            for (const path of paths) site.broadcast(classifyChange(path));
          }),
        ),
        // Only screens and journey.json change what the studio lists.
        Stream.filter((paths) =>
          paths.some((path) => path.endsWith(".html") || path.endsWith(".json")),
        ),
        Stream.debounce(Duration.millis(100)),
      );
      yield* Stream.runForEach(changes, () => refresh).pipe(
        Effect.ensuring(Ref.set(watching, false)),
        Effect.forkIn(sitesScope),
      );
    });

    yield* ensureWatching;
    return { origin: site.origin, refresh, ensureWatching, updates, published } satisfies Site;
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
    const hasJourneys = (yield* readJourneys(cwd)).length > 0;
    yield* writeFile(cwd, "design/studio-bridge.js", Templates.STUDIO_BRIDGE_JS, true);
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
    const site = yield* siteFor(cwd);
    yield* site.ensureWatching;
    return yield* site.refresh;
  });

  return DesignStudio.of({ state, changes, init });
});

export const layer = Layer.effect(DesignStudio, make);
