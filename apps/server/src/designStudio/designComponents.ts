// oxlint-disable effecttsgo/node-builtin-import -- pure posix joins of workspace-relative paths.
import * as NodePath from "node:path";

import type { DesignComponent, DesignLintIssue } from "@t3tools/contracts/designStudio";
import type * as Babel from "@babel/types";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { parseJsx } from "./jsxSource.ts";

/**
 * The components a project's screens should be built from, read from their source without
 * running it: exported PascalCase functions, their props (cva variants spelled out), and the
 * doc comment above them.
 */

const firstDocLine = (node: Babel.Node): string => {
  const comment = node.leadingComments?.findLast(
    (entry) => entry.type === "CommentBlock" && entry.value.startsWith("*"),
  );
  if (!comment) return "";
  const line = comment.value
    .split("\n")
    .map((text) => text.replace(/^\s*\*\s?/, "").trim())
    .find((text) => text !== "" && !text.startsWith("@"));
  return (line ?? "").slice(0, 160);
};

/** `variant: default | outline; size: sm | lg` for each `cva(…, { variants })` in the file. */
function cvaVariants(program: Babel.Program): Map<string, Map<string, ReadonlyArray<string>>> {
  const out = new Map<string, Map<string, ReadonlyArray<string>>>();
  const keyName = (key: Babel.Node) =>
    key.type === "Identifier" ? key.name : key.type === "StringLiteral" ? key.value : null;
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
    if (declaration?.type !== "VariableDeclaration") continue;
    for (const declarator of declaration.declarations) {
      const init = declarator.init;
      if (
        declarator.id.type !== "Identifier" ||
        init?.type !== "CallExpression" ||
        init.callee.type !== "Identifier" ||
        init.callee.name !== "cva"
      ) {
        continue;
      }
      const options = init.arguments[1];
      const variants =
        options?.type === "ObjectExpression"
          ? options.properties.find(
              (property): property is Babel.ObjectProperty =>
                property.type === "ObjectProperty" && keyName(property.key) === "variants",
            )?.value
          : undefined;
      const byName = new Map<string, ReadonlyArray<string>>();
      if (variants?.type === "ObjectExpression") {
        for (const property of variants.properties) {
          if (property.type !== "ObjectProperty" || property.value.type !== "ObjectExpression")
            continue;
          const name = keyName(property.key);
          const values = property.value.properties.flatMap((value) =>
            value.type === "ObjectProperty"
              ? [keyName(value.key)].filter((key) => key !== null)
              : [],
          );
          if (name !== null) byName.set(name, values);
        }
      }
      out.set(declarator.id.name, byName);
    }
  }
  return out;
}

type FunctionLike =
  | Babel.FunctionDeclaration
  | Babel.ArrowFunctionExpression
  | Babel.FunctionExpression;

/** The function a declaration is, through `forwardRef(…)`/`memo(…)` wrappers. */
const functionOf = (node: Babel.Node | null | undefined): FunctionLike | null => {
  if (!node) return null;
  if (
    node.type === "FunctionDeclaration" ||
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionExpression"
  ) {
    return node;
  }
  if (node.type === "CallExpression")
    return functionOf(
      node.arguments.find(
        (argument) => argument.type !== "SpreadElement" && argument.type !== "ArgumentPlaceholder",
      ) ?? null,
    );
  return null;
};

/** Prop names from the first parameter's destructuring, `className` and rest left out. */
const destructuredProps = (fn: FunctionLike): Array<string> => {
  const param = fn.params[0];
  const pattern = param?.type === "AssignmentPattern" ? param.left : param;
  if (pattern?.type !== "ObjectPattern") return [];
  return pattern.properties.flatMap((property) => {
    if (property.type !== "ObjectProperty") return [];
    const name = property.key.type === "Identifier" ? property.key.name : null;
    return name === null || name === "className" ? [] : [name];
  });
};

