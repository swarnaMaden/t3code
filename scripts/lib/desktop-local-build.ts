import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Identity of an unpublished desktop build that installs beside official T3 Code.
 * `build-desktop-artifact.ts` writes it to the packaged package.json as `t3codeLocalBuild`, and the
 * app reads it at startup. Official builds have no such field.
 */
const DesktopLocalBuild = Schema.Struct({
  /** Default for `T3CODE_DESKTOP_PROFILE`; also names the package, executable and desktop entry. */
  profile: Schema.String,
  displayName: Schema.String,
  appId: Schema.String,
  /** Folder in the user's home that replaces `.t3` when `T3CODE_HOME` is unset. */
  homeDirectoryName: Schema.String,
});
export type DesktopLocalBuild = typeof DesktopLocalBuild.Type;

export const DESIGN_STUDIO_BUILD: DesktopLocalBuild = {
  profile: "design-studio",
  displayName: "T3 Code (Design Studio)",
  appId: "com.t3tools.t3code.designstudio",
  homeDirectoryName: ".t3-design-studio",
};

const decodePackageJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ t3codeLocalBuild: Schema.optionalKey(DesktopLocalBuild) })),
);

export const parseDesktopLocalBuild = (packageJson: string): DesktopLocalBuild | undefined =>
  Option.getOrUndefined(decodePackageJson(packageJson))?.t3codeLocalBuild;
