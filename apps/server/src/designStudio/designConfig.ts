// @effect-diagnostics nodeBuiltinImport:off - pure posix normalization of a path read from design.json.
import * as NodePath from "node:path";

import { DESIGN_STUDIO_FOLDER } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * `design/design.json`, written by a project whose design setup another studio (Harbor) owns.
 * Only the fields Design Studio reads; the rest of the file is the other studio's.
 */
const DesignConfigFile = Schema.Struct({
  screens: Schema.optional(Schema.Array(Schema.String)),
  product: Schema.optional(Schema.Array(Schema.String)),
  tokens: Schema.optional(Schema.String),
  preview: Schema.optional(
    Schema.Struct({
      command: Schema.optional(Schema.String),
      origin: Schema.optional(Schema.String),
    }),
  ),
});

const decodeConfigFile = Schema.decodeUnknownOption(Schema.fromJsonString(DesignConfigFile));

export const DESIGN_CONFIG_FILE = `${DESIGN_STUDIO_FOLDER}/design.json`;
const HTML_JOURNEYS = `${DESIGN_STUDIO_FOLDER}/journeys`;

export interface JourneyRoot {
  /** Workspace-relative folder holding one folder per journey. */
  readonly dir: string;
  /** Under `design/`, so the studio's site can serve its HTML screens. */
  readonly served: boolean;
}

export interface AppPreview {
  /** Shell command that starts the app, run in the project folder. Null: the user starts it. */
  readonly command: string | null;
  /** Where the server checks that the app answers, as declared. */
  readonly origin: string;
  /** The same origin as screens open it. */
  readonly screenOrigin: string;
}

export interface DesignConfig {
  /** design.json exists: the project's design/ belongs to another studio as well. */
  readonly declared: boolean;
  readonly roots: ReadonlyArray<JourneyRoot>;
  readonly preview: AppPreview | null;
  /** Folders whose source an app page's text may be written in: app journey roots, then `product`. */
  readonly sources: ReadonlyArray<string>;
  /** Workspace-relative design tokens file (W3C format) the inspector offers, or null. */
  readonly tokens: string | null;
}

/** A workspace-relative folder, or null when it is absolute or leads out of the workspace. */
const workspaceDir = (dir: string): string | null => {
  const normal = NodePath.posix.normalize(dir.trim()).replace(/\/+$/, "");
  return normal === "" ||
    normal === "." ||
    normal.startsWith("..") ||
    NodePath.posix.isAbsolute(normal)
    ? null
    : normal;
};

const parseOrigin = (value: string | undefined): URL | null => {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
};

/** What Design Studio reads from design.json's text (null: the file is missing). */
export const parseDesignConfig = (text: string | null): DesignConfig => {
  const file = text === null ? Option.none() : decodeConfigFile(text);
  const roots: Array<JourneyRoot> = [{ dir: HTML_JOURNEYS, served: true }];
  for (const raw of Option.match(file, { onNone: () => [], onSome: (f) => f.screens ?? [] })) {
    const dir = workspaceDir(raw);
    if (dir === null || roots.some((root) => root.dir === dir)) continue;
    roots.push({ dir, served: dir.startsWith(`${DESIGN_STUDIO_FOLDER}/`) });
  }
  const declared = Option.getOrUndefined(file)?.preview;
  const origin = parseOrigin(declared?.origin);
  let preview: AppPreview | null = null;
  if (origin !== null) {
    const screen = new URL(origin.origin);
    // Desktop previews of remote environments tunnel `localhost`, not 127.0.0.1.
    if (screen.hostname === "127.0.0.1") screen.hostname = "localhost";
    preview = {
      command: declared?.command?.trim() || null,
      origin: origin.origin,
      screenOrigin: screen.origin,
    };
  }
  const sources = roots.filter((root) => !root.served).map((root) => root.dir);
  for (const raw of Option.match(file, { onNone: () => [], onSome: (f) => f.product ?? [] })) {
    const dir = workspaceDir(raw);
    if (dir !== null && !sources.includes(dir)) sources.push(dir);
  }
  const tokens = Option.match(file, { onNone: () => undefined, onSome: (f) => f.tokens });
  return {
    declared: text !== null,
    roots,
    preview,
    sources,
    tokens: tokens === undefined ? null : workspaceDir(tokens),
  };
};