/** Members of a props type declared in the file: `label`, `onSave?`. */
function declaredProps(program: Babel.Program, fn: FunctionLike): Array<string> {
  const param = fn.params[0];
  const annotation =
    param && "typeAnnotation" in param && param.typeAnnotation?.type === "TSTypeAnnotation"
      ? param.typeAnnotation.typeAnnotation
      : null;
  let literal: Babel.TSTypeElement[] | null = null;
  if (annotation?.type === "TSTypeLiteral") literal = annotation.members;
  if (annotation?.type === "TSTypeReference" && annotation.typeName.type === "Identifier") {
    const name = annotation.typeName.name;
    for (const statement of program.body) {
      const declaration =
        statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
      if (declaration?.type === "TSInterfaceDeclaration" && declaration.id.name === name) {
        literal = declaration.body.body;
      }
      if (
        declaration?.type === "TSTypeAliasDeclaration" &&
        declaration.id.name === name &&
        declaration.typeAnnotation.type === "TSTypeLiteral"
      ) {
        literal = declaration.typeAnnotation.members;
      }
    }
  }
  return (literal ?? []).flatMap((member) =>
    member.type === "TSPropertySignature" &&
    member.key.type === "Identifier" &&
    member.key.name !== "className"
      ? [`${member.key.name}${member.optional ? "?" : ""}`]
      : [],
  );
}

/** One file's components; `source` is its text. */
export function scanComponentFile(
  source: string,
  where: { readonly file: string; readonly importPath: string },
): Array<DesignComponent> {
  const ast = parseJsx(source);
  if (ast === null) return [];
  const program = ast.program;
  const variants = cvaVariants(program);
  const locals = new Map<string, { node: Babel.Node; doc: Babel.Node }>();
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;
    if (declaration?.type === "FunctionDeclaration" && declaration.id) {
      locals.set(declaration.id.name, { node: declaration, doc: statement });
    }
    if (declaration?.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        if (declarator.id.type === "Identifier" && declarator.init) {
          locals.set(declarator.id.name, { node: declarator.init, doc: statement });
        }
      }
    }
  }
  const exported = new Set<string>();
  for (const statement of program.body) {
    if (statement.type === "ExportNamedDeclaration") {
      const declaration = statement.declaration;
      if (declaration?.type === "FunctionDeclaration" && declaration.id)
        exported.add(declaration.id.name);
      if (declaration?.type === "VariableDeclaration") {
        for (const declarator of declaration.declarations) {
          if (declarator.id.type === "Identifier") exported.add(declarator.id.name);
        }
      }
      for (const specifier of statement.specifiers) {
        if (
          specifier.type === "ExportSpecifier" &&
          specifier.local.name ===
            (specifier.exported.type === "Identifier"
              ? specifier.exported.name
              : specifier.exported.value)
        ) {
          exported.add(specifier.local.name);
        }
      }
    }
    if (
      statement.type === "ExportDefaultDeclaration" &&
      statement.declaration.type === "FunctionDeclaration" &&
      statement.declaration.id
    ) {
      exported.add(statement.declaration.id.name);
    }
  }
  const components: Array<DesignComponent> = [];
  for (const name of exported) {
    if (!/^[A-Z]/.test(name)) continue;
    const local = locals.get(name);
    const fn = functionOf(local?.node);
    if (!local || !fn) continue;
    const body = source.slice(fn.start!, fn.end!);
    const cva = [...variants].find(([cvaName]) => body.includes(cvaName))?.[1];
    const names = [...new Set([...declaredProps(program, fn), ...destructuredProps(fn)])].filter(
      (prop) => !/^(props|children\??|ref)$/.test(prop),
    );
    const props = names.map((prop) => {
      const options = cva?.get(prop.replace(/\?$/, ""));
      return options && options.length > 0 ? `${prop}: ${options.join(" | ")}` : prop;
    });
    components.push({
      name,
      file: where.file,
      importPath: where.importPath,
      props: props.join("; ").slice(0, 400),
      use: firstDocLine(local.doc),
    });
  }
  return components;
}

