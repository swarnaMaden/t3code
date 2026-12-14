import { describe, expect, it } from "@effect/vitest";

import { childTextAt, editElementClasses, elementAt, parseJsx } from "./jsxSource.ts";
import type { ClassChanges } from "./tailwindClasses.ts";
import { stateVariant } from "./tailwindClasses.ts";

const SCREEN = `import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export default function Tasks({ className }: { className?: string }) {
  return (
    <main className="mx-auto max-w-md p-4 md:p-8 text-sm/6">
      <h1>Tasks</h1>
      <section className={cn("rounded-md bg-muted px-2 py-3", className)}>
        <h1>Tasks</h1>
        <Button variant="outline">Save</Button>
        <p className={\`gap-2 \${className}\`}>Body</p>
      </section>
    </main>
  );
}`;

/** 1-based line and column of the nth `<tag`, as the JSX dev runtime reports them. */
const at = (tag: string, nth = 0) => {
  let offset = -1;
  for (let index = 0; index <= nth; index += 1) offset = SCREEN.indexOf(`<${tag}`, offset + 1);
  const before = SCREEN.slice(0, offset).split("\n");
  return { line: before.length, column: before.at(-1)!.length + 1 };
};

const theme = { textSizes: new Set(["xs", "sm", "base", "lg"]) };

const edit = (tag: string, changes: ClassChanges, nth = 0, state: "hover" | null = null) => {
  const { line, column } = at(tag, nth);
  const element = elementAt(parseJsx(SCREEN)!, line, column)!;
  return editElementClasses(SCREEN, element, {
    changes,
    variants: (classes) => stateVariant(state, classes),
    theme,
  });
};

describe("editElementClasses", () => {
  it("writes the token class in place of the one it conflicts with, keeping breakpoints", () => {
    const next = edit("main", {
      "padding-top": "6",
      "padding-right": "6",
      "padding-bottom": "6",
      "padding-left": "6",
    });
    expect(next).toContain('<main className="mx-auto max-w-md p-6 md:p-8 text-sm/6">');
  });

  it("keeps the other sides of a shorthand and splits only what changed", () => {
    expect(edit("main", { "padding-top": "2" })).toContain(
      'className="mx-auto max-w-md pt-2 pb-4 px-4 md:p-8',
    );
    // `text-sm/6` sets size and line height; a color edit leaves it alone.
    expect(edit("main", { color: "muted-foreground" })).toContain(
      "text-sm/6 text-muted-foreground",
    );
    expect(edit("main", { "font-size": "lg" })).toContain("text-lg leading-6");
  });

  it("edits only the literal arguments of cn(), and adds to the element at rest or in a state", () => {
    expect(edit("section", { "background-color": "primary" })).toContain(
      'cn("rounded-md bg-primary px-2 py-3", className)',
    );
    expect(edit("section", { "background-color": "primary/90" }, 0, "hover")).toContain(
      'cn("rounded-md bg-muted px-2 py-3 hover:bg-primary/90", className)',
    );
  });

  it("adds className to a component instance, and leaves template expressions whole", () => {
    expect(edit("Button", { "padding-left": "8", "padding-right": "8" })).toContain(
      '<Button className="px-8" variant="outline">',
    );
    expect(edit("p", { gap: "4" })).toContain("className={`gap-4 ${className}`}");
    expect(edit("p", { "border-radius": "[13px]" })).toContain(
      "`gap-2 rounded-[13px] ${className}`",
    );
  });
});

describe("childTextAt", () => {
  it("finds the text of the element at a location, so a duplicate elsewhere is not touched", () => {
    const ast = parseJsx(SCREEN)!;
    const second = at("h1", 1);
    const element = elementAt(ast, second.line, second.column)!;
    const found = childTextAt(element, "Tasks")!;
    expect(SCREEN.slice(0, found.start).split("\n").length).toBe(second.line);
    expect(SCREEN.slice(found.start, found.end)).toBe("Tasks");
    expect(childTextAt(element, "Save")).toBeNull();
  });
});
