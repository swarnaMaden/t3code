import type { DesignComponent, DesignLintIssue } from "@t3tools/contracts";
import type * as Babel from "@babel/types";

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