/** A props type another declaration file holds: `import { SearchBarProps } from "./types"`. */
interface ForeignType {
  readonly name: string;
  readonly from: string;
}

/** What a props type spells out: props, names it takes from other files, and compound parts. */
interface PropsFound {
  readonly props: Array<string>;
  readonly foreign: Array<ForeignType>;
  readonly parts: Array<string>;
}

/** A component a declaration file exports, before the package entry names it. */
interface DeclaredComponent extends PropsFound {
  readonly file: string;
  readonly use: string;
}

/** A declaration file's own types, and where the names it imports come from. */
interface TypeScope {
  readonly types: ReadonlyMap<string, Babel.TSInterfaceDeclaration | Babel.TSTypeAliasDeclaration>;
  readonly imported: ReadonlyMap<string, { readonly imported: string; readonly from: string }>;
}

/**
 * What one `.d.ts` file exports: components declared in it (by export name, `default` too), and
 * names it passes on from other files. `export * from "./x"` is a link with exported `*`.
 */
interface DeclarationExports {
  readonly scope: TypeScope;
  readonly components: ReadonlyMap<string, DeclaredComponent>;
  readonly links: ReadonlyArray<{
    readonly exported: string;
    readonly imported: string;
    readonly from: string;
  }>;
}

const COMPONENT_TYPE =
  /^(FC|VFC|FunctionComponent|ComponentType|ExoticComponent|NamedExoticComponent|ForwardRefExoticComponent|MemoExoticComponent|LazyExoticComponent)$/;
const HIDDEN_PROP = /^(children|className|ref|key)$/;
const HIDDEN_TYPE = /RefAttributes$/;

const entityText = (name: Babel.TSEntityName): string =>
  name.type === "Identifier"
    ? name.name
    : name.type === "TSQualifiedName"
      ? `${entityText(name.left)}.${name.right.name}`
      : "";

const paramType = (param: Babel.Node | undefined): Babel.TSType | null =>
  param && "typeAnnotation" in param && param.typeAnnotation?.type === "TSTypeAnnotation"
    ? param.typeAnnotation.typeAnnotation
    : null;

/**
 * The props type of a component-shaped type: `React.FC<P>`, `(props: P) => …`, `forwardRef`
 * and `memo` results, or an intersection holding one. `"none"` for a component without props,
 * null for a type that is not a component.
 */
function componentProps(type: Babel.TSType): Babel.TSType | "none" | null {
  if (type.type === "TSParenthesizedType") return componentProps(type.typeAnnotation);
  if (type.type === "TSFunctionType") return paramType(type.parameters[0]) ?? "none";
  if (type.type === "TSIntersectionType") {
    for (const member of type.types) {
      const props = componentProps(member);
      if (props !== null) return props;
    }
    return null;
  }
  if (type.type !== "TSTypeReference") return null;
  const name = entityText(type.typeName);
  if (!COMPONENT_TYPE.test(name.slice(name.lastIndexOf(".") + 1))) return null;
  const argument = type.typeParameters?.params[0];
  if (!argument) return "none";
  return componentProps(argument) ?? argument;
}

/** `Header, Body` for `Modal & React.FC<P>` where `interface Modal { Header: React.FC }`. */
function componentParts(type: Babel.TSType, scope: TypeScope): Array<string> {
  if (type.type !== "TSIntersectionType") return [];
  return type.types.flatMap((member) => {
    const declaration =
      member.type === "TSTypeReference" && member.typeName.type === "Identifier"
        ? scope.types.get(member.typeName.name)
        : undefined;
    if (declaration?.type !== "TSInterfaceDeclaration") return [];
    return declaration.body.body.flatMap((part) =>
      part.type === "TSPropertySignature" &&
      part.key.type === "Identifier" &&
      part.typeAnnotation &&
      componentProps(part.typeAnnotation.typeAnnotation) !== null
        ? [part.key.name]
        : [],
    );
  });
}

