/**
 * Design tokens from the file design.json names (`"tokens"`), in the W3C Design Tokens format:
 * nested groups, `$value`, `$type` inherited from the group, `{group.name}` aliases. The
 * inspector offers them by name; it writes their values, since the app may not load them as CSS.
 */
export interface DesignToken {
  /** Dotted path, e.g. `space.4` or `color.accent`. */
  readonly name: string;
  readonly type: "color" | "dimension";
  readonly value: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `16px`, or the 2025 format's `{ value: 16, unit: "px" }`. */
const tokenValue = (value: unknown): string | null => {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (isRecord(value) && typeof value.value === "number" && typeof value.unit === "string") {
    return `${value.value}${value.unit}`;
  }
  return null;
};

/** Color and dimension tokens, aliases resolved. Anything else in the file is skipped. */
export function flattenTokens(file: unknown): ReadonlyArray<DesignToken> {
  const raw = new Map<string, { type: string | null; value: string }>();
  const visit = (
    node: Record<string, unknown>,
    path: ReadonlyArray<string>,
    type: string | null,
  ) => {
    const own = typeof node.$type === "string" ? node.$type : type;
    if ("$value" in node) {
      const value = tokenValue(node.$value);
      if (value !== null) raw.set(path.join("."), { type: own, value });
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (!key.startsWith("$") && isRecord(child)) visit(child, [...path, key], own);
    }
  };
  if (isRecord(file)) visit(file, [], null);

  const resolve = (
    name: string,
    seen: ReadonlySet<string>,
  ): { type: string | null; value: string } | null => {
    const token = raw.get(name);
    const alias = token && /^\{([^}]+)\}$/.exec(token.value)?.[1];
    if (!token || !alias) return token ?? null;
    if (seen.has(alias)) return null;
    const target = resolve(alias, new Set([...seen, name]));
    return target && { type: token.type ?? target.type, value: target.value };
  };
  const tokens: Array<DesignToken> = [];
  for (const name of raw.keys()) {
    const token = resolve(name, new Set());
    if (token && (token.type === "color" || token.type === "dimension")) {
      tokens.push({ name, type: token.type, value: token.value });
    }
  }
  return tokens;
}
