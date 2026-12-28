// oxlint-disable effecttsgo/node-builtin-import -- pure posix normalization of a path read from design.json.
import * as NodePath from "node:path";

import { DESIGN_STUDIO_FOLDER } from "@t3tools/contracts/designStudio";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * `design/design.json`: written by `design init`, or by another studio (Harbor) that shares the
 * format. Only the fields the server reads; `theme` is read by the app's StudioRoot.
 */
const DesignConfigFile = Schema.Struct({
  app: Schema.optional(Schema.String),
  screens: Schema.optional(Schema.Array(Schema.String)),
  product: Schema.optional(Schema.Array(Schema.String)),
  tokens: Schema.optional(Schema.String),
  styling: Schema.optional(Schema.Literals(["tailwind", "inline"])),
  components: Schema.optional(Schema.Array(Schema.String)),
  preview: Schema.optional(
    Schema.Struct({
      command: Schema.optional(Schema.String),
      origin: Schema.optional(Schema.String),
    }),
  ),
});

const decodeConfigFile = Schema.decodeUnknownOption(Schema.fromJsonString(DesignConfigFile));

export const DESIGN_CONFIG_FILE = `${DESIGN_STUDIO_FOLDER}/design.json`;
export interface AppPreview {
  /** Shell command that starts the app, run in the project folder. Null: the user starts it. */
  readonly command: string | null;
  /** Where the app's dev server answers, as declared. Screens open through the studio's site. */
  readonly origin: string;
}

export interface DesignConfig {
  /** design.json exists, so init does not write it or the guide again. */
  readonly declared: boolean;
  /**
   * The React app `design init` set up (`.` for the project folder). Null when design.json
   * belongs to another studio, which owns its own runtime.
   */
  readonly app: string | null;
  /** Workspace-relative folders holding one folder per journey. */
  readonly roots: ReadonlyArray<string>;
  readonly preview: AppPreview | null;
  /** Folders whose source a screen's text may be written in: journey roots, then `product`. */
  readonly sources: ReadonlyArray<string>;
  /** Workspace-relative design tokens file (W3C format) the inspector offers, or null. */
  readonly tokens: string | null;
  /** How the inspector writes styles; null: Tailwind when the app has it, else inline. */
  readonly styling: "tailwind" | "inline" | null;
  /** Folders, or installed packages (`@acme/ui`), of components screens are built from; empty: the app's `src/components`. */
  readonly components: ReadonlyArray<string>;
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
  const roots: Array<string> = [];
  for (const raw of Option.match(file, { onNone: () => [], onSome: (f) => f.screens ?? [] })) {
    const dir = workspaceDir(raw);
    if (dir !== null && !roots.includes(dir)) roots.push(dir);
  }
  const declared = Option.getOrUndefined(file)?.preview;
  const origin = parseOrigin(declared?.origin);
  let preview: AppPreview | null = null;
  if (origin !== null) {
    preview = { command: declared?.command?.trim() || null, origin: origin.origin };
  }
  const declaredFile = Option.getOrUndefined(file);
  const rawApp = declaredFile?.app?.trim();
  const app = rawApp === "." ? "." : rawApp === undefined ? null : workspaceDir(rawApp);
  const sources = [...roots];
  // The app's own source too, so an edit can reach a shared component the designer chose.
  const extra = [
    ...(declaredFile?.product ?? []),
    ...(app === null ? [] : [NodePath.posix.join(app, "src")]),
  ];
  for (const raw of extra) {
    const dir = workspaceDir(raw);
    if (dir !== null && !sources.includes(dir)) sources.push(dir);
  }
  const tokens = declaredFile?.tokens;
  return {
    declared: text !== null,
    app,
    roots,
    preview,
    sources,
    tokens: tokens === undefined ? null : workspaceDir(tokens),
    styling: declaredFile?.styling ?? null,
    components: (declaredFile?.components ?? []).flatMap((dir) => {
      const folder = workspaceDir(dir);
      return folder === null ? [] : [folder];
    }),
  };
};