/** The values a literal union allows, through the file's type aliases: `primary | secondary`. */
function literalOptions(
  type: Babel.TSType | undefined,
  scope: TypeScope,
  depth = 0,
): Array<string> {
  if (!type || depth > 4) return [];
  if (type.type === "TSLiteralType") {
    const literal = type.literal;
    return literal.type === "StringLiteral" ||
      literal.type === "NumericLiteral" ||
      literal.type === "BooleanLiteral"
      ? [String(literal.value)]
      : [];
  }
  if (type.type === "TSUnionType") {
    return type.types.flatMap((member) => literalOptions(member, scope, depth));
  }
  if (type.type === "TSTypeReference" && type.typeName.type === "Identifier") {
    const alias = scope.types.get(type.typeName.name);
    return alias?.type === "TSTypeAliasDeclaration"
      ? literalOptions(alias.typeAnnotation, scope, depth + 1)
      : [];
  }
  return [];
}

const memberProps = (
  elements: ReadonlyArray<Babel.TSTypeElement>,
  scope: TypeScope,
): Array<string> =>
  elements.flatMap((member) => {
    if (member.type !== "TSPropertySignature" && member.type !== "TSMethodSignature") return [];
    const key = member.key;
    const name =
      key.type === "Identifier" ? key.name : key.type === "StringLiteral" ? key.value : null;
    if (name === null || HIDDEN_PROP.test(name)) return [];
    const label = `${name}${member.optional ? "?" : ""}`;
    const options =
      member.type === "TSPropertySignature"
        ? literalOptions(member.typeAnnotation?.typeAnnotation, scope)
        : [];
    return [options.length > 0 ? `${label}: ${options.join(" | ")}` : label];
  });

/** The props a named type spells out, through the file's own types and interfaces. */
function collectNamed(name: string, scope: TypeScope, found: PropsFound, seen: Set<string>) {
  if (seen.has(name)) return;
  seen.add(name);
  const declaration = scope.types.get(name);
  if (declaration?.type === "TSTypeAliasDeclaration") {
    collectProps(declaration.typeAnnotation, scope, found, seen);
    return;
  }
  if (declaration?.type === "TSInterfaceDeclaration") {
    for (const heritage of declaration.extends ?? []) {
      if (heritage.expression.type === "Identifier") {
        collectNamed(heritage.expression.name, scope, found, seen);
      } else {
        found.props.push(`...${entityText(heritage.expression)}`);
      }
    }
    found.props.push(...memberProps(declaration.body.body, scope));
    return;
  }
  const imported = scope.imported.get(name);
  if (imported?.from.startsWith(".")) {
    found.foreign.push({ name: imported.imported, from: imported.from });
  } else if (!HIDDEN_TYPE.test(name)) {
    found.props.push(`...${name}`);
  }
}

/** The props a type spells out; a type from outside the package shows as `...React.HTMLAttributes`. */
function collectProps(type: Babel.TSType, scope: TypeScope, found: PropsFound, seen: Set<string>) {
  switch (type.type) {
    case "TSParenthesizedType":
      collectProps(type.typeAnnotation, scope, found, seen);
      return;
    case "TSTypeLiteral":
      found.props.push(...memberProps(type.members, scope));
      return;
    case "TSIntersectionType":
    case "TSUnionType":
      for (const member of type.types) collectProps(member, scope, found, seen);
      return;
    case "TSTypeReference": {
      if (type.typeName.type === "Identifier") {
        collectNamed(type.typeName.name, scope, found, seen);
        return;
      }
      const name = entityText(type.typeName);
      if (!HIDDEN_TYPE.test(name)) found.props.push(`...${name}`);
      return;
    }
    default:
      return;
  }
}

/** One declaration file's types, imports and exports; `file` is its workspace path. */
function scanDeclarationFile(source: string, file: string): DeclarationExports {
  const types = new Map<string, Babel.TSInterfaceDeclaration | Babel.TSTypeAliasDeclaration>();
  const imported = new Map<string, { readonly imported: string; readonly from: string }>();
  const scope: TypeScope = { types, imported };
  const components = new Map<string, DeclaredComponent>();
  const links: Array<DeclarationExports["links"][number]> = [];
  const ast = parseJsx(source);
  if (ast === null) return { scope, components, links };
  const program = ast.program;

  const values = new Map<
    string,
    {
      readonly props: Babel.TSType | "none";
      readonly parts: Array<string>;
      readonly doc: Babel.Node;
    }
  >();
  const declared: Array<{
    readonly name: string;
    readonly type: Babel.TSType;
    readonly doc: Babel.Node;
  }> = [];
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") {
      for (const specifier of statement.specifiers) {
        const name =
          specifier.type === "ImportDefaultSpecifier"
            ? "default"
            : specifier.type === "ImportSpecifier"
              ? specifier.imported.type === "Identifier"
                ? specifier.imported.name
                : specifier.imported.value
              : null;
        if (name !== null) {
          imported.set(specifier.local.name, { imported: name, from: statement.source.value });
        }
      }
      continue;
    }
    const declaration =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;
    if (!declaration) continue;
    if (
      declaration.type === "TSInterfaceDeclaration" ||
      declaration.type === "TSTypeAliasDeclaration"
    ) {
      types.set(declaration.id.name, declaration);
    }
    if (
      (declaration.type === "TSDeclareFunction" || declaration.type === "FunctionDeclaration") &&
      declaration.id
    ) {
      values.set(declaration.id.name, {
        props: paramType(declaration.params[0]) ?? "none",
        parts: [],
        doc: statement,
      });
    }
    if (declaration.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations) {
        const type = paramType(declarator.id);
        if (declarator.id.type === "Identifier" && type !== null) {
          declared.push({ name: declarator.id.name, type, doc: statement });
        }
      }
    }
  }
  // After every type is known, so `Modal & React.FC<P>` finds `interface Modal` declared later.
  for (const { name, type, doc } of declared) {
    const props = componentProps(type);
    if (props !== null) values.set(name, { props, parts: componentParts(type, scope), doc });
  }

  const exportLocal = (local: string, exported: string) => {
    const value = values.get(local);
    if (!value) {
      const from = imported.get(local);
      if (from) links.push({ exported, ...from });
      return;
    }
    const found: PropsFound = { props: [], foreign: [], parts: value.parts };
    const untyped =
      value.props === "none" ||
      value.props.type === "TSAnyKeyword" ||
      value.props.type === "TSUnknownKeyword";
    // `React.FC<any>` beside `export interface FloatingButtonsProps` still says what it takes.
    if (untyped && types.has(`${local}Props`)) {
      collectNamed(`${local}Props`, scope, found, new Set());
    } else if (!untyped) {
      collectProps(value.props, scope, found, new Set());
    }
    components.set(exported, { ...found, file, use: firstDocLine(value.doc) });
  };
  const declaredNames = (declaration: Babel.Declaration): Array<string> => {
    if (
      (declaration.type === "TSDeclareFunction" || declaration.type === "FunctionDeclaration") &&
      declaration.id
    ) {
      return [declaration.id.name];
    }
    if (declaration.type !== "VariableDeclaration") return [];
    return declaration.declarations.flatMap((declarator) =>
      declarator.id.type === "Identifier" ? [declarator.id.name] : [],
    );
  };
  for (const statement of program.body) {
    if (statement.type === "ExportAllDeclaration") {
      if (statement.exportKind !== "type") {
        links.push({ exported: "*", imported: "*", from: statement.source.value });
      }
      continue;
    }
    if (statement.type === "ExportDefaultDeclaration") {
      const declaration = statement.declaration;
      if (declaration.type === "Identifier") exportLocal(declaration.name, "default");
      else if (
        (declaration.type === "TSDeclareFunction" || declaration.type === "FunctionDeclaration") &&
        declaration.id
      ) {
        exportLocal(declaration.id.name, "default");
      }
      continue;
    }
    if (statement.type !== "ExportNamedDeclaration") continue;
    // Babel marks `export declare function` as a type export too, so only names are filtered.
    if (statement.declaration) {
      for (const name of declaredNames(statement.declaration)) exportLocal(name, name);
      continue;
    }
    if (statement.exportKind === "type") continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ExportSpecifier" || specifier.exportKind === "type") continue;
      const exported =
        specifier.exported.type === "Identifier"
          ? specifier.exported.name
          : specifier.exported.value;
      if (statement.source) {
        links.push({ exported, imported: specifier.local.name, from: statement.source.value });
      } else {
        exportLocal(specifier.local.name, exported);
      }
    }
  }
  return { scope, components, links };
}

const PackageManifest = Schema.Struct({
  types: Schema.optional(Schema.String),
  typings: Schema.optional(Schema.String),
  main: Schema.optional(Schema.String),
  exports: Schema.optional(Schema.Unknown),
});
const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(PackageManifest));

/**
 * A package's declaration entry for `subpath` (`.` or `./v2`), relative to the package: the
 * export's `types`, else for `.` its `types`/`typings`, or `main` as a `.d.ts`.
 */
export function packageTypesEntry(manifest: string, subpath: string): string | null {
  const decoded = decodeManifest(manifest);
  if (Option.isNone(decoded)) return null;
  const { exports, types, typings, main } = decoded.value;
  const target = Predicate.hasProperty(exports, subpath) ? exports[subpath] : undefined;
  let file: string | undefined =
    Predicate.hasProperty(target, "types") && typeof target.types === "string"
      ? target.types
      : undefined;
  if (file === undefined && subpath === ".") {
    file = types ?? typings ?? main?.replace(/\.[cm]?js$/, ".d.ts") ?? "index.d.ts";
  }
  if (file === undefined) return null;
  const relative = NodePath.posix.normalize(file);
  return relative.startsWith("..") || !relative.endsWith(".d.ts") ? null : relative;
}

/** `./button` from `dist/index.d.ts`: the declaration files it can mean, in order. */
const declarationCandidates = (from: string, specifier: string): Array<string> => {
  const base = NodePath.posix
    .join(NodePath.posix.dirname(from), specifier)
    .replace(/\.[cm]?js$/, "");
  return base.endsWith(".d.ts") ? [base] : [`${base}.d.ts`, `${base}/index.d.ts`];
};

const MAX_DECLARATION_FILES = 400;

/**
 * The components a package exports, read from its declaration files starting at `entry` and
 * following relative re-exports. `read` gives a workspace file's text, or null.
 */
export const declaredPackageComponents = Effect.fn("designComponents.declaredPackageComponents")(
  function* (
    entry: string,
    importPath: string,
    read: (file: string) => Effect.Effect<string | null>,
  ) {
    const scanned = new Map<string, DeclarationExports | null>();
    // Per-file helpers stay untraced: they run inside this span, once per declaration file.
    const scan = Effect.fnUntraced(function* (file: string) {
      const known = scanned.get(file);
      if (known !== undefined) return known;
      if (scanned.size >= MAX_DECLARATION_FILES) return null;
      const source = yield* read(file);
      const result = source === null ? null : scanDeclarationFile(source, file);
      scanned.set(file, result);
      return result;
    });
    /** The declaration file a relative specifier names, or null when none is there. */
    const resolve = Effect.fnUntraced(function* (from: string, specifier: string) {
      for (const candidate of declarationCandidates(from, specifier)) {
        if ((yield* scan(candidate)) !== null) return candidate;
      }
      return null;
    });

    const exported = new Map<string, ReadonlyMap<string, DeclaredComponent>>();
    const exportsOf: (file: string) => Effect.Effect<ReadonlyMap<string, DeclaredComponent>> =
      Effect.fnUntraced(function* (file: string) {
        const known = exported.get(file);
        if (known) return known;
        // Set before following links, so an import cycle ends at this file's partial exports.
        const exports = new Map<string, DeclaredComponent>();
        exported.set(file, exports);
        const declarations = yield* scan(file);
        if (declarations === null) return exports;
        for (const [name, component] of declarations.components) exports.set(name, component);
        for (const link of declarations.links) {
          if (!link.from.startsWith(".")) continue;
          const target = yield* resolve(file, link.from);
          if (target === null) continue;
          const targetExports = yield* exportsOf(target);
          if (link.exported === "*") {
            for (const [name, component] of targetExports) {
              if (name !== "default" && !exports.has(name)) exports.set(name, component);
            }
            continue;
          }
          const component = targetExports.get(link.imported);
          if (component) exports.set(link.exported, component);
        }
        return exports;
      });

    const components: Array<DesignComponent> = [];
    for (const [name, component] of yield* exportsOf(entry)) {
      if (!/^[A-Z]/.test(name)) continue;
      const props = [...component.props];
      for (const foreign of component.foreign) {
        const holder = yield* resolve(component.file, foreign.from);
        const scope = holder === null ? null : scanned.get(holder)?.scope;
        if (!scope) continue;
        const found: PropsFound = { props: [], foreign: [], parts: [] };
        collectNamed(foreign.name, scope, found, new Set());
        props.push(...found.props);
      }
      if (component.parts.length > 0) {
        props.push(`parts: ${component.parts.map((part) => `${name}.${part}`).join(", ")}`);
      }
      components.push({
        name,
        file: component.file,
        importPath,
        props: [...new Set(props)].join("; ").slice(0, 400),
        use: component.use,
      });
    }
    return components;
  },
);

const ARBITRARY = /(?<![\w-])(?:[\w-]+:)*!?[a-z][\w-]*-\[[^\]\s"'`]+\]!?/g;
const HEX = /(?<![&\w])#(?:[\da-fA-F]{8}|[\da-fA-F]{6}|[\da-fA-F]{3,4})\b/g;
const PX = /\b\d+(?:\.\d+)?px\b/g;
const STYLE_NUMBER =
  /\b(?:margin|padding|width|height|gap|fontSize|lineHeight|borderRadius|top|left|right|bottom|maxWidth|minWidth|maxHeight|minHeight|inset)\w*\s*:\s*\d+(?:\.\d+)?\b(?!\s*[%a-z"'])/g;

/** Values in a screen's source that skip the design system; see `DesignLintIssue`. */
export function lintSource(file: string, source: string): Array<DesignLintIssue> {
  const issues: Array<DesignLintIssue> = [];
  source.split("\n").forEach((text, index) => {
    const trimmed = text.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("import "))
      return;
    const line = index + 1;
    const taken: Array<[number, number]> = [];
    const free = (start: number, end: number) =>
      !taken.some(([from, to]) => start < to && end > from);
    for (const match of text.matchAll(ARBITRARY)) {
      taken.push([match.index, match.index + match[0].length]);
      issues.push({ kind: "arbitrary", file, line, text: match[0] });
    }
    for (const [pattern, kind] of [
      [HEX, "hex"],
      [PX, "px"],
      [STYLE_NUMBER, "px"],
    ] as const) {
      for (const match of text.matchAll(pattern)) {
        if (!free(match.index, match.index + match[0].length)) continue;
        taken.push([match.index, match.index + match[0].length]);
        issues.push({ kind, file, line, text: match[0] });
      }
    }
  });
  return issues;
}
